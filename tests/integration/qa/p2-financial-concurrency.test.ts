/**
 * Wave 4 — Independent PostgreSQL Concurrency, Idempotency & Atomic Rollback QA Suite (#103 / P2-13).
 *
 * Verifies against real multi-client PostgreSQL (zero mocks):
 * 1. Concurrent overlapping `ProjectBudget` period creations (`E02` -> 1 wins `201`, 1 gets `409 BUDGET_PERIOD_OVERLAP`).
 * 2. Concurrent E03 association claiming one `ISSUED` advance (`1 wins 201`, `1 gets 409 ADVANCE_ALREADY_LINKED`).
 * 3. Concurrent settlement races (`pay + pay` and `pay + full-return`): strictly 1 wins (`200`), loser returns `409`, 0 ledger drift.
 * 4. Duplicate retry idempotency (`reserveExpenseBudget`, `finalizeExpenseSpend`) -> zero duplicate rows.
 * 5. Fault-injected `AuditLog` failure (`E14`) rolling back `ProjectBudget`, `BudgetAllocationEvent`, `BudgetEntry`,
 *    `Advance`, `AdvanceSettlement`, `FinancialMovement`, and `Expense` atomically.
 */

import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AdvanceStatus, Branch, DocumentType, ExpenseStatus, PrismaClient } from '@prisma/client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { POST as approveAdvanceRoute } from '@/app/api/advances/[id]/approve/route';
import { POST as fullReturnAdvanceRoute } from '@/app/api/advances/[id]/full-return/route';
import { POST as issueAdvanceRoute } from '@/app/api/advances/[id]/issue/route';
import { POST as submitAdvanceRoute } from '@/app/api/advances/[id]/submit/route';
import { POST as createAdvanceRoute } from '@/app/api/advances/route';
import { POST as createBudgetRoute } from '@/app/api/budgets/route';
import { POST as linkExpenseAdvanceRoute } from '@/app/api/expenses/[id]/advance/route';
import { POST as approveExpenseRoute } from '@/app/api/expenses/[id]/approve/route';
import { POST as payExpenseRoute } from '@/app/api/expenses/[id]/pay/route';
import { POST as submitExpenseRoute } from '@/app/api/expenses/[id]/submit/route';
import { POST as verifyExpenseRoute } from '@/app/api/expenses/[id]/verify/route';
import { AdvanceService } from '@/modules/advances/advance.service';
import { AdvanceSettlementService } from '@/modules/advances/advance-settlement.service';
import {
  createAdvanceLifecycleHooks,
  createAdvanceWorkflowHook,
  createFullReturnSettledHook,
} from '@/modules/advances/advance-workflow-hook';
import type { AuditService } from '@/modules/audit/audit.service';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import { BudgetService } from '@/modules/budgets/budget.service';
import { getTodayBucharestIso } from '@/modules/budgets/budget-impact.service';
import {
  finalizeExpenseSpend,
  reserveExpenseBudget,
} from '@/modules/budgets/budget-ledger.service';
import { createBudgetWorkflowHook } from '@/modules/budgets/budget-workflow-hook';
import { ensureP2WorkflowRuntime } from '@/modules/expenses/workflow-runtime';
import { verifyBudgetLedgerDrift } from '@/modules/reconciliation/p2-backfill.service';
import { WorkflowHookRegistry } from '@/modules/workflow/hook-registry';
import { WorkflowService } from '@/modules/workflow/workflow.service';
import { ERROR_CODES } from '@/shared/contracts/errors';
import type { AdvanceDto } from '@/shared/dto/advance-dto';
import type { BudgetDto } from '@/shared/dto/budget-dto';
import type { ExpenseDto } from '@/shared/dto/expense-dto';
import { runSeed } from '../../../prisma/seed';
import { createDraft, QA_ORIGIN } from '../../fixtures/qa/g2-harness';
import { loginQaUser, type QaHttpSession } from '../../fixtures/qa/synthetic-receipts';

const describePg = process.env.DATABASE_URL ? describe : describe.skip;

const ALL_P2_ON = {
  OCR_ENABLED: 'false',
  PDF_EXTRACTION_ENABLED: 'false',
  DUPLICATE_REVIEW_ENABLED: 'false',
  AUTO_REDACTION_ENABLED: 'false',
  XLSX_EXPORT_ENABLED: 'true',
  NOTIFICATIONS_ENABLED: 'true',
  PROJECT_BUDGETS_ENABLED: 'true',
  ADVANCES_ENABLED: 'true',
} as const;

