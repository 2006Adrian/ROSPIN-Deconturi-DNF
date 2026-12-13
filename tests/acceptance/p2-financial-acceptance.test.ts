/**
 * Wave 4 — Independent Financial Integrity & Accounting Invariants Acceptance Gate (#103 / P2-13).
 *
 * Cross-review governance (ADR-0005, E17, Epic #106):
 * - Independently verifies Tudoroku's backend modules (#19, #96, #98, #100, #101, #102) end-to-end
 *   against real PostgreSQL (zero mocked DB layers), alongside the full Advance Scenarios 1–4
 *   matrix co-verified and signed off independently by Tudoroku in G4-financial-gate-report.md.
 *
 * Protected QA suite: NEVER skip, weaken, or modify without independent QA review & maintainer approval.
 */

import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AdvanceDocumentKind,
  AdvanceSettlementMode,
  AdvanceStatus,
  Branch,
  DocumentType,
  ExpenseStatus,
  FinancialMovementType,
  NotificationType,
  PrismaClient,
} from '@prisma/client';
import * as XLSX from 'xlsx';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { POST as approveAdvanceRoute } from '@/app/api/advances/[id]/approve/route';
import { POST as postAdvanceDocumentRoute } from '@/app/api/advances/[id]/documents/route';
import { POST as fullReturnAdvanceRoute } from '@/app/api/advances/[id]/full-return/route';
import { POST as issueAdvanceRoute } from '@/app/api/advances/[id]/issue/route';
import { POST as submitAdvanceRoute } from '@/app/api/advances/[id]/submit/route';
import { POST as createAdvanceRoute } from '@/app/api/advances/route';
import { GET as getAdvanceDocumentRoute } from '@/app/api/advance-documents/[id]/route';
import { GET as getBudgetRoute, PATCH as patchBudgetRoute } from '@/app/api/budgets/[id]/route';
import { POST as createBudgetRoute } from '@/app/api/budgets/route';
import {
  DELETE as unlinkExpenseAdvanceRoute,
  POST as linkExpenseAdvanceRoute,
} from '@/app/api/expenses/[id]/advance/route';
import { POST as approveExpenseRoute } from '@/app/api/expenses/[id]/approve/route';
import { POST as payExpenseRoute } from '@/app/api/expenses/[id]/pay/route';
import { POST as rejectExpenseRoute } from '@/app/api/expenses/[id]/reject/route';
import { POST as submitExpenseRoute } from '@/app/api/expenses/[id]/submit/route';
import { POST as verifyExpenseRoute } from '@/app/api/expenses/[id]/verify/route';
import { POST as scanDeadlinesRoute } from '@/app/api/notifications/scan-deadlines/route';
import { GET as getReportsExportRoute } from '@/app/api/reports/export/route';
import { GET as getReportsSummaryRoute } from '@/app/api/reports/summary/route';
import { getTodayBucharestIso } from '@/modules/budgets/budget-impact.service';
import { ensureP2WorkflowRuntime } from '@/modules/expenses/workflow-runtime';
import { checkP2FlagTransitionSafety } from '@/modules/reconciliation/flag-safety.service';
import {
  runHistoricalBudgetBackfill,
  verifyBudgetLedgerDrift,
} from '@/modules/reconciliation/p2-backfill.service';
import { ERROR_CODES, G1_ERROR_CODES, P2_ERROR_CODES } from '@/shared/contracts/errors';
import { getFeatureFlags } from '@/shared/contracts/feature-flags';
import {
  addCalendarDaysIso,
  P2_MAX_ADVANCE_AMOUNT_MINOR,
  P2_MAX_BUDGET_LIMIT_MINOR,
} from '@/shared/contracts/p2-contracts';
import type { AdvanceDto } from '@/shared/dto/advance-dto';
import type { BudgetDto } from '@/shared/dto/budget-dto';
import type { ExpenseDto } from '@/shared/dto/expense-dto';
import { runSeed } from '../../prisma/seed';
import { createDraft, QA_ORIGIN } from '../fixtures/qa/g2-harness';
import { loginQaUser, type QaHttpSession } from '../fixtures/qa/synthetic-receipts';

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

