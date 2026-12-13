import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  AdvanceSettlementMode,
  AdvanceStatus,
  Branch,
  ExpenseStatus,
  FinancialMovementType,
  PrismaClient,
} from '@prisma/client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { GET as getAdvanceDocumentDownload } from '@/app/api/advance-documents/[id]/route';
import { POST as postApproveAdvance } from '@/app/api/advances/[id]/approve/route';
import {
  GET as getAdvanceDocuments,
  POST as postGenerateAdvanceDocument,
} from '@/app/api/advances/[id]/documents/route';
import { POST as postExtendAdvanceDeadline } from '@/app/api/advances/[id]/extend-deadline/route';
import { POST as postFullReturnAdvance } from '@/app/api/advances/[id]/full-return/route';
import { POST as postIssueAdvance } from '@/app/api/advances/[id]/issue/route';
import { POST as postRejectAdvance } from '@/app/api/advances/[id]/reject/route';
import { GET as getAdvanceById, PATCH as patchAdvance } from '@/app/api/advances/[id]/route';
import { POST as postSubmitAdvance } from '@/app/api/advances/[id]/submit/route';
import { GET as getOutstandingAdvances } from '@/app/api/advances/outstanding/route';
import { GET as getAdvances, POST as postAdvance } from '@/app/api/advances/route';
import { GET as getBudgetEntries } from '@/app/api/budgets/[id]/entries/route';
import { GET as getBudgetById, PATCH as patchBudget } from '@/app/api/budgets/[id]/route';
import { GET as getBudgetImpact } from '@/app/api/budgets/impact/route';
import { GET as getBudgets, POST as postBudget } from '@/app/api/budgets/route';
import {
  DELETE as deleteExpenseAdvance,
  POST as postExpenseAdvance,
} from '@/app/api/expenses/[id]/advance/route';
import { POST as postApproveExpense } from '@/app/api/expenses/[id]/approve/route';
import { POST as postGenerateExpenseDocument } from '@/app/api/expenses/[id]/documents/route';
import { POST as postPayExpense } from '@/app/api/expenses/[id]/pay/route';
import { GET as getExpenseById } from '@/app/api/expenses/[id]/route';
import { POST as postScanDeadlines } from '@/app/api/notifications/scan-deadlines/route';
import { GET as getReportsExport } from '@/app/api/reports/export/route';
import { getTodayBucharestIso } from '@/modules/budgets/budget-impact.service';
import { ensureP2WorkflowRuntime } from '@/modules/expenses/workflow-runtime';
import { checkP2FlagTransitionSafety } from '@/modules/reconciliation/flag-safety.service';
import { ERROR_CODES, G1_ERROR_CODES, P2_ERROR_CODES } from '@/shared/contracts/errors';
import { getFeatureFlags } from '@/shared/contracts/feature-flags';
import { addCalendarDaysIso } from '@/shared/contracts/p2-contracts';
import type { AdvanceDto } from '@/shared/dto/advance-dto';
import type { BudgetDto, BudgetImpactDto } from '@/shared/dto/budget-dto';
import type { ExpenseDto } from '@/shared/dto/expense-dto';
import { SEED_IDS, runSeed } from '../../prisma/seed';
import {
  QA_ORIGIN,
  advance as advanceExpenseWorkflow,
  createDraft,
  deleteExpenses,
  temporaryStorage,
  transition,
  updateLine,
} from '../fixtures/qa/g2-harness';
import {
  QA_MASKED_IBAN_AC1 as MASKED_IBAN,
  QA_SYNTHETIC_IBAN_AC1 as FULL_IBAN,
  formatBucharestYearMonth,
  loginQaUser,
  type QaHttpSession,
} from '../fixtures/qa/synthetic-receipts';

vi.setConfig({ testTimeout: 120_000 });

const describePg = process.env.DATABASE_URL?.trim() ? describe : describe.skip;

function getReq(path: string, session: QaHttpSession): Request {
  return new Request(`${QA_ORIGIN}${path}`, { headers: { cookie: session.cookie } });
}