const PROJECT_POOL = [
  'ROSPIN_SAT_1',
  'FAST_EXPO',
  'ROSDC',
  'ADMIN_HQ',
  'RIVER_ROVER',
  'ROSPIN_SCHOOL',
  'FILIALA_CLUJ_NAPOCA',
  'MASTERCLASS',
  'ROSPIN_ACADEMY',
  'OTHER',
] as const;

function stubFlags(flags: Record<string, string>): void {
  for (const [key, value] of Object.entries(flags)) {
    vi.stubEnv(key, value);
  }
}

async function readErrorCode(res: Response): Promise<string> {
  const body = (await res.json()) as { error?: { code?: string } };
  return body.error?.code ?? '';
}

describePg(
  'G4 / P2-13 Real PostgreSQL Concurrency, Idempotency & E14 Atomic Rollback QA (#103)',
  () => {
    const db = new PrismaClient();
    const db2 = new PrismaClient();
    const runId = randomUUID().slice(0, 8);
    const testBranch = Branch.PITESTI;
    const todayIso = getTodayBucharestIso();
    const currentYear = Number(todayIso.slice(0, 4));
    const periodStart = `${currentYear}-01-01`;
    const periodEnd = `${currentYear}-12-31`;

    let storageDir = '';
    let previousStorageDir: string | undefined;
    let projectCursor = 0;

    const createdUserIds: string[] = [];
    const createdBudgetIds: string[] = [];
    const createdAdvanceIds: string[] = [];
    const createdExpenseIds: string[] = [];

    let volunteerSession: QaHttpSession;
    let coordinatorSession: QaHttpSession;
    let financeSession: QaHttpSession;
    let financeViewer: AuthenticatedViewer;

    function nextProjectCode(): string {
      const code = PROJECT_POOL[projectCursor % PROJECT_POOL.length]!;
      projectCursor += 1;
      return code;
    }

    async function cleanupCreatedEntities(): Promise<void> {
      const expIds = createdExpenseIds.splice(0, createdExpenseIds.length);
      const advIds = createdAdvanceIds.splice(0, createdAdvanceIds.length);
      const budIds = createdBudgetIds.splice(0, createdBudgetIds.length);
      const allIds = [...expIds, ...advIds, ...budIds];

      if (allIds.length > 0) {
        await db.notification.deleteMany({ where: { entityId: { in: allIds } } });
        await db.auditLog.deleteMany({ where: { entityId: { in: allIds } } });
      }
      if (budIds.length > 0) {
        await db.budgetEntry.deleteMany({ where: { budgetId: { in: budIds } } });
        await db.budgetAllocationEvent.deleteMany({ where: { budgetId: { in: budIds } } });
      }
      if (advIds.length > 0) {
        await db.financialMovement.deleteMany({ where: { advanceId: { in: advIds } } });
        await db.advanceDeadlineExtension.deleteMany({ where: { advanceId: { in: advIds } } });
        await db.advanceSettlement.deleteMany({ where: { advanceId: { in: advIds } } });
      }
      if (expIds.length > 0) {
        await db.expenseRevisionAttachment.deleteMany({
          where: { expenseRevision: { expenseId: { in: expIds } } },
        });
        await db.expenseRevision.deleteMany({ where: { expenseId: { in: expIds } } });
        await db.attachment.deleteMany({
          where: { expenseLine: { expenseId: { in: expIds } } },
        });
        await db.expenseLine.deleteMany({ where: { expenseId: { in: expIds } } });
        await db.expense.deleteMany({ where: { id: { in: expIds } } });
      }
      if (advIds.length > 0) {
        await db.advance.deleteMany({ where: { id: { in: advIds } } });
      }
      if (budIds.length > 0) {
        await db.projectBudget.deleteMany({ where: { id: { in: budIds } } });
      }
    }

    async function createBudget(projectCode: string, limitMinor: number): Promise<BudgetDto> {
      const res = await createBudgetRoute(
        new Request(`${QA_ORIGIN}/api/budgets`, {
          method: 'POST',
          headers: financeSession.jsonHeaders(),
          body: JSON.stringify({
            projectCode,
            branch: testBranch,
            periodStart,
            periodEnd,
            limitMinor,
            reason: `Buget concurență QA ${runId}`,
          }),
        })
      );
      expect(res.status).toBe(201);
      const { budget } = (await res.json()) as { budget: BudgetDto };
      createdBudgetIds.push(budget.id);
      return budget;
    }

    async function createIssuedAdvance(
      project: string,
      requestedMinor: number
    ): Promise<AdvanceDto> {
      const c = await createAdvanceRoute(
        new Request(`${QA_ORIGIN}/api/advances`, {
          method: 'POST',
          headers: volunteerSession.jsonHeaders(),
          body: JSON.stringify({
            project,
            branch: testBranch,
            requestedMinor,
            purpose: `Avans concurență QA ${project} ${runId}`,
          }),
        })
      );
      expect(c.status).toBe(201);
      let { advance } = (await c.json()) as { advance: AdvanceDto };
      createdAdvanceIds.push(advance.id);

      const s = await submitAdvanceRoute(
        new Request(`${QA_ORIGIN}/api/advances/${advance.id}/submit`, {
          method: 'POST',
          headers: volunteerSession.jsonHeaders(),
          body: JSON.stringify({ version: advance.version }),
        }),
        { params: Promise.resolve({ id: advance.id }) }
      );
      advance = ((await s.json()) as { advance: AdvanceDto }).advance;

      const a = await approveAdvanceRoute(
        new Request(`${QA_ORIGIN}/api/advances/${advance.id}/approve`, {
          method: 'POST',
          headers: coordinatorSession.jsonHeaders(),
          body: JSON.stringify({ version: advance.version }),
        }),
        { params: Promise.resolve({ id: advance.id }) }
      );
      advance = ((await a.json()) as { advance: AdvanceDto }).advance;

      const i = await issueAdvanceRoute(
        new Request(`${QA_ORIGIN}/api/advances/${advance.id}/issue`, {
          method: 'POST',
          headers: financeSession.jsonHeaders(),
          body: JSON.stringify({
            version: advance.version,
            issuedMinor: requestedMinor,
            transactionDate: todayIso,
            reference: `OP-CONC-${advance.id.slice(-6)}`,
          }),
        }),
        { params: Promise.resolve({ id: advance.id }) }
      );
      expect(i.status).toBe(200);
      return ((await i.json()) as { advance: AdvanceDto }).advance;
    }

    beforeAll(async () => {
      previousStorageDir = process.env.ATTACHMENTS_STORAGE_DIR;
      storageDir = mkdtempSync(join(tmpdir(), `rospin-p2-13-conc-${runId}-`));
      process.env.ATTACHMENTS_STORAGE_DIR = storageDir;
      await runSeed(db);
      ensureP2WorkflowRuntime();

      const volId = `qa-c-vol-${runId}`;
      const coordId = `qa-c-coord-${runId}`;
      const finId = `qa-c-fin-${runId}`;

      for (const u of [
        { id: volId, name: 'QA Conc Voluntar', role: 'VOLUNTAR' as const },
        { id: coordId, name: 'QA Conc Coordonator', role: 'COORDONATOR_FILIALA' as const },
        { id: finId, name: 'QA Conc Financiar', role: 'FINANCIAR' as const },
      ]) {
        createdUserIds.push(u.id);
        const user = await db.user.create({
          data: {
            id: u.id,
            name: u.name,
            email: `${u.id}@example.com`,
            branch: testBranch,
            roles: { create: { role: u.role, branch: testBranch } },
          },
          include: { roles: { select: { role: true, branch: true } } },
        });
        if (u.id === finId) {
          financeViewer = {
            id: user.id,
            email: user.email,
            name: user.name,
            birthDate: user.birthDate,
            branch: user.branch,
            syntheticParentalConsentRecorded: user.syntheticParentalConsentRecorded,
            roles: user.roles.map((r) => ({ role: r.role, branch: r.branch })),
          };
        }
      }

      volunteerSession = await loginQaUser(volId);
      coordinatorSession = await loginQaUser(coordId);
      financeSession = await loginQaUser(finId);
    });

    afterEach(async () => {
      vi.unstubAllEnvs();
      await cleanupCreatedEntities();
    });

    afterAll(async () => {
      await cleanupCreatedEntities();
      if (createdUserIds.length > 0) {
        await db.auditLog.deleteMany({ where: { actorId: { in: createdUserIds } } });
        await db.userRole.deleteMany({ where: { userId: { in: createdUserIds } } });
        await db.user.deleteMany({ where: { id: { in: createdUserIds } } });
      }
      await Promise.all([db.$disconnect(), db2.$disconnect()]);
      if (previousStorageDir === undefined) {
        delete process.env.ATTACHMENTS_STORAGE_DIR;
      } else {
        process.env.ATTACHMENTS_STORAGE_DIR = previousStorageDir;
      }
      if (storageDir) {
        rmSync(storageDir, { recursive: true, force: true });
      }
    });

    it('enforces E02 under concurrent overlapping ProjectBudget creations (1 wins 201, 1 gets 409 BUDGET_PERIOD_OVERLAP)', async () => {
      stubFlags(ALL_P2_ON);
      const project = nextProjectCode();

      const makeReq = (start: string, end: string) =>
        createBudgetRoute(
          new Request(`${QA_ORIGIN}/api/budgets`, {
            method: 'POST',
            headers: financeSession.jsonHeaders(),
            body: JSON.stringify({
              projectCode: project,
              branch: testBranch,
              periodStart: start,
              periodEnd: end,
              limitMinor: 100_000,
              reason: `Concurență E02 ${start}..${end}`,
            }),
          })
        );

      const [r1, r2] = await Promise.all([
        makeReq(`${currentYear}-01-01`, `${currentYear}-06-30`),
        makeReq(`${currentYear}-06-01`, `${currentYear}-12-31`),
      ]);

      const statuses = [r1.status, r2.status].sort((a, b) => a - b);
      expect(statuses).toEqual([201, 409]);

      const winner = r1.status === 201 ? r1 : r2;
      const loser = r1.status === 409 ? r1 : r2;
      const { budget } = (await winner.json()) as { budget: BudgetDto };
      createdBudgetIds.push(budget.id);
      expect(await readErrorCode(loser)).toBe(ERROR_CODES.BUDGET_PERIOD_OVERLAP);

      const projectRow = await db.project.findUniqueOrThrow({ where: { code: project } });
      const count = await db.projectBudget.count({
        where: { projectId: projectRow.id, branch: testBranch },
      });
      expect(count).toBe(1);
    });

    it('enforces E03 under concurrent association races (2 expenses claiming 1 ISSUED advance -> 1 wins 201, 1 gets 409 ADVANCE_ALREADY_LINKED)', async () => {
      stubFlags(ALL_P2_ON);
      const project = nextProjectCode();
      const adv = await createIssuedAdvance(project, 30_000);

      const d1 = await createDraft(volunteerSession, {
        project,
        iban: 'RO49TEST0000000000009911',
        lines: [{ supplier: 'Race Exp 1 SRL', amountMinor: 30_000, date: todayIso }],
      });
      const d2 = await createDraft(volunteerSession, {
        project,
        iban: 'RO49TEST0000000000009911',
        lines: [{ supplier: 'Race Exp 2 SRL', amountMinor: 30_000, date: todayIso }],
      });
      createdExpenseIds.push(d1.id, d2.id);

      const [l1, l2] = await Promise.all([
        linkExpenseAdvanceRoute(
          new Request(`${QA_ORIGIN}/api/expenses/${d1.id}/advance`, {
            method: 'POST',
            headers: volunteerSession.jsonHeaders(),
            body: JSON.stringify({ advanceId: adv.id, expenseVersion: d1.version }),
          }),
          { params: Promise.resolve({ id: d1.id }) }
        ),
        linkExpenseAdvanceRoute(
          new Request(`${QA_ORIGIN}/api/expenses/${d2.id}/advance`, {
            method: 'POST',
            headers: volunteerSession.jsonHeaders(),
            body: JSON.stringify({ advanceId: adv.id, expenseVersion: d2.version }),
          }),
          { params: Promise.resolve({ id: d2.id }) }
        ),
      ]);

      expect([l1.status, l2.status].sort((a, b) => a - b)).toEqual([201, 409]);
      const loser = l1.status === 409 ? l1 : l2;
      expect(await readErrorCode(loser)).toBe(ERROR_CODES.ADVANCE_ALREADY_LINKED);

      const activeCount = await db.advanceSettlement.count({
        where: { advanceId: adv.id, unlinkedAt: null },
      });
      expect(activeCount).toBe(1);
    });

    it('serializes concurrent settlement races (pay + pay AND pay + full-return) with strictly 1 winner and 0 ledger drift', async () => {
      stubFlags(ALL_P2_ON);
      const project1 = nextProjectCode();
      const budget1 = await createBudget(project1, 100_000);
      const adv1 = await createIssuedAdvance(project1, 30_000);

      const d1 = await createDraft(volunteerSession, {
        project: project1,
        iban: 'RO49TEST0000000000009911',
        lines: [
          {
            supplier: 'Race Pay SRL',
            amountMinor: 45_000,
            date: todayIso,
            documentType: DocumentType.INVOICE,
          },
        ],
      });
      createdExpenseIds.push(d1.id);

      const link1 = await linkExpenseAdvanceRoute(
        new Request(`${QA_ORIGIN}/api/expenses/${d1.id}/advance`, {
          method: 'POST',
          headers: volunteerSession.jsonHeaders(),
          body: JSON.stringify({ advanceId: adv1.id, expenseVersion: d1.version }),
        }),
        { params: Promise.resolve({ id: d1.id }) }
      );
      const sub1 = await submitExpenseRoute(
        new Request(`${QA_ORIGIN}/api/expenses/${d1.id}/submit`, {
          method: 'POST',
          headers: volunteerSession.jsonHeaders(),
          body: JSON.stringify({
            version: ((await link1.json()) as { expenseVersion: number }).expenseVersion,
          }),
        }),
        { params: Promise.resolve({ id: d1.id }) }
      );
      const app1 = await approveExpenseRoute(
        new Request(`${QA_ORIGIN}/api/expenses/${d1.id}/approve`, {
          method: 'POST',
          headers: coordinatorSession.jsonHeaders(),
          body: JSON.stringify({
            version: ((await sub1.json()) as { expense: ExpenseDto }).expense.version,
          }),
        }),
        { params: Promise.resolve({ id: d1.id }) }
      );
      const ver1 = await verifyExpenseRoute(
        new Request(`${QA_ORIGIN}/api/expenses/${d1.id}/verify`, {
          method: 'POST',
          headers: financeSession.jsonHeaders(),
          body: JSON.stringify({
            version: ((await app1.json()) as { expense: ExpenseDto }).expense.version,
          }),
        }),
        { params: Promise.resolve({ id: d1.id }) }
      );
      const verifiedExp1 = ((await ver1.json()) as { expense: ExpenseDto }).expense;

      // Concurrent pay + pay
      const [pA, pB] = await Promise.all([
        payExpenseRoute(
          new Request(`${QA_ORIGIN}/api/expenses/${d1.id}/pay`, {
            method: 'POST',
            headers: financeSession.jsonHeaders(),
            body: JSON.stringify({
              version: verifiedExp1.version,
              settlementConfirmation: { transactionDate: todayIso, reference: 'OP-RACE-A' },
            }),
          }),
          { params: Promise.resolve({ id: d1.id }) }
        ),
        payExpenseRoute(
          new Request(`${QA_ORIGIN}/api/expenses/${d1.id}/pay`, {
            method: 'POST',
            headers: financeSession.jsonHeaders(),
            body: JSON.stringify({
              version: verifiedExp1.version,
              settlementConfirmation: { transactionDate: todayIso, reference: 'OP-RACE-B' },
            }),
          }),
          { params: Promise.resolve({ id: d1.id }) }
        ),
      ]);
      expect([pA.status, pB.status].sort((a, b) => a - b)).toEqual([200, 409]);

      const settleMovements = await db.financialMovement.count({
        where: { advanceId: adv1.id, expenseId: d1.id },
      });
      expect(settleMovements).toBe(1);

      const drift1 = await verifyBudgetLedgerDrift(db, { budgetIds: [budget1.id] });
      expect(drift1.ok).toBe(true);
      expect(drift1.mismatches).toEqual([]);

      // Concurrent pay + full-return on a linked verified expense
      const project2 = nextProjectCode();
      const budget2 = await createBudget(project2, 100_000);
      const adv2 = await createIssuedAdvance(project2, 30_000);

      const d2 = await createDraft(volunteerSession, {
        project: project2,
        iban: 'RO49TEST0000000000009911',
        lines: [{ supplier: 'Race Pay vs Return SRL', amountMinor: 40_000, date: todayIso }],
      });
      createdExpenseIds.push(d2.id);

      const link2 = await linkExpenseAdvanceRoute(
        new Request(`${QA_ORIGIN}/api/expenses/${d2.id}/advance`, {
          method: 'POST',
          headers: volunteerSession.jsonHeaders(),
          body: JSON.stringify({ advanceId: adv2.id, expenseVersion: d2.version }),
        }),
        { params: Promise.resolve({ id: d2.id }) }
      );
      const sub2 = await submitExpenseRoute(
        new Request(`${QA_ORIGIN}/api/expenses/${d2.id}/submit`, {
          method: 'POST',
          headers: volunteerSession.jsonHeaders(),
          body: JSON.stringify({
            version: ((await link2.json()) as { expenseVersion: number }).expenseVersion,
          }),
        }),
        { params: Promise.resolve({ id: d2.id }) }
      );
      const app2 = await approveExpenseRoute(
        new Request(`${QA_ORIGIN}/api/expenses/${d2.id}/approve`, {
          method: 'POST',
          headers: coordinatorSession.jsonHeaders(),
          body: JSON.stringify({
            version: ((await sub2.json()) as { expense: ExpenseDto }).expense.version,
          }),
        }),
        { params: Promise.resolve({ id: d2.id }) }
      );
      const ver2 = await verifyExpenseRoute(
        new Request(`${QA_ORIGIN}/api/expenses/${d2.id}/verify`, {
          method: 'POST',
          headers: financeSession.jsonHeaders(),
          body: JSON.stringify({
            version: ((await app2.json()) as { expense: ExpenseDto }).expense.version,
          }),
        }),
        { params: Promise.resolve({ id: d2.id }) }
      );
      const verifiedExp2 = ((await ver2.json()) as { expense: ExpenseDto }).expense;

      const [payWin, returnLose] = await Promise.all([
        payExpenseRoute(
          new Request(`${QA_ORIGIN}/api/expenses/${d2.id}/pay`, {
            method: 'POST',
            headers: financeSession.jsonHeaders(),
            body: JSON.stringify({
              version: verifiedExp2.version,
              settlementConfirmation: { transactionDate: todayIso, reference: 'OP-VS-RET' },
            }),
          }),
          { params: Promise.resolve({ id: d2.id }) }
        ),
        fullReturnAdvanceRoute(
          new Request(`${QA_ORIGIN}/api/advances/${adv2.id}/full-return`, {
            method: 'POST',
            headers: financeSession.jsonHeaders(),
            body: JSON.stringify({
              version: adv2.version,
              amountMinor: 30_000,
              transactionDate: todayIso,
              reference: 'RET-VS-PAY',
            }),
          }),
          { params: Promise.resolve({ id: adv2.id }) }
        ),
      ]);

      expect(payWin.status).toBe(200);
      expect(returnLose.status).toBe(409);

      const drift2 = await verifyBudgetLedgerDrift(db, { budgetIds: [budget2.id] });
      expect(drift2.ok).toBe(true);
      expect(drift2.mismatches).toEqual([]);
    });

    it('guarantees zero duplicate BudgetEntry rows on repeated reserveExpenseBudget & finalizeExpenseSpend retries', async () => {
      stubFlags(ALL_P2_ON);
      const project = nextProjectCode();
      const budget = await createBudget(project, 100_000);
      const draft = await createDraft(volunteerSession, {
        project,
        iban: 'RO49TEST0000000000009911',
        lines: [{ supplier: 'Idempotency SRL', amountMinor: 20_000, date: todayIso }],
      });
      createdExpenseIds.push(draft.id);

      const [r1, r2] = await Promise.all([
        db.$transaction((tx) =>
          reserveExpenseBudget(tx, {
            expenseId: draft.id,
            expenseContentVersion: 1,
            projectCode: project,
            branch: testBranch,
            expenseTotalMinor: 20_000,
            referenceDateIso: todayIso,
            actorId: financeViewer.id,
            existingBudgetId: budget.id,
          })
        ),
        db2.$transaction((tx) =>
          reserveExpenseBudget(tx, {
            expenseId: draft.id,
            expenseContentVersion: 1,
            projectCode: project,
            branch: testBranch,
            expenseTotalMinor: 20_000,
            referenceDateIso: todayIso,
            actorId: financeViewer.id,
            existingBudgetId: budget.id,
          })
        ),
      ]);

      expect([r1.created, r2.created].filter(Boolean)).toHaveLength(1);

      const [f1, f2] = await Promise.all([
        db.$transaction((tx) =>
          finalizeExpenseSpend(tx, {
            expenseId: draft.id,
            expenseContentVersion: 1,
            expenseTotalMinor: 20_000,
            actorId: financeViewer.id,
            budgetId: budget.id,
          })
        ),
        db2.$transaction((tx) =>
          finalizeExpenseSpend(tx, {
            expenseId: draft.id,
            expenseContentVersion: 1,
            expenseTotalMinor: 20_000,
            actorId: financeViewer.id,
            budgetId: budget.id,
          })
        ),
      ]);

      expect([f1.created, f2.created].filter(Boolean)).toHaveLength(1);

      const entries = await db.budgetEntry.findMany({ where: { budgetId: budget.id } });
      expect(entries).toHaveLength(2); // Exactly 1 RESERVE + 1 SPEND
    });

    it('rolls back Budget, Advance, AdvanceSettlement, FinancialMovement, BudgetEntry, and Expense atomically on AuditLog failure (E14)', async () => {
      stubFlags(ALL_P2_ON);
      const failingAudit = {
        log: vi.fn().mockRejectedValue(new Error('INJECTED_AUDIT_FAILURE_E14')),
      } as unknown as AuditService;

      // 1. Fault-injected BudgetService.create rolls back ProjectBudget + BudgetAllocationEvent
      const project1 = nextProjectCode();
      const faultyBudgetSvc = new BudgetService({ db, audit: failingAudit });
      await expect(
        faultyBudgetSvc.create(financeViewer, {
          projectCode: project1,
          branch: testBranch,
          periodStart,
          periodEnd,
          limitMinor: 90_000,
          reason: 'Rollback test E14',
        })
      ).rejects.toThrow('INJECTED_AUDIT_FAILURE_E14');

      const proj1Row = await db.project.findUniqueOrThrow({ where: { code: project1 } });
      expect(
        await db.projectBudget.count({ where: { projectId: proj1Row.id, branch: testBranch } })
      ).toBe(0);
      expect(
        await db.budgetAllocationEvent.count({
          where: { budget: { projectId: proj1Row.id, branch: testBranch } },
        })
      ).toBe(0);

      // 2. Fault-injected AdvanceService.issueAdvance rolls back Advance + FinancialMovement + BudgetEntry
      const project2 = nextProjectCode();
      const budget2 = await createBudget(project2, 100_000);
      const cRes = await createAdvanceRoute(
        new Request(`${QA_ORIGIN}/api/advances`, {
          method: 'POST',
          headers: volunteerSession.jsonHeaders(),
          body: JSON.stringify({
            project: project2,
            branch: testBranch,
            requestedMinor: 30_000,
            purpose: 'Test rollback E14 issue',
          }),
        })
      );
      let adv2 = ((await cRes.json()) as { advance: AdvanceDto }).advance;
      createdAdvanceIds.push(adv2.id);

      const sRes = await submitAdvanceRoute(
        new Request(`${QA_ORIGIN}/api/advances/${adv2.id}/submit`, {
          method: 'POST',
          headers: volunteerSession.jsonHeaders(),
          body: JSON.stringify({ version: adv2.version }),
        }),
        { params: Promise.resolve({ id: adv2.id }) }
      );
      adv2 = ((await sRes.json()) as { advance: AdvanceDto }).advance;
      const aRes = await approveAdvanceRoute(
        new Request(`${QA_ORIGIN}/api/advances/${adv2.id}/approve`, {
          method: 'POST',
          headers: coordinatorSession.jsonHeaders(),
          body: JSON.stringify({ version: adv2.version }),
        }),
        { params: Promise.resolve({ id: adv2.id }) }
      );
      adv2 = ((await aRes.json()) as { advance: AdvanceDto }).advance;

      const faultyAdvanceSvc = new AdvanceService({
        db,
        auditService: failingAudit,
        lifecycleHooks: createAdvanceLifecycleHooks(),
      });
      await expect(
        faultyAdvanceSvc.issueAdvance(financeViewer, adv2.id, {
          version: adv2.version,
          issuedMinor: 30_000,
          transactionDate: todayIso,
          reference: 'OP-ROLLBACK-ISSUE',
        })
      ).rejects.toThrow('INJECTED_AUDIT_FAILURE_E14');

      const adv2After = await db.advance.findUniqueOrThrow({ where: { id: adv2.id } });
      expect(adv2After.status).toBe(AdvanceStatus.APPROVED);
      expect(adv2After.issuedMinor).toBeNull();
      expect(await db.financialMovement.count({ where: { advanceId: adv2.id } })).toBe(0);
      expect(
        await db.budgetEntry.count({
          where: { budgetId: budget2.id, sourceId: adv2.id, kind: 'ADVANCE_ISSUE' },
        })
      ).toBe(0);

      // 2b. Fault-injected AdvanceSettlementService.recordFullReturnWithoutExpense rolls back
      // Advance + AdvanceSettlement + FinancialMovement + BudgetEntry (Scenario 4)
      const project2b = nextProjectCode();
      const budget2b = await createBudget(project2b, 100_000);
      const adv2b = await createIssuedAdvance(project2b, 30_000);
      const entriesBeforeFullReturn = await db.budgetEntry.count({
        where: { budgetId: budget2b.id },
      });
      const movementsBeforeFullReturn = await db.financialMovement.count({
        where: { advanceId: adv2b.id },
      });

      const faultySettlementSvc = new AdvanceSettlementService({
        db,
        audit: failingAudit,
        onFullReturnSettled: createFullReturnSettledHook(),
      });
      await expect(
        faultySettlementSvc.recordFullReturnWithoutExpense(financeViewer, adv2b.id, {
          version: adv2b.version,
          amountMinor: 30_000,
          transactionDate: todayIso,
          reference: 'RET-ROLLBACK-E14',
          note: 'Rollback Scenario 4 E14',
        })
      ).rejects.toThrow('INJECTED_AUDIT_FAILURE_E14');

      const adv2bAfter = await db.advance.findUniqueOrThrow({ where: { id: adv2b.id } });
      expect(adv2bAfter.status).toBe(AdvanceStatus.ISSUED);
      expect(await db.advanceSettlement.count({ where: { advanceId: adv2b.id } })).toBe(0);
      expect(await db.financialMovement.count({ where: { advanceId: adv2b.id } })).toBe(
        movementsBeforeFullReturn
      );
      expect(await db.budgetEntry.count({ where: { budgetId: budget2b.id } })).toBe(
        entriesBeforeFullReturn
      );

      // 3. Fault-injected combined WorkflowService.pay rolls back Expense + Advance + AdvanceSettlement + FinancialMovement + BudgetEntry
      const project3 = nextProjectCode();
      const budget3 = await createBudget(project3, 100_000);
      const adv3 = await createIssuedAdvance(project3, 30_000);
      const d3 = await createDraft(volunteerSession, {
        project: project3,
        iban: 'RO49TEST0000000000009911',
        lines: [{ supplier: 'Rollback Pay SRL', amountMinor: 45_000, date: todayIso }],
      });
      createdExpenseIds.push(d3.id);

      const l3 = await linkExpenseAdvanceRoute(
        new Request(`${QA_ORIGIN}/api/expenses/${d3.id}/advance`, {
          method: 'POST',
          headers: volunteerSession.jsonHeaders(),
          body: JSON.stringify({ advanceId: adv3.id, expenseVersion: d3.version }),
        }),
        { params: Promise.resolve({ id: d3.id }) }
      );
      const sub3 = await submitExpenseRoute(
        new Request(`${QA_ORIGIN}/api/expenses/${d3.id}/submit`, {
          method: 'POST',
          headers: volunteerSession.jsonHeaders(),
          body: JSON.stringify({
            version: ((await l3.json()) as { expenseVersion: number }).expenseVersion,
          }),
        }),
        { params: Promise.resolve({ id: d3.id }) }
      );
      const app3 = await approveExpenseRoute(
        new Request(`${QA_ORIGIN}/api/expenses/${d3.id}/approve`, {
          method: 'POST',
          headers: coordinatorSession.jsonHeaders(),
          body: JSON.stringify({
            version: ((await sub3.json()) as { expense: ExpenseDto }).expense.version,
          }),
        }),
        { params: Promise.resolve({ id: d3.id }) }
      );
      const ver3 = await verifyExpenseRoute(
        new Request(`${QA_ORIGIN}/api/expenses/${d3.id}/verify`, {
          method: 'POST',
          headers: financeSession.jsonHeaders(),
          body: JSON.stringify({
            version: ((await app3.json()) as { expense: ExpenseDto }).expense.version,
          }),
        }),
        { params: Promise.resolve({ id: d3.id }) }
      );
      const verifiedExp3 = ((await ver3.json()) as { expense: ExpenseDto }).expense;

      const entriesBeforePay = await db.budgetEntry.count({ where: { budgetId: budget3.id } });
      const movementsBeforePay = await db.financialMovement.count({
        where: { advanceId: adv3.id },
      });

      const faultyWorkflow = new WorkflowService({
        db,
        audit: failingAudit,
        hooks: new WorkflowHookRegistry([
          createAdvanceWorkflowHook({ settlementService: new AdvanceSettlementService({ db }) }),
          createBudgetWorkflowHook(),
        ]),
      });

      await expect(
        faultyWorkflow.pay(
          financeViewer,
          d3.id,
          { version: verifiedExp3.version },
          {
            metadata: {
              settlementConfirmation: { transactionDate: todayIso, reference: 'OP-ROLLBACK-PAY' },
            },
          }
        )
      ).rejects.toThrow('INJECTED_AUDIT_FAILURE_E14');

      const exp3After = await db.expense.findUniqueOrThrow({ where: { id: d3.id } });
      const adv3After = await db.advance.findUniqueOrThrow({ where: { id: adv3.id } });
      const set3After = await db.advanceSettlement.findFirstOrThrow({
        where: { advanceId: adv3.id, unlinkedAt: null },
      });
      expect(exp3After.status).toBe(ExpenseStatus.VERIFIED);
      expect(adv3After.status).toBe(AdvanceStatus.ISSUED);
      expect(set3After.settledAt).toBeNull();
      expect(await db.budgetEntry.count({ where: { budgetId: budget3.id } })).toBe(
        entriesBeforePay
      );
      expect(await db.financialMovement.count({ where: { advanceId: adv3.id } })).toBe(
        movementsBeforePay
      );

      const drift2 = await verifyBudgetLedgerDrift(db, {
        budgetIds: [budget2.id, budget2b.id, budget3.id],
      });
      expect(drift2.ok).toBe(true);
      expect(drift2.mismatches).toEqual([]);
    });
  }
);
