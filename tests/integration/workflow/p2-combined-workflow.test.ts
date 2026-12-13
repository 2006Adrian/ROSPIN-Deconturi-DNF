import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  AdvanceSettlementMode,
  AdvanceStatus,
  Branch,
  ExpenseStatus,
  FinancialMovementType,
  NotificationType,
  PrismaClient,
} from '@prisma/client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { POST as approveAdvanceRoute } from '@/app/api/advances/[id]/approve/route';
import { POST as fullReturnAdvanceRoute } from '@/app/api/advances/[id]/full-return/route';
import { POST as issueAdvanceRoute } from '@/app/api/advances/[id]/issue/route';
import { POST as rejectAdvanceRoute } from '@/app/api/advances/[id]/reject/route';
import { POST as submitAdvanceRoute } from '@/app/api/advances/[id]/submit/route';
import { POST as approveExpenseRoute } from '@/app/api/expenses/[id]/approve/route';
import { POST as payExpenseRoute } from '@/app/api/expenses/[id]/pay/route';
import { POST as rejectExpenseRoute } from '@/app/api/expenses/[id]/reject/route';
import { POST as submitExpenseRoute } from '@/app/api/expenses/[id]/submit/route';
import { POST as verifyExpenseRoute } from '@/app/api/expenses/[id]/verify/route';
import { advanceService } from '@/modules/advances/advance.service';
import { advanceSettlementService } from '@/modules/advances/advance-settlement.service';
import { createAdvanceWorkflowHook } from '@/modules/advances/advance-workflow-hook';
import type { AuditService } from '@/modules/audit/audit.service';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import { getTodayBucharestIso } from '@/modules/budgets/budget-impact.service';
import { getBudgetBalanceInTx } from '@/modules/budgets/budget-ledger.service';
import { createBudgetWorkflowHook } from '@/modules/budgets/budget-workflow-hook';
import { expenseService } from '@/modules/expenses/expense.service';
import { ensureP2WorkflowRuntime, getWorkflowService } from '@/modules/expenses/workflow-runtime';
import { WorkflowHookRegistry } from '@/modules/workflow/hook-registry';
import { WorkflowService } from '@/modules/workflow/workflow.service';
import { AppError, ERROR_CODES, G1_ERROR_CODES, P2_ERROR_CODES } from '@/shared/contracts/errors';
import { runSeed } from '../../../prisma/seed';
import { loginAs } from '../expenses/helpers';

const describePg = process.env.DATABASE_URL ? describe : describe.skip;