function mutateReq(
  method: 'POST' | 'PATCH' | 'DELETE',
  path: string,
  session: QaHttpSession,
  body?: unknown
): Request {
  return new Request(`${QA_ORIGIN}${path}`, {
    method,
    headers: session.jsonHeaders(true),
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

async function errorCode(response: Response): Promise<string> {
  const body = (await response.json()) as { error?: { code?: string } };
  return body.error?.code ?? '';
}

function setFlagCombination(budgets: boolean, advances: boolean): void {
  vi.stubEnv('OCR_ENABLED', 'false');
  vi.stubEnv('PDF_EXTRACTION_ENABLED', 'false');
  vi.stubEnv('DUPLICATE_REVIEW_ENABLED', 'false');
  vi.stubEnv('AUTO_REDACTION_ENABLED', 'false');
  vi.stubEnv('XLSX_EXPORT_ENABLED', 'true');
  vi.stubEnv('NOTIFICATIONS_ENABLED', 'true');
  vi.stubEnv('PROJECT_BUDGETS_ENABLED', String(budgets));
  vi.stubEnv('ADVANCES_ENABLED', String(advances));
}

describePg(
  'P2-14 4-Flag Financial Matrix, AC-1–AC-4 Non-Regression & Flag Transition Safety (#104)',
  () => {
    const db = new PrismaClient();
    const todayIso = getTodayBucharestIso();
    const currentYear = Number(todayIso.slice(0, 4));
    const periodStart = `${currentYear}-01-01`;
    const periodEnd = `${currentYear}-12-31`;
    const futureDueDate = addCalendarDaysIso(todayIso, 45);
    const currentMonth = formatBucharestYearMonth(new Date());

    const createdBudgetIds: string[] = [];
    const createdAdvanceIds: string[] = [];
    const createdExpenseIds: string[] = [];
    const extraAuditEntityIds: string[] = [];
    let storage: ReturnType<typeof temporaryStorage> | undefined;

    async function cleanupRunEntities(): Promise<void> {
      const advIds = createdAdvanceIds.splice(0, createdAdvanceIds.length);
      const budIds = createdBudgetIds.splice(0, createdBudgetIds.length);
      const expIds = createdExpenseIds.splice(0, createdExpenseIds.length);
      const auditIds = extraAuditEntityIds.splice(0, extraAuditEntityIds.length);

      if (advIds.length > 0) {
        const advDocs = await db.advanceDocument.findMany({
          where: { advanceId: { in: advIds } },
          select: { id: true },
        });
        const advDocIds = advDocs.map((d) => d.id);
        if (advDocIds.length > 0) {
          await db.auditLog.deleteMany({
            where: { entity: 'AdvanceDocument', entityId: { in: advDocIds } },
          });
          await db.advanceDocumentRevision.deleteMany({
            where: { advanceDocumentId: { in: advDocIds } },
          });
          await db.advanceDocument.deleteMany({ where: { id: { in: advDocIds } } });
        }
        await db.notification.deleteMany({ where: { entityId: { in: advIds } } });
        await db.financialMovement.deleteMany({ where: { advanceId: { in: advIds } } });
        await db.advanceDeadlineExtension.deleteMany({ where: { advanceId: { in: advIds } } });
        await db.advanceSettlement.deleteMany({ where: { advanceId: { in: advIds } } });
        await db.auditLog.deleteMany({ where: { entityId: { in: advIds } } });
      }

      if (budIds.length > 0) {
        await db.notification.deleteMany({ where: { entityId: { in: budIds } } });
        await db.budgetEntry.deleteMany({ where: { budgetId: { in: budIds } } });
        await db.budgetAllocationEvent.deleteMany({ where: { budgetId: { in: budIds } } });
        await db.auditLog.deleteMany({ where: { entityId: { in: budIds } } });
      }

      if (expIds.length > 0) {
        await db.advanceSettlement.deleteMany({ where: { expenseId: { in: expIds } } });
      }

      await deleteExpenses(db, expIds, auditIds);

      if (advIds.length > 0) {
        await db.advance.deleteMany({ where: { id: { in: advIds } } });
      }
      if (budIds.length > 0) {
        await db.projectBudget.deleteMany({ where: { id: { in: budIds } } });
      }
    }

    /**
     * Runs an authentic ordinary AC-1–AC-4 expense flow (45.50 + 104.50 = 150.00 RON, reject/edit/resubmit,
     * AC-3 self-approval block, AC-4 IBAN masking, verify, pay, PDF, CSV) under the active flag profile.
     */
    async function verifyOrdinaryAc1ToAc4(
      project: string,
      branch: Branch = Branch.CLUJ_NAPOCA
    ): Promise<ExpenseDto> {
      const vol = await loginQaUser(SEED_IDS.users.voluntarCluj);
      const dual = await loginQaUser(SEED_IDS.users.dualVolunteerCoordinatorCluj);
      const coord = await loginQaUser(SEED_IDS.users.coordinatorCluj);
      const fin = await loginQaUser(SEED_IDS.users.financiarCluj);
      const admin = await loginQaUser(SEED_IDS.users.admin);

      // AC-1 + AC-2: 45.50 + 104.50 = 150.00 RON, reject -> edit -> resubmit -> approve -> verify -> pay
      const draft = await createDraft(vol, {
        project,
        branch,
        iban: FULL_IBAN,
        lines: [
          {
            supplier: 'Papetărie AC1 SRL',
            amountMinor: 4_550,
            date: todayIso,
            attachmentFixture: 'valid-receipt.png',
          },
          {
            supplier: 'Transport AC1 SA',
            amountMinor: 10_450,
            date: todayIso,
            attachmentFixture: 'valid-receipt.jpg',
          },
        ],
      });
      createdExpenseIds.push(draft.id);
      expect(draft.totalMinor).toBe(15_000);

      let version = await advanceExpenseWorkflow(vol, draft.id, 'submit', draft.version);
      version = await advanceExpenseWorkflow(coord, draft.id, 'reject', version, 'Verificare AC2');
      const edited = await updateLine(vol, draft.id, draft.lines![0]!.id, {
        version,
        supplier: 'Papetărie AC1 Corectată SRL',
        amountMinor: 4_550,
      });
      version = await advanceExpenseWorkflow(vol, draft.id, 'submit', edited.version);
      version = await advanceExpenseWorkflow(coord, draft.id, 'approve', version);

      // AC-4: Coordinator & Admin see masked IBAN only; Finance sees full IBAN
      for (const [label, viewer] of [
        ['coord', coord],
        ['admin', admin],
      ] as const) {
        const res = await getExpenseById(getReq(`/api/expenses/${draft.id}`, viewer), {
          params: Promise.resolve({ id: draft.id }),
        });
        expect(res.status, label).toBe(200);
        const raw = await res.text();
        expect(raw, `${label} must not see full IBAN`).not.toContain(FULL_IBAN);
        expect(raw, `${label} must see masked IBAN`).toContain(MASKED_IBAN);
      }
      const finRes = await getExpenseById(getReq(`/api/expenses/${draft.id}`, fin), {
        params: Promise.resolve({ id: draft.id }),
      });
      expect(finRes.status).toBe(200);
      expect(((await finRes.json()) as { expense: ExpenseDto }).expense.iban).toBe(FULL_IBAN);

      version = await advanceExpenseWorkflow(fin, draft.id, 'verify', version);
      version = await advanceExpenseWorkflow(fin, draft.id, 'pay', version);

      // Final PDF & CSV export succeed
      const pdfRes = await postGenerateExpenseDocument(
        mutateReq('POST', `/api/expenses/${draft.id}/documents`, fin, { version }),
        { params: Promise.resolve({ id: draft.id }) }
      );
      expect([200, 201]).toContain(pdfRes.status);

      extraAuditEntityIds.push(`csv:${project}:${currentMonth}`);
      const csvRes = await getReportsExport(
        getReq(`/api/reports/export?project=${project}&month=${currentMonth}&format=csv`, fin)
      );
      expect(csvRes.status).toBe(200);
      const csvText = await csvRes.text();
      expect(csvText).toContain('150.00');
      expect(csvText).not.toContain(FULL_IBAN);

      // AC-3: Dual-role author cannot self-approve their own expense under this flag profile
      const ownDraft = await createDraft(dual, {
        project,
        branch,
        iban: FULL_IBAN,
        lines: [{ supplier: 'AC3 Dual SRL', amountMinor: 2_500, date: todayIso }],
      });
      createdExpenseIds.push(ownDraft.id);
      const ownVer = await advanceExpenseWorkflow(dual, ownDraft.id, 'submit', ownDraft.version);
      const selfApproveRes = await transition(dual, ownDraft.id, 'approve', { version: ownVer });
      expect(selfApproveRes.status).toBe(403);
      expect(await errorCode(selfApproveRes)).toBe(ERROR_CODES.SELF_APPROVAL_FORBIDDEN);

      const finalExpense = await db.expense.findUniqueOrThrow({ where: { id: draft.id } });
      expect(finalExpense.status).toBe(ExpenseStatus.PAID);
      expect(finalExpense.totalMinor).toBe(15_000);
      return { ...draft, status: 'PAID', version };
    }

    async function assertBudgetRoutesDisabled(finance: QaHttpSession): Promise<void> {
      const dummyId = 'flag-disabled-budget';
      for (const [label, res] of [
        ['GET /api/budgets', await getBudgets(getReq('/api/budgets', finance))],
        ['POST /api/budgets', await postBudget(mutateReq('POST', '/api/budgets', finance, {}))],
        [
          'GET /api/budgets/:id',
          await getBudgetById(getReq(`/api/budgets/${dummyId}`, finance), {
            params: Promise.resolve({ id: dummyId }),
          }),
        ],
        [
          'PATCH /api/budgets/:id',
          await patchBudget(mutateReq('PATCH', `/api/budgets/${dummyId}`, finance, {}), {
            params: Promise.resolve({ id: dummyId }),
          }),
        ],
        [
          'GET /api/budgets/:id/entries',
          await getBudgetEntries(getReq(`/api/budgets/${dummyId}/entries`, finance), {
            params: Promise.resolve({ id: dummyId }),
          }),
        ],
        [
          'GET /api/budgets/impact',
          await getBudgetImpact(
            getReq(
              '/api/budgets/impact?projectCode=ROSDC&branch=CLUJ_NAPOCA&amountMinor=1000',
              finance
            )
          ),
        ],
      ] as const) {
        expect(res.status, label).toBe(403);
        expect(await errorCode(res), label).toBe(ERROR_CODES.FEATURE_DISABLED);
      }
    }

    async function assertAdvanceRoutesDisabled(
      finance: QaHttpSession,
      volunteer: QaHttpSession
    ): Promise<void> {
      const dummyId = 'flag-disabled-advance';
      for (const [label, res] of [
        ['GET /api/advances', await getAdvances(getReq('/api/advances', finance))],
        [
          'POST /api/advances',
          await postAdvance(mutateReq('POST', '/api/advances', volunteer, {})),
        ],
        [
          'GET /api/advances/:id',
          await getAdvanceById(getReq(`/api/advances/${dummyId}`, finance), {
            params: Promise.resolve({ id: dummyId }),
          }),
        ],
        [
          'PATCH /api/advances/:id',
          await patchAdvance(mutateReq('PATCH', `/api/advances/${dummyId}`, volunteer, {}), {
            params: Promise.resolve({ id: dummyId }),
          }),
        ],
        [
          'POST /api/advances/:id/submit',
          await postSubmitAdvance(
            mutateReq('POST', `/api/advances/${dummyId}/submit`, volunteer, {}),
            { params: Promise.resolve({ id: dummyId }) }
          ),
        ],
        [
          'POST /api/advances/:id/approve',
          await postApproveAdvance(
            mutateReq('POST', `/api/advances/${dummyId}/approve`, finance, {}),
            { params: Promise.resolve({ id: dummyId }) }
          ),
        ],
        [
          'POST /api/advances/:id/reject',
          await postRejectAdvance(
            mutateReq('POST', `/api/advances/${dummyId}/reject`, finance, {}),
            { params: Promise.resolve({ id: dummyId }) }
          ),
        ],
        [
          'POST /api/advances/:id/issue',
          await postIssueAdvance(mutateReq('POST', `/api/advances/${dummyId}/issue`, finance, {}), {
            params: Promise.resolve({ id: dummyId }),
          }),
        ],
        [
          'POST /api/advances/:id/extend-deadline',
          await postExtendAdvanceDeadline(
            mutateReq('POST', `/api/advances/${dummyId}/extend-deadline`, finance, {}),
            { params: Promise.resolve({ id: dummyId }) }
          ),
        ],
        [
          'POST /api/advances/:id/full-return',
          await postFullReturnAdvance(
            mutateReq('POST', `/api/advances/${dummyId}/full-return`, finance, {}),
            { params: Promise.resolve({ id: dummyId }) }
          ),
        ],
        [
          'GET /api/advances/:id/documents',
          await getAdvanceDocuments(getReq(`/api/advances/${dummyId}/documents`, finance), {
            params: Promise.resolve({ id: dummyId }),
          }),
        ],
        [
          'POST /api/advances/:id/documents',
          await postGenerateAdvanceDocument(
            mutateReq('POST', `/api/advances/${dummyId}/documents`, finance, {}),
            { params: Promise.resolve({ id: dummyId }) }
          ),
        ],
        [
          'GET /api/advances/outstanding',
          await getOutstandingAdvances(getReq('/api/advances/outstanding', finance)),
        ],
        [
          'GET /api/advance-documents/:id',
          await getAdvanceDocumentDownload(getReq(`/api/advance-documents/${dummyId}`, finance), {
            params: Promise.resolve({ id: dummyId }),
          }),
        ],
        [
          'POST /api/expenses/:id/advance',
          await postExpenseAdvance(
            mutateReq('POST', `/api/expenses/${dummyId}/advance`, volunteer, {}),
            { params: Promise.resolve({ id: dummyId }) }
          ),
        ],
        [
          'DELETE /api/expenses/:id/advance',
          await deleteExpenseAdvance(
            mutateReq('DELETE', `/api/expenses/${dummyId}/advance`, volunteer),
            { params: Promise.resolve({ id: dummyId }) }
          ),
        ],
        [
          'POST /api/notifications/scan-deadlines',
          await postScanDeadlines(mutateReq('POST', '/api/notifications/scan-deadlines', finance)),
        ],
      ] as const) {
        expect(res.status, label).toBe(403);
        expect(await errorCode(res), label).toBe(ERROR_CODES.FEATURE_DISABLED);
      }
    }

    beforeAll(async () => {
      storage = temporaryStorage();
      await runSeed(db);
      ensureP2WorkflowRuntime();
    });

    afterEach(async () => {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      if (storage) process.env.ATTACHMENTS_STORAGE_DIR = storage.dir;
      await cleanupRunEntities();
    });

    afterAll(async () => {
      try {
        await cleanupRunEntities();
      } finally {
        storage?.restore();
        await db.$disconnect();
      }
    });

    it('preserves default-off P2 feature flags in getFeatureFlags({}), .env.example, docker-compose.yml and docker-compose.demo.yml', () => {
      const defaults = getFeatureFlags({});
      expect(defaults.PROJECT_BUDGETS_ENABLED).toBe(false);
      expect(defaults.ADVANCES_ENABLED).toBe(false);

      for (const file of ['.env.example', 'docker-compose.yml', 'docker-compose.demo.yml']) {
        const content = readFileSync(resolve(process.cwd(), file), 'utf8');
        expect(content, `${file} must not enable PROJECT_BUDGETS_ENABLED`).not.toMatch(
          /PROJECT_BUDGETS_ENABLED\s*[:=]\s*["']?true\b/i
        );
        expect(content, `${file} must not enable ADVANCES_ENABLED`).not.toMatch(
          /ADVANCES_ENABLED\s*[:=]\s*["']?true\b/i
        );
      }
    });

    it('Combination 1 (PROJECT_BUDGETS_ENABLED=false, ADVANCES_ENABLED=false): all P2 routes return 403 FEATURE_DISABLED and AC-1–AC-4 stays 100% green', async () => {
      setFlagCombination(false, false);
      const finance = await loginQaUser(SEED_IDS.users.financiarCluj);
      const volunteer = await loginQaUser(SEED_IDS.users.voluntarCluj);

      await assertBudgetRoutesDisabled(finance);
      await assertAdvanceRoutesDisabled(finance, volunteer);

      const budgetEntriesBefore = await db.budgetEntry.count();
      const movementsBefore = await db.financialMovement.count();

      const paidExpense = await verifyOrdinaryAc1ToAc4('ROSDC');
      const stored = await db.expense.findUniqueOrThrow({ where: { id: paidExpense.id } });
      expect(stored.budgetId).toBeNull();
      expect(await db.budgetEntry.count()).toBe(budgetEntriesBefore);
      expect(await db.financialMovement.count()).toBe(movementsBefore);
    });

    it('Combination 2 (PROJECT_BUDGETS_ENABLED=true, ADVANCES_ENABLED=false): budgets & WARN_ONLY overspend active, advance routes 403, ordinary AC-1–AC-4 green', async () => {
      setFlagCombination(true, false);
      const volunteer = await loginQaUser(SEED_IDS.users.voluntarCluj);
      const coordinator = await loginQaUser(SEED_IDS.users.coordinatorCluj);
      const finance = await loginQaUser(SEED_IDS.users.financiarCluj);

      await assertAdvanceRoutesDisabled(finance, volunteer);

      // Create budget of 100.00 RON on MASTERCLASS / CLUJ_NAPOCA
      const createBudRes = await postBudget(
        mutateReq('POST', '/api/budgets', finance, {
          projectCode: 'MASTERCLASS',
          branch: Branch.CLUJ_NAPOCA,
          periodStart,
          periodEnd,
          limitMinor: 10_000,
          reason: 'Alocare test combinatie 2 (Budgets ON / Advances OFF)',
        })
      );
      expect(createBudRes.status).toBe(201);
      const { budget } = (await createBudRes.json()) as { budget: BudgetDto };
      createdBudgetIds.push(budget.id);

      // Submit 150.00 RON expense -> impact warns overspend (-50.00 RON) without hard blocking
      const overspendExp = await createDraft(volunteer, {
        project: 'MASTERCLASS',
        branch: Branch.CLUJ_NAPOCA,
        iban: FULL_IBAN,
        lines: [{ supplier: 'Furnizor Overspend SRL', amountMinor: 15_000, date: todayIso }],
      });
      createdExpenseIds.push(overspendExp.id);
      let version = await advanceExpenseWorkflow(
        volunteer,
        overspendExp.id,
        'submit',
        overspendExp.version
      );

      const impactRes = await getBudgetImpact(
        getReq(
          `/api/budgets/impact?projectCode=MASTERCLASS&branch=CLUJ_NAPOCA&amountMinor=15000&referenceDate=${todayIso}`,
          coordinator
        )
      );
      expect(impactRes.status).toBe(200);
      const impact = (await impactRes.json()) as BudgetImpactDto;
      expect(impact.status).toBe('CONFIGURED');
      expect(impact.wouldOverspend).toBe(true);
      expect(impact.requiresOverspendJustification).toBe(true);
      expect(impact.projected?.availableMinor).toBe(-5_000);

      // Approving without justification -> 409 OVERSPEND_JUSTIFICATION_REQUIRED (never auto-rejected)
      const missingJustRes = await postApproveExpense(
        mutateReq('POST', `/api/expenses/${overspendExp.id}/approve`, coordinator, { version }),
        { params: Promise.resolve({ id: overspendExp.id }) }
      );
      expect(missingJustRes.status).toBe(409);
      expect(await errorCode(missingJustRes)).toBe(P2_ERROR_CODES.OVERSPEND_JUSTIFICATION_REQUIRED);

      // Approving WITH justification succeeds & reserves R=15000
      const approveRes = await postApproveExpense(
        mutateReq('POST', `/api/expenses/${overspendExp.id}/approve`, coordinator, {
          version,
          overspendJustification: 'Cheltuiala esentiala aprobata de coordonator in regim WARN_ONLY',
        }),
        { params: Promise.resolve({ id: overspendExp.id }) }
      );
      expect(approveRes.status).toBe(200);
      version = ((await approveRes.json()) as { expense: ExpenseDto }).expense.version;

      const afterApproveBud = (
        (await (
          await getBudgetById(getReq(`/api/budgets/${budget.id}`, finance), {
            params: Promise.resolve({ id: budget.id }),
          })
        ).json()) as { budget: BudgetDto }
      ).budget;
      expect(afterApproveBud.balance).toMatchObject({
        limitMinor: 10_000,
        reservedMinor: 15_000,
        spentMinor: 0,
        advanceMinor: 0,
        availableMinor: -5_000,
      });

      // Verify & pay -> converts R to S cleanly
      version = await advanceExpenseWorkflow(finance, overspendExp.id, 'verify', version);
      await advanceExpenseWorkflow(finance, overspendExp.id, 'pay', version);

      const afterPayBud = (
        (await (
          await getBudgetById(getReq(`/api/budgets/${budget.id}`, finance), {
            params: Promise.resolve({ id: budget.id }),
          })
        ).json()) as { budget: BudgetDto }
      ).budget;
      expect(afterPayBud.balance).toMatchObject({
        limitMinor: 10_000,
        reservedMinor: 0,
        spentMinor: 15_000,
        advanceMinor: 0,
        availableMinor: -5_000,
      });

      // Ordinary AC-1–AC-4 on a NOT_CONFIGURED project (ROSDC) stays completely unblocked
      const unconfiguredPaid = await verifyOrdinaryAc1ToAc4('ROSDC');
      expect(
        (await db.expense.findUniqueOrThrow({ where: { id: unconfiguredPaid.id } })).budgetId
      ).toBeNull();
    });

    it('Combination 3 (PROJECT_BUDGETS_ENABLED=false, ADVANCES_ENABLED=true): budgets 403, advances & settlements (Scenario 1 + Scenario 4) work with zero ledger entries, AC-1–AC-4 green', async () => {
      setFlagCombination(false, true);
      const volunteer = await loginQaUser(SEED_IDS.users.voluntarCluj);
      const coordinator = await loginQaUser(SEED_IDS.users.coordinatorCluj);
      const finance = await loginQaUser(SEED_IDS.users.financiarCluj);

      await assertBudgetRoutesDisabled(finance);

      const budgetEntriesBefore = await db.budgetEntry.count();

      // Helper to issue an advance
      async function issueAdvance(project: string, requestedMinor: number): Promise<AdvanceDto> {
        const c = await postAdvance(
          mutateReq('POST', '/api/advances', volunteer, {
            project,
            branch: Branch.CLUJ_NAPOCA,
            requestedMinor,
            purpose: `Avans combinatie 3 ${project}`,
          })
        );
        expect(c.status).toBe(201);
        let adv = ((await c.json()) as { advance: AdvanceDto }).advance;
        createdAdvanceIds.push(adv.id);

        const s = await postSubmitAdvance(
          mutateReq('POST', `/api/advances/${adv.id}/submit`, volunteer, { version: adv.version }),
          { params: Promise.resolve({ id: adv.id }) }
        );
        expect(s.status).toBe(200);
        adv = ((await s.json()) as { advance: AdvanceDto }).advance;

        const a = await postApproveAdvance(
          mutateReq('POST', `/api/advances/${adv.id}/approve`, coordinator, {
            version: adv.version,
          }),
          { params: Promise.resolve({ id: adv.id }) }
        );
        expect(a.status).toBe(200);
        adv = ((await a.json()) as { advance: AdvanceDto }).advance;

        const i = await postIssueAdvance(
          mutateReq('POST', `/api/advances/${adv.id}/issue`, finance, {
            version: adv.version,
            issuedMinor: requestedMinor,
            transactionDate: todayIso,
            reference: `OP-C3-${randomUUID().slice(0, 6)}`,
          }),
          { params: Promise.resolve({ id: adv.id }) }
        );
        expect(i.status).toBe(200);
        return ((await i.json()) as { advance: AdvanceDto }).advance;
      }

      // Scenario 1 (A=500 RON, E=650 RON -> reimburse 150 RON, no ledger rows)
      const advS1 = await issueAdvance('FAST_EXPO', 50_000);
      expect(advS1.budgetId).toBeNull();

      const expS1 = await createDraft(volunteer, {
        project: 'FAST_EXPO',
        branch: Branch.CLUJ_NAPOCA,
        iban: FULL_IBAN,
        lines: [{ supplier: 'Furnizor Avans S1 SRL', amountMinor: 65_000, date: todayIso }],
      });
      createdExpenseIds.push(expS1.id);

      const linkRes = await postExpenseAdvance(
        mutateReq('POST', `/api/expenses/${expS1.id}/advance`, volunteer, {
          advanceId: advS1.id,
          expenseVersion: expS1.version,
        }),
        { params: Promise.resolve({ id: expS1.id }) }
      );
      expect(linkRes.status).toBe(201);
      let expVer = ((await linkRes.json()) as { expenseVersion: number }).expenseVersion;

      expVer = await advanceExpenseWorkflow(volunteer, expS1.id, 'submit', expVer);
      expVer = await advanceExpenseWorkflow(coordinator, expS1.id, 'approve', expVer);
      expVer = await advanceExpenseWorkflow(finance, expS1.id, 'verify', expVer);

      // Missing confirmation -> 409 SETTLEMENT_CONFIRMATION_REQUIRED
      const unconfirmedPay = await postPayExpense(
        mutateReq('POST', `/api/expenses/${expS1.id}/pay`, finance, { version: expVer }),
        { params: Promise.resolve({ id: expS1.id }) }
      );
      expect(unconfirmedPay.status).toBe(409);
      expect(await errorCode(unconfirmedPay)).toBe(G1_ERROR_CODES.SETTLEMENT_CONFIRMATION_REQUIRED);

      // Confirmed settlement succeeds with exact invariants
      const confirmedPay = await postPayExpense(
        mutateReq('POST', `/api/expenses/${expS1.id}/pay`, finance, {
          version: expVer,
          settlementConfirmation: {
            transactionDate: todayIso,
            reference: 'OP-S1-150RON',
          },
        }),
        { params: Promise.resolve({ id: expS1.id }) }
      );
      expect(confirmedPay.status).toBe(200);

      const settledAdvS1 = await db.advance.findUniqueOrThrow({
        where: { id: advS1.id },
        include: { settlements: true, financialMovements: true },
      });
      expect(settledAdvS1.status).toBe(AdvanceStatus.SETTLED);
      expect(settledAdvS1.budgetId).toBeNull();
      expect(settledAdvS1.settlements[0]).toMatchObject({
        mode: AdvanceSettlementMode.EXPENSE_RECONCILIATION,
        issuedMinor: 50_000,
        justifiedMinor: 65_000,
        dueToVolunteerMinor: 15_000,
        dueToOrganizationMinor: 0,
      });
      expect(settledAdvS1.financialMovements.map((m) => m.movementType).sort()).toEqual([
        FinancialMovementType.ADVANCE_ADDITIONAL_REIMBURSEMENT,
        FinancialMovementType.ADVANCE_ISSUED,
      ]);
      expect((await db.expense.findUniqueOrThrow({ where: { id: expS1.id } })).totalMinor).toBe(
        65_000
      );

      // Scenario 4 (A=300 RON, cancelled activity -> full return, zero fictitious Expense)
      const advS4 = await issueAdvance('RIVER_ROVER', 30_000);
      const expenseCountBeforeS4 = await db.expense.count();
      const fullReturnRes = await postFullReturnAdvance(
        mutateReq('POST', `/api/advances/${advS4.id}/full-return`, finance, {
          version: advS4.version,
          transactionDate: todayIso,
          reference: 'RET-S4-300RON',
          note: 'Activitate anulata',
        }),
        { params: Promise.resolve({ id: advS4.id }) }
      );
      expect(fullReturnRes.status).toBe(200);
      expect(await db.expense.count()).toBe(expenseCountBeforeS4);

      const settledAdvS4 = await db.advance.findUniqueOrThrow({
        where: { id: advS4.id },
        include: { settlements: true, financialMovements: true },
      });
      expect(settledAdvS4.status).toBe(AdvanceStatus.SETTLED);
      expect(settledAdvS4.settlements[0]).toMatchObject({
        mode: AdvanceSettlementMode.FULL_RETURN_WITHOUT_EXPENSE,
        expenseId: null,
        issuedMinor: 30_000,
        justifiedMinor: 0,
        dueToVolunteerMinor: 0,
        dueToOrganizationMinor: 30_000,
      });
      expect(settledAdvS4.financialMovements.map((m) => m.movementType).sort()).toEqual([
        FinancialMovementType.ADVANCE_FULL_RETURN,
        FinancialMovementType.ADVANCE_ISSUED,
      ]);

      // Zero BudgetEntry rows created when PROJECT_BUDGETS_ENABLED=false
      expect(await db.budgetEntry.count()).toBe(budgetEntriesBefore);

      // Ordinary AC-1–AC-4 flow remains 100% green
      await verifyOrdinaryAc1ToAc4('ROSDC');
    });

    it('Combination 4 (PROJECT_BUDGETS_ENABLED=true, ADVANCES_ENABLED=true): canonical 1000/300/450 -> 550 combined flow + AC-1–AC-4 green', async () => {
      setFlagCombination(true, true);
      const volunteer = await loginQaUser(SEED_IDS.users.voluntarCluj);
      const coordinator = await loginQaUser(SEED_IDS.users.coordinatorCluj);
      const finance = await loginQaUser(SEED_IDS.users.financiarCluj);

      // 1. Allocate 1,000.00 RON (100,000 bani) budget on ROSPIN_SAT_1 / CLUJ_NAPOCA
      const budRes = await postBudget(
        mutateReq('POST', '/api/budgets', finance, {
          projectCode: 'ROSPIN_SAT_1',
          branch: Branch.CLUJ_NAPOCA,
          periodStart,
          periodEnd,
          limitMinor: 100_000,
          reason: 'Alocare combinatie 4 (1000 / 300 / 450 -> 550)',
        })
      );
      expect(budRes.status).toBe(201);
      const { budget } = (await budRes.json()) as { budget: BudgetDto };
      createdBudgetIds.push(budget.id);

      const readBalance = async () => {
        const res = await getBudgetById(getReq(`/api/budgets/${budget.id}`, finance), {
          params: Promise.resolve({ id: budget.id }),
        });
        expect(res.status).toBe(200);
        return ((await res.json()) as { budget: BudgetDto }).budget.balance;
      };

      // 2. Advance 300.00 RON (30,000 bani): create -> submit -> approve -> issue
      const createAdvRes = await postAdvance(
        mutateReq('POST', '/api/advances', volunteer, {
          project: 'ROSPIN_SAT_1',
          branch: Branch.CLUJ_NAPOCA,
          requestedMinor: 30_000,
          purpose: 'Componente prototip combinatie 4',
        })
      );
      expect(createAdvRes.status).toBe(201);
      let adv = ((await createAdvRes.json()) as { advance: AdvanceDto }).advance;
      createdAdvanceIds.push(adv.id);

      adv = (
        (await (
          await postSubmitAdvance(
            mutateReq('POST', `/api/advances/${adv.id}/submit`, volunteer, {
              version: adv.version,
            }),
            { params: Promise.resolve({ id: adv.id }) }
          )
        ).json()) as { advance: AdvanceDto }
      ).advance;
      expect(await readBalance()).toMatchObject({
        reservedMinor: 0,
        spentMinor: 0,
        advanceMinor: 0,
        availableMinor: 100_000,
      });

      adv = (
        (await (
          await postApproveAdvance(
            mutateReq('POST', `/api/advances/${adv.id}/approve`, coordinator, {
              version: adv.version,
            }),
            { params: Promise.resolve({ id: adv.id }) }
          )
        ).json()) as { advance: AdvanceDto }
      ).advance;
      expect(await readBalance()).toMatchObject({
        reservedMinor: 30_000,
        spentMinor: 0,
        advanceMinor: 0,
        availableMinor: 70_000,
      });

      adv = (
        (await (
          await postIssueAdvance(
            mutateReq('POST', `/api/advances/${adv.id}/issue`, finance, {
              version: adv.version,
              issuedMinor: 30_000,
              transactionDate: todayIso,
              reference: 'OP-C4-300',
            }),
            { params: Promise.resolve({ id: adv.id }) }
          )
        ).json()) as { advance: AdvanceDto }
      ).advance;
      expect(await readBalance()).toMatchObject({
        reservedMinor: 0,
        spentMinor: 0,
        advanceMinor: 30_000,
        availableMinor: 70_000,
      });

      // 3. Linked Expense 450.00 RON (45,000 bani) -> approves net delta R=+15,000 (avail=55,000) -> pays/settles S=+45,000, R=0, A=0, avail=55,000
      const exp = await createDraft(volunteer, {
        project: 'ROSPIN_SAT_1',
        branch: Branch.CLUJ_NAPOCA,
        iban: FULL_IBAN,
        lines: [{ supplier: 'Furnizor Combinat SRL', amountMinor: 45_000, date: todayIso }],
      });
      createdExpenseIds.push(exp.id);

      const linkRes = await postExpenseAdvance(
        mutateReq('POST', `/api/expenses/${exp.id}/advance`, volunteer, {
          advanceId: adv.id,
          expenseVersion: exp.version,
        }),
        { params: Promise.resolve({ id: exp.id }) }
      );
      expect(linkRes.status).toBe(201);
      let expVer = ((await linkRes.json()) as { expenseVersion: number }).expenseVersion;

      expVer = await advanceExpenseWorkflow(volunteer, exp.id, 'submit', expVer);
      expVer = await advanceExpenseWorkflow(coordinator, exp.id, 'approve', expVer);
      expect(await readBalance()).toMatchObject({
        reservedMinor: 15_000,
        spentMinor: 0,
        advanceMinor: 30_000,
        availableMinor: 55_000,
      });

      expVer = await advanceExpenseWorkflow(finance, exp.id, 'verify', expVer);
      const payRes = await postPayExpense(
        mutateReq('POST', `/api/expenses/${exp.id}/pay`, finance, {
          version: expVer,
          settlementConfirmation: {
            transactionDate: todayIso,
            reference: 'OP-C4-150',
          },
        }),
        { params: Promise.resolve({ id: exp.id }) }
      );
      expect(payRes.status).toBe(200);

      expect(await readBalance()).toMatchObject({
        limitMinor: 100_000,
        reservedMinor: 0,
        spentMinor: 45_000,
        advanceMinor: 0,
        availableMinor: 55_000,
      });

      // 4. Ordinary unlinked AC-1–AC-4 flow remains 100% unchanged and green
      await verifyOrdinaryAc1ToAc4('ROSDC');
    });

    it('blocks unsafe populated-DB flag transitions (#102) and fails closed (409 ADVANCE_SETTLEMENT_ACTIVE_WHILE_FLAG_DISABLED) on runtime pay', async () => {
      setFlagCombination(true, true);
      const volunteer = await loginQaUser(SEED_IDS.users.voluntarCluj);
      const coordinator = await loginQaUser(SEED_IDS.users.coordinatorCluj);
      const finance = await loginQaUser(SEED_IDS.users.financiarCluj);

      // Provision active budget + ISSUED advance + linked VERIFIED expense (open obligations in DB)
      const budRes = await postBudget(
        mutateReq('POST', '/api/budgets', finance, {
          projectCode: 'ROSPIN_SCHOOL',
          branch: Branch.CLUJ_NAPOCA,
          periodStart,
          periodEnd,
          limitMinor: 100_000,
          reason: 'Alocare test siguranta tranzitie flaguri',
        })
      );
      expect(budRes.status).toBe(201);
      const { budget } = (await budRes.json()) as { budget: BudgetDto };
      createdBudgetIds.push(budget.id);

      const advCreate = await postAdvance(
        mutateReq('POST', '/api/advances', volunteer, {
          project: 'ROSPIN_SCHOOL',
          branch: Branch.CLUJ_NAPOCA,
          requestedMinor: 30_000,
          purpose: 'Avans activ pentru testul de flag safety',
        })
      );
      expect(advCreate.status).toBe(201);
      let adv = ((await advCreate.json()) as { advance: AdvanceDto }).advance;
      createdAdvanceIds.push(adv.id);

      adv = (
        (await (
          await postSubmitAdvance(
            mutateReq('POST', `/api/advances/${adv.id}/submit`, volunteer, {
              version: adv.version,
            }),
            { params: Promise.resolve({ id: adv.id }) }
          )
        ).json()) as { advance: AdvanceDto }
      ).advance;
      adv = (
        (await (
          await postApproveAdvance(
            mutateReq('POST', `/api/advances/${adv.id}/approve`, coordinator, {
              version: adv.version,
            }),
            { params: Promise.resolve({ id: adv.id }) }
          )
        ).json()) as { advance: AdvanceDto }
      ).advance;
      adv = (
        (await (
          await postIssueAdvance(
            mutateReq('POST', `/api/advances/${adv.id}/issue`, finance, {
              version: adv.version,
              issuedMinor: 30_000,
              transactionDate: todayIso,
              reference: 'OP-SAFETY-300',
            }),
            { params: Promise.resolve({ id: adv.id }) }
          )
        ).json()) as { advance: AdvanceDto }
      ).advance;

      const exp = await createDraft(volunteer, {
        project: 'ROSPIN_SCHOOL',
        branch: Branch.CLUJ_NAPOCA,
        iban: FULL_IBAN,
        lines: [{ supplier: 'Furnizor Safety SRL', amountMinor: 45_000, date: todayIso }],
      });
      createdExpenseIds.push(exp.id);

      const linkRes = await postExpenseAdvance(
        mutateReq('POST', `/api/expenses/${exp.id}/advance`, volunteer, {
          advanceId: adv.id,
          expenseVersion: exp.version,
        }),
        { params: Promise.resolve({ id: exp.id }) }
      );
      expect(linkRes.status).toBe(201);
      let expVer = ((await linkRes.json()) as { expenseVersion: number }).expenseVersion;
      expVer = await advanceExpenseWorkflow(volunteer, exp.id, 'submit', expVer);
      expVer = await advanceExpenseWorkflow(coordinator, exp.id, 'approve', expVer);
      expVer = await advanceExpenseWorkflow(finance, exp.id, 'verify', expVer);

      // 1. Pre-switch safety diagnostic blocks disabling ADVANCES_ENABLED on populated DB
      const disableAdvancesReport = await checkP2FlagTransitionSafety(
        db,
        { PROJECT_BUDGETS_ENABLED: true, ADVANCES_ENABLED: true },
        { PROJECT_BUDGETS_ENABLED: true, ADVANCES_ENABLED: false }
      );
      expect(disableAdvancesReport.status).toBe('BLOCKED');
      expect(disableAdvancesReport.safeToProceed).toBe(false);
      expect(disableAdvancesReport.blockers.map((b) => b.code)).toEqual(
        expect.arrayContaining(['OPEN_ISSUED_ADVANCES', 'ACTIVE_UNSETTLED_SETTLEMENTS'])
      );

      // 2. Pre-switch safety diagnostic blocks disabling BOTH flags when active R > 0 & A > 0 exist
      const disableBothReport = await checkP2FlagTransitionSafety(
        db,
        { PROJECT_BUDGETS_ENABLED: true, ADVANCES_ENABLED: true },
        { PROJECT_BUDGETS_ENABLED: false, ADVANCES_ENABLED: false }
      );
      expect(disableBothReport.status).toBe('BLOCKED');
      expect(disableBothReport.safeToProceed).toBe(false);
      expect(disableBothReport.blockers.map((b) => b.code)).toEqual(
        expect.arrayContaining([
          'OPEN_ISSUED_ADVANCES',
          'ACTIVE_UNSETTLED_SETTLEMENTS',
          'ACTIVE_BUDGET_RESERVATIONS',
          'ACTIVE_BUDGET_ADVANCES',
        ])
      );

      // 3. Runtime fail-closed guard: turning ADVANCES_ENABLED=false mid-flight MUST block pay
      vi.stubEnv('ADVANCES_ENABLED', 'false');
      const blockedPay = await postPayExpense(
        mutateReq('POST', `/api/expenses/${exp.id}/pay`, finance, {
          version: expVer,
          settlementConfirmation: {
            transactionDate: todayIso,
            reference: 'OP-SHOULD-BLOCK',
          },
        }),
        { params: Promise.resolve({ id: exp.id }) }
      );
      expect(blockedPay.status).toBe(409);
      expect(await errorCode(blockedPay)).toBe(
        P2_ERROR_CODES.ADVANCE_SETTLEMENT_ACTIVE_WHILE_FLAG_DISABLED
      );

      // Confirm DB stayed intact (no silent abandonment!)
      expect((await db.expense.findUniqueOrThrow({ where: { id: exp.id } })).status).toBe(
        ExpenseStatus.VERIFIED
      );
      expect((await db.advance.findUniqueOrThrow({ where: { id: adv.id } })).status).toBe(
        AdvanceStatus.ISSUED
      );
      // Unsettle-safe: verify we can still settle cleanly when ADVANCES_ENABLED is restored
      vi.stubEnv('ADVANCES_ENABLED', 'true');
      const okPay = await postPayExpense(
        mutateReq('POST', `/api/expenses/${exp.id}/pay`, finance, {
          version: expVer,
          settlementConfirmation: {
            transactionDate: todayIso,
            reference: 'OP-SAFETY-150',
          },
        }),
        { params: Promise.resolve({ id: exp.id }) }
      );
      expect(okPay.status).toBe(200);
      expect((await db.advance.findUniqueOrThrow({ where: { id: adv.id } })).status).toBe(
        AdvanceStatus.SETTLED
      );
      // Confirm no extra unused variable warnings on futureDueDate
      expect(futureDueDate > todayIso).toBe(true);
    });
  }
);
