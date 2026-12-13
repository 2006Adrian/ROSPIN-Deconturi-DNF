import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AdvanceDocumentKind, Branch, PrismaClient, Role } from '@prisma/client';
import { NextIntlClientProvider } from 'next-intl';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { read, utils } from 'xlsx';
import enCatalog from '../../messages/en.json';
import roCatalog from '../../messages/ro.json';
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
import { GET as getExpenseDocumentDownload } from '@/app/api/documents/[id]/route';
import {
  DELETE as deleteExpenseAdvance,
  POST as postExpenseAdvance,
} from '@/app/api/expenses/[id]/advance/route';
import { POST as postApproveExpense } from '@/app/api/expenses/[id]/approve/route';
import { POST as postGenerateExpenseDocument } from '@/app/api/expenses/[id]/documents/route';
import { POST as postPayExpense } from '@/app/api/expenses/[id]/pay/route';
import { GET as getExpenseById } from '@/app/api/expenses/[id]/route';
import { GET as getExpenses } from '@/app/api/expenses/route';
import { POST as postNotificationRead } from '@/app/api/notifications/[id]/read/route';
import { GET as getNotifications } from '@/app/api/notifications/route';
import { POST as postScanDeadlines } from '@/app/api/notifications/scan-deadlines/route';
import { GET as getReportsExport } from '@/app/api/reports/export/route';
import { GET as getSummary } from '@/app/api/reports/summary/route';
import { AdvanceCard } from '@/components/advances/AdvanceCard';
import { AdvancesDashboard } from '@/components/advances/AdvancesWorkspace';
import { RequestForm } from '@/components/advances/RequestForm';
import { SettlementPanel } from '@/components/advances/SettlementPanel';
import { ActionForm, StaffActions } from '@/components/advances/StaffActions';
import {
  EMPTY_SETTLEMENT_INPUT,
  fromAdvance,
  settlementFigures,
} from '@/components/advances/advance-domain';
import { AllocationForm } from '@/components/budgets/AllocationDialog';
import { BudgetFigures } from '@/components/budgets/BudgetFigures';
import { BudgetDashboard } from '@/components/budgets/BudgetsWorkspace';
import { ExpenseDetailView } from '@/components/expense-detail/ExpenseDetailView';
import { advanceMessages, translateAdvanceError } from '@/lib/client/advances-i18n';
import { budgetMessages, translateBudgetError } from '@/lib/client/budgets-i18n';
import { getTodayBucharestIso } from '@/modules/budgets/budget-impact.service';
import { ensureP2WorkflowRuntime } from '@/modules/expenses/workflow-runtime';
import { ERROR_CODES, P2_ERROR_CODES } from '@/shared/contracts/errors';
import { addCalendarDaysIso } from '@/shared/contracts/p2-contracts';
import type { AdvanceDocumentRegistryDto, AdvanceDto } from '@/shared/dto/advance-dto';
import { computeBudgetBalance, type BudgetDto } from '@/shared/dto/budget-dto';
import type { ExpenseDto, ViewerSessionDto } from '@/shared/dto/expense-dto';
import { SEED_IDS, runSeed } from '../../prisma/seed';
import {
  QA_ORIGIN,
  advance as advanceExpenseWorkflow,
  createDraft,
  deleteExpenses,
  temporaryStorage,
} from '../fixtures/qa/g2-harness';
import {
  QA_MASKED_IBAN_SWEEP as MASKED_IBAN,
  QA_SYNTHETIC_IBAN_SWEEP as FULL_IBAN,
  formatBucharestYearMonth,
  loginQaUser,
  type QaHttpSession,
} from '../fixtures/qa/synthetic-receipts';
import { extractPdfText } from '../unit/reporting/pdf/pdf-text-extract';

function collectLeafEntries(
  obj: Record<string, unknown>,
  prefix = ''
): Array<{ key: string; value: unknown }> {
  const entries: Array<{ key: string; value: unknown }> = [];
  for (const [k, v] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      entries.push(...collectLeafEntries(v as Record<string, unknown>, path));
    } else {
      entries.push({ key: path, value: v });
    }
  }
  return entries.sort((a, b) => a.key.localeCompare(b.key));
}

function assertMessageParity(ro: Record<string, unknown>, en: Record<string, unknown>): void {
  const roEntries = collectLeafEntries(ro);
  const enEntries = collectLeafEntries(en);
  const roKeys = new Set(roEntries.map((e) => e.key));
  const enKeys = new Set(enEntries.map((e) => e.key));
  const missingInEn = [...roKeys].filter((k) => !enKeys.has(k));
  const missingInRo = [...enKeys].filter((k) => !roKeys.has(k));
  if (missingInEn.length > 0 || missingInRo.length > 0) {
    throw new Error(
      `Translation key mismatch! Missing in en: [${missingInEn.join(', ')}]; Missing in ro: [${missingInRo.join(', ')}]`
    );
  }
  for (const { key, value } of [...roEntries, ...enEntries]) {
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new Error(`Translation key "${key}" must be a non-empty string.`);
    }
  }
}

const TEST_PROJECT_POOL = [
  'ROSPIN_SAT_1',
  'FAST_EXPO',
  'RIVER_ROVER',
  'ROSPIN_SCHOOL',
  'ROSPIN_ACADEMY',
  'MASTERCLASS',
] as const;

(globalThis as unknown as { React: typeof React }).React = React;

vi.setConfig({ testTimeout: 120_000 });

const describePg = process.env.DATABASE_URL?.trim() ? describe : describe.skip;

const SPACED_IBAN = 'RO88 TEST 0000 0000 0000 8842';
const EVIL_ORIGIN = 'https://evil.example';

const P2_ALL_ON_FLAGS = {
  OCR_ENABLED: 'false',
  PDF_EXTRACTION_ENABLED: 'false',
  DUPLICATE_REVIEW_ENABLED: 'false',
  AUTO_REDACTION_ENABLED: 'false',
  XLSX_EXPORT_ENABLED: 'true',
  NOTIFICATIONS_ENABLED: 'true',
  PROJECT_BUDGETS_ENABLED: 'true',
  ADVANCES_ENABLED: 'true',
} as const;

function getReq(path: string, session?: QaHttpSession): Request {
  return new Request(`${QA_ORIGIN}${path}`, session ? { headers: { cookie: session.cookie } } : {});
}

