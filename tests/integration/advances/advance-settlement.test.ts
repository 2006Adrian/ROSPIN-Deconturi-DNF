import { randomUUID } from 'node:crypto';
import {
  AdvanceSettlementMode,
  AdvanceStatus,
  Branch,
  ExpenseStatus,
  FinancialMovementType,
  PrismaClient,
  Role,
} from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { POST as postFullReturn } from '@/app/api/advances/[id]/full-return/route';
import {
  DELETE as deleteExpenseAdvance,
  POST as postExpenseAdvance,
} from '@/app/api/expenses/[id]/advance/route';
import {
  AdvanceSettlementService,
  type FullReturnSettledHookContext,
} from '@/modules/advances/advance-settlement.service';
import type { AuditService } from '@/modules/audit/audit.service';
import { loadViewerById } from '@/modules/auth/session';
import { AppError, ERROR_CODES, G1_ERROR_CODES, P2_ERROR_CODES } from '@/shared/contracts/errors';
import { SEED_IDS, runSeed } from '../../../prisma/seed';
import { loginAs } from '../expenses/helpers';

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL?.trim());
const describePg = hasDatabaseUrl ? describe : describe.skip;

const RUN_PREFIX = `p2-a2-${randomUUID().slice(0, 8)}`;
const VOL_CLUJ = SEED_IDS.users.voluntarCluj;
const COORD_CLUJ = SEED_IDS.users.coordinatorCluj;
const FIN_CLUJ = SEED_IDS.users.financiarCluj;
const FIN_GLOBAL = SEED_IDS.users.financiarGlobal;
const ADMIN = SEED_IDS.users.admin;
const COORD_BUC = SEED_IDS.users.coordinatorBucuresti;

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

