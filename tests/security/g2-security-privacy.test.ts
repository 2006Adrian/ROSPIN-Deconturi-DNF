import { randomUUID } from 'node:crypto';
import { PDFiumLibrary } from '@hyzyla/pdfium';
import { PrismaClient } from '@prisma/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { read } from 'xlsx';
import { GET as getAttachment } from '@/app/api/attachments/[id]/route';
import { GET as getDocument } from '@/app/api/documents/[id]/route';
import { POST as postGenerateDocument } from '@/app/api/expenses/[id]/documents/route';
import { POST as postAttachment } from '@/app/api/expenses/[id]/lines/[lineId]/attachments/route';
import { POST as postVerifyExchangeRate } from '@/app/api/expenses/[id]/lines/[lineId]/verify-exchange-rate/route';
import { POST as postLine } from '@/app/api/expenses/[id]/lines/route';
import { GET as getRevisions } from '@/app/api/expenses/[id]/revisions/route';
import { GET as getExpense } from '@/app/api/expenses/[id]/route';
import { GET as getExpenses, POST as postExpense } from '@/app/api/expenses/route';
import { POST as postNotificationRead } from '@/app/api/notifications/[id]/read/route';
import { GET as getNotifications } from '@/app/api/notifications/route';
import { GET as getReportsExport } from '@/app/api/reports/export/route';
import { GET as getSummary } from '@/app/api/reports/summary/route';
import { auditService } from '@/modules/audit/audit.service';
import { detectPiiOnPages, localDocumentRedactor } from '@/modules/ocr';
import { inspectForRedaction } from '@/modules/ocr/engine';
import { ERROR_CODES } from '@/shared/contracts/errors';
import type { AttachmentDto, ExpenseDto } from '@/shared/dto/expense-dto';
import { SEED_IDS, runSeed } from '../../prisma/seed';
import {
  G2_PROFILE,
  QA_ORIGIN,
  advance,
  createDraft,
  deleteExpenses,
  temporaryStorage,
  transition,
} from '../fixtures/qa/g2-harness';
import {
  QA_MASKED_IBAN_SWEEP as maskedIban,
  QA_SYNTHETIC_IBAN_SWEEP as iban,
  createSyntheticPdfWithText,
  formatBucharestYearMonth,
  loadQaReceiptFixture,
  loginQaUser,
  type QaHttpSession,
} from '../fixtures/qa/synthetic-receipts';

vi.setConfig({ testTimeout: 90_000 });

const describePg = process.env.DATABASE_URL?.trim() ? describe : describe.skip;
const XLSX_PATH = '/api/reports/export?month=2026-12&format=xlsx';
const SYNTHETIC_CNP = '1900101123457';

const request = (path: string, session?: QaHttpSession) =>
  new Request(`${QA_ORIGIN}${path}`, session ? { headers: { cookie: session.cookie } } : {});

const revisionsOf = (id: string, session?: QaHttpSession, query = '') =>
  getRevisions(request(`/api/expenses/${encodeURIComponent(id)}/revisions${query}`, session), {
    params: Promise.resolve({ id }),
  });

const markRead = (
  id: string,
  session?: QaHttpSession,
  options: { csrf?: boolean; origin?: string } = {}
) => {
  const headers: Record<string, string> = session
    ? session.jsonHeaders(options.csrf ?? true)
    : { 'content-type': 'application/json', origin: QA_ORIGIN };
  if (options.origin !== undefined) headers.origin = options.origin;
  return postNotificationRead(
    new Request(`${QA_ORIGIN}/api/notifications/${encodeURIComponent(id)}/read`, {
      method: 'POST',
      headers,
    }),
    { params: Promise.resolve({ id }) }
  );
};

const errorCode = async (response: Response) =>
  ((await response.json()) as { error: { code: string } }).error.code;

async function extractPdfText(pdfBytes: Uint8Array): Promise<string> {
  const lib = await PDFiumLibrary.init();
  try {
    const doc = await lib.loadDocument(pdfBytes);
    try {
      const pages: string[] = [];
      for (let i = 0; i < doc.getPageCount(); i += 1) {
        const page = doc.getPage(i);
        try {
          pages.push(page.getText());
        } finally {
          page.close();
        }
      }
      return pages.join('\n');
    } finally {
      doc.destroy();
    }
  } finally {
    lib.destroy();
  }
}