function mutateReq(
  method: 'POST' | 'PATCH' | 'DELETE',
  path: string,
  options: {
    session?: QaHttpSession;
    body?: unknown;
    csrf?: boolean;
    origin?: string;
  } = {}
): Request {
  const headers: Record<string, string> = options.session
    ? options.session.jsonHeaders(options.csrf ?? true)
    : { 'content-type': 'application/json', origin: QA_ORIGIN };
  if (options.origin !== undefined) {
    headers.origin = options.origin;
  }
  return new Request(`${QA_ORIGIN}${path}`, {
    method,
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
}

async function errorCode(response: Response): Promise<string> {
  const body = (await response.json()) as { error?: { code?: string } };
  return body.error?.code ?? '';
}

function assertNoFullIban(haystack: string, label: string): void {
  expect(haystack, `${label} leaked compact IBAN`).not.toContain(FULL_IBAN);
  expect(haystack, `${label} leaked spaced IBAN`).not.toContain(SPACED_IBAN);
  expect(haystack.replace(/\s+/g, ''), `${label} leaked normalized IBAN`).not.toContain(FULL_IBAN);
}

function renderWithIntl(locale: 'ro' | 'en', element: React.ReactElement): string {
  const messages = locale === 'en' ? enCatalog : roCatalog;
  const Provider = NextIntlClientProvider as React.ComponentType<{
    locale: string;
    messages: Record<string, unknown>;
    timeZone: string;
    children?: React.ReactNode;
  }>;
  return renderToStaticMarkup(
    createElement(Provider, { locale, messages, timeZone: 'Europe/Bucharest' }, element)
  );
}

describePg('P2-14 Independent Security, RBAC, Privacy, AC-3, E06 & UI QA Gate (#104)', () => {
  const db = new PrismaClient();
  const runId = `p2sec${randomUUID().replace(/-/g, '').slice(0, 8)}`;
  const todayIso = getTodayBucharestIso();
  const currentYear = Number(todayIso.slice(0, 4));
  const periodStart = `${currentYear}-01-01`;
  const periodEnd = `${currentYear}-12-31`;
  const futureDueDate = addCalendarDaysIso(todayIso, 45);
  const currentMonth = formatBucharestYearMonth(new Date());

  const createdUserIds: string[] = [];
  const createdProjectIds: string[] = [];
  const createdBudgetIds: string[] = [];
  const createdAdvanceIds: string[] = [];
  const createdExpenseIds: string[] = [];
  const extraAuditEntityIds: string[] = [];
  let storage: ReturnType<typeof temporaryStorage> | undefined;
  let projectSeq = 0;

  async function createIsolatedProject(): Promise<{ id: string; code: string }> {
    const code = TEST_PROJECT_POOL[projectSeq % TEST_PROJECT_POOL.length]!;
    projectSeq += 1;
    return db.project.findUniqueOrThrow({
      where: { code },
      select: { id: true, code: true },
    });
  }

  async function createTempUser(
    suffix: string,
    branch: Branch | null,
    roles: ReadonlyArray<{ readonly role: Role; readonly branch: Branch | null }>
  ): Promise<string> {
    const id = `${runId}-u-${suffix}`;
    createdUserIds.push(id);
    await db.user.create({
      data: {
        id,
        email: `${id}@example.com`,
        name: `QA104 ${suffix}`,
        branch,
        roles: {
          create: roles.map((r, idx) => ({
            id: `${id}-r-${idx}`,
            role: r.role,
            branch: r.branch,
          })),
        },
      },
    });
    return id;
  }

  async function createBudgetViaHttp(
    financeSession: QaHttpSession,
    input: {
      projectCode: string;
      branch: Branch;
      limitMinor: number;
      reason?: string;
      authorizationRef?: string;
    }
  ): Promise<BudgetDto> {
    const res = await postBudget(
      mutateReq('POST', '/api/budgets', {
        session: financeSession,
        body: {
          projectCode: input.projectCode,
          branch: input.branch,
          periodStart,
          periodEnd,
          limitMinor: input.limitMinor,
          reason: input.reason ?? 'Alocare buget test securitate P2-14',
          ...(input.authorizationRef ? { authorizationRef: input.authorizationRef } : {}),
        },
      })
    );
    expect(res.status).toBe(201);
    const { budget } = (await res.json()) as { budget: BudgetDto };
    createdBudgetIds.push(budget.id);
    return budget;
  }

  async function createIssuedAdvanceViaHttp(options: {
    volunteer: QaHttpSession;
    coordinator: QaHttpSession;
    finance: QaHttpSession;
    project: string;
    branch: Branch;
    requestedMinor: number;
    purpose?: string;
  }): Promise<AdvanceDto> {
    const createRes = await postAdvance(
      mutateReq('POST', '/api/advances', {
        session: options.volunteer,
        body: {
          project: options.project,
          branch: options.branch,
          requestedMinor: options.requestedMinor,
          purpose: options.purpose ?? 'Materiale atelier QA104',
        },
      })
    );
    expect(createRes.status).toBe(201);
    let adv = ((await createRes.json()) as { advance: AdvanceDto }).advance;
    createdAdvanceIds.push(adv.id);

    const submitRes = await postSubmitAdvance(
      mutateReq('POST', `/api/advances/${adv.id}/submit`, {
        session: options.volunteer,
        body: { version: adv.version },
      }),
      { params: Promise.resolve({ id: adv.id }) }
    );
    expect(submitRes.status).toBe(200);
    adv = ((await submitRes.json()) as { advance: AdvanceDto }).advance;

    const approveRes = await postApproveAdvance(
      mutateReq('POST', `/api/advances/${adv.id}/approve`, {
        session: options.coordinator,
        body: { version: adv.version },
      }),
      { params: Promise.resolve({ id: adv.id }) }
    );
    expect(approveRes.status).toBe(200);
    adv = ((await approveRes.json()) as { advance: AdvanceDto }).advance;

    const issueRes = await postIssueAdvance(
      mutateReq('POST', `/api/advances/${adv.id}/issue`, {
        session: options.finance,
        body: {
          version: adv.version,
          issuedMinor: options.requestedMinor,
          transactionDate: todayIso,
          reference: `OP-QA104-${adv.id.slice(-6)}`,
        },
      }),
      { params: Promise.resolve({ id: adv.id }) }
    );
    expect(issueRes.status).toBe(200);
    return ((await issueRes.json()) as { advance: AdvanceDto }).advance;
  }

  beforeAll(async () => {
    storage = temporaryStorage();
    await runSeed(db);
    ensureP2WorkflowRuntime();
  });

  beforeEach(() => {
    for (const [key, value] of Object.entries(P2_ALL_ON_FLAGS)) {
      vi.stubEnv(key, value);
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    if (storage) {
      process.env.ATTACHMENTS_STORAGE_DIR = storage.dir;
    }
  });

  afterAll(async () => {
    try {
      if (createdAdvanceIds.length > 0) {
        const advDocs = await db.advanceDocument.findMany({
          where: { advanceId: { in: createdAdvanceIds } },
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
        await db.notification.deleteMany({ where: { entityId: { in: createdAdvanceIds } } });
        await db.financialMovement.deleteMany({ where: { advanceId: { in: createdAdvanceIds } } });
        await db.advanceDeadlineExtension.deleteMany({
          where: { advanceId: { in: createdAdvanceIds } },
        });
        await db.advanceSettlement.deleteMany({ where: { advanceId: { in: createdAdvanceIds } } });
        await db.auditLog.deleteMany({ where: { entityId: { in: createdAdvanceIds } } });
      }

      if (createdBudgetIds.length > 0) {
        await db.notification.deleteMany({ where: { entityId: { in: createdBudgetIds } } });
        await db.budgetEntry.deleteMany({ where: { budgetId: { in: createdBudgetIds } } });
        await db.budgetAllocationEvent.deleteMany({
          where: { budgetId: { in: createdBudgetIds } },
        });
        await db.auditLog.deleteMany({ where: { entityId: { in: createdBudgetIds } } });
      }

      if (createdExpenseIds.length > 0) {
        await db.advanceSettlement.deleteMany({ where: { expenseId: { in: createdExpenseIds } } });
      }

      await deleteExpenses(db, createdExpenseIds, extraAuditEntityIds);

      if (createdAdvanceIds.length > 0) {
        await db.advance.deleteMany({ where: { id: { in: createdAdvanceIds } } });
      }
      if (createdBudgetIds.length > 0) {
        await db.projectBudget.deleteMany({ where: { id: { in: createdBudgetIds } } });
      }
      if (createdProjectIds.length > 0) {
        await db.project.deleteMany({ where: { id: { in: createdProjectIds } } });
      }
      if (createdUserIds.length > 0) {
        await db.notification.deleteMany({ where: { recipientId: { in: createdUserIds } } });
        await db.auditLog.deleteMany({ where: { actorId: { in: createdUserIds } } });
        await db.user.deleteMany({ where: { id: { in: createdUserIds } } });
      }
    } finally {
      storage?.restore();
      await db.$disconnect();
    }
  });

  it('enforces 401 UNAUTHENTICATED, CSRF_INVALID and CSRF_ORIGIN_INVALID before RBAC across all P2 endpoints and rejects hostile queries', async () => {
    const dummyId = 'qa104-nonexistent-id';

    // 1. Unauthenticated requests across every P2 route -> 401 UNAUTHENTICATED
    const unauthResponses = await Promise.all([
      getBudgets(getReq('/api/budgets')),
      postBudget(mutateReq('POST', '/api/budgets', { body: {} })),
      getBudgetById(getReq(`/api/budgets/${dummyId}`), {
        params: Promise.resolve({ id: dummyId }),
      }),
      patchBudget(mutateReq('PATCH', `/api/budgets/${dummyId}`, { body: {} }), {
        params: Promise.resolve({ id: dummyId }),
      }),
      getBudgetEntries(getReq(`/api/budgets/${dummyId}/entries`), {
        params: Promise.resolve({ id: dummyId }),
      }),
      getBudgetImpact(
        getReq('/api/budgets/impact?projectCode=ROSDC&branch=CLUJ_NAPOCA&amountMinor=1000')
      ),
      getAdvances(getReq('/api/advances')),
      postAdvance(mutateReq('POST', '/api/advances', { body: {} })),
      getAdvanceById(getReq(`/api/advances/${dummyId}`), {
        params: Promise.resolve({ id: dummyId }),
      }),
      patchAdvance(mutateReq('PATCH', `/api/advances/${dummyId}`, { body: {} }), {
        params: Promise.resolve({ id: dummyId }),
      }),
      postSubmitAdvance(mutateReq('POST', `/api/advances/${dummyId}/submit`, { body: {} }), {
        params: Promise.resolve({ id: dummyId }),
      }),
      postApproveAdvance(mutateReq('POST', `/api/advances/${dummyId}/approve`, { body: {} }), {
        params: Promise.resolve({ id: dummyId }),
      }),
      postRejectAdvance(mutateReq('POST', `/api/advances/${dummyId}/reject`, { body: {} }), {
        params: Promise.resolve({ id: dummyId }),
      }),
      postIssueAdvance(mutateReq('POST', `/api/advances/${dummyId}/issue`, { body: {} }), {
        params: Promise.resolve({ id: dummyId }),
      }),
      postExtendAdvanceDeadline(
        mutateReq('POST', `/api/advances/${dummyId}/extend-deadline`, { body: {} }),
        { params: Promise.resolve({ id: dummyId }) }
      ),
      postFullReturnAdvance(
        mutateReq('POST', `/api/advances/${dummyId}/full-return`, { body: {} }),
        { params: Promise.resolve({ id: dummyId }) }
      ),
      getAdvanceDocuments(getReq(`/api/advances/${dummyId}/documents`), {
        params: Promise.resolve({ id: dummyId }),
      }),
      postGenerateAdvanceDocument(
        mutateReq('POST', `/api/advances/${dummyId}/documents`, { body: {} }),
        { params: Promise.resolve({ id: dummyId }) }
      ),
      getOutstandingAdvances(getReq('/api/advances/outstanding')),
      getAdvanceDocumentDownload(getReq(`/api/advance-documents/${dummyId}`), {
        params: Promise.resolve({ id: dummyId }),
      }),
      postExpenseAdvance(mutateReq('POST', `/api/expenses/${dummyId}/advance`, { body: {} }), {
        params: Promise.resolve({ id: dummyId }),
      }),
      deleteExpenseAdvance(mutateReq('DELETE', `/api/expenses/${dummyId}/advance`), {
        params: Promise.resolve({ id: dummyId }),
      }),
      postScanDeadlines(mutateReq('POST', '/api/notifications/scan-deadlines')),
    ]);

    for (const [idx, res] of unauthResponses.entries()) {
      expect(res.status, `unauth[${idx}]`).toBe(401);
      expect(await errorCode(res), `unauth[${idx}]`).toBe(ERROR_CODES.UNAUTHENTICATED);
    }

    // 2. Missing CSRF & foreign Origin MUST fail BEFORE RBAC (verified with non-privileged PARTICIPANT)
    const participant = await loginQaUser(SEED_IDS.users.participant);
    const runP2Mutations = (opts: { csrf: boolean; origin?: string }) =>
      Promise.all([
        postBudget(mutateReq('POST', '/api/budgets', { session: participant, body: {}, ...opts })),
        patchBudget(
          mutateReq('PATCH', `/api/budgets/${dummyId}`, {
            session: participant,
            body: {},
            ...opts,
          }),
          { params: Promise.resolve({ id: dummyId }) }
        ),
        postAdvance(
          mutateReq('POST', '/api/advances', { session: participant, body: {}, ...opts })
        ),
        patchAdvance(
          mutateReq('PATCH', `/api/advances/${dummyId}`, {
            session: participant,
            body: {},
            ...opts,
          }),
          { params: Promise.resolve({ id: dummyId }) }
        ),
        postSubmitAdvance(
          mutateReq('POST', `/api/advances/${dummyId}/submit`, {
            session: participant,
            body: {},
            ...opts,
          }),
          { params: Promise.resolve({ id: dummyId }) }
        ),
        postApproveAdvance(
          mutateReq('POST', `/api/advances/${dummyId}/approve`, {
            session: participant,
            body: {},
            ...opts,
          }),
          { params: Promise.resolve({ id: dummyId }) }
        ),
        postRejectAdvance(
          mutateReq('POST', `/api/advances/${dummyId}/reject`, {
            session: participant,
            body: {},
            ...opts,
          }),
          { params: Promise.resolve({ id: dummyId }) }
        ),
        postIssueAdvance(
          mutateReq('POST', `/api/advances/${dummyId}/issue`, {
            session: participant,
            body: {},
            ...opts,
          }),
          { params: Promise.resolve({ id: dummyId }) }
        ),
        postExtendAdvanceDeadline(
          mutateReq('POST', `/api/advances/${dummyId}/extend-deadline`, {
            session: participant,
            body: {},
            ...opts,
          }),
          { params: Promise.resolve({ id: dummyId }) }
        ),
        postFullReturnAdvance(
          mutateReq('POST', `/api/advances/${dummyId}/full-return`, {
            session: participant,
            body: {},
            ...opts,
          }),
          { params: Promise.resolve({ id: dummyId }) }
        ),
        postGenerateAdvanceDocument(
          mutateReq('POST', `/api/advances/${dummyId}/documents`, {
            session: participant,
            body: {},
            ...opts,
          }),
          { params: Promise.resolve({ id: dummyId }) }
        ),
        postExpenseAdvance(
          mutateReq('POST', `/api/expenses/${dummyId}/advance`, {
            session: participant,
            body: {},
            ...opts,
          }),
          { params: Promise.resolve({ id: dummyId }) }
        ),
        deleteExpenseAdvance(
          mutateReq('DELETE', `/api/expenses/${dummyId}/advance`, {
            session: participant,
            ...opts,
          }),
          { params: Promise.resolve({ id: dummyId }) }
        ),
        postScanDeadlines(
          mutateReq('POST', '/api/notifications/scan-deadlines', {
            session: participant,
            ...opts,
          })
        ),
      ]);

    const missingCsrfResponses = await runP2Mutations({ csrf: false });
    for (const [idx, res] of missingCsrfResponses.entries()) {
      expect(res.status, `no-csrf[${idx}]`).toBe(403);
      expect(await errorCode(res), `no-csrf[${idx}]`).toBe(ERROR_CODES.CSRF_INVALID);
    }

    const evilOriginResponses = await runP2Mutations({ csrf: true, origin: EVIL_ORIGIN });
    for (const [idx, res] of evilOriginResponses.entries()) {
      expect(res.status, `evil-origin[${idx}]`).toBe(403);
      expect(await errorCode(res), `evil-origin[${idx}]`).toBe(ERROR_CODES.CSRF_ORIGIN_INVALID);
    }

    // 3. Hostile query & path inputs on P2 read endpoints
    const finance = await loginQaUser(SEED_IDS.users.financiarCluj);
    for (const query of ['page=0', 'pageSize=101', 'branch=MARS', 'unknown=1']) {
      const budRes = await getBudgets(getReq(`/api/budgets?${query}`, finance));
      expect(budRes.status, `budgets?${query}`).toBe(400);
      expect(await errorCode(budRes), `budgets?${query}`).toBe(ERROR_CODES.INVALID_QUERY);

      const advRes = await getAdvances(getReq(`/api/advances?${query}`, finance));
      expect(advRes.status, `advances?${query}`).toBe(400);
      expect(await errorCode(advRes), `advances?${query}`).toBe(ERROR_CODES.INVALID_QUERY);
    }
    for (const query of ['overdueOnly=maybe', 'branch=MARS', 'unknown=1']) {
      const outRes = await getOutstandingAdvances(
        getReq(`/api/advances/outstanding?${query}`, finance)
      );
      expect(outRes.status, `outstanding?${query}`).toBe(400);
      expect(await errorCode(outRes), `outstanding?${query}`).toBe(ERROR_CODES.INVALID_QUERY);
    }
    const hostileBudgetId = await getBudgetById(getReq('/api/budgets/../../etc/passwd', finance), {
      params: Promise.resolve({ id: '../../etc/passwd' }),
    });
    expect(hostileBudgetId.status).toBe(404);
    expect(await errorCode(hostileBudgetId)).toBe(ERROR_CODES.RESOURCE_NOT_FOUND);
  });

  it('enforces RBAC, E15 cross-branch isolation, volunteer isolation, IDOR anti-enumeration, and ADMIN read-only oversight across every P2 surface', async () => {
    const project = await createIsolatedProject();
    const finTimisoaraId = await createTempUser('fin-tm', Branch.TIMISOARA, [
      { role: Role.FINANCIAR, branch: Branch.TIMISOARA },
    ]);

    const volCluj = await loginQaUser(SEED_IDS.users.voluntarCluj);
    const otherVol = await loginQaUser(SEED_IDS.users.voluntarMultiBranch);
    const coordCluj = await loginQaUser(SEED_IDS.users.coordinatorCluj);
    const coordBuc = await loginQaUser(SEED_IDS.users.coordinatorBucuresti);
    const finCluj = await loginQaUser(SEED_IDS.users.financiarCluj);
    const finTimisoara = await loginQaUser(finTimisoaraId);
    const admin = await loginQaUser(SEED_IDS.users.admin);
    const participant = await loginQaUser(SEED_IDS.users.participant);
    const editor = await loginQaUser(SEED_IDS.users.editorStiri);

    // Provision Cluj budget + issued advance + advance PDF + linked expense + notifications
    const budget = await createBudgetViaHttp(finCluj, {
      projectCode: project.code,
      branch: Branch.CLUJ_NAPOCA,
      limitMinor: 100_000,
    });

    const advance = await createIssuedAdvanceViaHttp({
      volunteer: volCluj,
      coordinator: coordCluj,
      finance: finCluj,
      project: project.code,
      branch: Branch.CLUJ_NAPOCA,
      requestedMinor: 30_000,
    });

    // Generate an Advance Issuance PDF so we can test PDF RBAC & cross-branch denial
    const genDocRes = await postGenerateAdvanceDocument(
      mutateReq('POST', `/api/advances/${advance.id}/documents`, {
        session: finCluj,
        body: { kind: AdvanceDocumentKind.ADVANCE_ISSUANCE },
      }),
      { params: Promise.resolve({ id: advance.id }) }
    );
    expect(genDocRes.status).toBe(201);
    const { document: advDoc } = (await genDocRes.json()) as {
      document: AdvanceDocumentRegistryDto;
    };

    // Create an editable draft expense in Cluj for volunteer & link advance
    const draftExpense = await createDraft(volCluj, {
      project: project.code,
      branch: Branch.CLUJ_NAPOCA,
      iban: FULL_IBAN,
      lines: [{ supplier: 'RBAC Furnizor SRL', amountMinor: 45_000, date: todayIso }],
    });
    createdExpenseIds.push(draftExpense.id);

    const linkRes = await postExpenseAdvance(
      mutateReq('POST', `/api/expenses/${draftExpense.id}/advance`, {
        session: volCluj,
        body: { advanceId: advance.id, expenseVersion: draftExpense.version },
      }),
      { params: Promise.resolve({ id: draftExpense.id }) }
    );
    expect(linkRes.status).toBe(201);

    // Find a real notification emitted for the Cluj advance
    const clujNotif = await db.notification.findFirstOrThrow({
      where: { entityId: advance.id },
      select: { id: true, recipientId: true },
    });

    // A. Cross-branch COORDONATOR_FILIALA (BUCURESTI) & cross-branch FINANCIAR (TIMISOARA)
    for (const [label, outsider, isFinance] of [
      ['coordBuc', coordBuc, false],
      ['finTimisoara', finTimisoara, true],
    ] as const) {
      // Budgets list & branch filter
      const listWrongBranch = await getBudgets(getReq(`/api/budgets?branch=CLUJ_NAPOCA`, outsider));
      expect(listWrongBranch.status, `${label} budgets?branch=CLUJ`).toBe(403);
      expect(await errorCode(listWrongBranch)).toBe(ERROR_CODES.BRANCH_NOT_ALLOWED);

      const listOwn = await getBudgets(
        getReq(`/api/budgets?projectCode=${project.code}`, outsider)
      );
      expect(listOwn.status, `${label} budgets own`).toBe(200);
      expect(await listOwn.text()).not.toContain(budget.id);

      // Budget detail & entries anti-enumeration (existing vs missing -> identical 404)
      const existingBud = await getBudgetById(getReq(`/api/budgets/${budget.id}`, outsider), {
        params: Promise.resolve({ id: budget.id }),
      });
      const missingBud = await getBudgetById(getReq(`/api/budgets/${randomUUID()}`, outsider), {
        params: Promise.resolve({ id: randomUUID() }),
      });
      expect(existingBud.status, `${label} get budget`).toBe(404);
      expect(missingBud.status).toBe(404);
      expect(await existingBud.json()).toEqual(await missingBud.json());

      const existingEntries = await getBudgetEntries(
        getReq(`/api/budgets/${budget.id}/entries`, outsider),
        { params: Promise.resolve({ id: budget.id }) }
      );
      const missingEntries = await getBudgetEntries(
        getReq(`/api/budgets/${randomUUID()}/entries`, outsider),
        { params: Promise.resolve({ id: randomUUID() }) }
      );
      expect(existingEntries.status, `${label} budget entries`).toBe(404);
      expect(await existingEntries.json()).toEqual(await missingEntries.json());

      // Budget impact cross-branch -> 403 BRANCH_NOT_ALLOWED
      const impactRes = await getBudgetImpact(
        getReq(
          `/api/budgets/impact?projectCode=${project.code}&branch=CLUJ_NAPOCA&amountMinor=1000`,
          outsider
        )
      );
      expect(impactRes.status, `${label} impact`).toBe(403);
      expect(await errorCode(impactRes)).toBe(ERROR_CODES.BRANCH_NOT_ALLOWED);

      // Budget create/patch cross-branch
      const createCrossRes = await postBudget(
        mutateReq('POST', '/api/budgets', {
          session: outsider,
          body: {
            projectCode: project.code,
            branch: Branch.CLUJ_NAPOCA,
            periodStart: `${currentYear + 1}-01-01`,
            periodEnd: `${currentYear + 1}-12-31`,
            limitMinor: 50_000,
            reason: 'Tentativa cross-branch',
          },
        })
      );
      expect(createCrossRes.status, `${label} post budget`).toBe(403);
      expect(await errorCode(createCrossRes)).toBe(
        isFinance ? ERROR_CODES.BRANCH_NOT_ALLOWED : ERROR_CODES.FORBIDDEN
      );

      const patchCrossRes = await patchBudget(
        mutateReq('PATCH', `/api/budgets/${budget.id}`, {
          session: outsider,
          body: { version: budget.version, limitMinor: 90_000, reason: 'Tentativa cross-branch' },
        }),
        { params: Promise.resolve({ id: budget.id }) }
      );
      expect(patchCrossRes.status, `${label} patch budget`).toBe(isFinance ? 404 : 403);

      // Advances detail anti-enumeration
      const existingAdv = await getAdvanceById(getReq(`/api/advances/${advance.id}`, outsider), {
        params: Promise.resolve({ id: advance.id }),
      });
      const missingAdv = await getAdvanceById(getReq(`/api/advances/${randomUUID()}`, outsider), {
        params: Promise.resolve({ id: randomUUID() }),
      });
      expect(existingAdv.status, `${label} get advance`).toBe(404);
      expect(await existingAdv.json()).toEqual(await missingAdv.json());

      // Advances list & outstanding register
      const advList = await getAdvances(getReq(`/api/advances?project=${project.code}`, outsider));
      expect(advList.status).toBe(200);
      expect(await advList.text()).not.toContain(advance.id);

      const outWrongBranch = await getOutstandingAdvances(
        getReq('/api/advances/outstanding?branch=CLUJ_NAPOCA', outsider)
      );
      expect(outWrongBranch.status, `${label} outstanding wrong branch`).toBe(403);
      expect(await errorCode(outWrongBranch)).toBe(ERROR_CODES.BRANCH_NOT_ALLOWED);

      const outOwn = await getOutstandingAdvances(getReq('/api/advances/outstanding', outsider));
      expect(outOwn.status).toBe(200);
      expect(await outOwn.text()).not.toContain(advance.id);

      // Advance mutations & documents cross-branch -> 404
      for (const res of [
        await postExtendAdvanceDeadline(
          mutateReq('POST', `/api/advances/${advance.id}/extend-deadline`, {
            session: outsider,
            body: {
              version: advance.version,
              newDueDate: futureDueDate,
              reason: 'Tentativa cross-branch',
            },
          }),
          { params: Promise.resolve({ id: advance.id }) }
        ),
        await postFullReturnAdvance(
          mutateReq('POST', `/api/advances/${advance.id}/full-return`, {
            session: outsider,
            body: {
              version: advance.version,
              transactionDate: todayIso,
              reference: 'OP-EVIL',
            },
          }),
          { params: Promise.resolve({ id: advance.id }) }
        ),
        await getAdvanceDocuments(getReq(`/api/advances/${advance.id}/documents`, outsider), {
          params: Promise.resolve({ id: advance.id }),
        }),
        await postGenerateAdvanceDocument(
          mutateReq('POST', `/api/advances/${advance.id}/documents`, {
            session: outsider,
            body: { kind: AdvanceDocumentKind.ADVANCE_REQUEST },
          }),
          { params: Promise.resolve({ id: advance.id }) }
        ),
        await getAdvanceDocumentDownload(
          getReq(`/api/advance-documents/${advDoc.id}?variant=redacted`, outsider),
          { params: Promise.resolve({ id: advDoc.id }) }
        ),
        await getAdvanceDocumentDownload(
          getReq(`/api/advance-documents/${advDoc.id}?variant=full`, outsider),
          { params: Promise.resolve({ id: advDoc.id }) }
        ),
        await deleteExpenseAdvance(
          mutateReq('DELETE', `/api/expenses/${draftExpense.id}/advance`, {
            session: outsider,
          }),
          { params: Promise.resolve({ id: draftExpense.id }) }
        ),
      ]) {
        expect(res.status, `${label} cross-branch action`).toBe(404);
        expect(await errorCode(res)).toBe(ERROR_CODES.RESOURCE_NOT_FOUND);
      }

      // Cross-branch notification isolation
      const notifInbox = await getNotifications(
        getReq('/api/notifications?pageSize=100', outsider)
      );
      expect(notifInbox.status).toBe(200);
      expect(await notifInbox.text()).not.toContain(advance.id);

      const existingNotifRead = await postNotificationRead(
        mutateReq('POST', `/api/notifications/${clujNotif.id}/read`, { session: outsider }),
        { params: Promise.resolve({ id: clujNotif.id }) }
      );
      const missingNotifRead = await postNotificationRead(
        mutateReq('POST', `/api/notifications/${randomUUID()}/read`, { session: outsider }),
        { params: Promise.resolve({ id: randomUUID() }) }
      );
      expect(existingNotifRead.status).toBe(404);
      expect(await existingNotifRead.json()).toEqual(await missingNotifRead.json());
    }

    // B. VOLUNTAR (another volunteer + own volunteer on budgets) & non-expense roles
    for (const [label, userSession] of [
      ['otherVol', otherVol],
      ['volCluj', volCluj],
      ['participant', participant],
      ['editor', editor],
    ] as const) {
      for (const res of [
        await getBudgets(getReq('/api/budgets', userSession)),
        await getBudgetById(getReq(`/api/budgets/${budget.id}`, userSession), {
          params: Promise.resolve({ id: budget.id }),
        }),
        await getBudgetEntries(getReq(`/api/budgets/${budget.id}/entries`, userSession), {
          params: Promise.resolve({ id: budget.id }),
        }),
        await getBudgetImpact(
          getReq(
            `/api/budgets/impact?projectCode=${project.code}&branch=CLUJ_NAPOCA&amountMinor=1000`,
            userSession
          )
        ),
        await postBudget(
          mutateReq('POST', '/api/budgets', {
            session: userSession,
            body: {
              projectCode: project.code,
              branch: Branch.CLUJ_NAPOCA,
              periodStart: `${currentYear + 2}-01-01`,
              periodEnd: `${currentYear + 2}-12-31`,
              limitMinor: 10_000,
              reason: 'Neautorizat',
            },
          })
        ),
        await postScanDeadlines(
          mutateReq('POST', '/api/notifications/scan-deadlines', { session: userSession })
        ),
      ]) {
        expect(res.status, `${label} budget/scan denied`).toBe(403);
        expect(await errorCode(res)).toBe(ERROR_CODES.FORBIDDEN);
      }
    }

    // Other volunteer (same branch CLUJ_NAPOCA) cannot inspect volCluj's advance, docs, or outstanding entry
    for (const [label, userSession] of [
      ['otherVol', otherVol],
      ['participant', participant],
      ['editor', editor],
    ] as const) {
      const existingAdv = await getAdvanceById(getReq(`/api/advances/${advance.id}`, userSession), {
        params: Promise.resolve({ id: advance.id }),
      });
      const missingAdv = await getAdvanceById(
        getReq(`/api/advances/${randomUUID()}`, userSession),
        { params: Promise.resolve({ id: randomUUID() }) }
      );
      expect(existingAdv.status, `${label} other adv`).toBe(404);
      expect(await existingAdv.json()).toEqual(await missingAdv.json());

      const advList = await getAdvances(getReq('/api/advances?pageSize=100', userSession));
      expect(advList.status).toBe(200);
      expect(await advList.text()).not.toContain(advance.id);

      const outList = await getOutstandingAdvances(
        getReq('/api/advances/outstanding?pageSize=100', userSession)
      );
      expect(outList.status).toBe(200);
      expect(await outList.text()).not.toContain(advance.id);

      const docList = await getAdvanceDocuments(
        getReq(`/api/advances/${advance.id}/documents`, userSession),
        { params: Promise.resolve({ id: advance.id }) }
      );
      expect(docList.status, `${label} other adv docs`).toBe(404);

      const docDl = await getAdvanceDocumentDownload(
        getReq(`/api/advance-documents/${advDoc.id}?variant=redacted`, userSession),
        { params: Promise.resolve({ id: advDoc.id }) }
      );
      expect(docDl.status, `${label} other adv doc dl`).toBe(404);
    }

    // Volunteer requesting an unauthorized branch on outstanding register -> 403 BRANCH_NOT_ALLOWED
    const volWrongBranchOut = await getOutstandingAdvances(
      getReq('/api/advances/outstanding?branch=BUCURESTI', volCluj)
    );
    expect(volWrongBranchOut.status).toBe(403);
    expect(await errorCode(volWrongBranchOut)).toBe(ERROR_CODES.BRANCH_NOT_ALLOWED);

    // Author volunteer CAN view own redacted PDF, CANNOT generate PDF or download variant=full
    const ownRedactedPdf = await getAdvanceDocumentDownload(
      getReq(`/api/advance-documents/${advDoc.id}?variant=redacted`, volCluj),
      { params: Promise.resolve({ id: advDoc.id }) }
    );
    expect(ownRedactedPdf.status).toBe(200);

    const ownFullPdf = await getAdvanceDocumentDownload(
      getReq(`/api/advance-documents/${advDoc.id}?variant=full`, volCluj),
      { params: Promise.resolve({ id: advDoc.id }) }
    );
    expect(ownFullPdf.status).toBe(403);
    expect(await errorCode(ownFullPdf)).toBe(ERROR_CODES.FORBIDDEN);

    const volGenPdf = await postGenerateAdvanceDocument(
      mutateReq('POST', `/api/advances/${advance.id}/documents`, {
        session: volCluj,
        body: { kind: AdvanceDocumentKind.ADVANCE_REQUEST },
      }),
      { params: Promise.resolve({ id: advance.id }) }
    );
    expect(volGenPdf.status).toBe(403);
    expect(await errorCode(volGenPdf)).toBe(ERROR_CODES.FORBIDDEN);

    // C. ADMIN read-only oversight (can read masked/redacted, NEVER mutate, NEVER full PDF/IBAN)
    const adminReads = await Promise.all([
      getBudgets(getReq(`/api/budgets?projectCode=${project.code}`, admin)),
      getBudgetById(getReq(`/api/budgets/${budget.id}`, admin), {
        params: Promise.resolve({ id: budget.id }),
      }),
      getBudgetEntries(getReq(`/api/budgets/${budget.id}/entries`, admin), {
        params: Promise.resolve({ id: budget.id }),
      }),
      getBudgetImpact(
        getReq(
          `/api/budgets/impact?projectCode=${project.code}&branch=CLUJ_NAPOCA&amountMinor=1000`,
          admin
        )
      ),
      getAdvances(getReq(`/api/advances?project=${project.code}`, admin)),
      getAdvanceById(getReq(`/api/advances/${advance.id}`, admin), {
        params: Promise.resolve({ id: advance.id }),
      }),
      getOutstandingAdvances(getReq(`/api/advances/outstanding?project=${project.code}`, admin)),
      getAdvanceDocuments(getReq(`/api/advances/${advance.id}/documents`, admin), {
        params: Promise.resolve({ id: advance.id }),
      }),
      getAdvanceDocumentDownload(
        getReq(`/api/advance-documents/${advDoc.id}?variant=redacted`, admin),
        { params: Promise.resolve({ id: advDoc.id }) }
      ),
    ]);
    for (const [idx, res] of adminReads.entries()) {
      expect(res.status, `admin read[${idx}]`).toBe(200);
    }

    // Admin sees masked IBAN only on linked expense
    const adminExpRes = await getExpenseById(getReq(`/api/expenses/${draftExpense.id}`, admin), {
      params: Promise.resolve({ id: draftExpense.id }),
    });
    expect(adminExpRes.status).toBe(200);
    const adminExpText = await adminExpRes.text();
    assertNoFullIban(adminExpText, 'ADMIN expense detail');
    expect((JSON.parse(adminExpText) as { expense: ExpenseDto }).expense.ibanMasked).toBe(
      MASKED_IBAN
    );

    // Admin DENIED on all P2 mutations, full PDF, scan-deadlines, and XLSX/CSV export
    const submittedForAdmin = await postAdvance(
      mutateReq('POST', '/api/advances', {
        session: volCluj,
        body: {
          project: project.code,
          branch: Branch.CLUJ_NAPOCA,
          requestedMinor: 10_000,
          purpose: 'Avans pentru verificare ADMIN read-only',
        },
      })
    );
    expect(submittedForAdmin.status).toBe(201);
    const subAdv = ((await submittedForAdmin.json()) as { advance: AdvanceDto }).advance;
    createdAdvanceIds.push(subAdv.id);
    const subAdvSubmit = await postSubmitAdvance(
      mutateReq('POST', `/api/advances/${subAdv.id}/submit`, {
        session: volCluj,
        body: { version: subAdv.version },
      }),
      { params: Promise.resolve({ id: subAdv.id }) }
    );
    expect(subAdvSubmit.status).toBe(200);
    const subAdvV2 = ((await subAdvSubmit.json()) as { advance: AdvanceDto }).advance;

    const adminDenied = await Promise.all([
      postBudget(
        mutateReq('POST', '/api/budgets', {
          session: admin,
          body: {
            projectCode: project.code,
            branch: Branch.CLUJ_NAPOCA,
            periodStart: `${currentYear + 3}-01-01`,
            periodEnd: `${currentYear + 3}-12-31`,
            limitMinor: 10_000,
            reason: 'Admin nu poate crea bugete',
          },
        })
      ),
      patchBudget(
        mutateReq('PATCH', `/api/budgets/${budget.id}`, {
          session: admin,
          body: { version: budget.version, limitMinor: 95_000, reason: 'Admin nu poate edita' },
        }),
        { params: Promise.resolve({ id: budget.id }) }
      ),
      postApproveAdvance(
        mutateReq('POST', `/api/advances/${subAdvV2.id}/approve`, {
          session: admin,
          body: { version: subAdvV2.version },
        }),
        { params: Promise.resolve({ id: subAdvV2.id }) }
      ),
      postRejectAdvance(
        mutateReq('POST', `/api/advances/${subAdvV2.id}/reject`, {
          session: admin,
          body: { version: subAdvV2.version, reason: 'Admin nu poate respinge' },
        }),
        { params: Promise.resolve({ id: subAdvV2.id }) }
      ),
      postExtendAdvanceDeadline(
        mutateReq('POST', `/api/advances/${advance.id}/extend-deadline`, {
          session: admin,
          body: {
            version: advance.version,
            newDueDate: futureDueDate,
            reason: 'Admin nu poate prelungi',
          },
        }),
        { params: Promise.resolve({ id: advance.id }) }
      ),
      postFullReturnAdvance(
        mutateReq('POST', `/api/advances/${advance.id}/full-return`, {
          session: admin,
          body: {
            version: advance.version,
            transactionDate: todayIso,
            reference: 'OP-ADMIN',
          },
        }),
        { params: Promise.resolve({ id: advance.id }) }
      ),
      postGenerateAdvanceDocument(
        mutateReq('POST', `/api/advances/${advance.id}/documents`, {
          session: admin,
          body: { kind: AdvanceDocumentKind.ADVANCE_REQUEST },
        }),
        { params: Promise.resolve({ id: advance.id }) }
      ),
      getAdvanceDocumentDownload(
        getReq(`/api/advance-documents/${advDoc.id}?variant=full`, admin),
        { params: Promise.resolve({ id: advDoc.id }) }
      ),
      postScanDeadlines(mutateReq('POST', '/api/notifications/scan-deadlines', { session: admin })),
      getReportsExport(getReq(`/api/reports/export?month=${currentMonth}&format=xlsx`, admin)),
      deleteExpenseAdvance(
        mutateReq('DELETE', `/api/expenses/${draftExpense.id}/advance`, { session: admin }),
        { params: Promise.resolve({ id: draftExpense.id }) }
      ),
    ]);

    for (const [idx, res] of adminDenied.entries()) {
      expect(res.status, `admin denied[${idx}]`).toBe(403);
      expect(await errorCode(res), `admin denied[${idx}]`).toBe(ERROR_CODES.FORBIDDEN);
    }
  });

  it('enforces AC-3 anti-self-approval across EVERY P2 advance and settlement action in direct HTTP and UI markup', async () => {
    const project = await createIsolatedProject();
    const testBranch = Branch.BUZAU;

    // Multi-role user holding VOLUNTAR + COORDONATOR_FILIALA + FINANCIAR + ADMIN on BUZAU
    const superAuthorId = await createTempUser('ac3-super', testBranch, [
      { role: Role.VOLUNTAR, branch: testBranch },
      { role: Role.COORDONATOR_FILIALA, branch: testBranch },
      { role: Role.FINANCIAR, branch: testBranch },
      { role: Role.ADMIN, branch: null },
    ]);
    const peerCoordId = await createTempUser('ac3-coord', testBranch, [
      { role: Role.COORDONATOR_FILIALA, branch: testBranch },
    ]);
    const peerFinId = await createTempUser('ac3-fin', testBranch, [
      { role: Role.FINANCIAR, branch: testBranch },
    ]);

    const superAuthor = await loginQaUser(superAuthorId);
    const peerCoord = await loginQaUser(peerCoordId);
    const peerFin = await loginQaUser(peerFinId);

    // 1. Author creates & submits own advance
    const createRes = await postAdvance(
      mutateReq('POST', '/api/advances', {
        session: superAuthor,
        body: {
          project: project.code,
          branch: testBranch,
          requestedMinor: 40_000,
          purpose: 'Test AC-3 anti-auto-aprobare P2',
        },
      })
    );
    expect(createRes.status).toBe(201);
    let adv = ((await createRes.json()) as { advance: AdvanceDto }).advance;
    createdAdvanceIds.push(adv.id);

    const submitRes = await postSubmitAdvance(
      mutateReq('POST', `/api/advances/${adv.id}/submit`, {
        session: superAuthor,
        body: { version: adv.version },
      }),
      { params: Promise.resolve({ id: adv.id }) }
    );
    expect(submitRes.status).toBe(200);
    adv = ((await submitRes.json()) as { advance: AdvanceDto }).advance;

    // Self-approve & self-reject on SUBMITTED -> 403 SELF_APPROVAL_FORBIDDEN
    for (const [label, res] of [
      [
        'self-approve',
        await postApproveAdvance(
          mutateReq('POST', `/api/advances/${adv.id}/approve`, {
            session: superAuthor,
            body: { version: adv.version },
          }),
          { params: Promise.resolve({ id: adv.id }) }
        ),
      ],
      [
        'self-reject-submitted',
        await postRejectAdvance(
          mutateReq('POST', `/api/advances/${adv.id}/reject`, {
            session: superAuthor,
            body: { version: adv.version, reason: 'Tentativa respingere proprie' },
          }),
          { params: Promise.resolve({ id: adv.id }) }
        ),
      ],
    ] as const) {
      expect(res.status, label).toBe(403);
      expect(await errorCode(res), label).toBe(ERROR_CODES.SELF_APPROVAL_FORBIDDEN);
    }

    // Peer coordinator approves -> now APPROVED
    const peerApproveRes = await postApproveAdvance(
      mutateReq('POST', `/api/advances/${adv.id}/approve`, {
        session: peerCoord,
        body: { version: adv.version },
      }),
      { params: Promise.resolve({ id: adv.id }) }
    );
    expect(peerApproveRes.status).toBe(200);
    adv = ((await peerApproveRes.json()) as { advance: AdvanceDto }).advance;

    // Self-reject (from APPROVED) & self-issue -> 403 SELF_APPROVAL_FORBIDDEN
    for (const [label, res] of [
      [
        'self-reject-approved',
        await postRejectAdvance(
          mutateReq('POST', `/api/advances/${adv.id}/reject`, {
            session: superAuthor,
            body: { version: adv.version, reason: 'Tentativa respingere proprie aprobata' },
          }),
          { params: Promise.resolve({ id: adv.id }) }
        ),
      ],
      [
        'self-issue',
        await postIssueAdvance(
          mutateReq('POST', `/api/advances/${adv.id}/issue`, {
            session: superAuthor,
            body: {
              version: adv.version,
              issuedMinor: 40_000,
              transactionDate: todayIso,
              reference: 'OP-SELF-ISSUE',
            },
          }),
          { params: Promise.resolve({ id: adv.id }) }
        ),
      ],
    ] as const) {
      expect(res.status, label).toBe(403);
      expect(await errorCode(res), label).toBe(ERROR_CODES.SELF_APPROVAL_FORBIDDEN);
    }

    // Peer finance issues -> now ISSUED
    const peerIssueRes = await postIssueAdvance(
      mutateReq('POST', `/api/advances/${adv.id}/issue`, {
        session: peerFin,
        body: {
          version: adv.version,
          issuedMinor: 40_000,
          transactionDate: todayIso,
          reference: 'OP-PEER-ISSUE',
        },
      }),
      { params: Promise.resolve({ id: adv.id }) }
    );
    expect(peerIssueRes.status).toBe(200);
    adv = ((await peerIssueRes.json()) as { advance: AdvanceDto }).advance;

    // Self-extend-deadline & self-full-return on ISSUED -> 403 SELF_APPROVAL_FORBIDDEN
    for (const [label, res] of [
      [
        'self-extend-deadline',
        await postExtendAdvanceDeadline(
          mutateReq('POST', `/api/advances/${adv.id}/extend-deadline`, {
            session: superAuthor,
            body: {
              version: adv.version,
              newDueDate: futureDueDate,
              reason: 'Tentativa prelungire proprie',
            },
          }),
          { params: Promise.resolve({ id: adv.id }) }
        ),
      ],
      [
        'self-full-return',
        await postFullReturnAdvance(
          mutateReq('POST', `/api/advances/${adv.id}/full-return`, {
            session: superAuthor,
            body: {
              version: adv.version,
              transactionDate: todayIso,
              reference: 'OP-SELF-RETURN',
            },
          }),
          { params: Promise.resolve({ id: adv.id }) }
        ),
      ],
    ] as const) {
      expect(res.status, label).toBe(403);
      expect(await errorCode(res), label).toBe(ERROR_CODES.SELF_APPROVAL_FORBIDDEN);
    }

    // Self-settlement via linked expense POST /api/expenses/:id/pay -> 403 SELF_APPROVAL_FORBIDDEN
    const exp = await createDraft(superAuthor, {
      project: project.code,
      branch: testBranch,
      iban: FULL_IBAN,
      lines: [{ supplier: 'AC3 Furnizor SRL', amountMinor: 40_000, date: todayIso }],
    });
    createdExpenseIds.push(exp.id);

    const linkRes = await postExpenseAdvance(
      mutateReq('POST', `/api/expenses/${exp.id}/advance`, {
        session: superAuthor,
        body: { advanceId: adv.id, expenseVersion: exp.version },
      }),
      { params: Promise.resolve({ id: exp.id }) }
    );
    expect(linkRes.status).toBe(201);
    const { expenseVersion } = (await linkRes.json()) as { expenseVersion: number };

    let version = await advanceExpenseWorkflow(superAuthor, exp.id, 'submit', expenseVersion);
    version = await advanceExpenseWorkflow(peerCoord, exp.id, 'approve', version);
    version = await advanceExpenseWorkflow(peerFin, exp.id, 'verify', version);

    const selfSettleRes = await postPayExpense(
      mutateReq('POST', `/api/expenses/${exp.id}/pay`, {
        session: superAuthor,
        body: {
          version,
          settlementConfirmation: { confirmZeroDifference: true, note: 'Tentativa self-settle' },
        },
      }),
      { params: Promise.resolve({ id: exp.id }) }
    );
    expect(selfSettleRes.status).toBe(403);
    expect(await errorCode(selfSettleRes)).toBe(ERROR_CODES.SELF_APPROVAL_FORBIDDEN);

    // Verify UI StaffActions disables every action for author on SUBMITTED / APPROVED / ISSUED
    const superViewer: ViewerSessionDto = {
      id: superAuthorId,
      email: `${superAuthorId}@example.com`,
      name: 'Multi-Role Author',
      branch: testBranch,
      roles: [
        { role: 'VOLUNTAR', branch: testBranch },
        { role: 'COORDONATOR_FILIALA', branch: testBranch },
        { role: 'FINANCIAR', branch: testBranch },
        { role: 'ADMIN', branch: null },
      ],
      roleNames: ['VOLUNTAR', 'COORDONATOR_FILIALA', 'FINANCIAR', 'ADMIN'],
      volunteerBranches: {
        allowedBranches: [testBranch],
        autoAssignedBranch: testBranch,
        requiresSelection: false,
      },
    };

    for (const status of ['SUBMITTED', 'APPROVED', 'ISSUED'] as const) {
      const html = renderToStaticMarkup(
        createElement(StaffActions, {
          advance: fromAdvance({ ...adv, status }),
          viewer: superViewer,
          locale: 'ro',
          budgetsEnabled: true,
          onDone: () => undefined,
          onReload: () => undefined,
        })
      );
      const buttonCount = html.match(/<button\b/g)?.length ?? 0;
      const disabledCount = html.match(/\bdisabled=""/g)?.length ?? 0;
      expect(buttonCount, `UI self-approval ${status}`).toBeGreaterThanOrEqual(2);
      expect(disabledCount, `UI self-approval ${status}`).toBe(buttonCount);
      expect(html).toContain('aria-describedby');
    }
  });

  it('passes full IBAN privacy sweep (AC-4, E07) across DTOs, SSR, PDFs, XLSX/CSV, AuditLog & logs, and enforces E06 across all P2 free-text fields', async () => {
    const consoleChunks: string[] = [];
    const capture = (...args: unknown[]) => {
      consoleChunks.push(args.map((a) => String(a)).join(' '));
    };
    vi.spyOn(console, 'log').mockImplementation(capture);
    vi.spyOn(console, 'warn').mockImplementation(capture);
    vi.spyOn(console, 'error').mockImplementation(capture);

    const project = await createIsolatedProject();
    const volCluj = await loginQaUser(SEED_IDS.users.voluntarCluj);
    const coordCluj = await loginQaUser(SEED_IDS.users.coordinatorCluj);
    const finCluj = await loginQaUser(SEED_IDS.users.financiarCluj);
    const admin = await loginQaUser(SEED_IDS.users.admin);

    const budget = await createBudgetViaHttp(finCluj, {
      projectCode: project.code,
      branch: Branch.CLUJ_NAPOCA,
      limitMinor: 100_000,
    });

    const adv = await createIssuedAdvanceViaHttp({
      volunteer: volCluj,
      coordinator: coordCluj,
      finance: finCluj,
      project: project.code,
      branch: Branch.CLUJ_NAPOCA,
      requestedMinor: 50_000,
      purpose: 'Avans sweep IBAN P2-14',
    });

    // Link expense (650 RON -> Scenario 1: reimburse 150 RON) with synthetic full IBAN
    const exp = await createDraft(volCluj, {
      project: project.code,
      branch: Branch.CLUJ_NAPOCA,
      iban: FULL_IBAN,
      lines: [{ supplier: 'Furnizor Sweep IBAN SRL', amountMinor: 65_000, date: todayIso }],
    });
    createdExpenseIds.push(exp.id);

    const linkRes = await postExpenseAdvance(
      mutateReq('POST', `/api/expenses/${exp.id}/advance`, {
        session: volCluj,
        body: { advanceId: adv.id, expenseVersion: exp.version },
      }),
      { params: Promise.resolve({ id: exp.id }) }
    );
    expect(linkRes.status).toBe(201);
    let expVersion = ((await linkRes.json()) as { expenseVersion: number }).expenseVersion;

    expVersion = await advanceExpenseWorkflow(volCluj, exp.id, 'submit', expVersion);
    expVersion = await advanceExpenseWorkflow(coordCluj, exp.id, 'approve', expVersion);
    expVersion = await advanceExpenseWorkflow(finCluj, exp.id, 'verify', expVersion);

    const payRes = await postPayExpense(
      mutateReq('POST', `/api/expenses/${exp.id}/pay`, {
        session: finCluj,
        body: {
          version: expVersion,
          settlementConfirmation: {
            transactionDate: todayIso,
            reference: 'OP-SWEEP-150',
            note: 'Diferenta 150 RON decontata',
          },
        },
      }),
      { params: Promise.resolve({ id: exp.id }) }
    );
    expect(payRes.status).toBe(200);
    const paidExpense = ((await payRes.json()) as { expense: ExpenseDto }).expense;

    // Generate Expense PDF + all 3 Advance PDFs (REQUEST, ISSUANCE, SETTLEMENT)
    const expPdfGen = await postGenerateExpenseDocument(
      mutateReq('POST', `/api/expenses/${exp.id}/documents`, {
        session: finCluj,
        body: { version: paidExpense.version },
      }),
      { params: Promise.resolve({ id: exp.id }) }
    );
    expect([200, 201]).toContain(expPdfGen.status);
    const expDocId = ((await expPdfGen.json()) as { document: { id: string } }).document.id;

    const advDocIds: string[] = [];
    for (const kind of [
      AdvanceDocumentKind.ADVANCE_REQUEST,
      AdvanceDocumentKind.ADVANCE_ISSUANCE,
      AdvanceDocumentKind.ADVANCE_SETTLEMENT,
    ]) {
      const res = await postGenerateAdvanceDocument(
        mutateReq('POST', `/api/advances/${adv.id}/documents`, {
          session: finCluj,
          body: { kind },
        }),
        { params: Promise.resolve({ id: adv.id }) }
      );
      expect(res.status, `generate ${kind}`).toBe(201);
      advDocIds.push(((await res.json()) as { document: { id: string } }).document.id);
    }

    // 1. Non-FINANCIAR JSON DTO sweep
    for (const [roleLabel, session] of [
      ['VOLUNTAR', volCluj],
      ['COORDONATOR_FILIALA', coordCluj],
      ['ADMIN', admin],
    ] as const) {
      const expDetail = await getExpenseById(getReq(`/api/expenses/${exp.id}`, session), {
        params: Promise.resolve({ id: exp.id }),
      });
      expect(expDetail.status).toBe(200);
      const expText = await expDetail.text();
      assertNoFullIban(expText, `${roleLabel} GET /api/expenses/:id`);
      expect(expText).toContain(MASKED_IBAN);

      const expList = await getExpenses(getReq(`/api/expenses?q=${exp.id}`, session));
      expect(expList.status).toBe(200);
      assertNoFullIban(await expList.text(), `${roleLabel} GET /api/expenses`);

      const advDetail = await getAdvanceById(getReq(`/api/advances/${adv.id}`, session), {
        params: Promise.resolve({ id: adv.id }),
      });
      expect(advDetail.status).toBe(200);
      assertNoFullIban(await advDetail.text(), `${roleLabel} GET /api/advances/:id`);

      const advList = await getAdvances(getReq(`/api/advances?project=${project.code}`, session));
      expect(advList.status).toBe(200);
      assertNoFullIban(await advList.text(), `${roleLabel} GET /api/advances`);

      const notifList = await getNotifications(getReq('/api/notifications?pageSize=100', session));
      expect(notifList.status).toBe(200);
      assertNoFullIban(await notifList.text(), `${roleLabel} GET /api/notifications`);

      if (roleLabel !== 'VOLUNTAR') {
        const budDetail = await getBudgetById(getReq(`/api/budgets/${budget.id}`, session), {
          params: Promise.resolve({ id: budget.id }),
        });
        expect(budDetail.status).toBe(200);
        assertNoFullIban(await budDetail.text(), `${roleLabel} GET /api/budgets/:id`);

        const budEntries = await getBudgetEntries(
          getReq(`/api/budgets/${budget.id}/entries`, session),
          { params: Promise.resolve({ id: budget.id }) }
        );
        expect(budEntries.status).toBe(200);
        assertNoFullIban(await budEntries.text(), `${roleLabel} GET /api/budgets/:id/entries`);

        const summaryRes = await getSummary(
          getReq(`/api/reports/summary?project=${project.code}&month=${currentMonth}`, session)
        );
        expect(summaryRes.status).toBe(200);
        assertNoFullIban(await summaryRes.text(), `${roleLabel} GET /api/reports/summary`);
      }
    }

    // Positive check: authorized FINANCIAR DOES receive full IBAN on expense detail
    const finExpDetail = await getExpenseById(getReq(`/api/expenses/${exp.id}`, finCluj), {
      params: Promise.resolve({ id: exp.id }),
    });
    expect(finExpDetail.status).toBe(200);
    expect(((await finExpDetail.json()) as { expense: ExpenseDto }).expense.iban).toBe(FULL_IBAN);

    // 2. Redacted PDFs (Expense + all 3 Advance PDFs) — extracted text, decoded streams AND raw bytes
    const redactedExpPdfRes = await getExpenseDocumentDownload(
      getReq(`/api/documents/${expDocId}?variant=redacted`, coordCluj),
      { params: Promise.resolve({ id: expDocId }) }
    );
    expect(redactedExpPdfRes.status).toBe(200);
    const redactedExpBytes = new Uint8Array(await redactedExpPdfRes.arrayBuffer());
    assertNoFullIban(
      Buffer.from(redactedExpBytes).toString('latin1'),
      'Redacted Expense PDF raw bytes'
    );
    const redactedExpExtracted = await extractPdfText(redactedExpBytes);
    assertNoFullIban(redactedExpExtracted.text, 'Redacted Expense PDF text');
    assertNoFullIban(redactedExpExtracted.decodedStreams, 'Redacted Expense PDF decoded streams');

    for (const docId of advDocIds) {
      const res = await getAdvanceDocumentDownload(
        getReq(`/api/advance-documents/${docId}?variant=redacted`, coordCluj),
        { params: Promise.resolve({ id: docId }) }
      );
      expect(res.status).toBe(200);
      const bytes = new Uint8Array(await res.arrayBuffer());
      assertNoFullIban(
        Buffer.from(bytes).toString('latin1'),
        `Redacted Advance PDF ${docId} raw bytes`
      );
      const extracted = await extractPdfText(bytes);
      assertNoFullIban(extracted.text, `Redacted Advance PDF ${docId} text`);
      assertNoFullIban(extracted.decodedStreams, `Redacted Advance PDF ${docId} decoded streams`);
    }

    // 3. XLSX (all 3 reporting perspectives) & CSV export — ZERO full IBAN
    extraAuditEntityIds.push(
      `xlsx:${project.code}:${currentMonth}`,
      `csv:${project.code}:${currentMonth}`
    );
    const xlsxRes = await getReportsExport(
      getReq(
        `/api/reports/export?project=${project.code}&month=${currentMonth}&format=xlsx`,
        finCluj
      )
    );
    expect(xlsxRes.status).toBe(200);
    const xlsxBytes = new Uint8Array(await xlsxRes.arrayBuffer());
    const workbook = read(xlsxBytes, { type: 'array' });
    expect(workbook.SheetNames).toEqual(
      expect.arrayContaining([
        'Expenses',
        'ExpenseLines',
        'Advances',
        'Settlements',
        'FinancialMovements',
        'Budgets',
        'BudgetLedger',
      ])
    );
    for (const sheetName of workbook.SheetNames) {
      const sheetDump = JSON.stringify(
        utils.sheet_to_json(workbook.Sheets[sheetName]!, { header: 1 })
      );
      assertNoFullIban(sheetDump, `XLSX sheet ${sheetName}`);
    }

    const csvRes = await getReportsExport(
      getReq(
        `/api/reports/export?project=${project.code}&month=${currentMonth}&format=csv`,
        finCluj
      )
    );
    expect(csvRes.status).toBe(200);
    assertNoFullIban(await csvRes.text(), 'CSV export');

    // 4. AuditLog sweep across all entities created in this test
    const auditRows = await db.auditLog.findMany({
      where: {
        entityId: { in: [budget.id, adv.id, exp.id, expDocId, ...advDocIds] },
      },
    });
    expect(auditRows.length).toBeGreaterThan(0);
    assertNoFullIban(JSON.stringify(auditRows), 'AuditLog rows');

    // 5. Console output sweep
    assertNoFullIban(consoleChunks.join('\n'), 'Captured console logs');

    // 6. E06 Free-Text IBAN Rejection across ALL P2 free-text fields (compact + spaced)
    const e06Project = await createIsolatedProject();
    const e06Budget = await createBudgetViaHttp(finCluj, {
      projectCode: e06Project.code,
      branch: Branch.CLUJ_NAPOCA,
      limitMinor: 10_000,
    });

    // Create draft/submitted/approved/issued advances for E06 field checks
    const e06AdvCreate = await postAdvance(
      mutateReq('POST', '/api/advances', {
        session: volCluj,
        body: {
          project: e06Project.code,
          branch: Branch.CLUJ_NAPOCA,
          requestedMinor: 15_000,
          purpose: 'Avans E06 valid',
        },
      })
    );
    expect(e06AdvCreate.status).toBe(201);
    const e06DraftAdv = ((await e06AdvCreate.json()) as { advance: AdvanceDto }).advance;
    createdAdvanceIds.push(e06DraftAdv.id);

    const e06IssuedAdv = await createIssuedAdvanceViaHttp({
      volunteer: volCluj,
      coordinator: coordCluj,
      finance: finCluj,
      project: e06Project.code,
      branch: Branch.CLUJ_NAPOCA,
      requestedMinor: 5_000,
    });

    const e06Exp = await createDraft(volCluj, {
      project: e06Project.code,
      branch: Branch.CLUJ_NAPOCA,
      iban: FULL_IBAN,
      lines: [{ supplier: 'Furnizor E06 SRL', amountMinor: 20_000, date: todayIso }],
    });
    createdExpenseIds.push(e06Exp.id);
    const e06ExpSubVer = await advanceExpenseWorkflow(volCluj, e06Exp.id, 'submit', e06Exp.version);

    for (const ibanVariant of [FULL_IBAN, SPACED_IBAN]) {
      const e06Checks: ReadonlyArray<[string, Promise<Response>]> = [
        [
          `POST /api/budgets reason (${ibanVariant})`,
          postBudget(
            mutateReq('POST', '/api/budgets', {
              session: finCluj,
              body: {
                projectCode: e06Project.code,
                branch: Branch.CLUJ_NAPOCA,
                periodStart: `${currentYear + 4}-01-01`,
                periodEnd: `${currentYear + 4}-12-31`,
                limitMinor: 10_000,
                reason: `Transfer in contul ${ibanVariant}`,
              },
            })
          ),
        ],
        [
          `POST /api/budgets authorizationRef (${ibanVariant})`,
          postBudget(
            mutateReq('POST', '/api/budgets', {
              session: finCluj,
              body: {
                projectCode: e06Project.code,
                branch: Branch.CLUJ_NAPOCA,
                periodStart: `${currentYear + 4}-01-01`,
                periodEnd: `${currentYear + 4}-12-31`,
                limitMinor: 10_000,
                reason: 'Motiv valid buget',
                authorizationRef: `AUTH ${ibanVariant}`,
              },
            })
          ),
        ],
        [
          `PATCH /api/budgets/:id reason (${ibanVariant})`,
          patchBudget(
            mutateReq('PATCH', `/api/budgets/${e06Budget.id}`, {
              session: finCluj,
              body: {
                version: e06Budget.version,
                limitMinor: 20_000,
                reason: `Modificare cont ${ibanVariant}`,
              },
            }),
            { params: Promise.resolve({ id: e06Budget.id }) }
          ),
        ],
        [
          `PATCH /api/budgets/:id authorizationRef (${ibanVariant})`,
          patchBudget(
            mutateReq('PATCH', `/api/budgets/${e06Budget.id}`, {
              session: finCluj,
              body: {
                version: e06Budget.version,
                limitMinor: 20_000,
                reason: 'Motiv valid actualizare',
                authorizationRef: `REF ${ibanVariant}`,
              },
            }),
            { params: Promise.resolve({ id: e06Budget.id }) }
          ),
        ],
        [
          `POST /api/advances purpose (${ibanVariant})`,
          postAdvance(
            mutateReq('POST', '/api/advances', {
              session: volCluj,
              body: {
                project: e06Project.code,
                branch: Branch.CLUJ_NAPOCA,
                requestedMinor: 5_000,
                purpose: `Avans de virat in ${ibanVariant}`,
              },
            })
          ),
        ],
        [
          `PATCH /api/advances/:id purpose (${ibanVariant})`,
          patchAdvance(
            mutateReq('PATCH', `/api/advances/${e06DraftAdv.id}`, {
              session: volCluj,
              body: {
                version: e06DraftAdv.version,
                purpose: `Actualizare scop ${ibanVariant}`,
              },
            }),
            { params: Promise.resolve({ id: e06DraftAdv.id }) }
          ),
        ],
        [
          `POST /api/advances/:id/approve overspendJustification (${ibanVariant})`,
          postApproveAdvance(
            mutateReq('POST', `/api/advances/${e06DraftAdv.id}/approve`, {
              session: coordCluj,
              body: {
                version: e06DraftAdv.version,
                overspendJustification: `Depasire autorizata cont ${ibanVariant}`,
              },
            }),
            { params: Promise.resolve({ id: e06DraftAdv.id }) }
          ),
        ],
        [
          `POST /api/advances/:id/reject reason (${ibanVariant})`,
          postRejectAdvance(
            mutateReq('POST', `/api/advances/${e06DraftAdv.id}/reject`, {
              session: coordCluj,
              body: {
                version: e06DraftAdv.version,
                reason: `Respins cont ${ibanVariant}`,
              },
            }),
            { params: Promise.resolve({ id: e06DraftAdv.id }) }
          ),
        ],
        [
          `POST /api/advances/:id/issue reference (${ibanVariant})`,
          postIssueAdvance(
            mutateReq('POST', `/api/advances/${e06DraftAdv.id}/issue`, {
              session: finCluj,
              body: {
                version: e06DraftAdv.version,
                transactionDate: todayIso,
                reference: `OP ${ibanVariant}`,
              },
            }),
            { params: Promise.resolve({ id: e06DraftAdv.id }) }
          ),
        ],
        [
          `POST /api/advances/:id/extend-deadline reason (${ibanVariant})`,
          postExtendAdvanceDeadline(
            mutateReq('POST', `/api/advances/${e06IssuedAdv.id}/extend-deadline`, {
              session: finCluj,
              body: {
                version: e06IssuedAdv.version,
                newDueDate: futureDueDate,
                reason: `Prelungire pentru ${ibanVariant}`,
              },
            }),
            { params: Promise.resolve({ id: e06IssuedAdv.id }) }
          ),
        ],
        [
          `POST /api/advances/:id/full-return reference (${ibanVariant})`,
          postFullReturnAdvance(
            mutateReq('POST', `/api/advances/${e06IssuedAdv.id}/full-return`, {
              session: finCluj,
              body: {
                version: e06IssuedAdv.version,
                transactionDate: todayIso,
                reference: `RET ${ibanVariant}`,
              },
            }),
            { params: Promise.resolve({ id: e06IssuedAdv.id }) }
          ),
        ],
        [
          `POST /api/advances/:id/full-return note (${ibanVariant})`,
          postFullReturnAdvance(
            mutateReq('POST', `/api/advances/${e06IssuedAdv.id}/full-return`, {
              session: finCluj,
              body: {
                version: e06IssuedAdv.version,
                transactionDate: todayIso,
                reference: 'RET-VALID-01',
                note: `Returnat din ${ibanVariant}`,
              },
            }),
            { params: Promise.resolve({ id: e06IssuedAdv.id }) }
          ),
        ],
        [
          `POST /api/expenses/:id/approve overspendJustification (${ibanVariant})`,
          postApproveExpense(
            mutateReq('POST', `/api/expenses/${e06Exp.id}/approve`, {
              session: coordCluj,
              body: {
                version: e06ExpSubVer,
                overspendJustification: `Aprobat cu depasire ${ibanVariant}`,
              },
            }),
            { params: Promise.resolve({ id: e06Exp.id }) }
          ),
        ],
        [
          `POST /api/expenses/:id/pay settlementConfirmation.reference (${ibanVariant})`,
          postPayExpense(
            mutateReq('POST', `/api/expenses/${e06Exp.id}/pay`, {
              session: finCluj,
              body: {
                version: e06ExpSubVer,
                settlementConfirmation: {
                  transactionDate: todayIso,
                  reference: `PAY ${ibanVariant}`,
                },
              },
            }),
            { params: Promise.resolve({ id: e06Exp.id }) }
          ),
        ],
        [
          `POST /api/expenses/:id/pay settlementConfirmation.note (${ibanVariant})`,
          postPayExpense(
            mutateReq('POST', `/api/expenses/${e06Exp.id}/pay`, {
              session: finCluj,
              body: {
                version: e06ExpSubVer,
                settlementConfirmation: {
                  confirmZeroDifference: true,
                  note: `Nota cont ${ibanVariant}`,
                },
              },
            }),
            { params: Promise.resolve({ id: e06Exp.id }) }
          ),
        ],
      ];

      for (const [label, resPromise] of e06Checks) {
        const res = await resPromise;
        expect(res.status, label).toBe(400);
        expect(await errorCode(res), label).toBe(ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT);
      }
    }
  });

  it('independently verifies P2 frontend (#24/#99) RO/EN parity, 360px responsive CSS, dialog focus restoration, accessible labels, tabular fallbacks, and SSR/RSC IBAN anti-leak', () => {
    // 1. RO/EN parity across core + P2 dictionaries + every P2_ERROR_CODES key
    const loadJson = (rel: string) =>
      JSON.parse(readFileSync(resolve(process.cwd(), rel), 'utf8')) as Record<string, unknown>;
    expect(() =>
      assertMessageParity(loadJson('messages/ro.json'), loadJson('messages/en.json'))
    ).not.toThrow();
    expect(() =>
      assertMessageParity(
        loadJson('messages/p2-budgets.ro.json'),
        loadJson('messages/p2-budgets.en.json')
      )
    ).not.toThrow();
    expect(() =>
      assertMessageParity(
        loadJson('messages/p2-advances.ro.json'),
        loadJson('messages/p2-advances.en.json')
      )
    ).not.toThrow();

    for (const locale of ['ro', 'en'] as const) {
      for (const code of Object.values(P2_ERROR_CODES)) {
        const translated =
          code.startsWith('BUDGET_') || code.startsWith('ALLOCATION_')
            ? translateBudgetError(code, locale)
            : translateAdvanceError(code, locale);
        expect(translated.trim().length, `${locale}:${code}`).toBeGreaterThan(5);
        expect(translated, `${locale}:${code} must not expose raw code`).not.toContain(code);
      }
    }

    // 2. RSC pages stay flag-gated and pass zero IBAN or DB records in server props
    const budgetsPageSrc = readFileSync(
      resolve(process.cwd(), 'src/app/[locale]/budgets/page.tsx'),
      'utf8'
    );
    const advancesPageSrc = readFileSync(
      resolve(process.cwd(), 'src/app/[locale]/advances/page.tsx'),
      'utf8'
    );
    expect(budgetsPageSrc).toContain('PROJECT_BUDGETS_ENABLED');
    expect(budgetsPageSrc).toContain('notFound()');
    expect(budgetsPageSrc).not.toMatch(/prisma|iban/i);
    expect(advancesPageSrc).toContain('ADVANCES_ENABLED');
    expect(advancesPageSrc).toContain('notFound()');
    expect(advancesPageSrc).not.toMatch(/prisma|iban/i);

    // 3. Dialog accessibility & focus restoration contract (Escape, Tab trap, trigger.focus())
    const dialogSrc = readFileSync(
      resolve(process.cwd(), 'src/components/budgets/Dialog.tsx'),
      'utf8'
    );
    expect(dialogSrc).toContain('role="dialog"');
    expect(dialogSrc).toContain('aria-modal="true"');
    expect(dialogSrc).toContain("event.key === 'Escape'");
    expect(dialogSrc).toContain("event.key !== 'Tab'");
    expect(dialogSrc).toContain('trigger.focus()');

    // 4. 360px responsive CSS guards (no horizontal table overflow at <=640px)
    const budgetsCss = readFileSync(
      resolve(process.cwd(), 'src/components/budgets/Budgets.module.css'),
      'utf8'
    );
    const advancesCss = readFileSync(
      resolve(process.cwd(), 'src/components/advances/Advances.module.css'),
      'utf8'
    );
    expect(budgetsCss).toContain('@media (max-width: 640px)');
    expect(budgetsCss).toContain('overflow-wrap: anywhere');
    expect(budgetsCss).toContain('min-width: 0');
    expect(advancesCss).toContain('@media (max-width: 640px)');
    expect(advancesCss).toContain('overflow-wrap: anywhere');

    // 5. Render P2 components in BOTH RO and EN: verify labels, tabular visualization fallback, and zero IBAN leaks
    const coordViewer: ViewerSessionDto = {
      id: 'coord-ui-1',
      email: 'coord.ui@example.com',
      name: 'Coordonator UI',
      branch: 'CLUJ_NAPOCA',
      roles: [{ role: 'COORDONATOR_FILIALA', branch: 'CLUJ_NAPOCA' }],
      roleNames: ['COORDONATOR_FILIALA'],
      volunteerBranches: {
        allowedBranches: [],
        autoAssignedBranch: null,
        requiresSelection: false,
      },
    };
    const volViewer: ViewerSessionDto = {
      id: 'vol-ui-1',
      email: 'vol.ui@example.com',
      name: 'Voluntar UI',
      branch: 'CLUJ_NAPOCA',
      roles: [{ role: 'VOLUNTAR', branch: 'CLUJ_NAPOCA' }],
      roleNames: ['VOLUNTAR'],
      volunteerBranches: {
        allowedBranches: ['CLUJ_NAPOCA'],
        autoAssignedBranch: 'CLUJ_NAPOCA',
        requiresSelection: false,
      },
    };
    const sampleBalance = computeBudgetBalance({
      limitMinor: 100_000,
      reservedMinor: 30_000,
      spentMinor: 40_000,
      advanceMinor: 15_000,
    });
    const sampleAdvance: AdvanceDto = {
      id: 'adv-ui-1',
      version: 2,
      status: 'ISSUED',
      authorId: 'vol-ui-1',
      authorName: 'Voluntar UI',
      project: 'ROSDC',
      projectName: 'ROSDC',
      branch: 'CLUJ_NAPOCA',
      budgetId: null,
      requestedMinor: 50_000,
      issuedMinor: 50_000,
      purpose: 'Materiale atelier 360px',
      rejectionReason: null,
      budgetOverspendJustification: null,
      approvedById: 'coord-ui-1',
      issuedById: 'fin-ui-1',
      issuedTransactionDate: todayIso,
      issuedReference: 'OP-UI-01',
      settlementDueDate: futureDueDate,
      isOverdue: false,
      daysUntilDue: 45,
      daysOverdue: 0,
      submittedAt: `${todayIso}T08:00:00.000Z`,
      approvedAt: `${todayIso}T09:00:00.000Z`,
      issuedAt: `${todayIso}T10:00:00.000Z`,
      settledAt: null,
      createdAt: `${todayIso}T07:00:00.000Z`,
      updatedAt: `${todayIso}T10:00:00.000Z`,
      activeSettlement: null,
      settlements: [],
      deadlineExtensions: [],
      financialMovements: [],
      documents: [],
    };
    const noop = () => undefined;

    for (const locale of ['ro', 'en'] as const) {
      // Tabular visualization fallback + meter
      const figuresHtml = renderToStaticMarkup(
        createElement(BudgetFigures, { balance: sampleBalance, locale })
      );
      expect(figuresHtml).toContain('role="meter"');
      expect(figuresHtml).toContain('<table');
      expect(figuresHtml).toContain(budgetMessages(locale).totals.available);

      // Allocation form, Request form, Full-return ActionForm, SettlementPanel all bind labels
      for (const [name, markup] of [
        [
          `AllocationForm(${locale})`,
          renderToStaticMarkup(
            createElement(AllocationForm, {
              locale,
              projects: [{ id: 'proj-rosdc', code: 'ROSDC', name: 'ROSDC', active: true }],
              branches: ['CLUJ_NAPOCA'],
              onSaved: noop,
              onReload: noop,
              onClose: noop,
            })
          ),
        ],
        [
          `RequestForm(${locale})`,
          renderToStaticMarkup(
            createElement(RequestForm, {
              locale,
              viewer: volViewer,
              hasOverdue: false,
              onBusy: noop,
              onClose: noop,
              onDone: noop,
              onReload: noop,
            })
          ),
        ],
        [
          `ActionForm:fullReturn(${locale})`,
          renderToStaticMarkup(
            createElement(ActionForm, {
              kind: 'fullReturn',
              advance: sampleAdvance,
              locale,
              budgetsEnabled: true,
              onDone: noop,
              onReload: noop,
              onClose: noop,
            })
          ),
        ],
        [
          `SettlementPanel:scenario1(${locale})`,
          renderToStaticMarkup(
            createElement(SettlementPanel, {
              figures: settlementFigures(65_000, 50_000),
              input: EMPTY_SETTLEMENT_INPUT,
              onInput: noop,
              error: null,
              locale,
            })
          ),
        ],
        [
          `SettlementPanel:scenario2(${locale})`,
          renderToStaticMarkup(
            createElement(SettlementPanel, {
              figures: settlementFigures(50_000, 50_000),
              input: EMPTY_SETTLEMENT_INPUT,
              onInput: noop,
              error: null,
              locale,
            })
          ),
        ],
      ] as const) {
        const ids = [...markup.matchAll(/<(?:input|select|textarea)\b[^>]*\bid="([^"]+)"/g)].map(
          (m) => m[1]!
        );
        expect(ids.length, `${name} controls`).toBeGreaterThan(0);
        for (const id of ids) {
          expect(markup, `${name} missing label for ${id}`).toContain(`for="${id}"`);
        }
        assertNoFullIban(markup, name);
      }

      // Dashboards + AdvanceCard + ExpenseDetailView SSR anti-leak for non-FINANCIAR
      const budDashHtml = renderToStaticMarkup(
        createElement(BudgetDashboard, { viewer: coordViewer, locale })
      );
      expect(budDashHtml).toContain(budgetMessages(locale).readOnly);
      assertNoFullIban(budDashHtml, `BudgetDashboard(${locale})`);

      const advDashHtml = renderToStaticMarkup(
        createElement(AdvancesDashboard, {
          viewer: volViewer,
          locale,
          budgetsEnabled: true,
        })
      );
      expect(advDashHtml).toContain(advanceMessages(locale).noPayments);
      assertNoFullIban(advDashHtml, `AdvancesDashboard(${locale})`);

      const advCardHtml = renderToStaticMarkup(
        createElement(AdvanceCard, {
          advance: fromAdvance(sampleAdvance),
          locale,
        })
      );
      expect(advCardHtml).toContain('Materiale atelier 360px');
      assertNoFullIban(advCardHtml, `AdvanceCard(${locale})`);

      const expDetailHtml = renderWithIntl(
        locale,
        createElement(ExpenseDetailView, {
          locale,
          expenseId: 'exp-ui-1',
          initialViewer: coordViewer,
          initialExpense: {
            id: 'exp-ui-1',
            authorId: 'vol-ui-1',
            authorName: 'Voluntar UI',
            project: 'ROSDC',
            branch: 'CLUJ_NAPOCA',
            status: 'SUBMITTED',
            ibanMasked: MASKED_IBAN,
            hasIban: true,
            totalMinor: 65_000,
            version: 2,
            expenseContentVersion: 1,
            rejectionReason: null,
            submittedAt: `${todayIso}T09:00:00.000Z`,
            approvedAt: null,
            verifiedAt: null,
            paidAt: null,
            createdAt: `${todayIso}T08:00:00.000Z`,
            updatedAt: `${todayIso}T09:00:00.000Z`,
            lines: [],
          },
          initialDocuments: [],
        })
      );
      expect(expDetailHtml).toContain(MASKED_IBAN);
      assertNoFullIban(expDetailHtml, `ExpenseDetailView(${locale})`);
    }
  });
});
