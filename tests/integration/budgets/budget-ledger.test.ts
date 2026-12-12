import { randomUUID } from 'node:crypto';
import {
  AdvanceStatus,
  Branch,
  BudgetEntryKind,
  BudgetEntrySourceType,
  ExpenseStatus,
  PrismaClient,
} from '@prisma/client';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { GET as getBudgetEntries } from '@/app/api/budgets/[id]/entries/route';
import { GET as getBudgetImpact } from '@/app/api/budgets/impact/route';
import { auditService } from '@/modules/audit/audit.service';
import {
  buildExpenseReserveIdempotencyKey,
  finalizeExpenseSpend,
  findActiveBudgetForDate,
  fullReturnAdvanceBudget,
  getBudgetBalanceInTx,
  issueAdvanceBudget,
  postBudgetEntryIdempotent,
  releaseAdvanceReservation,
  releaseExpenseReservation,
  reserveAdvanceBudget,
  reserveExpenseBudget,
} from '@/modules/budgets/budget-ledger.service';
import { acquireCanonicalP2Locks } from '@/modules/budgets/budget-locks';
import { ERROR_CODES } from '@/shared/contracts/errors';
import { SEED_IDS, runSeed } from '../../../prisma/seed';
import { loginAs } from '../expenses/helpers';

const describePg = process.env.DATABASE_URL?.trim() ? describe : describe.skip;

const runSuffix = randomUUID().slice(0, 8);
const run = `p204-${runSuffix}`;
const projectPrefix = `P204_${runSuffix.toUpperCase()}`;

const AUTHOR = SEED_IDS.users.voluntarCluj;
const COORD_CLUJ = SEED_IDS.users.coordinatorCluj;
const COORD_BUCURESTI = SEED_IDS.users.coordinatorBucuresti;
const FIN_GLOBAL = SEED_IDS.users.financiarGlobal;
const ADMIN = SEED_IDS.users.admin;

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