const TEST_PROJECT_POOL = [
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

describe('Wave 3A static decoupling invariant (E11)', () => {
  it('src/modules/workflow/workflow.service.ts has ZERO imports from budgets, advances, or notifications', () => {
    const source = readFileSync(
      join(process.cwd(), 'src', 'modules', 'workflow', 'workflow.service.ts'),
      'utf8'
    );
    expect(source).not.toMatch(/@\/modules\/budgets/);
    expect(source).not.toMatch(/@\/modules\/advances/);
    expect(source).not.toMatch(/@\/modules\/notifications/);
    expect(source).not.toMatch(/from ['"][^'"]*budget/i);
    expect(source).not.toMatch(/from ['"][^'"]*advance/i);
    expect(source).not.toMatch(/from ['"][^'"]*notification/i);
  });
});

describePg('P2-07 Combined Budget–Advance–Expense Workflow Integration on PostgreSQL (#98)', () => {
  const db = new PrismaClient();
  const runId = randomUUID().slice(0, 8);
  const createdBudgetIds: string[] = [];
  const createdAdvanceIds: string[] = [];
  const createdExpenseIds: string[] = [];
  const createdUserIds: string[] = [];
  const testBranch = Branch.BUZAU;
  let projectCursor = 0;

  const volunteerId = `p2w-vol-${runId}`;
  const coordinatorId = `p2w-coord-${runId}`;
  const financeId = `p2w-fin-${runId}`;

  const baseUrl = 'http://localhost:3000';
  const todayIso = getTodayBucharestIso();
  const currentYear = Number(todayIso.slice(0, 4));
  const yearStart = new Date(`${currentYear}-01-01T00:00:00.000Z`);
  const yearEnd = new Date(`${currentYear}-12-31T00:00:00.000Z`);
  const validLineDate = new Date(`${todayIso}T00:00:00.000Z`);

  let volunteerViewer: AuthenticatedViewer;
  let coordinatorViewer: AuthenticatedViewer;
  let financeViewer: AuthenticatedViewer;

  beforeAll(async () => {
    await runSeed(db);
    ensureP2WorkflowRuntime();

    const makeUser = async (
      id: string,
      name: string,
      role: 'VOLUNTAR' | 'COORDONATOR_FILIALA' | 'FINANCIAR'
    ): Promise<AuthenticatedViewer> => {
      createdUserIds.push(id);
      const user = await db.user.create({
        data: {
          id,
          name,
          email: `${id}@example.com`,
          branch: testBranch,
          roles: {
            create: {
              role,
              branch: testBranch,
            },
          },
        },
        include: { roles: { select: { role: true, branch: true } } },
      });
      return {
        id: user.id,
        email: user.email,
        name: user.name,
        birthDate: user.birthDate,
        branch: user.branch,
        syntheticParentalConsentRecorded: user.syntheticParentalConsentRecorded,
        roles: user.roles.map((r) => ({ role: r.role, branch: r.branch })),
      };
    };

    [volunteerViewer, coordinatorViewer, financeViewer] = await Promise.all([
      makeUser(volunteerId, 'Voluntar Test P2', 'VOLUNTAR'),
      makeUser(coordinatorId, 'Coordonator Test P2', 'COORDONATOR_FILIALA'),
      makeUser(financeId, 'Financiar Test P2', 'FINANCIAR'),
    ]);
  });

  async function cleanupTestEntities(): Promise<void> {
    const expIds = createdExpenseIds.splice(0, createdExpenseIds.length);
    const advIds = createdAdvanceIds.splice(0, createdAdvanceIds.length);
    const budIds = createdBudgetIds.splice(0, createdBudgetIds.length);
    const entityIds = [...expIds, ...advIds, ...budIds];

    if (entityIds.length > 0) {
      await db.notification.deleteMany({ where: { entityId: { in: entityIds } } });
      await db.auditLog.deleteMany({ where: { entityId: { in: entityIds } } });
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
      await db.advanceSettlement.deleteMany({ where: { expenseId: { in: expIds } } });
      await db.expense.deleteMany({ where: { id: { in: expIds } } });
    }
    if (advIds.length > 0) {
      await db.advance.deleteMany({ where: { id: { in: advIds } } });
    }
    if (budIds.length > 0) {
      await db.projectBudget.deleteMany({ where: { id: { in: budIds } } });
    }
  }

  afterEach(async () => {
    vi.unstubAllEnvs();
    await cleanupTestEntities();
  });

  afterAll(async () => {
    try {
      await cleanupTestEntities();
      if (createdUserIds.length > 0) {
        await db.auditLog.deleteMany({ where: { actorId: { in: createdUserIds } } });
        await db.notification.deleteMany({ where: { recipientId: { in: createdUserIds } } });
        await db.user.deleteMany({ where: { id: { in: createdUserIds } } });
      }
    } finally {
      await db.$disconnect();
    }
  });

  function setFlags(flags: { budgets: boolean; advances: boolean; notifications?: boolean }): void {
    vi.stubEnv('PROJECT_BUDGETS_ENABLED', String(flags.budgets));
    vi.stubEnv('ADVANCES_ENABLED', String(flags.advances));
    vi.stubEnv('NOTIFICATIONS_ENABLED', String(flags.notifications ?? false));
  }

  async function createIsolatedProject(label?: string): Promise<{ id: string; code: string }> {
    void label;
    const code = TEST_PROJECT_POOL[projectCursor % TEST_PROJECT_POOL.length]!;
    projectCursor += 1;
    const project = await db.project.findUniqueOrThrow({
      where: { code },
      select: { id: true, code: true },
    });
    return project;
  }

  async function createBudget(
    projectId: string,
    limitMinor: number,
    periodStart = yearStart,
    periodEnd = yearEnd
  ): Promise<string> {
    const budget = await db.projectBudget.create({
      data: {
        projectId,
        branch: testBranch,
        periodStart,
        periodEnd,
        limitMinor,
        authorizationRef: `AUTH-${runId}`,
        createdById: financeId,
      },
    });
    createdBudgetIds.push(budget.id);
    return budget.id;
  }

  async function createDraftExpense(
    projectCode: string,
    amountMinor: number,
    lineDate: Date = validLineDate
  ): Promise<{ id: string; version: number }> {
    const id = `p2w-exp-${randomUUID()}`;
    createdExpenseIds.push(id);
    const created = await db.expense.create({
      data: {
        id,
        authorId: volunteerId,
        branch: testBranch,
        project: projectCode,
        totalMinor: amountMinor,
        iban: 'RO00TEST0000000000001234',
        lines: {
          create: {
            date: lineDate,
            supplier: 'Furnizor Test P2',
            documentType: 'FISCAL_RECEIPT',
            documentNumber: `BON-${runId}`,
            amountMinor,
            attachments: {
              create: {
                storageKey: `${id}.png`,
                originalName: 'bon.png',
                mimeType: 'image/png',
                sizeBytes: 256,
                sensitivityStatus: 'STANDARD',
              },
            },
          },
        },
      },
    });
    return { id: created.id, version: created.version };
  }

  async function postAuthed(
    userId: string,
    path: string,
    body: unknown,
    handler: (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>,
    id: string
  ): Promise<{ status: number; json: Record<string, unknown> }> {
    const auth = await loginAs(userId);
    const req = new Request(`${baseUrl}${path}`, {
      method: 'POST',
      headers: auth.jsonHeaders(true),
      body: JSON.stringify(body),
    });
    const res = await handler(req, { params: Promise.resolve({ id }) });
    const json = (await res.json()) as Record<string, unknown>;
    return { status: res.status, json };
  }

  async function createSubmittedIssuedAdvance(
    projectCode: string,
    requestedMinor: number,
    options: { overspendJustification?: string } = {}
  ): Promise<{ id: string; version: number; budgetId: string | null }> {
    const created = await advanceService.createAdvance(volunteerViewer, {
      project: projectCode,
      branch: testBranch,
      requestedMinor,
      purpose: `Materiale activitate ${projectCode}`,
    });
    createdAdvanceIds.push(created.advance.id);

    const sub = await postAuthed(
      volunteerId,
      `/api/advances/${created.advance.id}/submit`,
      { version: created.advance.version },
      submitAdvanceRoute,
      created.advance.id
    );
    expect(sub.status).toBe(200);
    const subAdv = sub.json.advance as { version: number };

    const app = await postAuthed(
      coordinatorId,
      `/api/advances/${created.advance.id}/approve`,
      {
        version: subAdv.version,
        ...(options.overspendJustification
          ? { overspendJustification: options.overspendJustification }
          : {}),
      },
      approveAdvanceRoute,
      created.advance.id
    );
    expect(app.status).toBe(200);
    const appAdv = app.json.advance as { version: number; budgetId: string | null };

    const iss = await postAuthed(
      financeId,
      `/api/advances/${created.advance.id}/issue`,
      {
        version: appAdv.version,
        issuedMinor: requestedMinor,
        transactionDate: todayIso,
        reference: `OP-ADV-${runId}`,
      },
      issueAdvanceRoute,
      created.advance.id
    );
    expect(iss.status).toBe(200);
    const issAdv = iss.json.advance as { id: string; version: number; budgetId: string | null };
    return issAdv;
  }

  it('Flag combination 1 (OFF/OFF): ordinary expense lifecycle works with zero budget entries', async () => {
    setFlags({ budgets: false, advances: false, notifications: false });
    const proj = await createIsolatedProject('OFF_OFF');
    const budgetId = await createBudget(proj.id, 100_000);
    const exp = await createDraftExpense(proj.code, 25_000);

    const s = await postAuthed(
      volunteerId,
      `/api/expenses/${exp.id}/submit`,
      { version: exp.version },
      submitExpenseRoute,
      exp.id
    );
    expect(s.status).toBe(200);
    const a = await postAuthed(
      coordinatorId,
      `/api/expenses/${exp.id}/approve`,
      { version: (s.json.expense as { version: number }).version },
      approveExpenseRoute,
      exp.id
    );
    expect(a.status).toBe(200);
    const v = await postAuthed(
      financeId,
      `/api/expenses/${exp.id}/verify`,
      { version: (a.json.expense as { version: number }).version },
      verifyExpenseRoute,
      exp.id
    );
    expect(v.status).toBe(200);
    const p = await postAuthed(
      financeId,
      `/api/expenses/${exp.id}/pay`,
      { version: (v.json.expense as { version: number }).version },
      payExpenseRoute,
      exp.id
    );
    expect(p.status).toBe(200);

    const row = await db.expense.findUniqueOrThrow({ where: { id: exp.id } });
    expect(row.status).toBe(ExpenseStatus.PAID);
    expect(row.budgetId).toBeNull();
    const entries = await db.budgetEntry.findMany({ where: { budgetId } });
    expect(entries).toHaveLength(0);
  });

  it('Flag combination 2 (ON/OFF): ordinary expense reserve, reject-release, re-approve, pay + NOT_CONFIGURED unblocked', async () => {
    setFlags({ budgets: true, advances: false, notifications: true });
    const proj = await createIsolatedProject('ON_OFF');
    const budgetId = await createBudget(proj.id, 100_000);
    const exp = await createDraftExpense(proj.code, 40_000);

    // Submit -> Approve -> reserves 400 RON
    const s1 = await postAuthed(
      volunteerId,
      `/api/expenses/${exp.id}/submit`,
      { version: exp.version },
      submitExpenseRoute,
      exp.id
    );
    const a1 = await postAuthed(
      coordinatorId,
      `/api/expenses/${exp.id}/approve`,
      { version: (s1.json.expense as { version: number }).version },
      approveExpenseRoute,
      exp.id
    );
    expect(a1.status).toBe(200);
    let bal = await getBudgetBalanceInTx(db, budgetId);
    expect(bal).toMatchObject({
      reservedMinor: 40_000,
      spentMinor: 0,
      advanceMinor: 0,
      availableMinor: 60_000,
    });

    // Reject from APPROVED -> releases 400 RON
    const r1 = await postAuthed(
      financeId,
      `/api/expenses/${exp.id}/reject`,
      {
        version: (a1.json.expense as { version: number }).version,
        reason: 'Necesită clarificare bon fiscal.',
      },
      rejectExpenseRoute,
      exp.id
    );
    expect(r1.status).toBe(200);
    bal = await getBudgetBalanceInTx(db, budgetId);
    expect(bal).toMatchObject({ reservedMinor: 0, spentMinor: 0, availableMinor: 100_000 });

    // Resubmit -> Re-approve -> Verify -> Pay (zero double-counting!)
    const s2 = await postAuthed(
      volunteerId,
      `/api/expenses/${exp.id}/submit`,
      { version: (r1.json.expense as { version: number }).version },
      submitExpenseRoute,
      exp.id
    );
    const a2 = await postAuthed(
      coordinatorId,
      `/api/expenses/${exp.id}/approve`,
      { version: (s2.json.expense as { version: number }).version },
      approveExpenseRoute,
      exp.id
    );
    expect(a2.status).toBe(200);
    bal = await getBudgetBalanceInTx(db, budgetId);
    expect(bal).toMatchObject({ reservedMinor: 40_000, spentMinor: 0, availableMinor: 60_000 });

    const v2 = await postAuthed(
      financeId,
      `/api/expenses/${exp.id}/verify`,
      { version: (a2.json.expense as { version: number }).version },
      verifyExpenseRoute,
      exp.id
    );
    const p2 = await postAuthed(
      financeId,
      `/api/expenses/${exp.id}/pay`,
      { version: (v2.json.expense as { version: number }).version },
      payExpenseRoute,
      exp.id
    );
    expect(p2.status).toBe(200);
    bal = await getBudgetBalanceInTx(db, budgetId);
    expect(bal).toMatchObject({ reservedMinor: 0, spentMinor: 40_000, availableMinor: 60_000 });

    // NOT_CONFIGURED project must NOT block ordinary expense workflow
    const unconfiguredProj = await createIsolatedProject('NOT_CFG');
    const expUn = await createDraftExpense(unconfiguredProj.code, 15_000);
    const su = await postAuthed(
      volunteerId,
      `/api/expenses/${expUn.id}/submit`,
      { version: expUn.version },
      submitExpenseRoute,
      expUn.id
    );
    const au = await postAuthed(
      coordinatorId,
      `/api/expenses/${expUn.id}/approve`,
      { version: (su.json.expense as { version: number }).version },
      approveExpenseRoute,
      expUn.id
    );
    expect(au.status).toBe(200);
    const unRow = await db.expense.findUniqueOrThrow({ where: { id: expUn.id } });
    expect(unRow.budgetId).toBeNull();
  });

  it('Flag combination 3 (OFF/ON): advance + linked expense settle cleanly with zero budget entries', async () => {
    setFlags({ budgets: false, advances: true, notifications: false });
    const proj = await createIsolatedProject('OFF_ON');
    const budgetId = await createBudget(proj.id, 100_000);
    const adv = await createSubmittedIssuedAdvance(proj.code, 30_000);
    expect(adv.budgetId).toBeNull();

    const exp = await createDraftExpense(proj.code, 45_000);
    const link = await advanceSettlementService.linkAdvanceToExpense(volunteerViewer, exp.id, {
      advanceId: adv.id,
      expenseVersion: exp.version,
    });

    const s = await postAuthed(
      volunteerId,
      `/api/expenses/${exp.id}/submit`,
      { version: link.expenseVersion },
      submitExpenseRoute,
      exp.id
    );
    const a = await postAuthed(
      coordinatorId,
      `/api/expenses/${exp.id}/approve`,
      { version: (s.json.expense as { version: number }).version },
      approveExpenseRoute,
      exp.id
    );
    const v = await postAuthed(
      financeId,
      `/api/expenses/${exp.id}/verify`,
      { version: (a.json.expense as { version: number }).version },
      verifyExpenseRoute,
      exp.id
    );
    const p = await postAuthed(
      financeId,
      `/api/expenses/${exp.id}/pay`,
      {
        version: (v.json.expense as { version: number }).version,
        settlementConfirmation: {
          transactionDate: todayIso,
          reference: `OP-DIFF-${runId}`,
        },
      },
      payExpenseRoute,
      exp.id
    );
    expect(p.status).toBe(200);

    const advRow = await db.advance.findUniqueOrThrow({ where: { id: adv.id } });
    expect(advRow.status).toBe(AdvanceStatus.SETTLED);
    expect(advRow.budgetId).toBeNull();
    expect(await db.budgetEntry.count({ where: { budgetId } })).toBe(0);
  });

  it('Flag combination 4 (ON/ON): exact canonical 1000/300/450 proof (700 -> 550 -> 550) without double counting', async () => {
    setFlags({ budgets: true, advances: true, notifications: true });
    const proj = await createIsolatedProject('CANON');
    const budgetId = await createBudget(proj.id, 100_000); // 1,000 RON

    // 1. Advance 300 RON: APPROVED -> R=300, avail=700; ISSUED -> R=0, A=300, avail=700
    const createdAdv = await advanceService.createAdvance(volunteerViewer, {
      project: proj.code,
      branch: testBranch,
      requestedMinor: 30_000,
      purpose: 'Avans canonic 300 RON',
    });
    createdAdvanceIds.push(createdAdv.advance.id);

    const advSub = await postAuthed(
      volunteerId,
      `/api/advances/${createdAdv.advance.id}/submit`,
      { version: createdAdv.advance.version },
      submitAdvanceRoute,
      createdAdv.advance.id
    );
    const advApp = await postAuthed(
      coordinatorId,
      `/api/advances/${createdAdv.advance.id}/approve`,
      { version: (advSub.json.advance as { version: number }).version },
      approveAdvanceRoute,
      createdAdv.advance.id
    );
    expect(advApp.status).toBe(200);
    expect(await getBudgetBalanceInTx(db, budgetId)).toMatchObject({
      limitMinor: 100_000,
      reservedMinor: 30_000,
      spentMinor: 0,
      advanceMinor: 0,
      availableMinor: 70_000,
    });

    const advIss = await postAuthed(
      financeId,
      `/api/advances/${createdAdv.advance.id}/issue`,
      {
        version: (advApp.json.advance as { version: number }).version,
        issuedMinor: 30_000,
        transactionDate: todayIso,
        reference: `OP-CANON-ISS-${runId}`,
      },
      issueAdvanceRoute,
      createdAdv.advance.id
    );
    expect(advIss.status).toBe(200);
    expect(await getBudgetBalanceInTx(db, budgetId)).toMatchObject({
      limitMinor: 100_000,
      reservedMinor: 0,
      spentMinor: 0,
      advanceMinor: 30_000,
      availableMinor: 70_000,
    });

    // 2. Linked Expense 450 RON: APPROVED -> R=150 (only max(450-300,0)!), A=300, S=0, avail=550
    const exp = await createDraftExpense(proj.code, 45_000);
    const link = await advanceSettlementService.linkAdvanceToExpense(volunteerViewer, exp.id, {
      advanceId: createdAdv.advance.id,
      expenseVersion: exp.version,
    });
    const expSub = await postAuthed(
      volunteerId,
      `/api/expenses/${exp.id}/submit`,
      { version: link.expenseVersion },
      submitExpenseRoute,
      exp.id
    );
    const expApp = await postAuthed(
      coordinatorId,
      `/api/expenses/${exp.id}/approve`,
      { version: (expSub.json.expense as { version: number }).version },
      approveExpenseRoute,
      exp.id
    );
    expect(expApp.status).toBe(200);
    expect(await getBudgetBalanceInTx(db, budgetId)).toMatchObject({
      limitMinor: 100_000,
      reservedMinor: 15_000,
      spentMinor: 0,
      advanceMinor: 30_000,
      availableMinor: 55_000,
    });

    // 3. Reject linked expense from APPROVED -> releases ONLY R=150, keeps A=300 untouched!
    const expRej = await postAuthed(
      financeId,
      `/api/expenses/${exp.id}/reject`,
      {
        version: (expApp.json.expense as { version: number }).version,
        reason: 'Refă descrierea liniei de cheltuială.',
      },
      rejectExpenseRoute,
      exp.id
    );
    expect(expRej.status).toBe(200);
    expect(await getBudgetBalanceInTx(db, budgetId)).toMatchObject({
      limitMinor: 100_000,
      reservedMinor: 0,
      spentMinor: 0,
      advanceMinor: 30_000,
      availableMinor: 70_000,
    });

    // 4. Unlink + relink in REJECTED, resubmit, re-approve -> still R=150, A=300, avail=550
    const unlink = await advanceSettlementService.unlinkAdvanceFromExpense(
      volunteerViewer,
      exp.id,
      { expenseVersion: (expRej.json.expense as { version: number }).version }
    );
    const relink = await advanceSettlementService.linkAdvanceToExpense(volunteerViewer, exp.id, {
      advanceId: createdAdv.advance.id,
      expenseVersion: unlink.expenseVersion,
    });
    const expSub2 = await postAuthed(
      volunteerId,
      `/api/expenses/${exp.id}/submit`,
      { version: relink.expenseVersion },
      submitExpenseRoute,
      exp.id
    );
    const expApp2 = await postAuthed(
      coordinatorId,
      `/api/expenses/${exp.id}/approve`,
      { version: (expSub2.json.expense as { version: number }).version },
      approveExpenseRoute,
      exp.id
    );
    expect(expApp2.status).toBe(200);
    expect(await getBudgetBalanceInTx(db, budgetId)).toMatchObject({
      reservedMinor: 15_000,
      spentMinor: 0,
      advanceMinor: 30_000,
      availableMinor: 55_000,
    });

    // 5. Verify -> Pay WITHOUT settlementConfirmation -> 409 SETTLEMENT_CONFIRMATION_REQUIRED
    const expVer = await postAuthed(
      financeId,
      `/api/expenses/${exp.id}/verify`,
      { version: (expApp2.json.expense as { version: number }).version },
      verifyExpenseRoute,
      exp.id
    );
    const verVersion = (expVer.json.expense as { version: number }).version;
    const payMissing = await postAuthed(
      financeId,
      `/api/expenses/${exp.id}/pay`,
      { version: verVersion },
      payExpenseRoute,
      exp.id
    );
    expect(payMissing.status).toBe(409);
    expect((payMissing.json.error as { code: string }).code).toBe(
      G1_ERROR_CODES.SETTLEMENT_CONFIRMATION_REQUIRED
    );

    // 6. Pay WITH settlementConfirmation -> A=0, R=0, S=450, avail=550; Expense.totalMinor stays gross 450
    const payOk = await postAuthed(
      financeId,
      `/api/expenses/${exp.id}/pay`,
      {
        version: verVersion,
        settlementConfirmation: {
          transactionDate: todayIso,
          reference: `OP-CANON-DIFF-${runId}`,
        },
      },
      payExpenseRoute,
      exp.id
    );
    expect(payOk.status).toBe(200);
    expect(await getBudgetBalanceInTx(db, budgetId)).toMatchObject({
      limitMinor: 100_000,
      reservedMinor: 0,
      spentMinor: 45_000,
      advanceMinor: 0,
      availableMinor: 55_000,
    });

    const [settledExpense, settledAdvance, movements, notifs] = await Promise.all([
      db.expense.findUniqueOrThrow({ where: { id: exp.id } }),
      db.advance.findUniqueOrThrow({ where: { id: createdAdv.advance.id } }),
      db.financialMovement.findMany({ where: { advanceId: createdAdv.advance.id } }),
      db.notification.findMany({ where: { entityId: createdAdv.advance.id } }),
    ]);
    expect(settledExpense.totalMinor).toBe(45_000);
    expect(settledExpense.budgetId).toBe(budgetId);
    expect(settledAdvance.status).toBe(AdvanceStatus.SETTLED);
    expect(movements.map((m) => m.movementType).sort()).toEqual([
      FinancialMovementType.ADVANCE_ADDITIONAL_REIMBURSEMENT,
      FinancialMovementType.ADVANCE_ISSUED,
    ]);
    expect(notifs.some((n) => n.type === NotificationType.ADVANCE_SETTLED)).toBe(true);
  });

  it('All 4 Settlement Scenarios with budgets ON (Scenario 1, 2 zero-movement, 3 surplus-return, 4 full-return)', async () => {
    setFlags({ budgets: true, advances: true, notifications: true });

    // Scenario 2: A = 500, E = 500 -> zero settlement movement, S = 500, A = 0, avail = 500
    const p2 = await createIsolatedProject('SCEN2');
    const b2 = await createBudget(p2.id, 100_000);
    const adv2 = await createSubmittedIssuedAdvance(p2.code, 50_000);
    const exp2 = await createDraftExpense(p2.code, 50_000);
    const l2 = await advanceSettlementService.linkAdvanceToExpense(volunteerViewer, exp2.id, {
      advanceId: adv2.id,
      expenseVersion: exp2.version,
    });
    const s2 = await postAuthed(
      volunteerId,
      `/api/expenses/${exp2.id}/submit`,
      { version: l2.expenseVersion },
      submitExpenseRoute,
      exp2.id
    );
    const a2 = await postAuthed(
      coordinatorId,
      `/api/expenses/${exp2.id}/approve`,
      { version: (s2.json.expense as { version: number }).version },
      approveExpenseRoute,
      exp2.id
    );
    expect(a2.status).toBe(200);
    expect(await getBudgetBalanceInTx(db, b2)).toMatchObject({
      reservedMinor: 0,
      advanceMinor: 50_000,
      availableMinor: 50_000,
    });
    const v2 = await postAuthed(
      financeId,
      `/api/expenses/${exp2.id}/verify`,
      { version: (a2.json.expense as { version: number }).version },
      verifyExpenseRoute,
      exp2.id
    );
    const pay2 = await postAuthed(
      financeId,
      `/api/expenses/${exp2.id}/pay`,
      {
        version: (v2.json.expense as { version: number }).version,
        settlementConfirmation: { confirmZeroDifference: true },
      },
      payExpenseRoute,
      exp2.id
    );
    expect(pay2.status).toBe(200);
    expect(await getBudgetBalanceInTx(db, b2)).toMatchObject({
      reservedMinor: 0,
      spentMinor: 50_000,
      advanceMinor: 0,
      availableMinor: 50_000,
    });
    const mov2 = await db.financialMovement.findMany({ where: { advanceId: adv2.id } });
    expect(mov2).toHaveLength(1); // ONLY ADVANCE_ISSUED — zero fake settlement transfer!

    // Scenario 3: A = 500, E = 350 -> 150 RON surplus returned -> S = 350, A = 0, avail = 650
    const p3 = await createIsolatedProject('SCEN3');
    const b3 = await createBudget(p3.id, 100_000);
    const adv3 = await createSubmittedIssuedAdvance(p3.code, 50_000);
    const exp3 = await createDraftExpense(p3.code, 35_000);
    const l3 = await advanceSettlementService.linkAdvanceToExpense(volunteerViewer, exp3.id, {
      advanceId: adv3.id,
      expenseVersion: exp3.version,
    });
    const s3 = await postAuthed(
      volunteerId,
      `/api/expenses/${exp3.id}/submit`,
      { version: l3.expenseVersion },
      submitExpenseRoute,
      exp3.id
    );
    const a3 = await postAuthed(
      coordinatorId,
      `/api/expenses/${exp3.id}/approve`,
      { version: (s3.json.expense as { version: number }).version },
      approveExpenseRoute,
      exp3.id
    );
    const v3 = await postAuthed(
      financeId,
      `/api/expenses/${exp3.id}/verify`,
      { version: (a3.json.expense as { version: number }).version },
      verifyExpenseRoute,
      exp3.id
    );
    const pay3 = await postAuthed(
      financeId,
      `/api/expenses/${exp3.id}/pay`,
      {
        version: (v3.json.expense as { version: number }).version,
        settlementConfirmation: {
          transactionDate: todayIso,
          reference: `OP-RET-${runId}`,
        },
      },
      payExpenseRoute,
      exp3.id
    );
    expect(pay3.status).toBe(200);
    expect(await getBudgetBalanceInTx(db, b3)).toMatchObject({
      reservedMinor: 0,
      spentMinor: 35_000,
      advanceMinor: 0,
      availableMinor: 65_000,
    });
    const mov3 = await db.financialMovement.findMany({ where: { advanceId: adv3.id } });
    expect(mov3.some((m) => m.movementType === FinancialMovementType.ADVANCE_SURPLUS_RETURN)).toBe(
      true
    );

    // Scenario 4: A = 500, activity cancelled -> full-return -> -A, R=0, S=0, avail=1000, ZERO fictitious Expense
    const p4 = await createIsolatedProject('SCEN4');
    const b4 = await createBudget(p4.id, 100_000);
    const adv4 = await createSubmittedIssuedAdvance(p4.code, 50_000);
    expect(await getBudgetBalanceInTx(db, b4)).toMatchObject({
      advanceMinor: 50_000,
      availableMinor: 50_000,
    });
    const fr = await postAuthed(
      financeId,
      `/api/advances/${adv4.id}/full-return`,
      {
        version: adv4.version,
        transactionDate: todayIso,
        reference: `OP-FULLRET-${runId}`,
      },
      fullReturnAdvanceRoute,
      adv4.id
    );
    expect(fr.status).toBe(200);
    expect(await getBudgetBalanceInTx(db, b4)).toMatchObject({
      reservedMinor: 0,
      spentMinor: 0,
      advanceMinor: 0,
      availableMinor: 100_000,
    });
    const s4Row = await db.advanceSettlement.findFirstOrThrow({ where: { advanceId: adv4.id } });
    expect(s4Row.mode).toBe(AdvanceSettlementMode.FULL_RETURN_WITHOUT_EXPENSE);
    expect(s4Row.expenseId).toBeNull();
  });

  it('#98 edge case: Advance.budgetId = NULL linked to Expense in configured budget reserves/spends full E without negative A', async () => {
    const proj = await createIsolatedProject('NULL_ADV_B');
    // 1. Advance 300 RON approved & issued with NO budget configured yet
    setFlags({ budgets: true, advances: true, notifications: false });
    const adv = await createSubmittedIssuedAdvance(proj.code, 30_000);
    expect(adv.budgetId).toBeNull();

    // 2. Budget 1,000 RON configured afterwards
    const budgetId = await createBudget(proj.id, 100_000);

    // 3. Linked Expense 450 RON approved -> reserves full 450 RON (avail = 550, NOT 850!)
    const exp = await createDraftExpense(proj.code, 45_000);
    const link = await advanceSettlementService.linkAdvanceToExpense(volunteerViewer, exp.id, {
      advanceId: adv.id,
      expenseVersion: exp.version,
    });
    const s = await postAuthed(
      volunteerId,
      `/api/expenses/${exp.id}/submit`,
      { version: link.expenseVersion },
      submitExpenseRoute,
      exp.id
    );
    const a = await postAuthed(
      coordinatorId,
      `/api/expenses/${exp.id}/approve`,
      { version: (s.json.expense as { version: number }).version },
      approveExpenseRoute,
      exp.id
    );
    expect(a.status).toBe(200);
    expect(await getBudgetBalanceInTx(db, budgetId)).toMatchObject({
      reservedMinor: 45_000,
      spentMinor: 0,
      advanceMinor: 0,
      availableMinor: 55_000,
    });

    // 4. Paid -> R = 0, A = 0 (NEVER -300!), S = 450, avail = 550; Advance still reconciled 300/450/150
    const v = await postAuthed(
      financeId,
      `/api/expenses/${exp.id}/verify`,
      { version: (a.json.expense as { version: number }).version },
      verifyExpenseRoute,
      exp.id
    );
    const p = await postAuthed(
      financeId,
      `/api/expenses/${exp.id}/pay`,
      {
        version: (v.json.expense as { version: number }).version,
        settlementConfirmation: {
          transactionDate: todayIso,
          reference: `OP-NULLB-${runId}`,
        },
      },
      payExpenseRoute,
      exp.id
    );
    expect(p.status).toBe(200);
    expect(await getBudgetBalanceInTx(db, budgetId)).toMatchObject({
      reservedMinor: 0,
      spentMinor: 45_000,
      advanceMinor: 0,
      availableMinor: 55_000,
    });
    const settlement = await db.advanceSettlement.findFirstOrThrow({
      where: { advanceId: adv.id, unlinkedAt: null },
    });
    expect(settlement.issuedMinor).toBe(30_000);
    expect(settlement.justifiedMinor).toBe(45_000);
    expect(settlement.dueToVolunteerMinor).toBe(15_000);
  });

  it('Advance APPROVED -> REJECTED releases R; cross-period & expired-period immutability keeps Advance.budgetId', async () => {
    setFlags({ budgets: true, advances: true, notifications: false });

    // A. Advance APPROVED -> REJECTED before issuance releases R
    const projA = await createIsolatedProject('ADV_REJ');
    const budgetA = await createBudget(projA.id, 100_000);
    const advRej = await advanceService.createAdvance(volunteerViewer, {
      project: projA.code,
      branch: testBranch,
      requestedMinor: 40_000,
      purpose: 'Avans de respins înainte de emitere',
    });
    createdAdvanceIds.push(advRej.advance.id);
    const rSub = await postAuthed(
      volunteerId,
      `/api/advances/${advRej.advance.id}/submit`,
      { version: advRej.advance.version },
      submitAdvanceRoute,
      advRej.advance.id
    );
    const rApp = await postAuthed(
      coordinatorId,
      `/api/advances/${advRej.advance.id}/approve`,
      { version: (rSub.json.advance as { version: number }).version },
      approveAdvanceRoute,
      advRej.advance.id
    );
    expect(await getBudgetBalanceInTx(db, budgetA)).toMatchObject({
      reservedMinor: 40_000,
      availableMinor: 60_000,
    });
    const rReject = await postAuthed(
      financeId,
      `/api/advances/${advRej.advance.id}/reject`,
      {
        version: (rApp.json.advance as { version: number }).version,
        reason: 'Activitatea a fost amânată.',
      },
      rejectAdvanceRoute,
      advRej.advance.id
    );
    expect(rReject.status).toBe(200);
    expect(await getBudgetBalanceInTx(db, budgetA)).toMatchObject({
      reservedMinor: 0,
      advanceMinor: 0,
      availableMinor: 100_000,
    });

    // B. Cross-period & expired-period immutability:
    // Advance bound to Period 1 (past/expired), Expense line date in Period 2 (current year)
    const projP = await createIsolatedProject('PERIOD');
    const period1Start = new Date(`${currentYear - 1}-01-01T00:00:00.000Z`);
    const period1End = new Date(`${currentYear - 1}-12-31T00:00:00.000Z`);
    const budget1 = await createBudget(projP.id, 100_000, period1Start, period1End);
    const budget2 = await createBudget(projP.id, 100_000, yearStart, yearEnd);

    // Seed an ISSUED advance bound to expired Period 1 with +300 in A
    const expiredAdvId = `p2w-expadv-${randomUUID()}`;
    createdAdvanceIds.push(expiredAdvId);
    await db.advance.create({
      data: {
        id: expiredAdvId,
        authorId: volunteerId,
        branch: testBranch,
        project: projP.code,
        budgetId: budget1,
        requestedMinor: 30_000,
        issuedMinor: 30_000,
        purpose: 'Avans din perioada expirată',
        status: AdvanceStatus.ISSUED,
        version: 4,
        approvedAt: period1End,
        approvedById: coordinatorId,
        issuedAt: period1End,
        issuedTransactionDate: period1End,
        issuedReference: 'OP-OLD',
        issuedById: financeId,
        settlementDueDate: validLineDate,
      },
    });
    await db.budgetEntry.create({
      data: {
        budgetId: budget1,
        sourceType: 'ADVANCE',
        sourceId: expiredAdvId,
        sourceVersion: 4,
        kind: 'ADVANCE_ISSUE',
        reservedDeltaMinor: 0,
        spentDeltaMinor: 0,
        advanceDeltaMinor: 30_000,
        idempotencyKey: `seed-expadv:${expiredAdvId}:issue`,
        actorId: financeId,
      },
    });

    // Linked Expense with line date in Period 2 MUST bind & settle on Period 1 (budget1), leaving budget2 untouched!
    const expP = await createDraftExpense(projP.code, 45_000, validLineDate);
    const lP = await advanceSettlementService.linkAdvanceToExpense(volunteerViewer, expP.id, {
      advanceId: expiredAdvId,
      expenseVersion: expP.version,
    });
    const sP = await postAuthed(
      volunteerId,
      `/api/expenses/${expP.id}/submit`,
      { version: lP.expenseVersion },
      submitExpenseRoute,
      expP.id
    );
    const aP = await postAuthed(
      coordinatorId,
      `/api/expenses/${expP.id}/approve`,
      { version: (sP.json.expense as { version: number }).version },
      approveExpenseRoute,
      expP.id
    );
    expect(aP.status).toBe(200);
    const vP = await postAuthed(
      financeId,
      `/api/expenses/${expP.id}/verify`,
      { version: (aP.json.expense as { version: number }).version },
      verifyExpenseRoute,
      expP.id
    );
    const payP = await postAuthed(
      financeId,
      `/api/expenses/${expP.id}/pay`,
      {
        version: (vP.json.expense as { version: number }).version,
        settlementConfirmation: {
          transactionDate: todayIso,
          reference: `OP-EXPPERIOD-${runId}`,
        },
      },
      payExpenseRoute,
      expP.id
    );
    expect(payP.status).toBe(200);

    expect(await getBudgetBalanceInTx(db, budget1)).toMatchObject({
      reservedMinor: 0,
      advanceMinor: 0,
      spentMinor: 45_000,
      availableMinor: 55_000,
    });
    expect(await getBudgetBalanceInTx(db, budget2)).toMatchObject({
      reservedMinor: 0,
      advanceMinor: 0,
      spentMinor: 0,
      availableMinor: 100_000,
    });
  });

  it('Overspend WARN_ONLY justification, fail-closed flag disable, PATCH project block & DELETE history block', async () => {
    setFlags({ budgets: true, advances: true, notifications: true });
    const proj = await createIsolatedProject('GUARDS');
    const budgetId = await createBudget(proj.id, 20_000); // 200 RON budget

    // 1. Overspend on Advance: 409 without justification, 200 OK WITH justification (never auto-rejected!)
    const overAdv = await advanceService.createAdvance(volunteerViewer, {
      project: proj.code,
      branch: testBranch,
      requestedMinor: 30_000, // 300 RON > 200 RON
      purpose: 'Avans peste buget',
    });
    createdAdvanceIds.push(overAdv.advance.id);
    const os = await postAuthed(
      volunteerId,
      `/api/advances/${overAdv.advance.id}/submit`,
      { version: overAdv.advance.version },
      submitAdvanceRoute,
      overAdv.advance.id
    );
    const oaFail = await postAuthed(
      coordinatorId,
      `/api/advances/${overAdv.advance.id}/approve`,
      { version: (os.json.advance as { version: number }).version },
      approveAdvanceRoute,
      overAdv.advance.id
    );
    expect(oaFail.status).toBe(409);
    expect((oaFail.json.error as { code: string }).code).toBe(
      P2_ERROR_CODES.OVERSPEND_JUSTIFICATION_REQUIRED
    );

    const oaOk = await postAuthed(
      coordinatorId,
      `/api/advances/${overAdv.advance.id}/approve`,
      {
        version: (os.json.advance as { version: number }).version,
        overspendJustification: 'Urgență operațională aprobată de coordonator.',
      },
      approveAdvanceRoute,
      overAdv.advance.id
    );
    expect(oaOk.status).toBe(200);
    expect(await getBudgetBalanceInTx(db, budgetId)).toMatchObject({
      reservedMinor: 30_000,
      availableMinor: -10_000,
    });
    const budgetAlerts = await db.notification.findMany({
      where: { entity: 'ProjectBudget', entityId: budgetId },
    });
    expect(budgetAlerts.some((n) => n.type === NotificationType.BUDGET_OVERSPEND_ALERT)).toBe(true);

    // Issue the advance
    const oi = await postAuthed(
      financeId,
      `/api/advances/${overAdv.advance.id}/issue`,
      {
        version: (oaOk.json.advance as { version: number }).version,
        issuedMinor: 30_000,
        transactionDate: todayIso,
        reference: `OP-OVER-${runId}`,
      },
      issueAdvanceRoute,
      overAdv.advance.id
    );
    expect(oi.status).toBe(200);

    // 2. Overspend on Expense (350 > 300 advance -> +50 delta pushes avail -100 -> -150)
    const exp = await createDraftExpense(proj.code, 35_000);
    const link = await advanceSettlementService.linkAdvanceToExpense(volunteerViewer, exp.id, {
      advanceId: overAdv.advance.id,
      expenseVersion: exp.version,
    });

    // 3. PATCH Expense.project while actively linked -> 409 ADVANCE_ALREADY_LINKED
    const otherProj = await createIsolatedProject('OTHER');
    await expect(
      expenseService.update(volunteerViewer, exp.id, {
        version: link.expenseVersion,
        project: otherProj.code,
      })
    ).rejects.toMatchObject({
      status: 409,
      code: ERROR_CODES.ADVANCE_ALREADY_LINKED,
    });

    // Submit & approve expense: 409 without justification, 200 WITH justification
    const es = await postAuthed(
      volunteerId,
      `/api/expenses/${exp.id}/submit`,
      { version: link.expenseVersion },
      submitExpenseRoute,
      exp.id
    );
    const eaFail = await postAuthed(
      coordinatorId,
      `/api/expenses/${exp.id}/approve`,
      { version: (es.json.expense as { version: number }).version },
      approveExpenseRoute,
      exp.id
    );
    expect(eaFail.status).toBe(409);
    expect((eaFail.json.error as { code: string }).code).toBe(
      P2_ERROR_CODES.OVERSPEND_JUSTIFICATION_REQUIRED
    );
    const eaOk = await postAuthed(
      coordinatorId,
      `/api/expenses/${exp.id}/approve`,
      {
        version: (es.json.expense as { version: number }).version,
        overspendJustification: 'Diferență justificată de transport.',
      },
      approveExpenseRoute,
      exp.id
    );
    expect(eaOk.status).toBe(200);
    const expVer = await postAuthed(
      financeId,
      `/api/expenses/${exp.id}/verify`,
      { version: (eaOk.json.expense as { version: number }).version },
      verifyExpenseRoute,
      exp.id
    );

    // 4. Fail-closed flag safety: disable ADVANCES_ENABLED while active unsettled link exists -> 409
    setFlags({ budgets: true, advances: false, notifications: false });
    const payBlocked = await postAuthed(
      financeId,
      `/api/expenses/${exp.id}/pay`,
      {
        version: (expVer.json.expense as { version: number }).version,
        settlementConfirmation: {
          transactionDate: todayIso,
          reference: `OP-BLOCKED-${runId}`,
        },
      },
      payExpenseRoute,
      exp.id
    );
    expect(payBlocked.status).toBe(409);
    expect((payBlocked.json.error as { code: string }).code).toBe(
      P2_ERROR_CODES.ADVANCE_SETTLEMENT_ACTIVE_WHILE_FLAG_DISABLED
    );

    // 5. Draft DELETE with historical unlinked AdvanceSettlement -> 409 EXPENSE_HAS_ADVANCE_HISTORY (never 500)
    setFlags({ budgets: true, advances: true, notifications: false });
    const histProj = await createIsolatedProject('HIST');
    const histAdv = await createSubmittedIssuedAdvance(histProj.code, 10_000);
    const histExp = await createDraftExpense(histProj.code, 10_000);
    // Remove attachments so storage guard doesn't trigger before FK guard
    await db.attachment.deleteMany({ where: { expenseLine: { expenseId: histExp.id } } });
    const hLink = await advanceSettlementService.linkAdvanceToExpense(volunteerViewer, histExp.id, {
      advanceId: histAdv.id,
      expenseVersion: histExp.version,
    });
    const hUnlink = await advanceSettlementService.unlinkAdvanceFromExpense(
      volunteerViewer,
      histExp.id,
      { expenseVersion: hLink.expenseVersion }
    );
    await expect(
      expenseService.remove(volunteerViewer, histExp.id, hUnlink.expenseVersion)
    ).rejects.toMatchObject({
      status: 409,
      code: P2_ERROR_CODES.EXPENSE_HAS_ADVANCE_HISTORY,
    });
  });

  it('Concurrency races (approve+approve, pay+pay, pay+full-return) and fault-injected AuditLog rollback (E14)', async () => {
    setFlags({ budgets: true, advances: true, notifications: false });

    // A. Concurrent approve + approve on same expense: strictly 1 succeeds, 1 gets 409, zero duplicate BudgetEntry
    const projC1 = await createIsolatedProject('CONC_APP');
    const budgetC1 = await createBudget(projC1.id, 100_000);
    const expC1 = await createDraftExpense(projC1.code, 25_000);
    const subC1 = await postAuthed(
      volunteerId,
      `/api/expenses/${expC1.id}/submit`,
      { version: expC1.version },
      submitExpenseRoute,
      expC1.id
    );
    const submittedVer = (subC1.json.expense as { version: number }).version;
    const [appR1, appR2] = await Promise.all([
      postAuthed(
        coordinatorId,
        `/api/expenses/${expC1.id}/approve`,
        { version: submittedVer },
        approveExpenseRoute,
        expC1.id
      ),
      postAuthed(
        coordinatorId,
        `/api/expenses/${expC1.id}/approve`,
        { version: submittedVer },
        approveExpenseRoute,
        expC1.id
      ),
    ]);
    expect([appR1.status, appR2.status].sort()).toEqual([200, 409]);
    expect(await getBudgetBalanceInTx(db, budgetC1)).toMatchObject({
      reservedMinor: 25_000,
      availableMinor: 75_000,
    });
    expect(await db.budgetEntry.count({ where: { budgetId: budgetC1 } })).toBe(1);

    // B. Concurrent pay + pay on advance-linked expense: strictly 1 wins, zero duplicate movements/entries
    const projC2 = await createIsolatedProject('CONC_PAY');
    const budgetC2 = await createBudget(projC2.id, 100_000);
    const advC2 = await createSubmittedIssuedAdvance(projC2.code, 30_000);
    const expC2 = await createDraftExpense(projC2.code, 45_000);
    const lC2 = await advanceSettlementService.linkAdvanceToExpense(volunteerViewer, expC2.id, {
      advanceId: advC2.id,
      expenseVersion: expC2.version,
    });
    const sC2 = await postAuthed(
      volunteerId,
      `/api/expenses/${expC2.id}/submit`,
      { version: lC2.expenseVersion },
      submitExpenseRoute,
      expC2.id
    );
    const aC2 = await postAuthed(
      coordinatorId,
      `/api/expenses/${expC2.id}/approve`,
      { version: (sC2.json.expense as { version: number }).version },
      approveExpenseRoute,
      expC2.id
    );
    const vC2 = await postAuthed(
      financeId,
      `/api/expenses/${expC2.id}/verify`,
      { version: (aC2.json.expense as { version: number }).version },
      verifyExpenseRoute,
      expC2.id
    );
    const verC2 = (vC2.json.expense as { version: number }).version;

    const [payR1, payR2] = await Promise.all([
      postAuthed(
        financeId,
        `/api/expenses/${expC2.id}/pay`,
        {
          version: verC2,
          settlementConfirmation: { transactionDate: todayIso, reference: `OP-RACE1-${runId}` },
        },
        payExpenseRoute,
        expC2.id
      ),
      postAuthed(
        financeId,
        `/api/expenses/${expC2.id}/pay`,
        {
          version: verC2,
          settlementConfirmation: { transactionDate: todayIso, reference: `OP-RACE2-${runId}` },
        },
        payExpenseRoute,
        expC2.id
      ),
    ]);
    expect([payR1.status, payR2.status].sort()).toEqual([200, 409]);
    expect(await getBudgetBalanceInTx(db, budgetC2)).toMatchObject({
      reservedMinor: 0,
      advanceMinor: 0,
      spentMinor: 45_000,
      availableMinor: 55_000,
    });
    expect(
      await db.financialMovement.count({
        where: {
          advanceId: advC2.id,
          movementType: FinancialMovementType.ADVANCE_ADDITIONAL_REIMBURSEMENT,
        },
      })
    ).toBe(1);

    // C. Concurrent pay + full-return on linked advance: zero deadlocks, pay wins (200) and full-return fails (409)
    const projC3 = await createIsolatedProject('CONC_FR');
    await createBudget(projC3.id, 100_000);
    const advC3 = await createSubmittedIssuedAdvance(projC3.code, 30_000);
    const expC3 = await createDraftExpense(projC3.code, 30_000);
    const lC3 = await advanceSettlementService.linkAdvanceToExpense(volunteerViewer, expC3.id, {
      advanceId: advC3.id,
      expenseVersion: expC3.version,
    });
    const sC3 = await postAuthed(
      volunteerId,
      `/api/expenses/${expC3.id}/submit`,
      { version: lC3.expenseVersion },
      submitExpenseRoute,
      expC3.id
    );
    const aC3 = await postAuthed(
      coordinatorId,
      `/api/expenses/${expC3.id}/approve`,
      { version: (sC3.json.expense as { version: number }).version },
      approveExpenseRoute,
      expC3.id
    );
    const vC3 = await postAuthed(
      financeId,
      `/api/expenses/${expC3.id}/verify`,
      { version: (aC3.json.expense as { version: number }).version },
      verifyExpenseRoute,
      expC3.id
    );
    const [payC3, frC3] = await Promise.all([
      postAuthed(
        financeId,
        `/api/expenses/${expC3.id}/pay`,
        {
          version: (vC3.json.expense as { version: number }).version,
          settlementConfirmation: { confirmZeroDifference: true },
        },
        payExpenseRoute,
        expC3.id
      ),
      postAuthed(
        financeId,
        `/api/advances/${advC3.id}/full-return`,
        {
          version: advC3.version,
          transactionDate: todayIso,
          reference: `OP-FRRACE-${runId}`,
        },
        fullReturnAdvanceRoute,
        advC3.id
      ),
    ]);
    expect(payC3.status).toBe(200);
    expect(frC3.status).toBe(409);

    // D. Fault-injected AuditLog failure rolls back Expense, Advance, Settlement, Movement & BudgetEntry atomically
    const projF = await createIsolatedProject('FAULT');
    const budgetF = await createBudget(projF.id, 100_000);
    const advF = await createSubmittedIssuedAdvance(projF.code, 30_000);
    const expF = await createDraftExpense(projF.code, 45_000);
    const lF = await advanceSettlementService.linkAdvanceToExpense(volunteerViewer, expF.id, {
      advanceId: advF.id,
      expenseVersion: expF.version,
    });
    const sF = await getWorkflowService().submit(volunteerViewer, expF.id, {
      version: lF.expenseVersion,
    });
    const aF = await getWorkflowService().approve(coordinatorViewer, expF.id, {
      version: sF.version,
    });
    const vF = await getWorkflowService().verify(financeViewer, expF.id, { version: aF.version });

    const failingAudit: AuditService = {
      log: vi
        .fn()
        .mockRejectedValueOnce(
          new AppError(500, ERROR_CODES.INTERNAL_ERROR, 'Simulated E14 audit failure')
        ),
    };

    const faultyWorkflow = new WorkflowService({
      db,
      audit: failingAudit,
      hooks: new WorkflowHookRegistry([createAdvanceWorkflowHook(), createBudgetWorkflowHook()]),
    });

    await expect(
      faultyWorkflow.pay(
        financeViewer,
        expF.id,
        { version: vF.version },
        {
          metadata: {
            settlementConfirmation: {
              transactionDate: todayIso,
              reference: `OP-FAULT-${runId}`,
            },
          },
        }
      )
    ).rejects.toThrow('Simulated E14 audit failure');

    // Verify 100% atomic rollback across all 5 tables!
    const [expAfter, advAfter, setAfter, movAfter, balAfter] = await Promise.all([
      db.expense.findUniqueOrThrow({ where: { id: expF.id } }),
      db.advance.findUniqueOrThrow({ where: { id: advF.id } }),
      db.advanceSettlement.findFirstOrThrow({ where: { advanceId: advF.id, unlinkedAt: null } }),
      db.financialMovement.findMany({ where: { advanceId: advF.id } }),
      getBudgetBalanceInTx(db, budgetF),
    ]);
    expect(expAfter.status).toBe(ExpenseStatus.VERIFIED);
    expect(advAfter.status).toBe(AdvanceStatus.ISSUED);
    expect(setAfter.settledAt).toBeNull();
    expect(movAfter).toHaveLength(1); // ONLY ADVANCE_ISSUED
    expect(balAfter).toMatchObject({
      reservedMinor: 15_000,
      advanceMinor: 30_000,
      spentMinor: 0,
      availableMinor: 55_000,
    });
  });
});