describePg('G2-06 security gate: scope, privacy and fault isolation (#31)', () => {
  const db = new PrismaClient();
  const ids: string[] = [];
  const reportAuditIds: string[] = [];
  let storage: ReturnType<typeof temporaryStorage> | undefined;

  beforeAll(async () => {
    storage = temporaryStorage();
    await runSeed(db);
  });
  beforeEach(() => {
    for (const [flag, value] of Object.entries(G2_PROFILE)) vi.stubEnv(flag, value);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    if (storage) process.env.ATTACHMENTS_STORAGE_DIR = storage.dir;
  });
  afterAll(async () => {
    try {
      await deleteExpenses(db, ids, reportAuditIds);
    } finally {
      storage?.restore();
      await db.$disconnect();
    }
  });

  async function submitted(supplier: string) {
    const volunteer = await loginQaUser(SEED_IDS.users.voluntarCluj);
    const draft = await createDraft(volunteer, { iban, lines: [{ supplier, amountMinor: 12300 }] });
    ids.push(draft.id);
    const version = await advance(volunteer, draft.id, 'submit', draft.version);
    const { id: notificationId } = await db.notification.findFirstOrThrow({
      where: { entityId: draft.id, recipientId: SEED_IDS.users.coordinatorCluj },
    });
    return { id: draft.id, version, volunteer, notificationId };
  }

  const readAt = async (id: string) =>
    (await db.notification.findUniqueOrThrow({ where: { id } })).readAt;

  it('SEC-01: another branch, another volunteer, cross-branch finance and non-expense roles learn nothing from any G2 read', async () => {
    const { id, notificationId } = await submitted('Izolare G2 SRL');

    for (const userId of [
      SEED_IDS.users.coordinatorBucuresti,
      SEED_IDS.users.voluntarMultiBranch,
      SEED_IDS.users.editorStiri,
      SEED_IDS.users.participant,
    ]) {
      const outsider = await loginQaUser(userId);
      const existing = await revisionsOf(id, outsider);
      const missing = await revisionsOf(randomUUID(), outsider);
      expect(existing.status, userId).toBe(404);
      expect(missing.status, userId).toBe(404);
      expect(await existing.json(), userId).toEqual(await missing.json());

      const queue = await getExpenses(
        request(`/api/expenses?page=1&pageSize=100&q=${id}`, outsider)
      );
      expect(queue.status, userId).toBe(200);
      expect(await queue.json(), userId).toMatchObject({ total: 0, expenses: [] });

      const inbox = await getNotifications(request('/api/notifications?pageSize=100', outsider));
      expect(inbox.status, userId).toBe(200);
      expect(await inbox.text(), userId).not.toContain(id);

      const existingRead = await markRead(notificationId, outsider);
      const missingRead = await markRead(randomUUID(), outsider);
      expect(existingRead.status, userId).toBe(404);
      expect(missingRead.status, userId).toBe(404);
      expect(await existingRead.json(), userId).toEqual(await missingRead.json());
    }
    expect(await readAt(notificationId)).toBeNull();

    // Asking for another branch narrows to nothing; it never widens the viewer's scope.
    for (const userId of [
      SEED_IDS.users.coordinatorBucuresti,
      SEED_IDS.users.editorStiri,
      SEED_IDS.users.participant,
    ]) {
      const viewer = await loginQaUser(userId);
      const summary = await getSummary(request('/api/reports/summary?branch=CLUJ_NAPOCA', viewer));
      expect(summary.status, userId).toBe(200);
      expect(await summary.json(), userId).toMatchObject({
        statuses: [],
        grossPaidMinor: 0,
        netReimbursedMinor: 0,
      });
    }

    // Cross-branch FINANCIAR isolation: Cluj finance cannot see a București expense in any G2 read.
    const globalVolunteer = await loginQaUser(SEED_IDS.users.voluntarGlobal);
    const bucurestiDraft = await createDraft(globalVolunteer, {
      branch: 'BUCURESTI',
      iban,
      lines: [{ supplier: 'Izolare București G2 SRL', amountMinor: 8900 }],
    });
    ids.push(bucurestiDraft.id);
    await advance(globalVolunteer, bucurestiDraft.id, 'submit', bucurestiDraft.version);
    const bucurestiNotif = await db.notification.findFirstOrThrow({
      where: { entityId: bucurestiDraft.id, recipientId: SEED_IDS.users.coordinatorBucuresti },
    });

    const financeCluj = await loginQaUser(SEED_IDS.users.financiarCluj);
    const finExisting = await revisionsOf(bucurestiDraft.id, financeCluj);
    const finMissing = await revisionsOf(randomUUID(), financeCluj);
    expect(finExisting.status).toBe(404);
    expect(await finExisting.json()).toEqual(await finMissing.json());
    const finQueue = await getExpenses(
      request(`/api/expenses?page=1&pageSize=100&q=${bucurestiDraft.id}`, financeCluj)
    );
    expect(finQueue.status).toBe(200);
    expect(await finQueue.json()).toMatchObject({ total: 0, expenses: [] });
    const finInbox = await getNotifications(
      request('/api/notifications?pageSize=100', financeCluj)
    );
    expect(finInbox.status).toBe(200);
    expect(await finInbox.text()).not.toContain(bucurestiDraft.id);
    const finExistingRead = await markRead(bucurestiNotif.id, financeCluj);
    const finMissingRead = await markRead(randomUUID(), financeCluj);
    expect(finExistingRead.status).toBe(404);
    expect(finMissingRead.status).toBe(404);
    expect(await finExistingRead.json()).toEqual(await finMissingRead.json());
    expect(await readAt(bucurestiNotif.id)).toBeNull();
    const finSummary = await getSummary(
      request('/api/reports/summary?branch=BUCURESTI', financeCluj)
    );
    expect(finSummary.status).toBe(200);
    expect(await finSummary.json()).toMatchObject({
      statuses: [],
      grossPaidMinor: 0,
      netReimbursedMinor: 0,
    });

    const coordinator = await loginQaUser(SEED_IDS.users.coordinatorCluj);
    const allowedRevisions = await revisionsOf(id, coordinator);
    expect(allowedRevisions.status).toBe(200);
    expect(await allowedRevisions.json()).toMatchObject({
      total: 1,
      revisions: [expect.objectContaining({ expenseVersion: expect.any(Number) })],
    });
  });

  it('SEC-01 / SEC-03: G2 routes need a session, marking as read needs CSRF and Origin, hostile input is refused', async () => {
    const { id, notificationId } = await submitted('Intrări G2 SRL');
    const coordinator = await loginQaUser(SEED_IDS.users.coordinatorCluj);
    const finance = await loginQaUser(SEED_IDS.users.financiarCluj);

    for (const response of [
      await revisionsOf(id),
      await getNotifications(request('/api/notifications')),
      await markRead(notificationId),
      await getSummary(request('/api/reports/summary')),
      await getReportsExport(request(XLSX_PATH)),
    ]) {
      expect(response.status).toBe(401);
      expect(await errorCode(response)).toBe(ERROR_CODES.UNAUTHENTICATED);
    }

    const noCsrf = await markRead(notificationId, coordinator, { csrf: false });
    expect(noCsrf.status).toBe(403);
    expect(await errorCode(noCsrf)).toBe(ERROR_CODES.CSRF_INVALID);

    const badOrigin = await markRead(notificationId, coordinator, {
      csrf: true,
      origin: 'https://evil.example',
    });
    expect(badOrigin.status).toBe(403);
    expect(await errorCode(badOrigin)).toBe(ERROR_CODES.CSRF_ORIGIN_INVALID);
    expect(await readAt(notificationId)).toBeNull();

    const hostile = "' OR 1=1 --";
    const hostileNotif = await markRead(hostile, coordinator);
    expect(hostileNotif.status).toBe(404);
    expect(await errorCode(hostileNotif)).toBe(ERROR_CODES.RESOURCE_NOT_FOUND);

    const hostileRev = await revisionsOf('../../etc/passwd', coordinator);
    expect(hostileRev.status).toBe(404);
    expect(await errorCode(hostileRev)).toBe(ERROR_CODES.RESOURCE_NOT_FOUND);

    for (const query of [
      'page=0',
      'pageSize=101',
      'page=1&page=2',
      `unread=${encodeURIComponent(hostile)}`,
      `recipientId=${SEED_IDS.users.financiarCluj}`,
    ]) {
      const response = await getNotifications(request(`/api/notifications?${query}`, coordinator));
      expect(response.status, query).toBe(400);
      expect(await errorCode(response), query).toBe(ERROR_CODES.INVALID_QUERY);
    }
    for (const query of [
      'month=2026-12&format=exe',
      'month=2026-12&format=xlsx&format=csv',
      'month=2026-13&format=xlsx',
      `month=2026-12&format=xlsx&project=${encodeURIComponent(hostile)}`,
      'month=2026-12&format=xlsx&unknown=1',
    ]) {
      const response = await getReportsExport(request(`/api/reports/export?${query}`, finance));
      expect(response.status, query).toBe(400);
      expect(await errorCode(response), query).toBe(ERROR_CODES.INVALID_QUERY);
    }
    for (const query of [
      'month=2026-13',
      'month=2026-12&month=2026-11',
      'branch=MARS',
      `project=${encodeURIComponent(hostile)}`,
      'unknown=1',
    ]) {
      const response = await getSummary(request(`/api/reports/summary?${query}`, finance));
      expect(response.status, query).toBe(400);
      expect(await errorCode(response), query).toBe(ERROR_CODES.INVALID_QUERY);
    }
    for (const query of ['?page=0', '?pageSize=101', '?unknown=1']) {
      const response = await revisionsOf(id, coordinator, query);
      expect(response.status, query).toBe(400);
      expect(await errorCode(response), query).toBe(ERROR_CODES.INVALID_QUERY);
    }
    for (const query of ['sort=iban', 'direction=sideways', 'unknown=1']) {
      const response = await getExpenses(request(`/api/expenses?${query}`, coordinator));
      expect(response.status, query).toBe(400);
      expect(await errorCode(response), query).toBe(ERROR_CODES.INVALID_QUERY);
    }
  });

  it('SEC-01 (#34): XLSX is FINANCIAR-only and branch-scoped; ADMIN oversight has no export, IBAN or workflow transition', async () => {
    const { id, version } = await submitted('Roluri G2 SRL');
    const deniedExportAuditBefore = await db.auditLog.count({
      where: { action: 'decont.exported', entityId: 'xlsx:ALL:2026-12' },
    });
    for (const userId of [
      SEED_IDS.users.admin,
      SEED_IDS.users.coordinatorCluj,
      SEED_IDS.users.voluntarCluj,
      SEED_IDS.users.editorStiri,
      SEED_IDS.users.participant,
    ]) {
      const response = await getReportsExport(request(XLSX_PATH, await loginQaUser(userId)));
      expect(response.status, userId).toBe(403);
      expect(await errorCode(response), userId).toBe(ERROR_CODES.FORBIDDEN);
    }
    expect(
      await db.auditLog.count({
        where: { action: 'decont.exported', entityId: 'xlsx:ALL:2026-12' },
      })
    ).toBe(deniedExportAuditBefore);

    const finance = await loginQaUser(SEED_IDS.users.financiarCluj);
    const otherBranch = await getReportsExport(request(`${XLSX_PATH}&branch=BUCURESTI`, finance));
    expect(otherBranch.status).toBe(403);
    expect(await errorCode(otherBranch)).toBe(ERROR_CODES.BRANCH_NOT_ALLOWED);

    const admin = await loginQaUser(SEED_IDS.users.admin);
    const queue = await getExpenses(request(`/api/expenses?page=1&pageSize=10&q=${id}`, admin));
    expect(queue.status).toBe(200);
    const queueText = await queue.text();
    expect(queueText).toContain(id);
    expect(queueText).toContain(maskedIban);
    expect(queueText).not.toContain(iban);

    const detail = await getExpense(request(`/api/expenses/${id}`, admin), {
      params: Promise.resolve({ id }),
    });
    expect(detail.status).toBe(200);
    const detailText = await detail.text();
    expect(detailText).not.toContain(iban);
    expect((JSON.parse(detailText) as { expense: ExpenseDto }).expense).toMatchObject({
      id,
      ibanMasked: maskedIban,
    });
    expect((JSON.parse(detailText) as { expense: ExpenseDto }).expense.iban).toBeUndefined();

    const adminRevs = await revisionsOf(id, admin);
    expect(adminRevs.status).toBe(200);
    const adminRevsText = await adminRevs.text();
    expect(adminRevsText).not.toContain(iban);
    expect((JSON.parse(adminRevsText) as { total: number }).total).toBe(1);

    const adminCsv = await getReportsExport(request('/api/reports/export?month=2026-12', admin));
    expect(adminCsv.status).toBe(403);
    expect(await errorCode(adminCsv)).toBe(ERROR_CODES.FORBIDDEN);

    const adminPdf = await postGenerateDocument(
      new Request(`${QA_ORIGIN}/api/expenses/${id}/documents`, {
        method: 'POST',
        headers: admin.jsonHeaders(),
        body: JSON.stringify({ version }),
      }),
      { params: Promise.resolve({ id }) }
    );
    expect(adminPdf.status).toBe(403);
    expect(await errorCode(adminPdf)).toBe(ERROR_CODES.FORBIDDEN);

    const submittedLine = await db.expenseLine.findFirstOrThrow({
      where: { expenseId: id },
      select: { id: true },
    });
    const adminVerifyFx = await postVerifyExchangeRate(
      new Request(
        `${QA_ORIGIN}/api/expenses/${id}/lines/${submittedLine.id}/verify-exchange-rate`,
        {
          method: 'POST',
          headers: admin.jsonHeaders(),
          body: JSON.stringify({ version }),
        }
      ),
      { params: Promise.resolve({ id, lineId: submittedLine.id }) }
    );
    expect(adminVerifyFx.status).toBe(403);
    expect(await errorCode(adminVerifyFx)).toBe(ERROR_CODES.FORBIDDEN);

    for (const action of ['approve', 'reject', 'verify', 'pay'] as const) {
      const res = await transition(admin, id, action, {
        version,
        ...(action === 'reject' ? { reason: 'Admin attempt' } : {}),
      });
      expect(res.status, action).toBe(403);
      expect(await errorCode(res), action).toBe(ERROR_CODES.FORBIDDEN);
    }
    expect(await db.expense.findUniqueOrThrow({ where: { id } })).toMatchObject({
      status: 'SUBMITTED',
      version,
    });
  });

  it('SEC-02 / E07: the full IBAN never reaches a G2 response, XLSX, CSV, redacted PDF, snapshot, event, audit row or log', async () => {
    const logs: unknown[][] = [];
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void logs.push(args));
    }
    const { id, version, volunteer } = await submitted('Confidențial G2 SRL');
    const coordinator = await loginQaUser(SEED_IDS.users.coordinatorCluj);
    const finance = await loginQaUser(SEED_IDS.users.financiarCluj);

    // Stands in for rows written before the free-text guard: G2 & reporting outputs must still drop the value.
    let next = await advance(coordinator, id, 'reject', version, 'Corectează documentul');
    next = await advance(volunteer, id, 'submit', next);
    next = await advance(coordinator, id, 'approve', next);
    next = await advance(finance, id, 'verify', next);
    next = await advance(finance, id, 'pay', next);
    const spaced = iban.replace(/(.{4})/g, '$1 ').trim();
    await db.expenseLine.updateMany({
      where: { expenseId: id },
      data: {
        supplier: `Plată ${spaced}`,
        supplierCui: iban,
        description: `Notă cont ${spaced}`,
        documentNumber: iban,
      },
    });

    const month = formatBucharestYearMonth(new Date());
    reportAuditIds.push(`xlsx:ROSDC:${month}`, `csv:ROSDC:${month}`);

    const exported = await getReportsExport(
      request(`/api/reports/export?month=${month}&project=ROSDC&format=xlsx`, finance)
    );
    expect(exported.status).toBe(200);
    const book = read(Buffer.from(await exported.arrayBuffer()), { type: 'buffer' });

    const csvRes = await getReportsExport(
      request(`/api/reports/export?month=${month}&project=ROSDC`, finance)
    );
    expect(csvRes.status).toBe(200);
    const csvText = await csvRes.text();

    // Also generate the #78 finalized PDF after legacy IBAN rows exist and inspect the redacted copy.
    const genPdfRes = await postGenerateDocument(
      new Request(`${QA_ORIGIN}/api/expenses/${id}/documents`, {
        method: 'POST',
        headers: finance.jsonHeaders(),
        body: JSON.stringify({ version: next }),
      }),
      { params: Promise.resolve({ id }) }
    );
    expect(genPdfRes.status).toBe(201);
    const { document } = (await genPdfRes.json()) as { document: { id: string } };
    const redactedPdfRes = await getDocument(
      request(`/api/documents/${document.id}?variant=redacted`, coordinator),
      { params: Promise.resolve({ id: document.id }) }
    );
    expect(redactedPdfRes.status).toBe(200);
    const redactedPdfBytes = new Uint8Array(await redactedPdfRes.arrayBuffer());
    const redactedPdfText = await extractPdfText(redactedPdfBytes);
    expect(redactedPdfText).toContain(maskedIban);
    expect(redactedPdfText).toContain('45667935');

    const coordRevRes = await revisionsOf(id, coordinator);
    expect(coordRevRes.status).toBe(200);
    const finRevRes = await revisionsOf(id, finance);
    expect(finRevRes.status).toBe(200);
    const inboxRes = await getNotifications(request('/api/notifications?pageSize=100', volunteer));
    expect(inboxRes.status).toBe(200);
    const summaryRes = await getSummary(request('/api/reports/summary', finance));
    expect(summaryRes.status).toBe(200);

    const outputs = {
      workbook: JSON.stringify(book.Sheets),
      csv: csvText,
      redactedPdfText,
      redactedPdfRaw: Buffer.from(redactedPdfBytes).toString('latin1'),
      revisions: await coordRevRes.text(),
      financeRevisions: await finRevRes.text(),
      inbox: await inboxRes.text(),
      summary: await summaryRes.text(),
      storedRevisions: JSON.stringify(
        await db.expenseRevision.findMany({ where: { expenseId: id } })
      ),
      storedEvents: JSON.stringify(await db.notification.findMany({ where: { entityId: id } })),
      audit: JSON.stringify(
        await db.auditLog.findMany({
          where: {
            entityId: { in: [id, document.id, `xlsx:ROSDC:${month}`, `csv:ROSDC:${month}`] },
          },
        })
      ),
      logs: JSON.stringify(logs),
    };
    // Guards against a vacuous sweep: the expense really is in each of these outputs.
    for (const name of [
      'workbook',
      'csv',
      'inbox',
      'storedRevisions',
      'storedEvents',
      'audit',
    ] as const) {
      expect(outputs[name], name).toContain(id);
    }
    expect((JSON.parse(outputs.revisions) as { total: number }).total).toBe(2);
    expect((JSON.parse(outputs.financeRevisions) as { total: number }).total).toBe(2);
    expect(
      (JSON.parse(outputs.summary) as { grossPaidMinor: number }).grossPaidMinor
    ).toBeGreaterThanOrEqual(12300);

    for (const [name, text] of Object.entries(outputs)) {
      const compact = text.toUpperCase().replace(/[\s.-]+/g, '');
      expect(compact.includes(iban), `${name} contains the full IBAN`).toBe(false);
    }
  });

  it('SEC-02 (#70 / #79): auto-redacted attachments mask IBAN/CNP irreversibly and fail closed on redaction error', async () => {
    vi.stubEnv('AUTO_REDACTION_ENABLED', 'true');
    vi.stubEnv('OCR_ENABLED', 'true');
    vi.stubEnv('PDF_EXTRACTION_ENABLED', 'true');

    const volunteer = await loginQaUser(SEED_IDS.users.voluntarCluj);
    const coordinator = await loginQaUser(SEED_IDS.users.coordinatorCluj);
    const admin = await loginQaUser(SEED_IDS.users.admin);
    const finance = await loginQaUser(SEED_IDS.users.financiarCluj);

    const createRes = await postExpense(
      new Request(`${QA_ORIGIN}/api/expenses`, {
        method: 'POST',
        headers: volunteer.jsonHeaders(),
        body: JSON.stringify({ project: 'ROSPIN_SAT_1', iban }),
      })
    );
    expect(createRes.status).toBe(201);
    let expense = ((await createRes.json()) as { expense: ExpenseDto }).expense;
    ids.push(expense.id);

    const lineRes = await postLine(
      new Request(`${QA_ORIGIN}/api/expenses/${expense.id}/lines`, {
        method: 'POST',
        headers: volunteer.jsonHeaders(),
        body: JSON.stringify({
          version: expense.version,
          date: '2026-12-10',
          supplier: 'Redactare G2 SRL',
          documentType: 'INVOICE',
          documentNumber: `G2-RED-${randomUUID().slice(0, 6)}`,
          amountMinor: 4200,
        }),
      }),
      { params: Promise.resolve({ id: expense.id }) }
    );
    expect(lineRes.status).toBe(201);
    expense = ((await lineRes.json()) as { expense: ExpenseDto }).expense;
    const lineId = expense.lines![0]!.id;

    // Upload a PDF containing synthetic IBAN + CNP while falsely attesting no sensitive data.
    const spaced = iban.replace(/(.{4})/g, '$1 ').trim();
    const piiPdf = await createSyntheticPdfWithText([
      'FACTURA FISCALA DEMO',
      'Furnizor: REDACTARE G2 SRL',
      `IBAN: ${spaced}`,
      `CNP delegat: ${SYNTHETIC_CNP}`,
      'Total: 42,00 RON',
    ]);
    const form = new FormData();
    form.append('version', String(expense.version));
    form.append('confirmedNoSensitiveData', 'true');
    form.append(
      'file',
      new File([new Uint8Array(piiPdf)], 'factura-sensibila.pdf', { type: 'application/pdf' })
    );
    const uploadRes = await postAttachment(
      new Request(`${QA_ORIGIN}/api/expenses/${expense.id}/lines/${lineId}/attachments`, {
        method: 'POST',
        headers: volunteer.multipartHeaders(),
        body: form,
      }),
      { params: Promise.resolve({ id: expense.id, lineId }) }
    );
    expect(uploadRes.status).toBe(201);
    const uploadPayload = (await uploadRes.json()) as {
      attachment: AttachmentDto;
      expense: ExpenseDto;
    };
    expense = uploadPayload.expense;
    const att = uploadPayload.attachment;
    expect(att).toMatchObject({
      sensitivityStatus: 'RESTRICTED_SENSITIVE',
      classificationSource: 'AUTO_OCR_REDACTION',
      autoRedactionStatus: 'REDACTED',
      hasVerifiedRedaction: true,
    });
    expect(att.autoRedactionDetectedKinds).toEqual(expect.arrayContaining(['IBAN', 'CNP']));

    // Metadata in DTO, DB, and AuditLog must store only category codes, never raw IBAN or CNP.
    const storedAtt = await db.attachment.findUniqueOrThrow({ where: { id: att.id } });
    const attAudits = await db.auditLog.findMany({ where: { entityId: att.id } });
    const metaDump = JSON.stringify({ att, storedAtt, attAudits })
      .toUpperCase()
      .replace(/[\s.-]+/g, '');
    expect(metaDump).not.toContain(iban);
    expect(metaDump).not.toContain(SYNTHETIC_CNP);

    // Non-finance roles (author, coordinator, admin) get the irreversibly flattened redacted copy
    // and are forbidden from `?variant=original`.
    let verifiedRedactedBytes: Buffer | null = null;
    for (const viewer of [volunteer, coordinator, admin]) {
      const origRes = await getAttachment(
        request(`/api/attachments/${att.id}?variant=original`, viewer),
        { params: Promise.resolve({ id: att.id }) }
      );
      expect(origRes.status).toBe(403);
      expect(await errorCode(origRes)).toBe(ERROR_CODES.FORBIDDEN);

      const redactedRes = await getAttachment(request(`/api/attachments/${att.id}`, viewer), {
        params: Promise.resolve({ id: att.id }),
      });
      expect(redactedRes.status).toBe(200);
      const redactedBytes = Buffer.from(await redactedRes.arrayBuffer());
      const rawLatin1 = redactedBytes
        .toString('latin1')
        .toUpperCase()
        .replace(/[\s.-]+/g, '');
      expect(rawLatin1).not.toContain(iban);
      expect(rawLatin1).not.toContain(SYNTHETIC_CNP);

      const extractedText = (await extractPdfText(redactedBytes)).trim();
      expect(extractedText).toBe('');

      if (verifiedRedactedBytes === null) {
        const reInspected = await inspectForRedaction(redactedBytes, 'application/pdf');
        const reDetected = detectPiiOnPages(
          reInspected.map((p) => ({
            page: p.page,
            pdfWords: p.pdfWords,
            ocrWords: p.ocrWords,
            ocrRotationDegrees: p.ocrRotationDegrees,
          }))
        );
        expect(reDetected.detectedKinds).toEqual([]);
        const ocrDump = reInspected
          .flatMap((p) => [...p.pdfWords, ...p.ocrWords])
          .map((w) => w.text)
          .join('')
          .toUpperCase()
          .replace(/[\s.-]+/g, '');
        expect(ocrDump).not.toContain(iban);
        expect(ocrDump).not.toContain(SYNTHETIC_CNP);
        verifiedRedactedBytes = redactedBytes;
      } else {
        expect(redactedBytes.equals(verifiedRedactedBytes)).toBe(true);
      }
    }

    // Scoped FINANCIAR can still access the original when needed, while non-finance cannot.
    const finOrigRes = await getAttachment(
      request(`/api/attachments/${att.id}?variant=original`, finance),
      { params: Promise.resolve({ id: att.id }) }
    );
    expect(finOrigRes.status).toBe(200);

    // Fail-closed check: if local redaction fails during upload, non-finance download and submit are blocked.
    vi.spyOn(localDocumentRedactor, 'redact').mockRejectedValueOnce(new Error('redaction crashed'));
    const failForm = new FormData();
    failForm.append('version', String(expense.version));
    failForm.append('confirmedNoSensitiveData', 'true');
    failForm.append(
      'file',
      new File([new Uint8Array(loadQaReceiptFixture('valid-receipt.png'))], 'fail.png', {
        type: 'image/png',
      })
    );
    const failUpload = await postAttachment(
      new Request(`${QA_ORIGIN}/api/expenses/${expense.id}/lines/${lineId}/attachments`, {
        method: 'POST',
        headers: volunteer.multipartHeaders(),
        body: failForm,
      }),
      { params: Promise.resolve({ id: expense.id, lineId }) }
    );
    expect(failUpload.status).toBe(201);
    const failPayload = (await failUpload.json()) as {
      attachment: AttachmentDto;
      expense: ExpenseDto;
    };
    expect(failPayload.attachment).toMatchObject({
      sensitivityStatus: 'UNCLASSIFIED',
      autoRedactionStatus: 'FAILED',
      hasVerifiedRedaction: false,
    });
    for (const viewer of [volunteer, coordinator, admin]) {
      const blocked = await getAttachment(
        request(`/api/attachments/${failPayload.attachment.id}`, viewer),
        { params: Promise.resolve({ id: failPayload.attachment.id }) }
      );
      expect(blocked.status).toBe(403);
      expect(await errorCode(blocked)).toBe(ERROR_CODES.FORBIDDEN);
    }
    const blockedSubmit = await transition(volunteer, expense.id, 'submit', {
      version: failPayload.expense.version,
    });
    expect(blockedSubmit.status).toBe(422);
    expect(await errorCode(blockedSubmit)).toBe(ERROR_CODES.EXPENSE_INCOMPLETE);
  });

  it('OPS-02 / E14: a failed audit write withholds the workbook and rolls back submit/approve with their revisions and events', async () => {
    const { id, version, volunteer } = await submitted('Audit G2 SRL');
    const pendingDraft = await createDraft(volunteer, {
      iban,
      lines: [{ supplier: 'Audit Submit Rollback SRL', amountMinor: 5100 }],
    });
    ids.push(pendingDraft.id);

    const coordinator = await loginQaUser(SEED_IDS.users.coordinatorCluj);
    const finance = await loginQaUser(SEED_IDS.users.financiarCluj);
    const events = await db.notification.count({ where: { entityId: id } });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(auditService, 'log').mockRejectedValue(new Error(`audit offline ${iban}`));

    const exported = await getReportsExport(request(XLSX_PATH, finance));
    expect(exported.status).toBe(500);
    expect(exported.headers.get('content-type')).toContain('application/json');
    expect(exported.headers.get('cache-control')).toContain('no-store');
    const exportErrText = await exported.text();
    expect(exportErrText).not.toContain(iban);
    expect(exportErrText.startsWith('PK')).toBe(false);
    expect((JSON.parse(exportErrText) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.INTERNAL_ERROR
    );

    // Failed audit on submit must roll back expense status, revision snapshot, retained attachments and notifications.
    const failedSubmit = await transition(volunteer, pendingDraft.id, 'submit', {
      version: pendingDraft.version,
    });
    expect(failedSubmit.status).toBe(500);
    const submitErrText = await failedSubmit.text();
    expect(submitErrText).not.toContain(iban);
    expect((JSON.parse(submitErrText) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.INTERNAL_ERROR
    );
    expect(await db.expense.findUniqueOrThrow({ where: { id: pendingDraft.id } })).toMatchObject({
      status: 'DRAFT',
      version: pendingDraft.version,
    });
    expect(await db.expenseRevision.count({ where: { expenseId: pendingDraft.id } })).toBe(0);
    expect(
      await db.expenseRevisionAttachment.count({
        where: { expenseRevision: { expenseId: pendingDraft.id } },
      })
    ).toBe(0);
    expect(await db.notification.count({ where: { entityId: pendingDraft.id } })).toBe(0);

    const approval = await transition(coordinator, id, 'approve', { version });
    expect(approval.status).toBe(500);
    const approveErrText = await approval.text();
    expect(approveErrText).not.toContain(iban);
    expect((JSON.parse(approveErrText) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.INTERNAL_ERROR
    );
    expect(await db.expense.findUniqueOrThrow({ where: { id } })).toMatchObject({
      status: 'SUBMITTED',
      version,
    });
    expect(await db.notification.count({ where: { entityId: id } })).toBe(events);
  });
});