describePg('P2-04 Budget Ledger, Balance Engine & Overspend Impact (real PostgreSQL, #96)', () => {
  const client = new PrismaClient();
  const originalFlag = process.env.PROJECT_BUDGETS_ENABLED;
  const createdAuditEntityIds: string[] = [];
  let seq = 0;

  const nextId = (kind: string) => `${run}-${kind}-${++seq}`;
  const nextProjectCode = () => `${projectPrefix}_${++seq}`;

  const createProject = () => {
    const id = nextId('proj');
    const code = nextProjectCode();
    return client.project.create({
      data: { id, code, name: `Proiect Test ${code}` },
    });
  };

  const createBudget = (
    projectId: string,
    opts: {
      branch?: Branch;
      periodStart?: string;
      periodEnd?: string;
      limitMinor?: number;
    } = {}
  ) =>
    client.projectBudget.create({
      data: {
        id: nextId('bud'),
        projectId,
        branch: opts.branch ?? Branch.CLUJ_NAPOCA,
        periodStart: day(opts.periodStart ?? '2026-01-01'),
        periodEnd: day(opts.periodEnd ?? '2026-12-31'),
        limitMinor: opts.limitMinor ?? 100_000,
        createdById: FIN_GLOBAL,
      },
    });

  const createExpense = (opts: {
    project: string;
    branch?: Branch;
    totalMinor?: number;
    status?: ExpenseStatus;
    budgetId?: string | null;
  }) =>
    client.expense.create({
      data: {
        id: nextId('exp'),
        authorId: AUTHOR,
        project: opts.project,
        branch: opts.branch ?? Branch.CLUJ_NAPOCA,
        totalMinor: opts.totalMinor ?? 25_000,
        status: opts.status ?? ExpenseStatus.APPROVED,
        budgetId: opts.budgetId ?? null,
      },
    });

  const createAdvance = (opts: {
    project: string;
    branch?: Branch;
    requestedMinor: number;
    status?: AdvanceStatus;
    issued?: boolean;
    budgetId?: string | null;
  }) => {
    const isIssued = opts.issued ?? opts.status === AdvanceStatus.ISSUED;
    return client.advance.create({
      data: {
        id: nextId('adv'),
        authorId: AUTHOR,
        project: opts.project,
        branch: opts.branch ?? Branch.CLUJ_NAPOCA,
        requestedMinor: opts.requestedMinor,
        budgetId: opts.budgetId ?? null,
        purpose: 'Avans test P2-04',
        status: opts.status ?? (isIssued ? AdvanceStatus.ISSUED : AdvanceStatus.APPROVED),
        ...(isIssued
          ? {
              issuedMinor: opts.requestedMinor,
              issuedAt: new Date(),
              issuedTransactionDate: day('2026-06-01'),
              issuedReference: 'OP-ADV-P204',
              issuedById: FIN_GLOBAL,
              approvedById: COORD_CLUJ,
              settlementDueDate: day('2026-07-01'),
            }
          : { approvedById: COORD_CLUJ }),
      },
    });
  };

  beforeAll(async () => {
    await runSeed(client);
  });

  afterEach(() => {
    if (originalFlag === undefined) {
      delete process.env.PROJECT_BUDGETS_ENABLED;
    } else {
      process.env.PROJECT_BUDGETS_ENABLED = originalFlag;
    }
  });

  afterAll(async () => {
    const mine = { startsWith: run };
    if (createdAuditEntityIds.length > 0) {
      await client.auditLog.deleteMany({
        where: { entityId: { in: createdAuditEntityIds } },
      });
    }
    await client.budgetEntry.deleteMany({ where: { budgetId: mine } });
    await client.advanceSettlement.deleteMany({ where: { advanceId: mine } });
    await client.advance.deleteMany({ where: { id: mine } });
    await client.expense.deleteMany({ where: { id: mine } });
    await client.projectBudget.deleteMany({ where: { id: mine } });
    await client.project.deleteMany({ where: { id: mine } });
    await client.$disconnect();
  });

  it('serializes concurrent ledger updates under ProjectBudget FOR UPDATE without lost updates or deadlocks', async () => {
    const project = await createProject();
    const budget = await createBudget(project.id, { limitMinor: 100_000 });

    const deltas = [15_000, 20_000, 25_000, 30_000, 12_500, 7_500];
    const results = await Promise.all(
      deltas.map((delta, idx) =>
        client.$transaction(async (tx) => {
          const locks = await acquireCanonicalP2Locks(tx, {
            projectIdOrCode: project.code,
            budgetId: budget.id,
          });
          expect(locks.projectId).toBe(project.id);
          expect(locks.budgetId).toBe(budget.id);

          return postBudgetEntryIdempotent(tx, {
            budgetId: budget.id,
            sourceType: BudgetEntrySourceType.EXPENSE,
            sourceId: nextId(`conc-exp-${idx}`),
            sourceVersion: 1,
            kind: BudgetEntryKind.RESERVE,
            reservedDeltaMinor: delta,
            idempotencyKey: `${run}:conc:${idx}`,
            actorId: COORD_CLUJ,
          });
        })
      )
    );

    expect(results.every((r) => r.created)).toBe(true);

    // Total reserved = 110_000 on 100_000 limit => honest availableMinor = -10_000 (never clamped)
    const finalBalance = await getBudgetBalanceInTx(client, budget.id);
    expect(finalBalance.limitMinor).toBe(100_000);
    expect(finalBalance.reservedMinor).toBe(110_000);
    expect(finalBalance.spentMinor).toBe(0);
    expect(finalBalance.advanceMinor).toBe(0);
    expect(finalBalance.availableMinor).toBe(-10_000);
    expect(finalBalance.healthStatus).toBe('EXCEEDED');
    expect(finalBalance.crossedThresholds).toEqual([80, 90, 100]);
  });

  it('guarantees duplicate idempotencyKey retry safety sequentially and concurrently', async () => {
    const project = await createProject();
    const budget = await createBudget(project.id, { limitMinor: 50_000 });
    const expense = await createExpense({ project: project.code, totalMinor: 20_000 });
    const sharedKey = buildExpenseReserveIdempotencyKey(expense.id, 1);

    // Concurrent replay of identical idempotencyKey
    const concurrent = await Promise.all(
      [0, 1, 2, 3].map(() =>
        client.$transaction((tx) =>
          postBudgetEntryIdempotent(tx, {
            budgetId: budget.id,
            sourceType: BudgetEntrySourceType.EXPENSE,
            sourceId: expense.id,
            sourceVersion: 1,
            kind: BudgetEntryKind.RESERVE,
            reservedDeltaMinor: 20_000,
            idempotencyKey: sharedKey,
            actorId: COORD_CLUJ,
          })
        )
      )
    );

    const createdCount = concurrent.filter((r) => r.created).length;
    expect(createdCount).toBe(1);
    expect(new Set(concurrent.map((r) => r.entry.id)).size).toBe(1);

    // Sequential retry also returns created=false and never double-counts
    const replay = await client.$transaction((tx) =>
      postBudgetEntryIdempotent(tx, {
        budgetId: budget.id,
        sourceType: BudgetEntrySourceType.EXPENSE,
        sourceId: expense.id,
        sourceVersion: 1,
        kind: BudgetEntryKind.RESERVE,
        reservedDeltaMinor: 20_000,
        idempotencyKey: sharedKey,
        actorId: COORD_CLUJ,
      })
    );
    expect(replay.created).toBe(false);
    expect(replay.balance.reservedMinor).toBe(20_000);
    expect(replay.balance.availableMinor).toBe(30_000);

    const countInDb = await client.budgetEntry.count({ where: { budgetId: budget.id } });
    expect(countInDb).toBe(1);
  });

  it('executes canonical ADR-0005 combined Advance + Linked Expense lifecycle and Scenario 4 full return', async () => {
    const project = await createProject();
    // Canonical proof: B = 1,000 RON (100_000), Advance = 300 RON (30_000), Expense = 450 RON (45_000)
    const budget = await createBudget(project.id, { limitMinor: 100_000 });
    const advance = await createAdvance({
      project: project.code,
      requestedMinor: 30_000,
      status: AdvanceStatus.APPROVED,
      issued: false,
    });

    // 1. Advance APPROVED -> R = 30_000, binds Advance.budgetId
    const advReserve = await client.$transaction((tx) =>
      reserveAdvanceBudget(tx, {
        advanceId: advance.id,
        advanceVersion: 2,
        projectCode: project.code,
        branch: Branch.CLUJ_NAPOCA,
        requestedMinor: 30_000,
        referenceDateIso: '2026-06-01',
        actorId: COORD_CLUJ,
      })
    );
    expect(advReserve.status).toBe('CONFIGURED');
    expect(advReserve.budgetId).toBe(budget.id);
    expect(advReserve.balance?.reservedMinor).toBe(30_000);
    expect(advReserve.balance?.availableMinor).toBe(70_000);

    // 2. Advance ISSUED -> R = 0, A = 30_000, available = 70_000
    await client.advance.update({
      where: { id: advance.id },
      data: {
        status: AdvanceStatus.ISSUED,
        issuedMinor: 30_000,
        issuedAt: new Date(),
        issuedTransactionDate: day('2026-06-02'),
        issuedReference: 'OP-CANONICAL-001',
        issuedById: FIN_GLOBAL,
        settlementDueDate: day('2026-07-02'),
      },
    });
    const advIssue = await client.$transaction((tx) =>
      issueAdvanceBudget(tx, {
        advanceId: advance.id,
        advanceVersion: 3,
        issuedMinor: 30_000,
        actorId: FIN_GLOBAL,
      })
    );
    expect(advIssue.created).toBe(true);
    expect(advIssue.balance).toMatchObject({
      reservedMinor: 0,
      spentMinor: 0,
      advanceMinor: 30_000,
      availableMinor: 70_000,
    });

    // 3. Linked Expense APPROVED (E = 45_000, A = 30_000) -> net R = +15_000, A = 30_000, avail = 55_000
    const linkedExpense = await createExpense({ project: project.code, totalMinor: 45_000 });
    const expReserve = await client.$transaction((tx) =>
      reserveExpenseBudget(tx, {
        expenseId: linkedExpense.id,
        expenseContentVersion: 1,
        projectCode: project.code,
        branch: Branch.CLUJ_NAPOCA,
        expenseTotalMinor: 45_000,
        referenceDateIso: '2026-06-15',
        actorId: COORD_CLUJ,
        linkedAdvanceId: advance.id,
        linkedAdvanceBudgetId: budget.id,
        linkedAdvanceIssuedMinor: 30_000,
      })
    );
    expect(expReserve.reservedDeltaMinor).toBe(15_000);
    expect(expReserve.balance).toMatchObject({
      reservedMinor: 15_000,
      spentMinor: 0,
      advanceMinor: 30_000,
      availableMinor: 55_000,
    });

    // 4. Final Settlement (Expense -> PAID) -> R = 0, A = 0, S = 45_000, avail = 55_000
    const settled = await client.$transaction((tx) =>
      finalizeExpenseSpend(tx, {
        expenseId: linkedExpense.id,
        expenseContentVersion: 1,
        expenseTotalMinor: 45_000,
        actorId: FIN_GLOBAL,
        linkedAdvance: {
          advanceId: advance.id,
          settlementId: nextId('settle'),
          issuedMinor: 30_000,
          budgetId: budget.id,
        },
      })
    );
    expect(settled.created).toBe(true);
    expect(settled.balance).toMatchObject({
      reservedMinor: 0,
      spentMinor: 45_000,
      advanceMinor: 0,
      availableMinor: 55_000,
    });

    // 5. Scenario 4 Full Return on a second advance: A goes +20_000 then -20_000; R & S unchanged
    const cancelledAdv = await createAdvance({
      project: project.code,
      requestedMinor: 20_000,
      status: AdvanceStatus.APPROVED,
      issued: false,
    });
    await client.$transaction(async (tx) => {
      await reserveAdvanceBudget(tx, {
        advanceId: cancelledAdv.id,
        advanceVersion: 2,
        projectCode: project.code,
        branch: Branch.CLUJ_NAPOCA,
        requestedMinor: 20_000,
        referenceDateIso: '2026-06-20',
        actorId: COORD_CLUJ,
      });
      await issueAdvanceBudget(tx, {
        advanceId: cancelledAdv.id,
        advanceVersion: 3,
        issuedMinor: 20_000,
        actorId: FIN_GLOBAL,
      });
    });

    const fullRet = await client.$transaction((tx) =>
      fullReturnAdvanceBudget(tx, {
        advanceId: cancelledAdv.id,
        advanceVersion: 4,
        issuedMinor: 20_000,
        actorId: FIN_GLOBAL,
        settlementId: nextId('fullret'),
      })
    );
    expect(fullRet.created).toBe(true);
    expect(fullRet.returnedMinor).toBe(20_000);
    expect(fullRet.balance).toMatchObject({
      reservedMinor: 0,
      spentMinor: 45_000,
      advanceMinor: 0,
      availableMinor: 55_000,
    });

    // 6. Advance rejected before issuance releases R cleanly
    const rejectedAdv = await createAdvance({
      project: project.code,
      requestedMinor: 10_000,
      status: AdvanceStatus.APPROVED,
      issued: false,
    });
    await client.$transaction((tx) =>
      reserveAdvanceBudget(tx, {
        advanceId: rejectedAdv.id,
        advanceVersion: 2,
        projectCode: project.code,
        branch: Branch.CLUJ_NAPOCA,
        requestedMinor: 10_000,
        referenceDateIso: '2026-06-21',
        actorId: COORD_CLUJ,
      })
    );
    const releasedAdv = await client.$transaction((tx) =>
      releaseAdvanceReservation(tx, {
        advanceId: rejectedAdv.id,
        advanceVersion: 3,
        actorId: FIN_GLOBAL,
      })
    );
    expect(releasedAdv.releasedMinor).toBe(10_000);
    expect(releasedAdv.balance?.reservedMinor).toBe(0);
    expect(releasedAdv.balance?.availableMinor).toBe(55_000);
  });

  it('keeps bound Expense.budgetId immutable after periodEnd expires (never migrates to newer period)', async () => {
    const project = await createProject();
    const period2025 = await createBudget(project.id, {
      periodStart: '2025-01-01',
      periodEnd: '2025-12-31',
      limitMinor: 80_000,
    });
    const period2026 = await createBudget(project.id, {
      periodStart: '2026-01-01',
      periodEnd: '2026-12-31',
      limitMinor: 120_000,
    });

    // Period lookup respects inclusive endpoints
    const lookupEnd2025 = await findActiveBudgetForDate(
      client,
      project.code,
      Branch.CLUJ_NAPOCA,
      '2025-12-31'
    );
    expect(lookupEnd2025?.id).toBe(period2025.id);
    const lookupStart2026 = await findActiveBudgetForDate(
      client,
      project.code,
      Branch.CLUJ_NAPOCA,
      '2026-01-01'
    );
    expect(lookupStart2026?.id).toBe(period2026.id);
    const lookupUnconfigured = await findActiveBudgetForDate(
      client,
      project.code,
      Branch.CLUJ_NAPOCA,
      '2024-12-31'
    );
    expect(lookupUnconfigured).toBeNull();

    // Expense approved in 2025 binds immutably to period2025
    const expense = await createExpense({ project: project.code, totalMinor: 25_000 });
    const res1 = await client.$transaction((tx) =>
      reserveExpenseBudget(tx, {
        expenseId: expense.id,
        expenseContentVersion: 1,
        projectCode: project.code,
        branch: Branch.CLUJ_NAPOCA,
        expenseTotalMinor: 25_000,
        referenceDateIso: '2025-12-20',
        actorId: COORD_CLUJ,
      })
    );
    expect(res1.budgetId).toBe(period2025.id);

    // Rejected in 2026 (after 2025 periodEnd expired) -> releases from period2025, NEVER period2026
    const rel1 = await client.$transaction((tx) =>
      releaseExpenseReservation(tx, {
        expenseId: expense.id,
        expenseContentVersion: 1,
        actorId: FIN_GLOBAL,
      })
    );
    expect(rel1.budgetId).toBe(period2025.id);
    expect(rel1.releasedMinor).toBe(25_000);
    expect(rel1.balance?.reservedMinor).toBe(0);

    // Resubmitted & re-approved in 2026 (v2) -> STILL bound to immutable period2025
    const res2 = await client.$transaction((tx) =>
      reserveExpenseBudget(tx, {
        expenseId: expense.id,
        expenseContentVersion: 2,
        projectCode: project.code,
        branch: Branch.CLUJ_NAPOCA,
        expenseTotalMinor: 30_000,
        referenceDateIso: '2026-02-15',
        actorId: COORD_CLUJ,
      })
    );
    expect(res2.budgetId).toBe(period2025.id);
    expect(res2.balance?.reservedMinor).toBe(30_000);

    // Paid in 2026 -> finalizes S=+30_000 on period2025; period2026 remains completely untouched
    const paid = await client.$transaction((tx) =>
      finalizeExpenseSpend(tx, {
        expenseId: expense.id,
        expenseContentVersion: 2,
        expenseTotalMinor: 30_000,
        actorId: FIN_GLOBAL,
      })
    );
    expect(paid.budgetId).toBe(period2025.id);
    expect(paid.balance).toMatchObject({
      reservedMinor: 0,
      spentMinor: 30_000,
      availableMinor: 50_000,
    });

    const period2026Balance = await getBudgetBalanceInTx(client, period2026.id);
    expect(period2026Balance).toMatchObject({
      reservedMinor: 0,
      spentMinor: 0,
      advanceMinor: 0,
      availableMinor: 120_000,
    });
  });

  it('rolls back BudgetEntry and Expense.budgetId binding atomically when AuditLog fails (E14)', async () => {
    const project = await createProject();
    const budget = await createBudget(project.id, { limitMinor: 50_000 });
    const expense = await createExpense({ project: project.code, totalMinor: 12_000 });
    createdAuditEntityIds.push(expense.id);

    await expect(
      client.$transaction(async (tx) => {
        const res = await reserveExpenseBudget(tx, {
          expenseId: expense.id,
          expenseContentVersion: 1,
          projectCode: project.code,
          branch: Branch.CLUJ_NAPOCA,
          expenseTotalMinor: 12_000,
          referenceDateIso: '2026-06-15',
          actorId: COORD_CLUJ,
        });
        expect(res.created).toBe(true);

        // Trigger E06/E14 fail-closed AuditLog failure inside the exact same transaction
        await auditService.log(tx, {
          actorId: COORD_CLUJ,
          action: 'budget.expense_reserved',
          entity: 'Expense',
          entityId: expense.id,
          details: { note: 'Leaked RO49TEST0000000000001234' },
        });
      })
    ).rejects.toThrow('AUDIT_DETAILS_SENSITIVE');

    const persistedEntries = await client.budgetEntry.count({ where: { budgetId: budget.id } });
    expect(persistedEntries).toBe(0);

    const persistedExpense = await client.expense.findUniqueOrThrow({ where: { id: expense.id } });
    expect(persistedExpense.budgetId).toBeNull();

    const persistedAudits = await client.auditLog.count({ where: { entityId: expense.id } });
    expect(persistedAudits).toBe(0);
  });

  it('enforces feature flags, RBAC, no-store headers, pagination, and impact semantics on HTTP routes', async () => {
    const project = await createProject();
    const budget = await createBudget(project.id, {
      branch: Branch.CLUJ_NAPOCA,
      periodStart: '2026-01-01',
      periodEnd: '2026-12-31',
      limitMinor: 100_000,
    });

    // Populate 3 ledger entries & an ISSUED advance (30_000) bound to this budget
    const adv = await createAdvance({
      project: project.code,
      branch: Branch.CLUJ_NAPOCA,
      requestedMinor: 30_000,
      status: AdvanceStatus.ISSUED,
      issued: true,
      budgetId: budget.id,
    });
    await client.$transaction(async (tx) => {
      await postBudgetEntryIdempotent(tx, {
        budgetId: budget.id,
        sourceType: BudgetEntrySourceType.ADVANCE,
        sourceId: adv.id,
        sourceVersion: 2,
        kind: BudgetEntryKind.RESERVE,
        reservedDeltaMinor: 30_000,
        idempotencyKey: `${run}:http:1`,
        actorId: COORD_CLUJ,
      });
      await postBudgetEntryIdempotent(tx, {
        budgetId: budget.id,
        sourceType: BudgetEntrySourceType.ADVANCE,
        sourceId: adv.id,
        sourceVersion: 3,
        kind: BudgetEntryKind.ADVANCE_ISSUE,
        reservedDeltaMinor: -30_000,
        advanceDeltaMinor: 30_000,
        idempotencyKey: `${run}:http:2`,
        actorId: FIN_GLOBAL,
      });
      await postBudgetEntryIdempotent(tx, {
        budgetId: budget.id,
        sourceType: BudgetEntrySourceType.EXPENSE,
        sourceId: nextId('hist-exp'),
        sourceVersion: 1,
        kind: BudgetEntryKind.SPEND,
        spentDeltaMinor: 55_000,
        idempotencyKey: `${run}:http:3`,
        actorId: FIN_GLOBAL,
      });
    });

    const volAuth = await loginAs(AUTHOR);
    const coordClujAuth = await loginAs(COORD_CLUJ);
    const coordBucAuth = await loginAs(COORD_BUCURESTI);
    const adminAuth = await loginAs(ADMIN);

    // 1. Unauthenticated -> 401
    const unauthEntries = await getBudgetEntries(
      new Request(`http://localhost:3000/api/budgets/${budget.id}/entries`),
      { params: Promise.resolve({ id: budget.id }) }
    );
    expect(unauthEntries.status).toBe(401);

    // 2. Feature flag OFF -> 403 FEATURE_DISABLED
    process.env.PROJECT_BUDGETS_ENABLED = 'false';
    const disabledEntries = await getBudgetEntries(
      new Request(`http://localhost:3000/api/budgets/${budget.id}/entries`, {
        headers: { cookie: coordClujAuth.cookie },
      }),
      { params: Promise.resolve({ id: budget.id }) }
    );
    expect(disabledEntries.status).toBe(403);
    expect(await disabledEntries.json()).toMatchObject({
      error: { code: ERROR_CODES.FEATURE_DISABLED },
    });

    const disabledImpact = await getBudgetImpact(
      new Request(
        `http://localhost:3000/api/budgets/impact?projectCode=${project.code}&branch=CLUJ_NAPOCA&amountMinor=10000`,
        { headers: { cookie: coordClujAuth.cookie } }
      )
    );
    expect(disabledImpact.status).toBe(403);
    expect(await disabledImpact.json()).toMatchObject({
      error: { code: ERROR_CODES.FEATURE_DISABLED },
    });

    // Enable feature flag for scoped route checks
    process.env.PROJECT_BUDGETS_ENABLED = 'true';

    // 3. VOLUNTAR denied 403 on both /entries and /impact
    const volEntries = await getBudgetEntries(
      new Request(`http://localhost:3000/api/budgets/${budget.id}/entries`, {
        headers: { cookie: volAuth.cookie },
      }),
      { params: Promise.resolve({ id: budget.id }) }
    );
    expect(volEntries.status).toBe(403);
    expect(volEntries.headers.get('cache-control')).toBe('private, no-store');

    const volImpact = await getBudgetImpact(
      new Request(
        `http://localhost:3000/api/budgets/impact?projectCode=${project.code}&branch=CLUJ_NAPOCA&amountMinor=10000`,
        { headers: { cookie: volAuth.cookie } }
      )
    );
    expect(volImpact.status).toBe(403);

    // 4. Cross-branch coordinator gets 404 on /entries and 404 when probing foreign budgetId on /impact
    const crossEntries = await getBudgetEntries(
      new Request(`http://localhost:3000/api/budgets/${budget.id}/entries`, {
        headers: { cookie: coordBucAuth.cookie },
      }),
      { params: Promise.resolve({ id: budget.id }) }
    );
    expect(crossEntries.status).toBe(404);
    expect(await crossEntries.json()).toMatchObject({
      error: { code: ERROR_CODES.RESOURCE_NOT_FOUND },
    });

    const crossBranchImpact = await getBudgetImpact(
      new Request(
        `http://localhost:3000/api/budgets/impact?projectCode=${project.code}&branch=CLUJ_NAPOCA&amountMinor=10000`,
        { headers: { cookie: coordBucAuth.cookie } }
      )
    );
    expect(crossBranchImpact.status).toBe(403);
    expect(await crossBranchImpact.json()).toMatchObject({
      error: { code: ERROR_CODES.BRANCH_NOT_ALLOWED },
    });

    const crossBudgetIdImpact = await getBudgetImpact(
      new Request(
        `http://localhost:3000/api/budgets/impact?projectCode=${project.code}&branch=BUCURESTI&amountMinor=10000&budgetId=${budget.id}`,
        { headers: { cookie: coordBucAuth.cookie } }
      )
    );
    expect(crossBudgetIdImpact.status).toBe(404);

    // 5. Authorized Cluj coordinator & global ADMIN read paginated /entries ordered createdAt desc, id desc
    const entriesRes = await getBudgetEntries(
      new Request(`http://localhost:3000/api/budgets/${budget.id}/entries?page=1&pageSize=2`, {
        headers: { cookie: coordClujAuth.cookie },
      }),
      { params: Promise.resolve({ id: budget.id }) }
    );
    expect(entriesRes.status).toBe(200);
    expect(entriesRes.headers.get('cache-control')).toBe('private, no-store');
    const entriesBody = (await entriesRes.json()) as {
      budgetId: string;
      total: number;
      page: number;
      pageSize: number;
      entries: Array<{ kind: BudgetEntryKind; spentDeltaMinor: number }>;
    };
    expect(entriesBody.budgetId).toBe(budget.id);
    expect(entriesBody.total).toBe(3);
    expect(entriesBody.entries).toHaveLength(2);

    const adminFilteredRes = await getBudgetEntries(
      new Request(`http://localhost:3000/api/budgets/${budget.id}/entries?kind=SPEND`, {
        headers: { cookie: adminAuth.cookie },
      }),
      { params: Promise.resolve({ id: budget.id }) }
    );
    expect(adminFilteredRes.status).toBe(200);
    const adminFilteredBody = (await adminFilteredRes.json()) as {
      total: number;
      entries: Array<{ kind: BudgetEntryKind; spentDeltaMinor: number }>;
    };
    expect(adminFilteredBody.total).toBe(1);
    expect(adminFilteredBody.entries[0]?.spentDeltaMinor).toBe(55_000);

    // 6. GET /api/budgets/impact — WARN_ONLY overspend (current: B=100k, S=55k, A=30k => avail=15k; +25k => avail=-10k)
    const overspendRes = await getBudgetImpact(
      new Request(
        `http://localhost:3000/api/budgets/impact?projectCode=${project.code}&branch=CLUJ_NAPOCA&amountMinor=25000&referenceDate=2026-06-15`,
        { headers: { cookie: coordClujAuth.cookie } }
      )
    );
    expect(overspendRes.status).toBe(200);
    expect(overspendRes.headers.get('cache-control')).toBe('private, no-store');
    expect(await overspendRes.json()).toMatchObject({
      status: 'CONFIGURED',
      policyMode: 'WARN_ONLY',
      budgetId: budget.id,
      requestedDeltaMinor: 25_000,
      current: {
        limitMinor: 100_000,
        reservedMinor: 0,
        spentMinor: 55_000,
        advanceMinor: 30_000,
        availableMinor: 15_000,
      },
      projected: {
        limitMinor: 100_000,
        reservedMinor: 25_000,
        spentMinor: 55_000,
        advanceMinor: 30_000,
        availableMinor: -10_000,
        healthStatus: 'EXCEEDED',
      },
      crossedThresholds: [80, 90, 100],
      wouldOverspend: true,
      requiresOverspendJustification: true,
    });

    // 7. GET /api/budgets/impact with linkedAdvanceId: E=40k, A=30k => net delta = 10k (no double-count of A, avail=5k)
    const linkedRes = await getBudgetImpact(
      new Request(
        `http://localhost:3000/api/budgets/impact?projectCode=${project.code}&branch=CLUJ_NAPOCA&amountMinor=40000&linkedAdvanceId=${adv.id}`,
        { headers: { cookie: coordClujAuth.cookie } }
      )
    );
    expect(linkedRes.status).toBe(200);
    expect(await linkedRes.json()).toMatchObject({
      status: 'CONFIGURED',
      budgetId: budget.id,
      requestedDeltaMinor: 10_000,
      projected: {
        reservedMinor: 10_000,
        spentMinor: 55_000,
        advanceMinor: 30_000,
        availableMinor: 5_000,
        healthStatus: 'WARNING',
      },
      crossedThresholds: [80, 90],
      wouldOverspend: false,
      requiresOverspendJustification: false,
    });

    // 8. GET /api/budgets/impact for unconfigured date -> explicit NOT_CONFIGURED (never 0 RON)
    const unconfiguredRes = await getBudgetImpact(
      new Request(
        `http://localhost:3000/api/budgets/impact?projectCode=${project.code}&branch=CLUJ_NAPOCA&amountMinor=50000&referenceDate=2025-05-01`,
        { headers: { cookie: coordClujAuth.cookie } }
      )
    );
    expect(unconfiguredRes.status).toBe(200);
    expect(await unconfiguredRes.json()).toEqual({
      status: 'NOT_CONFIGURED',
      policyMode: 'WARN_ONLY',
      budgetId: null,
      projectCode: project.code,
      branch: Branch.CLUJ_NAPOCA,
      periodStart: null,
      periodEnd: null,
      requestedDeltaMinor: 50_000,
      current: null,
      projected: null,
      crossedThresholds: [],
      wouldOverspend: false,
      requiresOverspendJustification: false,
    });
  });

  it('prevents double-counting A on linked expense re-approval, fails closed on missing/unissued advance or budgetId mismatch, and settles Scenarios 2 & 3', async () => {
    const project = await createProject();
    const budget1 = await createBudget(project.id, {
      periodStart: '2026-01-01',
      periodEnd: '2026-06-30',
      limitMinor: 100_000,
    });
    const budget2 = await createBudget(project.id, {
      periodStart: '2026-07-01',
      periodEnd: '2026-12-31',
      limitMinor: 100_000,
    });

    // 1. Linked expense reject -> resubmit -> re-approve (with Expense.budgetId already bound and linkedAdvanceIssuedMinor omitted)
    const adv1 = await createAdvance({
      project: project.code,
      requestedMinor: 30_000,
      status: AdvanceStatus.ISSUED,
      issued: true,
      budgetId: budget1.id,
    });
    await client.$transaction((tx) =>
      postBudgetEntryIdempotent(tx, {
        budgetId: budget1.id,
        sourceType: BudgetEntrySourceType.ADVANCE,
        sourceId: adv1.id,
        sourceVersion: 2,
        kind: BudgetEntryKind.ADVANCE_ISSUE,
        advanceDeltaMinor: 30_000,
        idempotencyKey: `${run}:reapprove:adv1:issue`,
        actorId: FIN_GLOBAL,
      })
    );
    const exp1 = await createExpense({ project: project.code, totalMinor: 45_000 });

    // First approval (v1): binds Expense.budgetId = budget1, reserves max(45k - 30k, 0) = 15k
    const firstApprove = await client.$transaction((tx) =>
      reserveExpenseBudget(tx, {
        expenseId: exp1.id,
        expenseContentVersion: 1,
        projectCode: project.code,
        branch: Branch.CLUJ_NAPOCA,
        expenseTotalMinor: 45_000,
        referenceDateIso: '2026-03-01',
        actorId: COORD_CLUJ,
        linkedAdvanceId: adv1.id,
      })
    );
    expect(firstApprove.reservedDeltaMinor).toBe(15_000);
    expect(firstApprove.balance).toMatchObject({
      reservedMinor: 15_000,
      advanceMinor: 30_000,
      availableMinor: 55_000,
    });

    // Reject (v1): releases ONLY R (-15k), keeps A (30k) untouched
    const rejected = await client.$transaction((tx) =>
      releaseExpenseReservation(tx, {
        expenseId: exp1.id,
        expenseContentVersion: 1,
        actorId: FIN_GLOBAL,
      })
    );
    expect(rejected.releasedMinor).toBe(15_000);
    expect(rejected.balance).toMatchObject({
      reservedMinor: 0,
      advanceMinor: 30_000,
      availableMinor: 70_000,
    });

    // Re-approve (v2, edited to 50k) WITHOUT passing linkedAdvanceIssuedMinor: Expense.budgetId is already bound!
    // MUST still fetch adv1.issuedMinor (30k) and reserve ONLY max(50k - 30k, 0) = 20k (NEVER full 50k!)
    const reApproved = await client.$transaction((tx) =>
      reserveExpenseBudget(tx, {
        expenseId: exp1.id,
        expenseContentVersion: 2,
        projectCode: project.code,
        branch: Branch.CLUJ_NAPOCA,
        expenseTotalMinor: 50_000,
        referenceDateIso: '2026-03-10',
        actorId: COORD_CLUJ,
        linkedAdvanceId: adv1.id,
      })
    );
    expect(reApproved.reservedDeltaMinor).toBe(20_000);
    expect(reApproved.balance).toMatchObject({
      reservedMinor: 20_000,
      advanceMinor: 30_000,
      availableMinor: 50_000,
    });

    // 2. Fail closed on missing or non-ISSUED linkedAdvanceId (never fall back to reserving full E)
    const draftAdv = await createAdvance({
      project: project.code,
      requestedMinor: 10_000,
      status: AdvanceStatus.APPROVED,
      issued: false,
      budgetId: budget1.id,
    });
    const expMissingAdv = await createExpense({ project: project.code, totalMinor: 20_000 });
    await expect(
      client.$transaction((tx) =>
        reserveExpenseBudget(tx, {
          expenseId: expMissingAdv.id,
          expenseContentVersion: 1,
          projectCode: project.code,
          branch: Branch.CLUJ_NAPOCA,
          expenseTotalMinor: 20_000,
          referenceDateIso: '2026-03-10',
          actorId: COORD_CLUJ,
          linkedAdvanceId: `${run}-nonexistent-adv`,
        })
      )
    ).rejects.toMatchObject({ status: 404, code: ERROR_CODES.RESOURCE_NOT_FOUND });

    await expect(
      client.$transaction((tx) =>
        reserveExpenseBudget(tx, {
          expenseId: expMissingAdv.id,
          expenseContentVersion: 1,
          projectCode: project.code,
          branch: Branch.CLUJ_NAPOCA,
          expenseTotalMinor: 20_000,
          referenceDateIso: '2026-03-10',
          actorId: COORD_CLUJ,
          linkedAdvanceId: draftAdv.id,
        })
      )
    ).rejects.toMatchObject({ status: 409, code: 'ADVANCE_NOT_ISSUED' });

    // 3. Fail closed with 409 CONFLICT if Expense.budgetId (budget1) != Advance.budgetId (budget2)
    const advInBudget2 = await createAdvance({
      project: project.code,
      requestedMinor: 25_000,
      status: AdvanceStatus.ISSUED,
      issued: true,
      budgetId: budget2.id,
    });
    await expect(
      client.$transaction((tx) =>
        reserveExpenseBudget(tx, {
          expenseId: exp1.id,
          expenseContentVersion: 3,
          projectCode: project.code,
          branch: Branch.CLUJ_NAPOCA,
          expenseTotalMinor: 40_000,
          referenceDateIso: '2026-08-01',
          actorId: COORD_CLUJ,
          linkedAdvanceId: advInBudget2.id,
        })
      )
    ).rejects.toMatchObject({ status: 409, code: ERROR_CODES.CONFLICT });

    await expect(
      client.$transaction((tx) =>
        finalizeExpenseSpend(tx, {
          expenseId: exp1.id,
          expenseContentVersion: 3,
          expenseTotalMinor: 40_000,
          actorId: FIN_GLOBAL,
          linkedAdvance: {
            advanceId: advInBudget2.id,
            issuedMinor: 25_000,
            budgetId: budget2.id,
          },
        })
      )
    ).rejects.toMatchObject({ status: 409, code: ERROR_CODES.CONFLICT });

    // 4. Scenarios 2 (E == A: 20k / 20k) and 3 (E < A: 15k / 25k) settlement on budget2
    const advS2 = await createAdvance({
      project: project.code,
      requestedMinor: 20_000,
      status: AdvanceStatus.ISSUED,
      issued: true,
      budgetId: budget2.id,
    });
    const advS3 = await createAdvance({
      project: project.code,
      requestedMinor: 25_000,
      status: AdvanceStatus.ISSUED,
      issued: true,
      budgetId: budget2.id,
    });
    await client.$transaction(async (tx) => {
      await postBudgetEntryIdempotent(tx, {
        budgetId: budget2.id,
        sourceType: BudgetEntrySourceType.ADVANCE,
        sourceId: advS2.id,
        sourceVersion: 2,
        kind: BudgetEntryKind.ADVANCE_ISSUE,
        advanceDeltaMinor: 20_000,
        idempotencyKey: `${run}:s2:issue`,
        actorId: FIN_GLOBAL,
      });
      await postBudgetEntryIdempotent(tx, {
        budgetId: budget2.id,
        sourceType: BudgetEntrySourceType.ADVANCE,
        sourceId: advS3.id,
        sourceVersion: 2,
        kind: BudgetEntryKind.ADVANCE_ISSUE,
        advanceDeltaMinor: 25_000,
        idempotencyKey: `${run}:s3:issue`,
        actorId: FIN_GLOBAL,
      });
    });

    // Scenario 2: E = 20k, A = 20k -> reserve delta = 0; settle -> A -20k, R 0, S +20k
    const expS2 = await createExpense({ project: project.code, totalMinor: 20_000 });
    const resS2 = await client.$transaction((tx) =>
      reserveExpenseBudget(tx, {
        expenseId: expS2.id,
        expenseContentVersion: 1,
        projectCode: project.code,
        branch: Branch.CLUJ_NAPOCA,
        expenseTotalMinor: 20_000,
        referenceDateIso: '2026-08-05',
        actorId: COORD_CLUJ,
        linkedAdvanceId: advS2.id,
      })
    );
    expect(resS2.reservedDeltaMinor).toBe(0);
    expect(resS2.entry).toBeNull();

    const paidS2 = await client.$transaction((tx) =>
      finalizeExpenseSpend(tx, {
        expenseId: expS2.id,
        expenseContentVersion: 1,
        expenseTotalMinor: 20_000,
        actorId: FIN_GLOBAL,
        linkedAdvance: {
          advanceId: advS2.id,
          issuedMinor: 20_000,
          budgetId: budget2.id,
        },
      })
    );
    expect(paidS2.balance).toMatchObject({
      reservedMinor: 0,
      spentMinor: 20_000,
      advanceMinor: 25_000,
      availableMinor: 55_000,
    });

    // Scenario 3: E = 15k, A = 25k -> reserve delta = 0; settle -> A -25k, R 0, S +15k (avail rises by +10k surplus returned!)
    const expS3 = await createExpense({ project: project.code, totalMinor: 15_000 });
    const resS3 = await client.$transaction((tx) =>
      reserveExpenseBudget(tx, {
        expenseId: expS3.id,
        expenseContentVersion: 1,
        projectCode: project.code,
        branch: Branch.CLUJ_NAPOCA,
        expenseTotalMinor: 15_000,
        referenceDateIso: '2026-08-06',
        actorId: COORD_CLUJ,
        linkedAdvanceId: advS3.id,
      })
    );
    expect(resS3.reservedDeltaMinor).toBe(0);

    const paidS3 = await client.$transaction((tx) =>
      finalizeExpenseSpend(tx, {
        expenseId: expS3.id,
        expenseContentVersion: 1,
        expenseTotalMinor: 15_000,
        actorId: FIN_GLOBAL,
        linkedAdvance: {
          advanceId: advS3.id,
          issuedMinor: 25_000,
          budgetId: budget2.id,
        },
      })
    );
    expect(paidS3.balance).toMatchObject({
      reservedMinor: 0,
      spentMinor: 35_000,
      advanceMinor: 0,
      availableMinor: 65_000,
    });
  });
});