describePg(
  'P2-06 Advance Association, Reconciliation (Scenarios 1–3), Full Return (Scenario 4) & Concurrency (real PostgreSQL)',
  () => {
    const client = new PrismaClient();
    const service = new AdvanceSettlementService({ db: client });
    const prevAdvancesFlag = process.env.ADVANCES_ENABLED;

    let seq = 0;
    const nextId = (kind: string) => `${RUN_PREFIX}-${kind}-${++seq}`;

    const createdUserIds: string[] = [];

    async function createTestExpense(
      overrides: {
        authorId?: string;
        project?: string | null;
        branch?: Branch;
        status?: ExpenseStatus;
        totalMinor?: number;
        version?: number;
      } = {}
    ) {
      return client.expense.create({
        data: {
          id: nextId('expense'),
          authorId: overrides.authorId ?? VOL_CLUJ,
          project: overrides.project === undefined ? 'ROSDC' : overrides.project,
          branch: overrides.branch ?? Branch.CLUJ_NAPOCA,
          status: overrides.status ?? ExpenseStatus.DRAFT,
          totalMinor: overrides.totalMinor ?? 50_000,
          version: overrides.version ?? 1,
          iban: 'RO00TEST0000000000001234',
        },
      });
    }

    async function createTestAdvance(
      overrides: {
        authorId?: string;
        project?: string;
        branch?: Branch;
        status?: AdvanceStatus;
        requestedMinor?: number;
        issuedMinor?: number | null;
        version?: number;
        issuedById?: string | null;
        approvedById?: string | null;
        budgetId?: string | null;
      } = {}
    ) {
      const status = overrides.status ?? AdvanceStatus.ISSUED;
      const requestedMinor = overrides.requestedMinor ?? 50_000;
      const isIssuedOrSettled = status === AdvanceStatus.ISSUED || status === AdvanceStatus.SETTLED;

      const authorId = overrides.authorId ?? VOL_CLUJ;
      const defaultIssuer = authorId === FIN_CLUJ ? FIN_GLOBAL : FIN_CLUJ;
      const defaultApprover = authorId === COORD_CLUJ ? FIN_GLOBAL : COORD_CLUJ;

      return client.advance.create({
        data: {
          id: nextId('advance'),
          authorId,
          project: overrides.project ?? 'ROSDC',
          branch: overrides.branch ?? Branch.CLUJ_NAPOCA,
          budgetId: overrides.budgetId ?? null,
          requestedMinor,
          issuedMinor: isIssuedOrSettled ? (overrides.issuedMinor ?? requestedMinor) : null,
          issuedAt: isIssuedOrSettled ? new Date() : null,
          issuedTransactionDate: isIssuedOrSettled ? day('2026-12-01') : null,
          issuedReference: isIssuedOrSettled ? `OP-ISS-${seq}` : null,
          issuedById: isIssuedOrSettled ? (overrides.issuedById ?? defaultIssuer) : null,
          approvedById:
            status === AdvanceStatus.APPROVED || isIssuedOrSettled
              ? (overrides.approvedById ?? defaultApprover)
              : null,
          settlementDueDate: isIssuedOrSettled ? day('2026-12-31') : null,
          settledAt: status === AdvanceStatus.SETTLED ? new Date() : null,
          status,
          version: overrides.version ?? 1,
          purpose: 'Avans integrare P2-06',
        },
      });
    }

    beforeAll(async () => {
      await runSeed(client);
    });

    beforeEach(() => {
      process.env.ADVANCES_ENABLED = 'true';
    });

    afterAll(async () => {
      if (prevAdvancesFlag === undefined) {
        delete process.env.ADVANCES_ENABLED;
      } else {
        process.env.ADVANCES_ENABLED = prevAdvancesFlag;
      }

      const mine = { startsWith: RUN_PREFIX };
      await client.auditLog.deleteMany({
        where: { OR: [{ entityId: mine }, { actorId: { in: createdUserIds } }] },
      });
      await client.financialMovement.deleteMany({ where: { advanceId: mine } });
      await client.advanceSettlement.deleteMany({
        where: { OR: [{ advanceId: mine }, { expenseId: mine }] },
      });
      await client.advance.deleteMany({ where: { id: mine } });
      await client.expense.deleteMany({ where: { id: mine } });
      await client.projectBudget.deleteMany({ where: { id: mine } });
      await client.project.deleteMany({ where: { id: mine } });
      if (createdUserIds.length > 0) {
        await client.userRole.deleteMany({ where: { userId: { in: createdUserIds } } });
        await client.user.deleteMany({ where: { id: { in: createdUserIds } } });
      }
      await client.$disconnect();
    });

    it('enforces route guard order (401 -> 403 CSRF -> 403 FEATURE_DISABLED -> E06 IBAN) and private no-store headers', async () => {
      const expense = await createTestExpense();
      const advance = await createTestAdvance();

      // 1. Unauthenticated -> 401
      const unauthRes = await postExpenseAdvance(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/advance`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ advanceId: advance.id }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(unauthRes.status).toBe(401);
      expect(unauthRes.headers.get('cache-control')).toBe('private, no-store');

      // 2. Authenticated without CSRF -> 403 CSRF_INVALID
      const vol = await loginAs(VOL_CLUJ);
      const noCsrfRes = await postExpenseAdvance(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/advance`, {
          method: 'POST',
          headers: vol.jsonHeaders(false),
          body: JSON.stringify({ advanceId: advance.id }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(noCsrfRes.status).toBe(403);
      expect(await noCsrfRes.json()).toMatchObject({ error: { code: ERROR_CODES.CSRF_INVALID } });

      // 3. Authenticated + CSRF with ADVANCES_ENABLED=false -> 403 FEATURE_DISABLED
      process.env.ADVANCES_ENABLED = 'false';
      const disabledLinkRes = await postExpenseAdvance(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/advance`, {
          method: 'POST',
          headers: vol.jsonHeaders(true),
          body: JSON.stringify({ advanceId: advance.id }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(disabledLinkRes.status).toBe(403);
      expect(await disabledLinkRes.json()).toMatchObject({
        error: { code: ERROR_CODES.FEATURE_DISABLED },
      });

      const fin = await loginAs(FIN_CLUJ);
      const disabledFullReturnRes = await postFullReturn(
        new Request(`http://localhost:3000/api/advances/${advance.id}/full-return`, {
          method: 'POST',
          headers: fin.jsonHeaders(true),
          body: JSON.stringify({
            version: 1,
            transactionDate: '2026-12-12',
            reference: 'RET-DISABLED',
          }),
        }),
        { params: Promise.resolve({ id: advance.id }) }
      );
      expect(disabledFullReturnRes.status).toBe(403);
      expect(await disabledFullReturnRes.json()).toMatchObject({
        error: { code: ERROR_CODES.FEATURE_DISABLED },
      });

      // 4. E06 IBAN rejection on full-return reference & note
      process.env.ADVANCES_ENABLED = 'true';
      const ibanRefRes = await postFullReturn(
        new Request(`http://localhost:3000/api/advances/${advance.id}/full-return`, {
          method: 'POST',
          headers: fin.jsonHeaders(true),
          body: JSON.stringify({
            version: 1,
            transactionDate: '2026-12-12',
            reference: 'RET RO49AAAA1B31007593840000',
          }),
        }),
        { params: Promise.resolve({ id: advance.id }) }
      );
      expect(ibanRefRes.status).toBe(400);
      expect(await ibanRefRes.json()).toMatchObject({
        error: { code: ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT },
      });
    });

    it('links, logically unlinks (preserving history), relinks, and enforces E03 / scope / status rules via HTTP routes', async () => {
      const vol = await loginAs(VOL_CLUJ);
      const coordBuc = await loginAs(COORD_BUC);
      const finCluj = await loginAs(FIN_CLUJ);

      const expense = await createTestExpense({ project: 'ROSDC', branch: Branch.CLUJ_NAPOCA });
      const advance = await createTestAdvance({ project: 'ROSDC', branch: Branch.CLUJ_NAPOCA });
      const wrongProjectAdv = await createTestAdvance({
        project: 'MASTERCLASS',
        branch: Branch.CLUJ_NAPOCA,
      });
      const draftAdv = await createTestAdvance({ status: AdvanceStatus.DRAFT });

      // Out-of-scope user gets 404 (no existence leak)
      const outOfScopeRes = await postExpenseAdvance(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/advance`, {
          method: 'POST',
          headers: coordBuc.jsonHeaders(true),
          body: JSON.stringify({ advanceId: advance.id }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(outOfScopeRes.status).toBe(404);

      // In-scope non-author staff gets 403 FORBIDDEN
      const nonAuthorRes = await postExpenseAdvance(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/advance`, {
          method: 'POST',
          headers: finCluj.jsonHeaders(true),
          body: JSON.stringify({ advanceId: advance.id }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(nonAuthorRes.status).toBe(403);

      // Scope mismatch (different project) -> 409 SCOPE_MISMATCH
      const mismatchRes = await postExpenseAdvance(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/advance`, {
          method: 'POST',
          headers: vol.jsonHeaders(true),
          body: JSON.stringify({ advanceId: wrongProjectAdv.id }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(mismatchRes.status).toBe(409);
      expect(await mismatchRes.json()).toMatchObject({
        error: { code: G1_ERROR_CODES.SCOPE_MISMATCH },
      });

      // Non-ISSUED advance -> 409 ADVANCE_NOT_ISSUED
      const notIssuedRes = await postExpenseAdvance(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/advance`, {
          method: 'POST',
          headers: vol.jsonHeaders(true),
          body: JSON.stringify({ advanceId: draftAdv.id }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(notIssuedRes.status).toBe(409);
      expect(await notIssuedRes.json()).toMatchObject({
        error: { code: P2_ERROR_CODES.ADVANCE_NOT_ISSUED },
      });

      // Stale expenseVersion -> 409 CONFLICT
      const staleVersionRes = await postExpenseAdvance(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/advance`, {
          method: 'POST',
          headers: vol.jsonHeaders(true),
          body: JSON.stringify({ advanceId: advance.id, expenseVersion: 99 }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(staleVersionRes.status).toBe(409);
      expect(await staleVersionRes.json()).toMatchObject({ error: { code: ERROR_CODES.CONFLICT } });

      // Valid link -> 201, bumps Expense.version (1 -> 2), writes AuditLog
      const linkRes = await postExpenseAdvance(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/advance`, {
          method: 'POST',
          headers: vol.jsonHeaders(true),
          body: JSON.stringify({ advanceId: advance.id, expenseVersion: 1 }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(linkRes.status).toBe(201);
      expect(linkRes.headers.get('cache-control')).toBe('private, no-store');
      const linkedBody = (await linkRes.json()) as {
        settlement: { id: string; unlinkedAt: string | null };
        expenseVersion: number;
      };
      expect(linkedBody.expenseVersion).toBe(2);
      expect(linkedBody.settlement.unlinkedAt).toBeNull();

      // Second active link on same expense -> 409 ADVANCE_ALREADY_LINKED
      const secondAdvance = await createTestAdvance({
        project: 'ROSDC',
        branch: Branch.CLUJ_NAPOCA,
      });
      const dupLinkRes = await postExpenseAdvance(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/advance`, {
          method: 'POST',
          headers: vol.jsonHeaders(true),
          body: JSON.stringify({ advanceId: secondAdvance.id }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(dupLinkRes.status).toBe(409);
      expect(await dupLinkRes.json()).toMatchObject({
        error: { code: ERROR_CODES.ADVANCE_ALREADY_LINKED },
      });

      // Logical unlink with empty body -> 200, sets unlinkedAt (NEVER deletes row!), bumps version (2 -> 3)
      const unlinkRes = await deleteExpenseAdvance(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/advance`, {
          method: 'DELETE',
          headers: {
            cookie: vol.cookie,
            'x-csrf-token': vol.csrfToken,
          },
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(unlinkRes.status).toBe(200);
      const unlinkBody = (await unlinkRes.json()) as {
        settlement: { id: string; unlinkedAt: string | null };
        expenseVersion: number;
      };
      expect(unlinkBody.settlement.id).toBe(linkedBody.settlement.id);
      expect(unlinkBody.settlement.unlinkedAt).not.toBeNull();
      expect(unlinkBody.expenseVersion).toBe(3);

      // Relink inserts a fresh row while preserving history (2 rows total)
      const relinkRes = await postExpenseAdvance(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/advance`, {
          method: 'POST',
          headers: vol.jsonHeaders(true),
          body: JSON.stringify({ advanceId: advance.id, expenseVersion: 3 }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(relinkRes.status).toBe(201);

      const historyRows = await client.advanceSettlement.findMany({
        where: { expenseId: expense.id },
        orderBy: { linkedAt: 'asc' },
      });
      expect(historyRows).toHaveLength(2);
      expect(historyRows[0]!.unlinkedAt).not.toBeNull();
      expect(historyRows[1]!.unlinkedAt).toBeNull();

      // Unlink refused when expense is SUBMITTED (409 CONFLICT)
      await client.expense.update({
        where: { id: expense.id },
        data: { status: ExpenseStatus.SUBMITTED },
      });
      const unlinkSubmittedRes = await deleteExpenseAdvance(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/advance`, {
          method: 'DELETE',
          headers: vol.jsonHeaders(true),
          body: JSON.stringify({ expenseVersion: 4 }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(unlinkSubmittedRes.status).toBe(409);
      expect(await unlinkSubmittedRes.json()).toMatchObject({
        error: { code: ERROR_CODES.CONFLICT },
      });

      // Verify atomic AuditLog entries exist for link & unlink
      const auditActions = await client.auditLog.findMany({
        where: { entity: 'Advance', entityId: advance.id },
        orderBy: { createdAt: 'asc' },
      });
      expect(auditActions.map((a) => a.action)).toEqual([
        'advance.linked_to_expense',
        'advance.unlinked_from_expense',
        'advance.linked_to_expense',
      ]);
    });

    it('reconciles Scenarios 1 (500/650), 2 (500/500 zero movements), and 3 (500/350 surplus return) preserving gross Expense.totalMinor', async () => {
      const volViewer = (await loadViewerById(VOL_CLUJ, client))!;
      const finViewer = (await loadViewerById(FIN_CLUJ, client))!;

      // Ordinary expense with no linked advance returns null even when flag is false
      const ordinaryExpense = await createTestExpense({
        status: ExpenseStatus.VERIFIED,
        totalMinor: 25_000,
      });
      process.env.ADVANCES_ENABLED = 'false';
      const ordinaryRes = await client.$transaction((tx) =>
        service.reconcileLinkedAdvanceInTransaction(tx, {
          actor: finViewer,
          expense: ordinaryExpense,
        })
      );
      expect(ordinaryRes).toBeNull();
      process.env.ADVANCES_ENABLED = 'true';

      // --- Scenario 1: 500 RON advance / 650 RON expense -> Reimburse 150 RON ---
      const adv1 = await createTestAdvance({ requestedMinor: 50_000 });
      const exp1 = await createTestExpense({ totalMinor: 65_000 });
      await service.linkAdvanceToExpense(volViewer, exp1.id, { advanceId: adv1.id });
      const exp1Verified = await client.expense.update({
        where: { id: exp1.id },
        data: { status: ExpenseStatus.VERIFIED },
      });

      // Fail-closed when ADVANCES_ENABLED=false while an active unsettled link exists
      process.env.ADVANCES_ENABLED = 'false';
      await expect(
        client.$transaction((tx) =>
          service.reconcileLinkedAdvanceInTransaction(tx, {
            actor: finViewer,
            expense: exp1Verified,
            settlementConfirmation: {
              transactionDate: '2026-12-12',
              reference: 'OP-S1-DISABLED',
            },
          })
        )
      ).rejects.toMatchObject({
        status: 409,
        code: P2_ERROR_CODES.ADVANCE_SETTLEMENT_ACTIVE_WHILE_FLAG_DISABLED,
      });
      process.env.ADVANCES_ENABLED = 'true';

      // Missing confirmation -> 409 SETTLEMENT_CONFIRMATION_REQUIRED
      await expect(
        client.$transaction((tx) =>
          service.reconcileLinkedAdvanceInTransaction(tx, {
            actor: finViewer,
            expense: exp1Verified,
          })
        )
      ).rejects.toMatchObject({
        status: 409,
        code: G1_ERROR_CODES.SETTLEMENT_CONFIRMATION_REQUIRED,
      });

      const s1Res = await client.$transaction((tx) =>
        service.reconcileLinkedAdvanceInTransaction(tx, {
          actor: finViewer,
          expense: exp1Verified,
          settlementConfirmation: {
            transactionDate: '2026-12-12',
            reference: 'OP-S1-150',
            note: 'Diferență rambursată voluntarului',
          },
        })
      );
      expect(s1Res).not.toBeNull();
      expect(s1Res!.advance.status).toBe(AdvanceStatus.SETTLED);
      expect(s1Res!.settlement.scenario).toBe('REIMBURSE_VOLUNTEER');
      expect(s1Res!.settlement.issuedMinor).toBe(50_000);
      expect(s1Res!.settlement.justifiedMinor).toBe(65_000);
      expect(s1Res!.settlement.dueToVolunteerMinor).toBe(15_000);
      expect(s1Res!.settlement.dueToOrganizationMinor).toBe(0);
      expect(s1Res!.settlement.returnRecordedAt).toBeNull();
      expect(s1Res!.movement).toMatchObject({
        movementType: FinancialMovementType.ADVANCE_ADDITIONAL_REIMBURSEMENT,
        amountMinor: 15_000,
        expenseId: exp1.id,
        reference: 'OP-S1-150',
      });
      // Expense.totalMinor stays gross 65_000!
      const exp1After = await client.expense.findUniqueOrThrow({ where: { id: exp1.id } });
      expect(exp1After.totalMinor).toBe(65_000);

      // --- Scenario 2: 500 RON advance / 500 RON expense -> Zero difference, ZERO FinancialMovement ---
      const adv2 = await createTestAdvance({ requestedMinor: 50_000 });
      const exp2 = await createTestExpense({ totalMinor: 50_000 });
      await service.linkAdvanceToExpense(volViewer, exp2.id, { advanceId: adv2.id });
      const exp2Verified = await client.expense.update({
        where: { id: exp2.id },
        data: { status: ExpenseStatus.VERIFIED },
      });

      const s2Res = await client.$transaction((tx) =>
        service.reconcileLinkedAdvanceInTransaction(tx, {
          actor: finViewer,
          expense: exp2Verified,
          settlementConfirmation: {
            confirmZeroDifference: true,
            note: 'Decont exact fără transfer suplimentar',
          },
        })
      );
      expect(s2Res).not.toBeNull();
      expect(s2Res!.advance.status).toBe(AdvanceStatus.SETTLED);
      expect(s2Res!.settlement.scenario).toBe('ZERO_DIFFERENCE');
      expect(s2Res!.settlement.dueToVolunteerMinor).toBe(0);
      expect(s2Res!.settlement.dueToOrganizationMinor).toBe(0);
      expect(s2Res!.movement).toBeNull();
      const s2Movements = await client.financialMovement.count({ where: { advanceId: adv2.id } });
      expect(s2Movements).toBe(0);
      const exp2After = await client.expense.findUniqueOrThrow({ where: { id: exp2.id } });
      expect(exp2After.totalMinor).toBe(50_000);

      // --- Scenario 3: 500 RON advance / 350 RON expense -> Surplus return 150 RON ---
      const adv3 = await createTestAdvance({ requestedMinor: 50_000 });
      const exp3 = await createTestExpense({ totalMinor: 35_000 });
      await service.linkAdvanceToExpense(volViewer, exp3.id, { advanceId: adv3.id });
      const exp3Verified = await client.expense.update({
        where: { id: exp3.id },
        data: { status: ExpenseStatus.VERIFIED },
      });

      const s3Res = await client.$transaction((tx) =>
        service.reconcileLinkedAdvanceInTransaction(tx, {
          actor: finViewer,
          expense: exp3Verified,
          settlementConfirmation: {
            transactionDate: '2026-12-12',
            reference: 'RET-S3-150',
            note: 'Restituire excedent 150 RON',
          },
        })
      );
      expect(s3Res).not.toBeNull();
      expect(s3Res!.advance.status).toBe(AdvanceStatus.SETTLED);
      expect(s3Res!.settlement.scenario).toBe('RETURN_SURPLUS');
      expect(s3Res!.settlement.dueToVolunteerMinor).toBe(0);
      expect(s3Res!.settlement.dueToOrganizationMinor).toBe(15_000);
      expect(s3Res!.settlement.returnRecordedAt).not.toBeNull();
      expect(s3Res!.movement).toMatchObject({
        movementType: FinancialMovementType.ADVANCE_SURPLUS_RETURN,
        amountMinor: 15_000,
        expenseId: exp3.id,
        reference: 'RET-S3-150',
      });
      const exp3After = await client.expense.findUniqueOrThrow({ where: { id: exp3.id } });
      expect(exp3After.totalMinor).toBe(35_000);
    });

    it('enforces AC-3 self-settlement & self-full-return denial (403 SELF_APPROVAL_FORBIDDEN) even for dual-role FINANCIAR authors', async () => {
      const dualFinUser = await client.user.create({
        data: {
          id: nextId('dual-fin'),
          email: `${RUN_PREFIX}-dual-fin@example.com`,
          name: 'Dual Finance Author',
          branch: Branch.CLUJ_NAPOCA,
          roles: {
            create: [
              { role: Role.VOLUNTAR, branch: Branch.CLUJ_NAPOCA },
              { role: Role.FINANCIAR, branch: Branch.CLUJ_NAPOCA },
            ],
          },
        },
      });
      createdUserIds.push(dualFinUser.id);
      const dualViewer = (await loadViewerById(dualFinUser.id, client))!;
      const dualSession = await loginAs(dualFinUser.id);

      // 1. Self-reconciliation via reconcileLinkedAdvanceInTransaction -> 403 SELF_APPROVAL_FORBIDDEN
      const advReconcile = await createTestAdvance({
        authorId: dualFinUser.id,
        issuedById: FIN_GLOBAL,
      });
      const expReconcile = await createTestExpense({
        authorId: dualFinUser.id,
        totalMinor: 50_000,
      });
      await service.linkAdvanceToExpense(dualViewer, expReconcile.id, {
        advanceId: advReconcile.id,
      });
      const expVerified = await client.expense.update({
        where: { id: expReconcile.id },
        data: { status: ExpenseStatus.VERIFIED },
      });

      await expect(
        client.$transaction((tx) =>
          service.reconcileLinkedAdvanceInTransaction(tx, {
            actor: dualViewer,
            expense: expVerified,
            settlementConfirmation: { confirmZeroDifference: true },
          })
        )
      ).rejects.toMatchObject({
        status: 403,
        code: ERROR_CODES.SELF_APPROVAL_FORBIDDEN,
      });

      // 2. Self full-return via POST /api/advances/:id/full-return -> 403 SELF_APPROVAL_FORBIDDEN
      const advFull = await createTestAdvance({
        authorId: dualFinUser.id,
        issuedById: FIN_GLOBAL,
      });
      const selfFullReturnRes = await postFullReturn(
        new Request(`http://localhost:3000/api/advances/${advFull.id}/full-return`, {
          method: 'POST',
          headers: dualSession.jsonHeaders(true),
          body: JSON.stringify({
            version: 1,
            transactionDate: '2026-12-12',
            reference: 'RET-SELF-BLOCKED',
          }),
        }),
        { params: Promise.resolve({ id: advFull.id }) }
      );
      expect(selfFullReturnRes.status).toBe(403);
      expect(await selfFullReturnRes.json()).toMatchObject({
        error: { code: ERROR_CODES.SELF_APPROVAL_FORBIDDEN },
      });

      // 3. Read-only ADMIN cannot perform full-return -> 403 FORBIDDEN
      const adminSession = await loginAs(ADMIN);
      const adminFullReturnRes = await postFullReturn(
        new Request(`http://localhost:3000/api/advances/${advFull.id}/full-return`, {
          method: 'POST',
          headers: adminSession.jsonHeaders(true),
          body: JSON.stringify({
            version: 1,
            transactionDate: '2026-12-12',
            reference: 'RET-ADMIN-BLOCKED',
          }),
        }),
        { params: Promise.resolve({ id: advFull.id }) }
      );
      expect(adminFullReturnRes.status).toBe(403);
      expect(await adminFullReturnRes.json()).toMatchObject({
        error: { code: ERROR_CODES.FORBIDDEN },
      });
    });

    it('executes Scenario 4 (POST /api/advances/:id/full-return) without fictitious Expense, blocks when linked, and invokes onFullReturnSettled hook', async () => {
      const volViewer = (await loadViewerById(VOL_CLUJ, client))!;
      const finViewer = (await loadViewerById(FIN_CLUJ, client))!;
      const finSession = await loginAs(FIN_CLUJ);

      const advance = await createTestAdvance({ requestedMinor: 50_000 });
      const expense = await createTestExpense({ totalMinor: 50_000 });

      // Link advance to expense -> full-return MUST be blocked with 409 ADVANCE_FULL_RETURN_BLOCKED_BY_LINKED_EXPENSE
      await service.linkAdvanceToExpense(volViewer, expense.id, { advanceId: advance.id });
      const blockedRes = await postFullReturn(
        new Request(`http://localhost:3000/api/advances/${advance.id}/full-return`, {
          method: 'POST',
          headers: finSession.jsonHeaders(true),
          body: JSON.stringify({
            version: 1,
            amountMinor: 50_000,
            transactionDate: '2026-12-12',
            reference: 'RET-BLOCKED-LINKED',
          }),
        }),
        { params: Promise.resolve({ id: advance.id }) }
      );
      expect(blockedRes.status).toBe(409);
      expect(await blockedRes.json()).toMatchObject({
        error: { code: P2_ERROR_CODES.ADVANCE_FULL_RETURN_BLOCKED_BY_LINKED_EXPENSE },
      });

      // Unlink logically -> now Scenario 4 is allowed
      await service.unlinkAdvanceFromExpense(volViewer, expense.id);

      // Mismatched amountMinor -> 409 ADVANCE_ISSUED_AMOUNT_MISMATCH
      const mismatchRes = await postFullReturn(
        new Request(`http://localhost:3000/api/advances/${advance.id}/full-return`, {
          method: 'POST',
          headers: finSession.jsonHeaders(true),
          body: JSON.stringify({
            version: 1,
            amountMinor: 49_999,
            transactionDate: '2026-12-12',
            reference: 'RET-MISMATCH',
          }),
        }),
        { params: Promise.resolve({ id: advance.id }) }
      );
      expect(mismatchRes.status).toBe(409);
      expect(await mismatchRes.json()).toMatchObject({
        error: { code: P2_ERROR_CODES.ADVANCE_ISSUED_AMOUNT_MISMATCH },
      });

      const expenseCountBefore = await client.expense.count();

      // Execute Scenario 4 with onFullReturnSettled hook verification
      const hookCalls: FullReturnSettledHookContext[] = [];
      const hookedService = new AdvanceSettlementService({
        db: client,
        onFullReturnSettled: async (ctx) => {
          hookCalls.push(ctx);
        },
      });

      const result = await hookedService.recordFullReturnWithoutExpense(finViewer, advance.id, {
        version: 1,
        amountMinor: 50_000,
        transactionDate: '2026-12-12',
        reference: 'RET-FULL-500',
        note: 'Eveniment anulat complet',
      });

      expect(result.advance.status).toBe(AdvanceStatus.SETTLED);
      expect(result.advance.version).toBe(2);
      expect(result.settlement).toMatchObject({
        mode: AdvanceSettlementMode.FULL_RETURN_WITHOUT_EXPENSE,
        expenseId: null,
        expenseVersion: null,
        issuedMinor: 50_000,
        justifiedMinor: 0,
        dueToVolunteerMinor: 0,
        dueToOrganizationMinor: 50_000,
        scenario: 'FULL_RETURN_WITHOUT_EXPENSE',
        reconciliationReference: 'RET-FULL-500',
        reconciliationNote: 'Eveniment anulat complet',
      });
      expect(result.settlement.returnRecordedAt).not.toBeNull();
      expect(result.settlement.settledAt).not.toBeNull();
      expect(result.movement).toMatchObject({
        movementType: FinancialMovementType.ADVANCE_FULL_RETURN,
        expenseId: null,
        amountMinor: 50_000,
        reference: 'RET-FULL-500',
      });

      // ZERO fictitious Expense rows created!
      const expenseCountAfter = await client.expense.count();
      expect(expenseCountAfter).toBe(expenseCountBefore);

      // Hook fired atomically with exact context
      expect(hookCalls).toHaveLength(1);
      expect(hookCalls[0]).toMatchObject({
        advanceId: advance.id,
        advanceVersion: 2,
        issuedMinor: 50_000,
        settlementId: result.settlement.id,
        movementId: result.movement.id,
      });

      // Replaying full-return on already SETTLED advance -> 409 ADVANCE_ALREADY_SETTLED
      const replayRes = await postFullReturn(
        new Request(`http://localhost:3000/api/advances/${advance.id}/full-return`, {
          method: 'POST',
          headers: finSession.jsonHeaders(true),
          body: JSON.stringify({
            version: 2,
            transactionDate: '2026-12-12',
            reference: 'RET-REPLAY',
          }),
        }),
        { params: Promise.resolve({ id: advance.id }) }
      );
      expect(replayRes.status).toBe(409);
      expect(await replayRes.json()).toMatchObject({
        error: { code: P2_ERROR_CODES.ADVANCE_ALREADY_SETTLED },
      });

      // Atomic AuditLog recorded
      const fullReturnAudits = await client.auditLog.findMany({
        where: {
          entity: 'Advance',
          entityId: advance.id,
          action: 'advance.full_return_settled',
        },
      });
      expect(fullReturnAudits).toHaveLength(1);
    });

    it('serializes concurrent two-expenses-claiming-one-advance race (1 wins, 1 gets 409 ADVANCE_ALREADY_LINKED)', async () => {
      const volViewer = (await loadViewerById(VOL_CLUJ, client))!;
      const advance = await createTestAdvance({ requestedMinor: 50_000 });
      const expenseA = await createTestExpense({ totalMinor: 50_000 });
      const expenseB = await createTestExpense({ totalMinor: 50_000 });

      const outcomes = await Promise.allSettled([
        service.linkAdvanceToExpense(volViewer, expenseA.id, { advanceId: advance.id }),
        service.linkAdvanceToExpense(volViewer, expenseB.id, { advanceId: advance.id }),
      ]);

      const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
      const rejected = outcomes.filter((o): o is PromiseRejectedResult => o.status === 'rejected');

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0]!.reason).toBeInstanceOf(AppError);
      expect(rejected[0]!.reason).toMatchObject({
        status: 409,
        code: ERROR_CODES.ADVANCE_ALREADY_LINKED,
      });

      const activeLinks = await client.advanceSettlement.findMany({
        where: { advanceId: advance.id, unlinkedAt: null },
      });
      expect(activeLinks).toHaveLength(1);
    });

    it('serializes concurrent full-return + linkAdvanceToExpense race (strictly 1 wins, loser gets 409, DB stays consistent)', async () => {
      const volViewer = (await loadViewerById(VOL_CLUJ, client))!;
      const finViewer = (await loadViewerById(FIN_CLUJ, client))!;
      const advance = await createTestAdvance({ requestedMinor: 50_000 });
      const expense = await createTestExpense({ totalMinor: 50_000 });

      const [linkOutcome, fullReturnOutcome] = await Promise.allSettled([
        service.linkAdvanceToExpense(volViewer, expense.id, { advanceId: advance.id }),
        service.recordFullReturnWithoutExpense(finViewer, advance.id, {
          version: 1,
          transactionDate: '2026-12-12',
          reference: 'RET-RACE-001',
        }),
      ]);

      const outcomes = [linkOutcome, fullReturnOutcome];
      const fulfilledCount = outcomes.filter((o) => o.status === 'fulfilled').length;
      const rejected = outcomes.filter((o): o is PromiseRejectedResult => o.status === 'rejected');

      expect(fulfilledCount).toBe(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0]!.reason).toBeInstanceOf(AppError);
      expect((rejected[0]!.reason as AppError).status).toBe(409);

      const persistedAdvance = await client.advance.findUniqueOrThrow({
        where: { id: advance.id },
      });
      const activeSettlements = await client.advanceSettlement.findMany({
        where: { advanceId: advance.id, unlinkedAt: null },
      });
      const movements = await client.financialMovement.findMany({
        where: { advanceId: advance.id },
      });

      expect(activeSettlements).toHaveLength(1);
      if (fullReturnOutcome.status === 'fulfilled') {
        expect((linkOutcome as PromiseRejectedResult).reason).toMatchObject({
          status: 409,
          code: P2_ERROR_CODES.ADVANCE_ALREADY_SETTLED,
        });
        expect(persistedAdvance.status).toBe(AdvanceStatus.SETTLED);
        expect(activeSettlements[0]!.mode).toBe(AdvanceSettlementMode.FULL_RETURN_WITHOUT_EXPENSE);
        expect(movements).toHaveLength(1);
      } else {
        expect((fullReturnOutcome as PromiseRejectedResult).reason).toMatchObject({
          status: 409,
          code: P2_ERROR_CODES.ADVANCE_FULL_RETURN_BLOCKED_BY_LINKED_EXPENSE,
        });
        expect(persistedAdvance.status).toBe(AdvanceStatus.ISSUED);
        expect(activeSettlements[0]!.mode).toBe(AdvanceSettlementMode.EXPENSE_RECONCILIATION);
        expect(activeSettlements[0]!.expenseId).toBe(expense.id);
        expect(movements).toHaveLength(0);
      }
    });

    it('rolls back reconcileLinkedAdvanceInTransaction and recordFullReturnWithoutExpense completely when AuditLog fails (E14)', async () => {
      const volViewer = (await loadViewerById(VOL_CLUJ, client))!;
      const finViewer = (await loadViewerById(FIN_CLUJ, client))!;

      const failingAudit: AuditService = {
        async log() {
          throw new Error('INJECTED_AUDIT_FAILURE');
        },
      };
      const faultyService = new AdvanceSettlementService({
        db: client,
        audit: failingAudit,
      });

      // 1. Fault-injected rollback on reconcileLinkedAdvanceInTransaction (Scenario 1)
      const adv1 = await createTestAdvance({ requestedMinor: 50_000 });
      const exp1 = await createTestExpense({ totalMinor: 65_000 });
      await service.linkAdvanceToExpense(volViewer, exp1.id, { advanceId: adv1.id });
      const exp1Verified = await client.expense.update({
        where: { id: exp1.id },
        data: { status: ExpenseStatus.VERIFIED },
      });

      await expect(
        client.$transaction((tx) =>
          faultyService.reconcileLinkedAdvanceInTransaction(tx, {
            actor: finViewer,
            expense: exp1Verified,
            settlementConfirmation: {
              transactionDate: '2026-12-12',
              reference: 'OP-ROLLBACK-S1',
            },
          })
        )
      ).rejects.toThrow('INJECTED_AUDIT_FAILURE');

      const adv1After = await client.advance.findUniqueOrThrow({ where: { id: adv1.id } });
      const settlement1After = await client.advanceSettlement.findFirstOrThrow({
        where: { advanceId: adv1.id, unlinkedAt: null },
      });
      const movements1After = await client.financialMovement.count({
        where: { advanceId: adv1.id },
      });
      expect(adv1After.status).toBe(AdvanceStatus.ISSUED);
      expect(adv1After.version).toBe(1);
      expect(adv1After.settledAt).toBeNull();
      expect(settlement1After.settledAt).toBeNull();
      expect(settlement1After.dueToVolunteerMinor).toBeNull();
      expect(movements1After).toBe(0);

      // 2. Fault-injected rollback on recordFullReturnWithoutExpense (Scenario 4)
      const adv4 = await createTestAdvance({ requestedMinor: 50_000 });

      await expect(
        faultyService.recordFullReturnWithoutExpense(finViewer, adv4.id, {
          version: 1,
          transactionDate: '2026-12-12',
          reference: 'RET-ROLLBACK-S4',
        })
      ).rejects.toThrow('INJECTED_AUDIT_FAILURE');

      const adv4After = await client.advance.findUniqueOrThrow({ where: { id: adv4.id } });
      const settlements4After = await client.advanceSettlement.count({
        where: { advanceId: adv4.id },
      });
      const movements4After = await client.financialMovement.count({
        where: { advanceId: adv4.id },
      });
      expect(adv4After.status).toBe(AdvanceStatus.ISSUED);
      expect(adv4After.version).toBe(1);
      expect(adv4After.settledAt).toBeNull();
      expect(settlements4After).toBe(0);
      expect(movements4After).toBe(0);
    });

    it('supports runtime setOnFullReturnSettled hook registration and enforces ProjectBudget -> Advance lock order on budget-bound full returns', async () => {
      const finViewer = (await loadViewerById(FIN_CLUJ, client))!;
      const projectCode = `${RUN_PREFIX}-PROJ`.toUpperCase().replace(/[^A-Z0-9_-]/g, '_');
      const project = await client.project.create({
        data: {
          id: nextId('project'),
          code: projectCode,
          name: 'Proiect lock order P2-06',
        },
      });
      const budget = await client.projectBudget.create({
        data: {
          id: nextId('budget'),
          projectId: project.id,
          branch: Branch.CLUJ_NAPOCA,
          periodStart: day('2026-01-01'),
          periodEnd: day('2026-12-31'),
          limitMinor: 100_000,
          createdById: FIN_CLUJ,
        },
      });
      const advance = await createTestAdvance({
        project: project.code,
        branch: Branch.CLUJ_NAPOCA,
        requestedMinor: 50_000,
        budgetId: budget.id,
      });

      const runtimeService = new AdvanceSettlementService({ db: client });
      const hookContexts: FullReturnSettledHookContext[] = [];
      runtimeService.setOnFullReturnSettled(async (ctx) => {
        hookContexts.push(ctx);
      });

      // Hold a PostgreSQL FOR UPDATE lock on ProjectBudget to verify full-return blocks on ProjectBudget BEFORE settling
      let releaseBudgetLock!: () => void;
      const waitForBudgetLockRelease = new Promise<void>((resolve) => {
        releaseBudgetLock = resolve;
      });
      let notifyBudgetLockAcquired!: () => void;
      const budgetLockAcquired = new Promise<void>((resolve) => {
        notifyBudgetLockAcquired = resolve;
      });
      const budgetLockTxPromise = client.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT "id" FROM "ProjectBudget" WHERE "id" = ${budget.id} FOR UPDATE
        `;
        notifyBudgetLockAcquired();
        await waitForBudgetLockRelease;
      });

      await budgetLockAcquired;

      let fullReturnSettled = false;
      const fullReturnPromise = runtimeService
        .recordFullReturnWithoutExpense(finViewer, advance.id, {
          version: 1,
          amountMinor: 50_000,
          transactionDate: '2026-12-12',
          reference: 'RET-BUDGET-LOCK-01',
        })
        .then((res) => {
          fullReturnSettled = true;
          return res;
        });

      // Give PostgreSQL time to reach the ProjectBudget FOR UPDATE lock wait
      await new Promise((r) => setTimeout(r, 150));
      expect(fullReturnSettled).toBe(false);

      // Release ProjectBudget lock -> full-return completes cleanly with zero deadlock and fires runtime hook
      releaseBudgetLock();
      const [, result] = await Promise.all([budgetLockTxPromise, fullReturnPromise]);

      expect(result.advance.status).toBe(AdvanceStatus.SETTLED);
      expect(result.advance.budgetId).toBe(budget.id);
      expect(hookContexts).toHaveLength(1);
      expect(hookContexts[0]).toMatchObject({
        advanceId: advance.id,
        budgetId: budget.id,
        issuedMinor: 50_000,
        settlementId: result.settlement.id,
        movementId: result.movement.id,
      });

      // Clearing runtime hook via setOnFullReturnSettled(undefined) prevents invocation on subsequent full-return
      runtimeService.setOnFullReturnSettled(undefined);
      const secondAdvance = await createTestAdvance({
        project: project.code,
        branch: Branch.CLUJ_NAPOCA,
        requestedMinor: 25_000,
        budgetId: budget.id,
      });
      const secondResult = await runtimeService.recordFullReturnWithoutExpense(
        finViewer,
        secondAdvance.id,
        {
          version: 1,
          transactionDate: '2026-12-12',
          reference: 'RET-BUDGET-LOCK-02',
        }
      );
      expect(secondResult.advance.status).toBe(AdvanceStatus.SETTLED);
      expect(hookContexts).toHaveLength(1);
    });
  }
);