describe('P2-13 default-off configuration & policy guard (#103, ADR-0005 §7)', () => {
  it('keeps PROJECT_BUDGETS_ENABLED and ADVANCES_ENABLED false by default across env and Compose baselines', () => {
    const defaults = getFeatureFlags({});
    expect(defaults.PROJECT_BUDGETS_ENABLED).toBe(false);
    expect(defaults.ADVANCES_ENABLED).toBe(false);

    for (const file of ['.env.example', 'docker-compose.yml']) {
      const content = readFileSync(join(process.cwd(), file), 'utf8');
      expect(content).toMatch(/PROJECT_BUDGETS_ENABLED[=:\s"${}-]*false/);
      expect(content).toMatch(/ADVANCES_ENABLED[=:\s"${}-]*false/);
    }
    const demoCompose = readFileSync(join(process.cwd(), 'docker-compose.demo.yml'), 'utf8');
    expect(demoCompose).not.toMatch(/^\s*PROJECT_BUDGETS_ENABLED\s*[:=]\s*"?true/m);
    expect(demoCompose).not.toMatch(/^\s*ADVANCES_ENABLED\s*[:=]\s*"?true/m);
  });
});

describePg('G4 / P2-13 Financial Integrity & Accounting Invariants Acceptance Gate (#103)', () => {
  const db = new PrismaClient();
  const runId = randomUUID().slice(0, 8);
  const testBranch = Branch.TIMISOARA;
  const todayIso = getTodayBucharestIso();
  const currentYear = Number(todayIso.slice(0, 4));
  const currentMonth = todayIso.slice(0, 7);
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

  let volunteerId = '';
  let coordinatorId = '';
  let financeId = '';

  function nextProjectCode(): string {
    const code = PROJECT_POOL[projectCursor % PROJECT_POOL.length]!;
    projectCursor += 1;
    return code;
  }

  async function cleanupCreatedEntities(): Promise<void> {
    const expIds = createdExpenseIds.splice(0, createdExpenseIds.length);
    const advIds = createdAdvanceIds.splice(0, createdAdvanceIds.length);
    const budIds = createdBudgetIds.splice(0, createdBudgetIds.length);
    const allEntityIds = [...expIds, ...advIds, ...budIds];

    if (allEntityIds.length > 0) {
      await db.notification.deleteMany({ where: { entityId: { in: allEntityIds } } });
      await db.auditLog.deleteMany({ where: { entityId: { in: allEntityIds } } });
    }
    if (budIds.length > 0) {
      await db.budgetEntry.deleteMany({ where: { budgetId: { in: budIds } } });
      await db.budgetAllocationEvent.deleteMany({ where: { budgetId: { in: budIds } } });
    }
    if (advIds.length > 0) {
      await db.advanceDocumentRevision.deleteMany({
        where: { advanceDocument: { advanceId: { in: advIds } } },
      });
      await db.advanceDocument.deleteMany({ where: { advanceId: { in: advIds } } });
      await db.financialMovement.deleteMany({ where: { advanceId: { in: advIds } } });
      await db.advanceDeadlineExtension.deleteMany({ where: { advanceId: { in: advIds } } });
      await db.advanceSettlement.deleteMany({ where: { advanceId: { in: advIds } } });
    }
    if (expIds.length > 0) {
      await db.expenseRevisionAttachment.deleteMany({
        where: { expenseRevision: { expenseId: { in: expIds } } },
      });
      await db.expenseRevision.deleteMany({ where: { expenseId: { in: expIds } } });
      await db.expenseDocumentRevision.deleteMany({
        where: { expenseDocument: { expenseId: { in: expIds } } },
      });
      await db.expenseDocument.deleteMany({ where: { expenseId: { in: expIds } } });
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

  async function createBudgetViaApi(
    projectCode: string,
    limitMinor: number,
    options: { periodStart?: string; periodEnd?: string; reason?: string } = {}
  ): Promise<BudgetDto> {
    const res = await createBudgetRoute(
      new Request(`${QA_ORIGIN}/api/budgets`, {
        method: 'POST',
        headers: financeSession.jsonHeaders(),
        body: JSON.stringify({
          projectCode,
          branch: testBranch,
          periodStart: options.periodStart ?? periodStart,
          periodEnd: options.periodEnd ?? periodEnd,
          limitMinor,
          reason: options.reason ?? `Alocare QA P2-13 ${runId}`,
          authorizationRef: `QA-AUTH-${runId}`,
        }),
      })
    );
    expect(res.status, `createBudget ${projectCode} failed`).toBe(201);
    const { budget } = (await res.json()) as { budget: BudgetDto };
    createdBudgetIds.push(budget.id);
    return budget;
  }

  async function fetchBudgetViaApi(budgetId: string): Promise<BudgetDto> {
    const res = await getBudgetRoute(
      new Request(`${QA_ORIGIN}/api/budgets/${budgetId}`, {
        method: 'GET',
        headers: { cookie: financeSession.cookie },
      }),
      { params: Promise.resolve({ id: budgetId }) }
    );
    expect(res.status).toBe(200);
    return ((await res.json()) as { budget: BudgetDto }).budget;
  }

  async function createAndIssueAdvanceViaApi(
    project: string,
    requestedMinor: number,
    options: {
      transactionDate?: string;
      reference?: string;
      overspendJustification?: string;
      onApproved?: (advance: AdvanceDto) => Promise<void>;
    } = {}
  ): Promise<AdvanceDto> {
    const createRes = await createAdvanceRoute(
      new Request(`${QA_ORIGIN}/api/advances`, {
        method: 'POST',
        headers: volunteerSession.jsonHeaders(),
        body: JSON.stringify({
          project,
          branch: testBranch,
          requestedMinor,
          purpose: `Avans sintetic QA P2-13 ${project} ${runId}`,
        }),
      })
    );
    expect(createRes.status).toBe(201);
    let { advance } = (await createRes.json()) as { advance: AdvanceDto };
    createdAdvanceIds.push(advance.id);

    const submitRes = await submitAdvanceRoute(
      new Request(`${QA_ORIGIN}/api/advances/${advance.id}/submit`, {
        method: 'POST',
        headers: volunteerSession.jsonHeaders(),
        body: JSON.stringify({ version: advance.version }),
      }),
      { params: Promise.resolve({ id: advance.id }) }
    );
    expect(submitRes.status).toBe(200);
    advance = ((await submitRes.json()) as { advance: AdvanceDto }).advance;

    const approveRes = await approveAdvanceRoute(
      new Request(`${QA_ORIGIN}/api/advances/${advance.id}/approve`, {
        method: 'POST',
        headers: coordinatorSession.jsonHeaders(),
        body: JSON.stringify({
          version: advance.version,
          ...(options.overspendJustification
            ? { overspendJustification: options.overspendJustification }
            : {}),
        }),
      }),
      { params: Promise.resolve({ id: advance.id }) }
    );
    expect(approveRes.status).toBe(200);
    advance = ((await approveRes.json()) as { advance: AdvanceDto }).advance;
    if (options.onApproved) {
      await options.onApproved(advance);
    }

    const issueRes = await issueAdvanceRoute(
      new Request(`${QA_ORIGIN}/api/advances/${advance.id}/issue`, {
        method: 'POST',
        headers: financeSession.jsonHeaders(),
        body: JSON.stringify({
          version: advance.version,
          issuedMinor: requestedMinor,
          transactionDate: options.transactionDate ?? todayIso,
          reference: options.reference ?? `OP-ISS-${advance.id.slice(-6)}`,
        }),
      }),
      { params: Promise.resolve({ id: advance.id }) }
    );
    expect(issueRes.status).toBe(200);
    advance = ((await issueRes.json()) as { advance: AdvanceDto }).advance;
    return advance;
  }

  async function createVerifiedLinkedExpense(
    project: string,
    amountMinor: number,
    advanceId: string,
    options: { overspendJustification?: string } = {}
  ): Promise<ExpenseDto> {
    const draft = await createDraft(volunteerSession, {
      project,
      iban: 'RO49TEST0000000000009911',
      lines: [
        {
          supplier: `Furnizor QA ${project} SRL`,
          amountMinor,
          date: todayIso,
          documentType: DocumentType.INVOICE,
          documentNumber: `FAC-${runId}-${Math.floor(Math.random() * 10000)}`,
        },
      ],
    });
    createdExpenseIds.push(draft.id);

    const linkRes = await linkExpenseAdvanceRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${draft.id}/advance`, {
        method: 'POST',
        headers: volunteerSession.jsonHeaders(),
        body: JSON.stringify({ advanceId, expenseVersion: draft.version }),
      }),
      { params: Promise.resolve({ id: draft.id }) }
    );
    expect(linkRes.status).toBe(201);
    const linked = (await linkRes.json()) as { expenseVersion: number };

    const subRes = await submitExpenseRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${draft.id}/submit`, {
        method: 'POST',
        headers: volunteerSession.jsonHeaders(),
        body: JSON.stringify({ version: linked.expenseVersion }),
      }),
      { params: Promise.resolve({ id: draft.id }) }
    );
    expect(subRes.status).toBe(200);
    let expense = ((await subRes.json()) as { expense: ExpenseDto }).expense;

    const appRes = await approveExpenseRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${draft.id}/approve`, {
        method: 'POST',
        headers: coordinatorSession.jsonHeaders(),
        body: JSON.stringify({
          version: expense.version,
          ...(options.overspendJustification
            ? { overspendJustification: options.overspendJustification }
            : {}),
        }),
      }),
      { params: Promise.resolve({ id: draft.id }) }
    );
    expect(appRes.status).toBe(200);
    expense = ((await appRes.json()) as { expense: ExpenseDto }).expense;

    const verRes = await verifyExpenseRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${draft.id}/verify`, {
        method: 'POST',
        headers: financeSession.jsonHeaders(),
        body: JSON.stringify({ version: expense.version }),
      }),
      { params: Promise.resolve({ id: draft.id }) }
    );
    expect(verRes.status).toBe(200);
    expense = ((await verRes.json()) as { expense: ExpenseDto }).expense;
    return expense;
  }

  beforeAll(async () => {
    previousStorageDir = process.env.ATTACHMENTS_STORAGE_DIR;
    storageDir = mkdtempSync(join(tmpdir(), `rospin-p2-13-acc-${runId}-`));
    process.env.ATTACHMENTS_STORAGE_DIR = storageDir;
    await runSeed(db);
    ensureP2WorkflowRuntime();

    volunteerId = `qa-p2-vol-${runId}`;
    coordinatorId = `qa-p2-coord-${runId}`;
    financeId = `qa-p2-fin-${runId}`;

    for (const u of [
      { id: volunteerId, name: 'QA Voluntar Timisoara', role: 'VOLUNTAR' as const },
      { id: coordinatorId, name: 'QA Coordonator Timisoara', role: 'COORDONATOR_FILIALA' as const },
      { id: financeId, name: 'QA Financiar Timisoara', role: 'FINANCIAR' as const },
    ]) {
      createdUserIds.push(u.id);
      await db.user.create({
        data: {
          id: u.id,
          name: u.name,
          email: `${u.id}@example.com`,
          branch: testBranch,
          roles: { create: { role: u.role, branch: testBranch } },
        },
      });
    }

    volunteerSession = await loginQaUser(volunteerId);
    coordinatorSession = await loginQaUser(coordinatorId);
    financeSession = await loginQaUser(financeId);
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
    await db.$disconnect();
    if (previousStorageDir === undefined) {
      delete process.env.ATTACHMENTS_STORAGE_DIR;
    } else {
      process.env.ATTACHMENTS_STORAGE_DIR = previousStorageDir;
    }
    if (storageDir) {
      rmSync(storageDir, { recursive: true, force: true });
    }
  });

  it('verifies all 4 Advance Settlement Scenarios (500/650, 500/500 zero movement, 500/350, 500/cancelled Scenario 4)', async () => {
    stubFlags(ALL_P2_ON);

    // Scenario 1: Advance 500 RON (50,000), Expense 650 RON (65,000) -> reimburse 150 RON (15,000)
    const p1 = nextProjectCode();
    const adv1 = await createAndIssueAdvanceViaApi(p1, 50_000);
    const exp1 = await createVerifiedLinkedExpense(p1, 65_000, adv1.id);

    // Unconfirmed pay MUST fail with 409 SETTLEMENT_CONFIRMATION_REQUIRED
    const unconfirmedPay1 = await payExpenseRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${exp1.id}/pay`, {
        method: 'POST',
        headers: financeSession.jsonHeaders(),
        body: JSON.stringify({ version: exp1.version }),
      }),
      { params: Promise.resolve({ id: exp1.id }) }
    );
    expect(unconfirmedPay1.status).toBe(409);
    expect(await readErrorCode(unconfirmedPay1)).toBe(
      G1_ERROR_CODES.SETTLEMENT_CONFIRMATION_REQUIRED
    );

    const paidRes1 = await payExpenseRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${exp1.id}/pay`, {
        method: 'POST',
        headers: financeSession.jsonHeaders(),
        body: JSON.stringify({
          version: exp1.version,
          settlementConfirmation: {
            transactionDate: todayIso,
            reference: 'OP-SC1-150',
          },
        }),
      }),
      { params: Promise.resolve({ id: exp1.id }) }
    );
    expect(paidRes1.status).toBe(200);
    const paid1 = ((await paidRes1.json()) as { expense: ExpenseDto }).expense;
    expect(paid1.status).toBe(ExpenseStatus.PAID);
    expect(paid1.totalMinor).toBe(65_000); // Gross preserved!

    const s1 = await db.advanceSettlement.findFirstOrThrow({
      where: { advanceId: adv1.id, unlinkedAt: null },
    });
    expect(s1.mode).toBe(AdvanceSettlementMode.EXPENSE_RECONCILIATION);
    expect(s1.issuedMinor).toBe(50_000);
    expect(s1.justifiedMinor).toBe(65_000);
    expect(s1.dueToVolunteerMinor).toBe(15_000);
    expect(s1.dueToOrganizationMinor).toBe(0);
    expect(s1.settledAt).not.toBeNull();

    const m1 = await db.financialMovement.findMany({ where: { advanceId: adv1.id } });
    expect(m1).toHaveLength(2);
    expect(m1.map((m) => [m.movementType, m.amountMinor])).toEqual(
      expect.arrayContaining([
        [FinancialMovementType.ADVANCE_ISSUED, 50_000],
        [FinancialMovementType.ADVANCE_ADDITIONAL_REIMBURSEMENT, 15_000],
      ])
    );

    // Scenario 2: Advance 500 RON, Expense 500 RON -> 0 additional transfer, ZERO fake FinancialMovement
    const p2 = nextProjectCode();
    const adv2 = await createAndIssueAdvanceViaApi(p2, 50_000);
    const exp2 = await createVerifiedLinkedExpense(p2, 50_000, adv2.id);

    const unconfirmedPay2 = await payExpenseRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${exp2.id}/pay`, {
        method: 'POST',
        headers: financeSession.jsonHeaders(),
        body: JSON.stringify({ version: exp2.version }),
      }),
      { params: Promise.resolve({ id: exp2.id }) }
    );
    expect(unconfirmedPay2.status).toBe(409);
    expect(await readErrorCode(unconfirmedPay2)).toBe(
      G1_ERROR_CODES.SETTLEMENT_CONFIRMATION_REQUIRED
    );

    const paidRes2 = await payExpenseRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${exp2.id}/pay`, {
        method: 'POST',
        headers: financeSession.jsonHeaders(),
        body: JSON.stringify({
          version: exp2.version,
          settlementConfirmation: {
            confirmZeroDifference: true,
            note: 'Diferență zero confirmată QA',
          },
        }),
      }),
      { params: Promise.resolve({ id: exp2.id }) }
    );
    expect(paidRes2.status).toBe(200);
    const s2 = await db.advanceSettlement.findFirstOrThrow({
      where: { advanceId: adv2.id, unlinkedAt: null },
    });
    expect(s2.dueToVolunteerMinor).toBe(0);
    expect(s2.dueToOrganizationMinor).toBe(0);
    expect(s2.reconciliationConfirmedById).toBe(financeId);
    const m2 = await db.financialMovement.findMany({ where: { advanceId: adv2.id } });
    expect(m2).toHaveLength(1); // ONLY ADVANCE_ISSUED — zero fake settlement movement!
    expect(m2[0]!.movementType).toBe(FinancialMovementType.ADVANCE_ISSUED);

    // Scenario 3: Advance 500 RON, Expense 350 RON (35,000) -> return 150 RON (15,000)
    const p3 = nextProjectCode();
    const adv3 = await createAndIssueAdvanceViaApi(p3, 50_000);
    const exp3 = await createVerifiedLinkedExpense(p3, 35_000, adv3.id);

    const paidRes3 = await payExpenseRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${exp3.id}/pay`, {
        method: 'POST',
        headers: financeSession.jsonHeaders(),
        body: JSON.stringify({
          version: exp3.version,
          settlementConfirmation: {
            transactionDate: todayIso,
            reference: 'RET-SC3-150',
          },
        }),
      }),
      { params: Promise.resolve({ id: exp3.id }) }
    );
    expect(paidRes3.status).toBe(200);
    const paid3 = ((await paidRes3.json()) as { expense: ExpenseDto }).expense;
    expect(paid3.totalMinor).toBe(35_000); // Gross preserved!

    const s3 = await db.advanceSettlement.findFirstOrThrow({
      where: { advanceId: adv3.id, unlinkedAt: null },
    });
    expect(s3.dueToVolunteerMinor).toBe(0);
    expect(s3.dueToOrganizationMinor).toBe(15_000);
    expect(s3.returnRecordedAt).not.toBeNull();
    const m3 = await db.financialMovement.findMany({ where: { advanceId: adv3.id } });
    expect(m3).toHaveLength(2);
    expect(m3.map((m) => [m.movementType, m.amountMinor])).toEqual(
      expect.arrayContaining([
        [FinancialMovementType.ADVANCE_ISSUED, 50_000],
        [FinancialMovementType.ADVANCE_SURPLUS_RETURN, 15_000],
      ])
    );

    // Scenario 4: Advance 500 RON, Activity Cancelled -> blocked while linked, succeeds after unlink with ZERO fictitious Expense
    const p4 = nextProjectCode();
    const adv4 = await createAndIssueAdvanceViaApi(p4, 50_000);
    const draft4 = await createDraft(volunteerSession, {
      project: p4,
      iban: 'RO49TEST0000000000009911',
      lines: [{ supplier: 'Furnizor Temporar SRL', amountMinor: 10_000, date: todayIso }],
    });
    createdExpenseIds.push(draft4.id);

    const link4 = await linkExpenseAdvanceRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${draft4.id}/advance`, {
        method: 'POST',
        headers: volunteerSession.jsonHeaders(),
        body: JSON.stringify({ advanceId: adv4.id, expenseVersion: draft4.version }),
      }),
      { params: Promise.resolve({ id: draft4.id }) }
    );
    expect(link4.status).toBe(201);
    const linked4 = (await link4.json()) as { expenseVersion: number };

    const blockedFullReturn = await fullReturnAdvanceRoute(
      new Request(`${QA_ORIGIN}/api/advances/${adv4.id}/full-return`, {
        method: 'POST',
        headers: financeSession.jsonHeaders(),
        body: JSON.stringify({
          version: adv4.version,
          amountMinor: 50_000,
          transactionDate: todayIso,
          reference: 'RET-SC4-BLOCKED',
        }),
      }),
      { params: Promise.resolve({ id: adv4.id }) }
    );
    expect(blockedFullReturn.status).toBe(409);
    expect(await readErrorCode(blockedFullReturn)).toBe(
      P2_ERROR_CODES.ADVANCE_FULL_RETURN_BLOCKED_BY_LINKED_EXPENSE
    );

    const unlink4 = await unlinkExpenseAdvanceRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${draft4.id}/advance`, {
        method: 'DELETE',
        headers: volunteerSession.jsonHeaders(),
        body: JSON.stringify({ expenseVersion: linked4.expenseVersion }),
      }),
      { params: Promise.resolve({ id: draft4.id }) }
    );
    expect(unlink4.status).toBe(200);

    const expenseCountBefore = await db.expense.count({ where: { branch: testBranch } });
    const fullReturnRes = await fullReturnAdvanceRoute(
      new Request(`${QA_ORIGIN}/api/advances/${adv4.id}/full-return`, {
        method: 'POST',
        headers: financeSession.jsonHeaders(),
        body: JSON.stringify({
          version: adv4.version,
          amountMinor: 50_000,
          transactionDate: todayIso,
          reference: 'RET-SC4-500',
          note: 'Activitate anulată QA',
        }),
      }),
      { params: Promise.resolve({ id: adv4.id }) }
    );
    expect(fullReturnRes.status).toBe(200);
    const expenseCountAfter = await db.expense.count({ where: { branch: testBranch } });
    expect(expenseCountAfter).toBe(expenseCountBefore); // ZERO fictitious Expense created!

    const s4 = await db.advanceSettlement.findFirstOrThrow({
      where: { advanceId: adv4.id, unlinkedAt: null },
    });
    expect(s4.mode).toBe(AdvanceSettlementMode.FULL_RETURN_WITHOUT_EXPENSE);
    expect(s4.expenseId).toBeNull();
    expect(s4.expenseVersion).toBeNull();
    expect(s4.justifiedMinor).toBe(0);
    expect(s4.dueToVolunteerMinor).toBe(0);
    expect(s4.dueToOrganizationMinor).toBe(50_000);
    expect(s4.returnRecordedAt).not.toBeNull();

    const adv4Row = await db.advance.findUniqueOrThrow({ where: { id: adv4.id } });
    expect(adv4Row.status).toBe(AdvanceStatus.SETTLED);
    const m4 = await db.financialMovement.findMany({ where: { advanceId: adv4.id } });
    expect(m4).toHaveLength(2);
    expect(m4.map((m) => [m.movementType, m.amountMinor])).toEqual(
      expect.arrayContaining([
        [FinancialMovementType.ADVANCE_ISSUED, 50_000],
        [FinancialMovementType.ADVANCE_FULL_RETURN, 50_000],
      ])
    );
  });

  it('proves canonical 1000/300/450 -> 550 zero double counting across reject/resubmit/relink + WARN_ONLY overspend & reduction guards', async () => {
    stubFlags(ALL_P2_ON);
    const project = nextProjectCode();
    const budget = await createBudgetViaApi(project, 100_000); // 1,000.00 RON

    // Approve 300 RON advance -> R = 30k, A = 0, S = 0, available = 70k;
    // then issue 300 RON advance -> R = 0, A = 30k, S = 0, available = 70k
    const adv = await createAndIssueAdvanceViaApi(project, 30_000, {
      onApproved: async () => {
        const bAfterApprove = await fetchBudgetViaApi(budget.id);
        expect(bAfterApprove.balance).toMatchObject({
          limitMinor: 100_000,
          reservedMinor: 30_000,
          spentMinor: 0,
          advanceMinor: 0,
          availableMinor: 70_000,
        });
      },
    });
    const bAfterIssue = await fetchBudgetViaApi(budget.id);
    expect(bAfterIssue.balance).toMatchObject({
      limitMinor: 100_000,
      reservedMinor: 0,
      spentMinor: 0,
      advanceMinor: 30_000,
      availableMinor: 70_000,
    });

    // Link 450 RON expense -> submit -> approve -> R = 15k, A = 30k, S = 0, available = 55k
    const draft = await createDraft(volunteerSession, {
      project,
      iban: 'RO49TEST0000000000009911',
      lines: [{ supplier: 'Papetarie Canonical SRL', amountMinor: 45_000, date: todayIso }],
    });
    createdExpenseIds.push(draft.id);

    const linkRes = await linkExpenseAdvanceRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${draft.id}/advance`, {
        method: 'POST',
        headers: volunteerSession.jsonHeaders(),
        body: JSON.stringify({ advanceId: adv.id, expenseVersion: draft.version }),
      }),
      { params: Promise.resolve({ id: draft.id }) }
    );
    expect(linkRes.status).toBe(201);
    const linked = (await linkRes.json()) as { expenseVersion: number };

    const sub1 = await submitExpenseRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${draft.id}/submit`, {
        method: 'POST',
        headers: volunteerSession.jsonHeaders(),
        body: JSON.stringify({ version: linked.expenseVersion }),
      }),
      { params: Promise.resolve({ id: draft.id }) }
    );
    let exp = ((await sub1.json()) as { expense: ExpenseDto }).expense;

    const app1 = await approveExpenseRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${draft.id}/approve`, {
        method: 'POST',
        headers: coordinatorSession.jsonHeaders(),
        body: JSON.stringify({ version: exp.version }),
      }),
      { params: Promise.resolve({ id: draft.id }) }
    );
    expect(app1.status).toBe(200);
    exp = ((await app1.json()) as { expense: ExpenseDto }).expense;

    const bAfterApprove1 = await fetchBudgetViaApi(budget.id);
    expect(bAfterApprove1.balance).toMatchObject({
      reservedMinor: 15_000,
      spentMinor: 0,
      advanceMinor: 30_000,
      availableMinor: 55_000,
    });

    // Reject from APPROVED -> releases ONLY R (15k); A (30k) stays untouched -> available = 70k
    const rej1 = await rejectExpenseRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${draft.id}/reject`, {
        method: 'POST',
        headers: financeSession.jsonHeaders(),
        body: JSON.stringify({ version: exp.version, reason: 'Verificare ciclu respingere QA' }),
      }),
      { params: Promise.resolve({ id: draft.id }) }
    );
    expect(rej1.status).toBe(200);
    exp = ((await rej1.json()) as { expense: ExpenseDto }).expense;

    const bAfterReject = await fetchBudgetViaApi(budget.id);
    expect(bAfterReject.balance).toMatchObject({
      reservedMinor: 0,
      spentMinor: 0,
      advanceMinor: 30_000,
      availableMinor: 70_000,
    });

    // Unlink & relink in REJECTED, then resubmit & re-approve -> R = 15k (zero double counting of A!)
    const unl = await unlinkExpenseAdvanceRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${draft.id}/advance`, {
        method: 'DELETE',
        headers: volunteerSession.jsonHeaders(),
        body: JSON.stringify({ expenseVersion: exp.version }),
      }),
      { params: Promise.resolve({ id: draft.id }) }
    );
    expect(unl.status).toBe(200);
    const unlData = (await unl.json()) as { expenseVersion: number };

    const relink = await linkExpenseAdvanceRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${draft.id}/advance`, {
        method: 'POST',
        headers: volunteerSession.jsonHeaders(),
        body: JSON.stringify({ advanceId: adv.id, expenseVersion: unlData.expenseVersion }),
      }),
      { params: Promise.resolve({ id: draft.id }) }
    );
    expect(relink.status).toBe(201);
    const relinkData = (await relink.json()) as { expenseVersion: number };

    const sub2 = await submitExpenseRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${draft.id}/submit`, {
        method: 'POST',
        headers: volunteerSession.jsonHeaders(),
        body: JSON.stringify({ version: relinkData.expenseVersion }),
      }),
      { params: Promise.resolve({ id: draft.id }) }
    );
    exp = ((await sub2.json()) as { expense: ExpenseDto }).expense;

    const app2 = await approveExpenseRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${draft.id}/approve`, {
        method: 'POST',
        headers: coordinatorSession.jsonHeaders(),
        body: JSON.stringify({ version: exp.version }),
      }),
      { params: Promise.resolve({ id: draft.id }) }
    );
    expect(app2.status).toBe(200);
    exp = ((await app2.json()) as { expense: ExpenseDto }).expense;

    const bAfterReapprove = await fetchBudgetViaApi(budget.id);
    expect(bAfterReapprove.balance).toMatchObject({
      reservedMinor: 15_000,
      spentMinor: 0,
      advanceMinor: 30_000,
      availableMinor: 55_000,
    });

    // Verify & Pay -> A = 0, R = 0, S = 45k, available = 55k
    const ver = await verifyExpenseRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${draft.id}/verify`, {
        method: 'POST',
        headers: financeSession.jsonHeaders(),
        body: JSON.stringify({ version: exp.version }),
      }),
      { params: Promise.resolve({ id: draft.id }) }
    );
    exp = ((await ver.json()) as { expense: ExpenseDto }).expense;

    const pay = await payExpenseRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${draft.id}/pay`, {
        method: 'POST',
        headers: financeSession.jsonHeaders(),
        body: JSON.stringify({
          version: exp.version,
          settlementConfirmation: { transactionDate: todayIso, reference: 'OP-CANON-150' },
        }),
      }),
      { params: Promise.resolve({ id: draft.id }) }
    );
    expect(pay.status).toBe(200);

    const bAfterPay = await fetchBudgetViaApi(budget.id);
    expect(bAfterPay.balance).toMatchObject({
      reservedMinor: 0,
      spentMinor: 45_000,
      advanceMinor: 0,
      availableMinor: 55_000,
    });

    // Negative guard: downward allocation reduction below commitments (45k) without confirmation -> 409
    const badReduce = await patchBudgetRoute(
      new Request(`${QA_ORIGIN}/api/budgets/${budget.id}`, {
        method: 'PATCH',
        headers: financeSession.jsonHeaders(),
        body: JSON.stringify({
          version: bAfterPay.version,
          limitMinor: 40_000,
          reason: 'Reducere fără confirmare QA',
        }),
      }),
      { params: Promise.resolve({ id: budget.id }) }
    );
    expect(badReduce.status).toBe(409);
    expect(await readErrorCode(badReduce)).toBe(
      P2_ERROR_CODES.ALLOCATION_REDUCTION_REASON_REQUIRED
    );

    // Confirmed downward reduction succeeds and exposes honest negative availableMinor (-5,000)
    const okReduce = await patchBudgetRoute(
      new Request(`${QA_ORIGIN}/api/budgets/${budget.id}`, {
        method: 'PATCH',
        headers: financeSession.jsonHeaders(),
        body: JSON.stringify({
          version: bAfterPay.version,
          limitMinor: 40_000,
          reason: 'Reajustare aprobată bord QA',
          confirmBelowCommitments: true,
        }),
      }),
      { params: Promise.resolve({ id: budget.id }) }
    );
    expect(okReduce.status).toBe(200);
    const reduced = ((await okReduce.json()) as { budget: BudgetDto }).budget;
    expect(reduced.balance.availableMinor).toBe(-5_000);

    // Overspend WARN_ONLY guard: approving new expense on overspent budget without justification -> 409; WITH justification -> 200
    const overDraft = await createDraft(volunteerSession, {
      project,
      iban: 'RO49TEST0000000000009911',
      lines: [{ supplier: 'Overspend SRL', amountMinor: 10_000, date: todayIso }],
    });
    createdExpenseIds.push(overDraft.id);
    const overSub = await submitExpenseRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${overDraft.id}/submit`, {
        method: 'POST',
        headers: volunteerSession.jsonHeaders(),
        body: JSON.stringify({ version: overDraft.version }),
      }),
      { params: Promise.resolve({ id: overDraft.id }) }
    );
    const overExp = ((await overSub.json()) as { expense: ExpenseDto }).expense;

    const noJustRes = await approveExpenseRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${overDraft.id}/approve`, {
        method: 'POST',
        headers: coordinatorSession.jsonHeaders(),
        body: JSON.stringify({ version: overExp.version }),
      }),
      { params: Promise.resolve({ id: overDraft.id }) }
    );
    expect(noJustRes.status).toBe(409);
    expect(await readErrorCode(noJustRes)).toBe(P2_ERROR_CODES.OVERSPEND_JUSTIFICATION_REQUIRED);

    const withJustRes = await approveExpenseRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${overDraft.id}/approve`, {
        method: 'POST',
        headers: coordinatorSession.jsonHeaders(),
        body: JSON.stringify({
          version: overExp.version,
          overspendJustification: 'Cheltuială esențială aprobată explicit de coordonator',
        }),
      }),
      { params: Promise.resolve({ id: overDraft.id }) }
    );
    expect(withJustRes.status).toBe(200);

    const bAfterOverspend = await fetchBudgetViaApi(budget.id);
    expect(bAfterOverspend.balance.availableMinor).toBe(-15_000);

    // Drift verifier confirms 0 mismatches across the budget
    const drift = await verifyBudgetLedgerDrift(db, { budgetIds: [budget.id] });
    expect(drift.ok).toBe(true);
    expect(drift.mismatches).toEqual([]);
  });

  it('rejects overflow/invalid amounts, reconciles historical G0 expenses via idempotent backfill with 0 drift, and enforces flag-transition safety (#102)', async () => {
    stubFlags(ALL_P2_ON);
    const project = nextProjectCode();

    // Overflow & invalid minor-unit bounds on budget & advance routes
    for (const badAmount of [-100, 0, 12.5, P2_MAX_ADVANCE_AMOUNT_MINOR + 1]) {
      const badAdv = await createAdvanceRoute(
        new Request(`${QA_ORIGIN}/api/advances`, {
          method: 'POST',
          headers: volunteerSession.jsonHeaders(),
          body: JSON.stringify({
            project,
            branch: testBranch,
            requestedMinor: badAmount,
            purpose: 'Test validare sumă invalidă',
          }),
        })
      );
      expect(badAdv.status).toBe(400);
      expect(await readErrorCode(badAdv)).toBe(ERROR_CODES.VALIDATION_ERROR);
    }

    for (const badLimit of [-1, 10.25, P2_MAX_BUDGET_LIMIT_MINOR + 1]) {
      const badBud = await createBudgetRoute(
        new Request(`${QA_ORIGIN}/api/budgets`, {
          method: 'POST',
          headers: financeSession.jsonHeaders(),
          body: JSON.stringify({
            projectCode: project,
            branch: testBranch,
            periodStart,
            periodEnd,
            limitMinor: badLimit,
            reason: 'Test limită invalidă',
          }),
        })
      );
      expect(badBud.status).toBe(400);
      expect(await readErrorCode(badBud)).toBe(ERROR_CODES.VALIDATION_ERROR);
    }

    // Create historical G0 PAID + APPROVED expenses while PROJECT_BUDGETS_ENABLED=false
    stubFlags({ ...ALL_P2_ON, PROJECT_BUDGETS_ENABLED: 'false' });
    const histPaid = await createDraft(volunteerSession, {
      project,
      iban: 'RO49TEST0000000000009911',
      lines: [{ supplier: 'Istoric Paid SRL', amountMinor: 25_000, date: todayIso }],
    });
    createdExpenseIds.push(histPaid.id);
    const hs1 = await submitExpenseRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${histPaid.id}/submit`, {
        method: 'POST',
        headers: volunteerSession.jsonHeaders(),
        body: JSON.stringify({ version: histPaid.version }),
      }),
      { params: Promise.resolve({ id: histPaid.id }) }
    );
    expect(hs1.status).toBe(200);
    const ha1 = await approveExpenseRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${histPaid.id}/approve`, {
        method: 'POST',
        headers: coordinatorSession.jsonHeaders(),
        body: JSON.stringify({
          version: ((await hs1.json()) as { expense: ExpenseDto }).expense.version,
        }),
      }),
      { params: Promise.resolve({ id: histPaid.id }) }
    );
    expect(ha1.status).toBe(200);
    const hv1 = await verifyExpenseRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${histPaid.id}/verify`, {
        method: 'POST',
        headers: financeSession.jsonHeaders(),
        body: JSON.stringify({
          version: ((await ha1.json()) as { expense: ExpenseDto }).expense.version,
        }),
      }),
      { params: Promise.resolve({ id: histPaid.id }) }
    );
    expect(hv1.status).toBe(200);
    const hp1 = await payExpenseRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${histPaid.id}/pay`, {
        method: 'POST',
        headers: financeSession.jsonHeaders(),
        body: JSON.stringify({
          version: ((await hv1.json()) as { expense: ExpenseDto }).expense.version,
        }),
      }),
      { params: Promise.resolve({ id: histPaid.id }) }
    );
    expect(hp1.status).toBe(200);

    const histApproved = await createDraft(volunteerSession, {
      project,
      iban: 'RO49TEST0000000000009911',
      lines: [{ supplier: 'Istoric Approved SRL', amountMinor: 15_000, date: todayIso }],
    });
    createdExpenseIds.push(histApproved.id);
    const hs2 = await submitExpenseRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${histApproved.id}/submit`, {
        method: 'POST',
        headers: volunteerSession.jsonHeaders(),
        body: JSON.stringify({ version: histApproved.version }),
      }),
      { params: Promise.resolve({ id: histApproved.id }) }
    );
    expect(hs2.status).toBe(200);
    const ha2 = await approveExpenseRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${histApproved.id}/approve`, {
        method: 'POST',
        headers: coordinatorSession.jsonHeaders(),
        body: JSON.stringify({
          version: ((await hs2.json()) as { expense: ExpenseDto }).expense.version,
        }),
      }),
      { params: Promise.resolve({ id: histApproved.id }) }
    );
    expect(ha2.status).toBe(200);

    // Now configure budget & run dry-run -> apply -> repeat apply -> drift check
    stubFlags(ALL_P2_ON);
    const budget = await createBudgetViaApi(project, 100_000);

    const dryRun = await runHistoricalBudgetBackfill(db, {
      mode: 'dry-run',
      actorId: financeId,
      expenseIds: [histPaid.id, histApproved.id],
    });
    expect(dryRun.wouldReconcileCount).toBe(2);
    expect(dryRun.budgetEntriesCreated).toBe(0);

    const applied1 = await runHistoricalBudgetBackfill(db, {
      mode: 'apply',
      actorId: financeId,
      expenseIds: [histPaid.id, histApproved.id],
    });
    expect(applied1.reconciledCount).toBe(2);
    expect(applied1.budgetEntriesCreated).toBe(2);

    const applied2 = await runHistoricalBudgetBackfill(db, {
      mode: 'apply',
      actorId: financeId,
      expenseIds: [histPaid.id, histApproved.id],
    });
    expect(applied2.reconciledCount).toBe(0);
    expect(applied2.budgetEntriesCreated).toBe(0);

    const backfilledBudget = await fetchBudgetViaApi(budget.id);
    expect(backfilledBudget.balance).toMatchObject({
      limitMinor: 100_000,
      reservedMinor: 15_000,
      spentMinor: 25_000,
      advanceMinor: 0,
      availableMinor: 60_000,
    });

    const drift = await verifyBudgetLedgerDrift(db, { budgetIds: [budget.id] });
    expect(drift.ok).toBe(true);
    expect(drift.mismatches).toEqual([]);

    // Flag transition safety: opening an ISSUED advance blocks disabling ADVANCES_ENABLED or PROJECT_BUDGETS_ENABLED
    const openAdv = await createAndIssueAdvanceViaApi(project, 20_000);
    const disableReport = await checkP2FlagTransitionSafety(
      db,
      { PROJECT_BUDGETS_ENABLED: true, ADVANCES_ENABLED: true },
      { PROJECT_BUDGETS_ENABLED: false, ADVANCES_ENABLED: false }
    );
    expect(disableReport.status).toBe('BLOCKED');
    expect(disableReport.safeToProceed).toBe(false);
    expect(disableReport.blockers.map((b) => b.code)).toEqual(
      expect.arrayContaining(['OPEN_ISSUED_ADVANCES', 'ACTIVE_BUDGET_ADVANCES'])
    );
    expect(openAdv.id).toBeTruthy();
  });

  it('verifies XLSX/CSV/Summary/Advance-PDF reporting parity in exact bani and idempotent deadline notifications (#100, #101)', async () => {
    stubFlags(ALL_P2_ON);
    const project = nextProjectCode();
    const budget = await createBudgetViaApi(project, 200_000); // 2,000.00 RON

    // Settled Scenario 1 (500 -> 650) + Scenario 2 (500 -> 500 zero movement) + Scenario 4 (300 cancelled)
    const adv1 = await createAndIssueAdvanceViaApi(project, 50_000, { reference: 'OP-REP-1' });
    const exp1 = await createVerifiedLinkedExpense(project, 65_000, adv1.id);
    const p1 = await payExpenseRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${exp1.id}/pay`, {
        method: 'POST',
        headers: financeSession.jsonHeaders(),
        body: JSON.stringify({
          version: exp1.version,
          settlementConfirmation: { transactionDate: todayIso, reference: 'OP-REP-1-DIFF' },
        }),
      }),
      { params: Promise.resolve({ id: exp1.id }) }
    );
    expect(p1.status).toBe(200);

    const adv2 = await createAndIssueAdvanceViaApi(project, 50_000, { reference: 'OP-REP-2' });
    const exp2 = await createVerifiedLinkedExpense(project, 50_000, adv2.id);
    const p2 = await payExpenseRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${exp2.id}/pay`, {
        method: 'POST',
        headers: financeSession.jsonHeaders(),
        body: JSON.stringify({
          version: exp2.version,
          settlementConfirmation: { confirmZeroDifference: true },
        }),
      }),
      { params: Promise.resolve({ id: exp2.id }) }
    );
    expect(p2.status).toBe(200);

    const adv4 = await createAndIssueAdvanceViaApi(project, 30_000, { reference: 'OP-REP-4' });
    const fr4 = await fullReturnAdvanceRoute(
      new Request(`${QA_ORIGIN}/api/advances/${adv4.id}/full-return`, {
        method: 'POST',
        headers: financeSession.jsonHeaders(),
        body: JSON.stringify({
          version: adv4.version,
          amountMinor: 30_000,
          transactionDate: todayIso,
          reference: 'RET-REP-4',
        }),
      }),
      { params: Promise.resolve({ id: adv4.id }) }
    );
    expect(fr4.status).toBe(200);

    // 1. XLSX + CSV + Summary parity for (project, branch, currentMonth)
    const xlsxRes = await getReportsExportRoute(
      new Request(
        `${QA_ORIGIN}/api/reports/export?format=xlsx&project=${project}&branch=${testBranch}&month=${currentMonth}`,
        { method: 'GET', headers: { cookie: financeSession.cookie } }
      )
    );
    expect(xlsxRes.status).toBe(200);
    const workbook = XLSX.read(Buffer.from(await xlsxRes.arrayBuffer()), { type: 'buffer' });
    expect(workbook.SheetNames).toEqual([
      'Expenses',
      'ExpenseLines',
      'Definitions',
      'Advances',
      'Settlements',
      'FinancialMovements',
      'Budgets',
      'BudgetLedger',
    ]);

    const expRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets.Expenses!);
    const movRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(
      workbook.Sheets.FinancialMovements!
    );
    const setRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets.Settlements!);
    const budRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets.Budgets!);

    // Gross expenses = 650.00 + 500.00 = 1150.00 RON (Scenario 4 did NOT create a fake expense!)
    expect(expRows).toHaveLength(2);
    const xlsxGrossBani = expRows.reduce(
      (sum, row) => sum + Math.round(Number(row.grossRon) * 100),
      0
    );
    expect(xlsxGrossBani).toBe(115_000);

    // Settlements: 3 rows (Scenario 1, Scenario 2 ZERO_DIFFERENCE, Scenario 4 FULL_RETURN_WITHOUT_EXPENSE)
    expect(setRows).toHaveLength(3);
    // Movements: 3 ADVANCE_ISSUED + 1 ADVANCE_ADDITIONAL_REIMBURSEMENT + 1 ADVANCE_FULL_RETURN = 5 (ZERO fake movement for Scenario 2!)
    expect(movRows).toHaveLength(5);

    // Budget snapshot matches exact B=2000, R=0, S=1150, A=0, available=850
    const bRow = budRows.find((r) => r.budgetId === budget.id);
    expect(bRow).toBeDefined();
    expect(Math.round(Number(bRow!.spentRon) * 100)).toBe(115_000);
    expect(Math.round(Number(bRow!.availableRon) * 100)).toBe(85_000);

    // CSV parity (2 paid rows totaling 1150.00 RON, no IBAN)
    const csvRes = await getReportsExportRoute(
      new Request(
        `${QA_ORIGIN}/api/reports/export?format=csv&project=${project}&branch=${testBranch}&month=${currentMonth}`,
        { method: 'GET', headers: { cookie: financeSession.cookie } }
      )
    );
    expect(csvRes.status).toBe(200);
    const csvText = await csvRes.text();
    expect(csvText).not.toContain('RO49TEST0000000000009911');
    expect(csvText).toContain('650.00');
    expect(csvText).toContain('500.00');

    // Summary parity
    const summaryRes = await getReportsSummaryRoute(
      new Request(
        `${QA_ORIGIN}/api/reports/summary?project=${project}&branch=${testBranch}&month=${currentMonth}`,
        { method: 'GET', headers: { cookie: financeSession.cookie } }
      )
    );
    expect(summaryRes.status).toBe(200);
    const summary = (await summaryRes.json()) as {
      grossPaidMinor: number;
      advanceCashFlow?: {
        advanceIssuedMinor: number;
        additionalReimbursedMinor: number;
        surplusReturnedMinor: number;
        fullReturnedMinor: number;
        zeroDifferenceSettlementCount: number;
        fullReturnSettlementCount: number;
        netCashOutflowMinor: number;
      };
    };
    expect(summary.grossPaidMinor).toBe(115_000);
    expect(summary.advanceCashFlow).toMatchObject({
      advanceIssuedMinor: 130_000,
      additionalReimbursedMinor: 15_000,
      surplusReturnedMinor: 0,
      fullReturnedMinor: 30_000,
      zeroDifferenceSettlementCount: 1,
      fullReturnSettlementCount: 1,
      netCashOutflowMinor: 115_000,
    });

    // Advance Settlement PDF generation & byte-exact archived re-download (`ADV-YYYY-NNNNNN`)
    const genPdfRes = await postAdvanceDocumentRoute(
      new Request(`${QA_ORIGIN}/api/advances/${adv1.id}/documents`, {
        method: 'POST',
        headers: financeSession.jsonHeaders(),
        body: JSON.stringify({ kind: AdvanceDocumentKind.ADVANCE_SETTLEMENT }),
      }),
      { params: Promise.resolve({ id: adv1.id }) }
    );
    expect(genPdfRes.status).toBe(201);
    const { document: advDoc } = (await genPdfRes.json()) as {
      document: { id: string; documentNumber: string };
    };
    expect(advDoc.documentNumber).toMatch(/^ADV-\d{4}-\d{6}$/);

    const dl1 = await getAdvanceDocumentRoute(
      new Request(`${QA_ORIGIN}/api/advance-documents/${advDoc.id}?variant=full`, {
        method: 'GET',
        headers: { cookie: financeSession.cookie },
      }),
      { params: Promise.resolve({ id: advDoc.id }) }
    );
    const dl2 = await getAdvanceDocumentRoute(
      new Request(`${QA_ORIGIN}/api/advance-documents/${advDoc.id}?variant=full`, {
        method: 'GET',
        headers: { cookie: financeSession.cookie },
      }),
      { params: Promise.resolve({ id: advDoc.id }) }
    );
    expect(dl1.status).toBe(200);
    expect(dl2.status).toBe(200);
    const bytes1 = Buffer.from(await dl1.arrayBuffer());
    const bytes2 = Buffer.from(await dl2.arrayBuffer());
    expect(bytes1.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(bytes1.equals(bytes2)).toBe(true);

    // 2. Deadline notifications (`before` 7d/3d, `on` 0d, `after` OVERDUE) idempotent under repeat/concurrent scans
    const deadlineTodayIso = getTodayBucharestIso();
    const advUpcoming = await createAndIssueAdvanceViaApi(project, 10_000);
    const advDueToday = await createAndIssueAdvanceViaApi(project, 10_000);
    const advOverdue = await createAndIssueAdvanceViaApi(project, 10_000);

    await db.advance.update({
      where: { id: advUpcoming.id },
      data: {
        settlementDueDate: new Date(`${addCalendarDaysIso(deadlineTodayIso, 3)}T00:00:00.000Z`),
      },
    });
    await db.advance.update({
      where: { id: advDueToday.id },
      data: { settlementDueDate: new Date(`${deadlineTodayIso}T00:00:00.000Z`) },
    });
    await db.advance.update({
      where: { id: advOverdue.id },
      data: {
        settlementDueDate: new Date(`${addCalendarDaysIso(deadlineTodayIso, -2)}T00:00:00.000Z`),
      },
    });

    const [scanA, scanB] = await Promise.all([
      scanDeadlinesRoute(
        new Request(`${QA_ORIGIN}/api/notifications/scan-deadlines`, {
          method: 'POST',
          headers: financeSession.jsonHeaders(),
        })
      ),
      scanDeadlinesRoute(
        new Request(`${QA_ORIGIN}/api/notifications/scan-deadlines`, {
          method: 'POST',
          headers: financeSession.jsonHeaders(),
        })
      ),
    ]);
    expect(scanA.status).toBe(200);
    expect(scanB.status).toBe(200);

    const scan3 = await scanDeadlinesRoute(
      new Request(`${QA_ORIGIN}/api/notifications/scan-deadlines`, {
        method: 'POST',
        headers: financeSession.jsonHeaders(),
      })
    );
    expect(scan3.status).toBe(200);
    const scan3Body = (await scan3.json()) as { createdCount: number };
    expect(scan3Body.createdCount).toBe(0);

    const deadlineNotifs = await db.notification.findMany({
      where: {
        entityId: { in: [advUpcoming.id, advDueToday.id, advOverdue.id] },
        type: {
          in: [
            NotificationType.ADVANCE_DEADLINE_UPCOMING,
            NotificationType.ADVANCE_DEADLINE_DUE,
            NotificationType.ADVANCE_OVERDUE,
          ],
        },
      },
    });
    const typesSeen = new Set(deadlineNotifs.map((n) => n.type));
    expect(typesSeen.has(NotificationType.ADVANCE_DEADLINE_UPCOMING)).toBe(true);
    expect(typesSeen.has(NotificationType.ADVANCE_DEADLINE_DUE)).toBe(true);
    expect(typesSeen.has(NotificationType.ADVANCE_OVERDUE)).toBe(true);

    // Zero duplicate (recipientId, eventKey) pairs
    const keys = deadlineNotifs.map((n) => `${n.recipientId}:${n.eventKey}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('verifies all 4 feature-flag combinations and fail-closed ADVANCE_SETTLEMENT_ACTIVE_WHILE_FLAG_DISABLED', async () => {
    const project = nextProjectCode();

    // 1. OFF / OFF: both P2 routes blocked with 403 FEATURE_DISABLED
    stubFlags({ ...ALL_P2_ON, PROJECT_BUDGETS_ENABLED: 'false', ADVANCES_ENABLED: 'false' });
    const budOff = await createBudgetRoute(
      new Request(`${QA_ORIGIN}/api/budgets`, {
        method: 'POST',
        headers: financeSession.jsonHeaders(),
        body: JSON.stringify({
          projectCode: project,
          branch: testBranch,
          periodStart,
          periodEnd,
          limitMinor: 50_000,
          reason: 'Flag off test',
        }),
      })
    );
    expect(budOff.status).toBe(403);
    expect(await readErrorCode(budOff)).toBe(ERROR_CODES.FEATURE_DISABLED);

    const advOff = await createAdvanceRoute(
      new Request(`${QA_ORIGIN}/api/advances`, {
        method: 'POST',
        headers: volunteerSession.jsonHeaders(),
        body: JSON.stringify({
          project,
          branch: testBranch,
          requestedMinor: 10_000,
          purpose: 'Flag off test',
        }),
      })
    );
    expect(advOff.status).toBe(403);
    expect(await readErrorCode(advOff)).toBe(ERROR_CODES.FEATURE_DISABLED);

    // 2. ON / OFF: Budgets work, Advances blocked
    stubFlags({ ...ALL_P2_ON, PROJECT_BUDGETS_ENABLED: 'true', ADVANCES_ENABLED: 'false' });
    const budOn = await createBudgetViaApi(project, 80_000);
    expect(budOn.limitMinor).toBe(80_000);
    const advStillOff = await createAdvanceRoute(
      new Request(`${QA_ORIGIN}/api/advances`, {
        method: 'POST',
        headers: volunteerSession.jsonHeaders(),
        body: JSON.stringify({
          project,
          branch: testBranch,
          requestedMinor: 10_000,
          purpose: 'Flag off test 2',
        }),
      })
    );
    expect(advStillOff.status).toBe(403);
    expect(await readErrorCode(advStillOff)).toBe(ERROR_CODES.FEATURE_DISABLED);

    // 3. OFF / ON: Advances work with budgetId = NULL, Budgets blocked
    stubFlags({ ...ALL_P2_ON, PROJECT_BUDGETS_ENABLED: 'false', ADVANCES_ENABLED: 'true' });
    const advStandalone = await createAndIssueAdvanceViaApi(project, 25_000);
    expect(advStandalone.budgetId).toBeNull();
    const expLinked = await createVerifiedLinkedExpense(project, 25_000, advStandalone.id);

    // 4. Fail-closed guard: disabling ADVANCES_ENABLED while expLinked has unsettled link blocks PAID with 409
    stubFlags({ ...ALL_P2_ON, PROJECT_BUDGETS_ENABLED: 'false', ADVANCES_ENABLED: 'false' });
    const blockedPay = await payExpenseRoute(
      new Request(`${QA_ORIGIN}/api/expenses/${expLinked.id}/pay`, {
        method: 'POST',
        headers: financeSession.jsonHeaders(),
        body: JSON.stringify({
          version: expLinked.version,
          settlementConfirmation: { confirmZeroDifference: true },
        }),
      }),
      { params: Promise.resolve({ id: expLinked.id }) }
    );
    expect(blockedPay.status).toBe(409);
    expect(await readErrorCode(blockedPay)).toBe(
      P2_ERROR_CODES.ADVANCE_SETTLEMENT_ACTIVE_WHILE_FLAG_DISABLED
    );
  });
});
