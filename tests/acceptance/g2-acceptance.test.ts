import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { read, utils } from 'xlsx';
import { POST as postAutoRedact } from '@/app/api/attachments/[id]/auto-redact/route';
import { POST as postGenerateDocument } from '@/app/api/expenses/[id]/documents/route';
import { POST as postVerifyExchangeRate } from '@/app/api/expenses/[id]/lines/[lineId]/verify-exchange-rate/route';
import { GET as getRevisions } from '@/app/api/expenses/[id]/revisions/route';
import { GET as getHealth } from '@/app/api/health/route';
import { POST as postNotificationRead } from '@/app/api/notifications/[id]/read/route';
import { GET as getNotifications } from '@/app/api/notifications/route';
import { GET as getReady } from '@/app/api/ready/route';
import { GET as getReportsExport } from '@/app/api/reports/export/route';
import { GET as getSummary } from '@/app/api/reports/summary/route';
import { TEMPLATE_VERSION } from '@/modules/reporting/pdf/pdf-renderer';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import { assertFeatureEnabled, getFeatureFlags } from '@/shared/contracts/feature-flags';
import type { ExpenseDto } from '@/shared/dto/expense-dto';
import { SEED_IDS, runSeed } from '../../prisma/seed';
import {
  G2_PROFILE,
  QA_ORIGIN,
  advance,
  createDraft,
  deleteExpenses,
  temporaryStorage,
  transition,
  updateLine,
} from '../fixtures/qa/g2-harness';
import {
  QA_SYNTHETIC_IBAN_AC1 as iban,
  formatBucharestYearMonth,
  loginQaUser,
  type QaHttpSession,
} from '../fixtures/qa/synthetic-receipts';

vi.setConfig({ testTimeout: 90_000 });

const describePg = process.env.DATABASE_URL?.trim() ? describe : describe.skip;

interface Inbox {
  total: number;
  notifications: { id: string; type: string; entityId: string; readAt: string | null }[];
}
interface Summary {
  grossPaidMinor: number;
  netReimbursedMinor: number;
}
interface RevisionListResponse {
  total: number;
  revisions: {
    expenseVersion: number;
    submittedAt: string;
    snapshot: {
      project: string;
      branch: string;
      totalMinor: number;
      lines: {
        supplier: string | null;
        amountMinor: number;
        attachmentCount: number;
      }[];
    };
  }[];
  checklist: { code: string; level: 'INFO' | 'WARNING' | 'BLOCKING'; passed: boolean }[];
}

const get = (session: QaHttpSession, path: string) =>
  new Request(`${QA_ORIGIN}${path}`, { headers: { cookie: session.cookie } });

const markRead = (session: QaHttpSession, id: string) =>
  postNotificationRead(
    new Request(`${QA_ORIGIN}/api/notifications/${id}/read`, {
      method: 'POST',
      headers: session.jsonHeaders(),
    }),
    { params: Promise.resolve({ id }) }
  );

async function inboxFor(session: QaHttpSession, expenseId: string, query = '') {
  const suffix = query ? `&${query}` : '';
  const response = await getNotifications(get(session, `/api/notifications?pageSize=100${suffix}`));
  expect(response.status).toBe(200);
  const { notifications } = (await response.json()) as Inbox;
  return notifications.filter((item) => item.entityId === expenseId);
}

const eventsFor = async (session: QaHttpSession, expenseId: string) =>
  (await inboxFor(session, expenseId)).map((item) => item.type).sort();

async function summaryFor(session: QaHttpSession, query: string) {
  const response = await getSummary(get(session, `/api/reports/summary?${query}`));
  expect(response.status).toBe(200);
  return (await response.json()) as Summary;
}

function parseCsvLines(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i += 1) {
    const ch = csvText[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (csvText[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && csvText[i + 1] === '\n') i += 1;
      row.push(field);
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.length > 0)) rows.push(row);
  }
  return rows;
}

describePg('G2-06 acceptance gate: history, notifications, reporting and readiness (#31)', () => {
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

  it('REG-01 / NOT-01: the full lifecycle keeps immutable snapshots per submission and notifies only the next person', async () => {
    const volunteer = await loginQaUser(SEED_IDS.users.voluntarCluj);
    const coordinator = await loginQaUser(SEED_IDS.users.coordinatorCluj);
    const finance = await loginQaUser(SEED_IDS.users.financiarCluj);
    const draft = await createDraft(volunteer, {
      iban,
      lines: [
        { supplier: 'Papetărie G2 SRL', amountMinor: 4550, attachmentFixture: 'valid-receipt.png' },
        { supplier: 'Transport G2 SA', amountMinor: 10450, attachmentFixture: 'valid-receipt.jpg' },
      ],
    });
    ids.push(draft.id);
    expect(draft.totalMinor).toBe(15000);
    const firstLineId = draft.lines![0]!.id;

    let version = await advance(volunteer, draft.id, 'submit', draft.version);
    const firstSubmittedVersion = version;
    expect(await eventsFor(coordinator, draft.id)).toEqual(['EXPENSE_SUBMITTED']);
    expect(await eventsFor(finance, draft.id)).toEqual([]);
    expect(await eventsFor(volunteer, draft.id)).toEqual([]);

    version = await advance(coordinator, draft.id, 'reject', version, 'Lipsește un document');
    expect(await eventsFor(volunteer, draft.id)).toEqual(['EXPENSE_REJECTED']);

    // Mutate line 1 before resubmission so revision 1 and revision 2 diverge, proving snapshot immutability.
    const revisedDraft = await updateLine(volunteer, draft.id, firstLineId, {
      version,
      supplier: 'Papetărie Revizuită G2 SRL',
      amountMinor: 5550,
    });
    expect(revisedDraft.totalMinor).toBe(16000);
    version = revisedDraft.version;

    version = await advance(volunteer, draft.id, 'submit', version);
    const secondSubmittedVersion = version;
    expect(await eventsFor(finance, draft.id)).toEqual([]);
    version = await advance(coordinator, draft.id, 'approve', version);
    expect(await eventsFor(finance, draft.id)).toEqual(['EXPENSE_APPROVED']);
    version = await advance(finance, draft.id, 'verify', version);
    await advance(finance, draft.id, 'pay', version);

    expect(await db.expense.findUniqueOrThrow({ where: { id: draft.id } })).toMatchObject({
      status: 'PAID',
      totalMinor: 16000,
    });
    expect(await eventsFor(coordinator, draft.id)).toEqual([
      'EXPENSE_RESUBMITTED',
      'EXPENSE_SUBMITTED',
    ]);
    expect(await eventsFor(finance, draft.id)).toEqual(['EXPENSE_APPROVED']);
    expect(await eventsFor(volunteer, draft.id)).toEqual([
      'EXPENSE_APPROVED',
      'EXPENSE_PAID',
      'EXPENSE_REJECTED',
      'EXPENSE_VERIFIED',
    ]);

    const revisionsRes = await getRevisions(get(volunteer, `/api/expenses/${draft.id}/revisions`), {
      params: Promise.resolve({ id: draft.id }),
    });
    expect(revisionsRes.status).toBe(200);
    const history = (await revisionsRes.json()) as RevisionListResponse;
    expect(history.total).toBe(2);
    expect(history.revisions).toHaveLength(2);
    expect(history.revisions.map((item) => item.expenseVersion)).toEqual([
      secondSubmittedVersion,
      firstSubmittedVersion,
    ]);
    // Latest revision reflects the revised resubmission; earlier revision stayed immutable.
    expect(history.revisions[0]!.snapshot).toMatchObject({
      project: 'ROSDC',
      branch: 'CLUJ_NAPOCA',
      totalMinor: 16000,
    });
    expect(history.revisions[0]!.snapshot.lines).toHaveLength(2);
    expect(history.revisions[0]!.snapshot.lines[0]).toMatchObject({
      supplier: 'Papetărie Revizuită G2 SRL',
      amountMinor: 5550,
      attachmentCount: 1,
    });
    expect(history.revisions[1]!.snapshot).toMatchObject({
      project: 'ROSDC',
      branch: 'CLUJ_NAPOCA',
      totalMinor: 15000,
    });
    expect(history.revisions[1]!.snapshot.lines).toHaveLength(2);
    expect(history.revisions[1]!.snapshot.lines[0]).toMatchObject({
      supplier: 'Papetărie G2 SRL',
      amountMinor: 4550,
      attachmentCount: 1,
    });
    expect(
      await db.expenseRevisionAttachment.count({
        where: { expenseRevision: { expenseId: draft.id } },
      })
    ).toBe(4);
    for (const code of ['COMPLETE_LINES', 'ATTACHMENTS', 'TOTAL', 'REPEATED_FILES']) {
      expect(history.checklist.find((item) => item.code === code)).toMatchObject({
        code,
        level: 'INFO',
        passed: true,
      });
    }
  });

  it('NOT-01: concurrent submits and reads produce one revision, one event per person and one read time', async () => {
    const volunteer = await loginQaUser(SEED_IDS.users.voluntarCluj);
    const coordinator = await loginQaUser(SEED_IDS.users.coordinatorCluj);
    const draft = await createDraft(volunteer, {
      iban,
      lines: [{ supplier: 'Concurență G2 SRL', amountMinor: 2500 }],
    });
    ids.push(draft.id);

    const submits = await Promise.all(
      Array.from({ length: 5 }, () =>
        transition(volunteer, draft.id, 'submit', { version: draft.version })
      )
    );
    expect(submits.map((response) => response.status).sort()).toEqual([200, 409, 409, 409, 409]);
    for (const conflict of submits.filter((response) => response.status === 409)) {
      const body = (await conflict.json()) as { error: { code: string } };
      expect(body.error.code).toBe(ERROR_CODES.CONFLICT);
    }

    expect(await db.expenseRevision.count({ where: { expenseId: draft.id } })).toBe(1);
    expect(
      await db.expenseRevisionAttachment.count({
        where: { expenseRevision: { expenseId: draft.id } },
      })
    ).toBe(1);
    const recipients = (await db.notification.findMany({ where: { entityId: draft.id } })).map(
      (item) => item.recipientId
    );
    expect(recipients).toContain(SEED_IDS.users.coordinatorCluj);
    expect(recipients).not.toContain(SEED_IDS.users.voluntarCluj);
    expect(recipients).not.toContain(SEED_IDS.users.coordinatorBucuresti);
    expect(recipients).not.toContain(SEED_IDS.users.financiarCluj);
    expect(new Set(recipients).size).toBe(recipients.length);

    const [item] = await inboxFor(coordinator, draft.id, 'unread=true');
    expect(item).toBeDefined();
    expect(item!.readAt).toBeNull();
    expect(await inboxFor(coordinator, draft.id, 'unread=false')).toEqual([]);

    const reads = await Promise.all(
      Array.from({ length: 4 }, async () => {
        const response = await markRead(coordinator, item!.id);
        expect(response.status).toBe(200);
        return ((await response.json()) as { notification: { readAt: string } }).notification
          .readAt;
      })
    );
    expect(Date.parse(reads[0]!)).not.toBeNaN();
    expect(new Set(reads).size).toBe(1);
    const stored = await db.notification.findUniqueOrThrow({ where: { id: item!.id } });
    expect(stored.readAt?.toISOString()).toBe(reads[0]);
    expect(await inboxFor(coordinator, draft.id, 'unread=true')).toEqual([]);
    expect(await inboxFor(coordinator, draft.id, 'unread=false')).toMatchObject([
      { id: item!.id, readAt: reads[0] },
    ]);
  });

  it('REP-01 / REP-02: XLSX, CSV, PDF and dashboard agree on the same paid month, in exact RON (#71/#72/#78)', async () => {
    const volunteer = await loginQaUser(SEED_IDS.users.voluntarCluj);
    const coordinator = await loginQaUser(SEED_IDS.users.coordinatorCluj);
    const finance = await loginQaUser(SEED_IDS.users.financiarCluj);
    const month = formatBucharestYearMonth(new Date());
    const query = `project=MASTERCLASS&month=${month}`;
    reportAuditIds.push(`xlsx:MASTERCLASS:${month}`, `csv:MASTERCLASS:${month}`);
    const before = await summaryFor(finance, query);

    const formula = '=HYPERLINK("http://example.com","x")';
    const descFormula = '+SUM(A1:A2)';
    const fxDescFormula = '-1+1';
    const paid = await createDraft(volunteer, {
      project: 'MASTERCLASS',
      iban,
      lines: [
        {
          supplier: formula,
          supplierCui: 'RO45667935',
          description: descFormula,
          amountMinor: 1,
          attachmentFixture: 'valid-receipt.png',
        },
        {
          supplier: 'Rotunjire G2 SRL',
          description: 'Materiale prototip',
          amountMinor: 1010,
          attachmentFixture: 'valid-receipt.jpg',
        },
        {
          supplier: 'Euro Furnizor G2 SRL',
          description: fxDescFormula,
          originalCurrency: 'EUR',
          originalAmountMinor: 400,
          exchangeRateMicros: 5_050_000,
          exchangeRateDate: '2026-12-09',
          exchangeRateSource: 'BNR 2026-12-09',
          attachmentFixture: 'valid-receipt.pdf',
        },
      ],
    });
    const unpaid = await createDraft(volunteer, {
      project: 'MASTERCLASS',
      iban,
      lines: [{ supplier: 'Neplătit G2 SRL', amountMinor: 99900 }],
    });
    ids.push(paid.id, unpaid.id);
    expect(paid.totalMinor).toBe(3031);
    const fxLineId = paid.lines![2]!.id;

    let version = await advance(volunteer, paid.id, 'submit', paid.version);
    version = await advance(coordinator, paid.id, 'approve', version);
    const fxVerifyRes = await postVerifyExchangeRate(
      new Request(`${QA_ORIGIN}/api/expenses/${paid.id}/lines/${fxLineId}/verify-exchange-rate`, {
        method: 'POST',
        headers: finance.jsonHeaders(),
        body: JSON.stringify({ version }),
      }),
      { params: Promise.resolve({ id: paid.id, lineId: fxLineId }) }
    );
    expect(fxVerifyRes.status).toBe(200);
    const fxVerifiedExpense = ((await fxVerifyRes.json()) as { expense: ExpenseDto }).expense;
    expect(fxVerifiedExpense.lines![2]!.exchangeRateVerifiedAt).toBeTruthy();
    version = fxVerifiedExpense.version;

    version = await advance(finance, paid.id, 'verify', version);
    version = await advance(finance, paid.id, 'pay', version);
    await advance(volunteer, unpaid.id, 'submit', unpaid.version);

    // Confirm #78 finalized ROSPIN PDF template generates cleanly for a paid FX expense.
    const pdfGenRes = await postGenerateDocument(
      new Request(`${QA_ORIGIN}/api/expenses/${paid.id}/documents`, {
        method: 'POST',
        headers: finance.jsonHeaders(),
        body: JSON.stringify({ version }),
      }),
      { params: Promise.resolve({ id: paid.id }) }
    );
    expect(pdfGenRes.status).toBe(201);
    const { document } = (await pdfGenRes.json()) as {
      document: { revisions: { kind: string; templateVersion: string }[] };
    };
    expect(document.revisions).toEqual([
      expect.objectContaining({ kind: 'FINAL', templateVersion: TEMPLATE_VERSION }),
    ]);

    const after = await summaryFor(finance, query);
    expect(after.grossPaidMinor - before.grossPaidMinor).toBe(3031);
    expect(after.netReimbursedMinor).toBe(after.grossPaidMinor);

    const xlsx = await getReportsExport(get(finance, `/api/reports/export?${query}&format=xlsx`));
    expect(xlsx.status).toBe(200);
    expect(xlsx.headers.get('cache-control')).toContain('no-store');
    expect(xlsx.headers.get('x-content-type-options')).toBe('nosniff');
    expect(xlsx.headers.get('content-type')).toContain(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    expect(xlsx.headers.get('content-disposition')).toContain(
      `deconturi-MASTERCLASS-${month}.xlsx`
    );

    const book = read(Buffer.from(await xlsx.arrayBuffer()), { type: 'buffer' });
    expect(book.SheetNames).toEqual(['Expenses', 'ExpenseLines', 'Definitions']);

    const expenseHeader = utils.sheet_to_json<string[]>(book.Sheets.Expenses!, { header: 1 })[0];
    expect(expenseHeader).toEqual([
      'expenseId',
      'project',
      'branch',
      'authorName',
      'paidAt',
      'grossRon',
      'status',
    ]);
    const lineHeader = utils.sheet_to_json<string[]>(book.Sheets.ExpenseLines!, { header: 1 })[0];
    expect(lineHeader).toEqual([
      'expenseId',
      'documentDate',
      'supplier',
      'documentType',
      'documentNumber',
      'amountRon',
      'supplierCui',
      'description',
      'originalCurrency',
      'originalAmount',
      'exchangeRate',
      'exchangeRateDate',
    ]);

    const rows = utils.sheet_to_json<Record<string, unknown>>(book.Sheets.Expenses!);
    expect(rows.find((row) => row.expenseId === paid.id)).toMatchObject({
      expenseId: paid.id,
      project: 'MASTERCLASS',
      branch: 'CLUJ_NAPOCA',
      grossRon: 30.31,
      status: 'PAID',
    });
    expect(rows.some((row) => row.expenseId === unpaid.id)).toBe(false);
    expect(rows.reduce((sum, row) => sum + Math.round(Number(row.grossRon) * 100), 0)).toBe(
      after.grossPaidMinor
    );

    const allLineRows = utils.sheet_to_json<Record<string, unknown>>(book.Sheets.ExpenseLines!);
    expect(allLineRows.some((row) => row.expenseId === unpaid.id)).toBe(false);
    expect(allLineRows.reduce((sum, row) => sum + Math.round(Number(row.amountRon) * 100), 0)).toBe(
      after.grossPaidMinor
    );

    const paidLines = allLineRows.filter((row) => row.expenseId === paid.id);
    expect(paidLines).toHaveLength(3);
    expect(paidLines[0]).toMatchObject({
      supplier: `'${formula}`,
      supplierCui: 'RO45667935',
      description: `'${descFormula}`,
      amountRon: 0.01,
    });
    expect(paidLines[1]).toMatchObject({
      supplier: 'Rotunjire G2 SRL',
      description: 'Materiale prototip',
      amountRon: 10.1,
    });
    expect(paidLines[2]).toMatchObject({
      supplier: 'Euro Furnizor G2 SRL',
      description: `'${fxDescFormula}`,
      amountRon: 20.2,
      originalCurrency: 'EUR',
      originalAmount: 4,
      exchangeRate: 5.05,
      exchangeRateDate: '2026-12-09',
    });

    const definitions = Object.fromEntries(
      utils
        .sheet_to_json<Record<string, unknown>>(book.Sheets.Definitions!)
        .map((row) => [String(row.Term), String(row.Definition)])
    );
    expect(definitions['Reference month']).toBe(month);
    expect(definitions.Timezone).toBe('Europe/Bucharest');
    expect(definitions.Currency).toBe('RON');

    for (const sheet of Object.values(book.Sheets)) {
      for (const [address, cell] of Object.entries(sheet)) {
        if (!address.startsWith('!')) expect((cell as { f?: string }).f, address).toBeUndefined();
      }
    }

    const csv = await getReportsExport(get(finance, `/api/reports/export?${query}`));
    expect(csv.status).toBe(200);
    expect(csv.headers.get('cache-control')).toContain('no-store');
    expect(csv.headers.get('x-content-type-options')).toBe('nosniff');
    expect(csv.headers.get('content-type')).toContain('text/csv');
    const csvRows = parseCsvLines(await csv.text());
    expect(csvRows[0]).toEqual([
      'expenseId',
      'project',
      'branch',
      'authorName',
      'paidAt',
      'totalRon',
      'status',
    ]);
    const csvData = csvRows.slice(1);
    expect(csvData).toHaveLength(rows.length);
    expect(csvData.map((cols) => [cols[0], cols[5]])).toEqual(
      rows.map((row) => [String(row.expenseId), Number(row.grossRon).toFixed(2)])
    );
    expect(csvData.some((cols) => cols[0] === unpaid.id)).toBe(false);

    const exportAudits = await db.auditLog.findMany({
      where: {
        action: 'decont.exported',
        entity: 'Report',
        entityId: { in: [`xlsx:MASTERCLASS:${month}`, `csv:MASTERCLASS:${month}`] },
      },
      select: { entityId: true },
    });
    expect(new Set(exportAudits.map((row) => row.entityId))).toEqual(
      new Set([`xlsx:MASTERCLASS:${month}`, `csv:MASTERCLASS:${month}`])
    );
  });

  it('REG-01: with the flags off, G2/auto-redaction routes refuse, submissions write no G2 rows and CSV still works', async () => {
    vi.stubEnv('XLSX_EXPORT_ENABLED', 'false');
    vi.stubEnv('NOTIFICATIONS_ENABLED', 'false');
    vi.stubEnv('AUTO_REDACTION_ENABLED', 'false');
    const volunteer = await loginQaUser(SEED_IDS.users.voluntarCluj);
    const finance = await loginQaUser(SEED_IDS.users.financiarCluj);
    const draft = await createDraft(volunteer, {
      iban,
      lines: [{ supplier: 'Profil G0 SRL', amountMinor: 700 }],
    });
    ids.push(draft.id);
    const attachmentId = draft.lines![0]!.attachments![0]!.id;
    await advance(volunteer, draft.id, 'submit', draft.version);
    expect(await db.expenseRevision.count({ where: { expenseId: draft.id } })).toBe(0);
    expect(await db.notification.count({ where: { entityId: draft.id } })).toBe(0);

    const offAuditBefore = await db.auditLog.count({
      where: { action: 'decont.exported', entityId: 'xlsx:ALL:2026-12' },
    });
    reportAuditIds.push('csv:ALL:2026-12');

    for (const response of [
      await getNotifications(get(volunteer, '/api/notifications')),
      await markRead(volunteer, randomUUID()),
      await getReportsExport(get(finance, '/api/reports/export?month=2026-12&format=xlsx')),
      await postAutoRedact(
        new Request(`${QA_ORIGIN}/api/attachments/${attachmentId}/auto-redact`, {
          method: 'POST',
          headers: volunteer.jsonHeaders(),
        }),
        { params: Promise.resolve({ id: attachmentId }) }
      ),
    ]) {
      expect(response.status).toBe(403);
      const { error } = (await response.json()) as { error: { code: string } };
      expect(error.code).toBe(ERROR_CODES.FEATURE_DISABLED);
    }
    expect(
      await db.auditLog.count({
        where: { action: 'decont.exported', entityId: 'xlsx:ALL:2026-12' },
      })
    ).toBe(offAuditBefore);

    const csv = await getReportsExport(get(finance, '/api/reports/export?month=2026-12'));
    expect(csv.status).toBe(200);
    expect(parseCsvLines(await csv.text())[0]).toEqual([
      'expenseId',
      'project',
      'branch',
      'authorName',
      'paidAt',
      'totalRon',
      'status',
    ]);
  });

  it('OPS-01 / OPS-02: readiness reports lost storage without exposing its path, liveness stays up', async () => {
    const logs: unknown[][] = [];
    for (const method of ['log', 'info', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void logs.push(args));
    }
    const ready = await getReady();
    expect(ready.status).toBe(200);
    expect(ready.headers.get('cache-control')).toContain('no-store');
    expect(await ready.json()).toEqual({ status: 'ready' });

    vi.stubEnv('ATTACHMENTS_STORAGE_DIR', `${storage!.dir}-missing`);
    const unavailable = await getReady();
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get('cache-control')).toContain('no-store');
    expect(await unavailable.json()).toEqual({ status: 'unavailable' });

    const serializedLogs = JSON.stringify(logs);
    expect(serializedLogs).toContain('READY_STORAGE_UNAVAILABLE');
    expect(serializedLogs).not.toContain('rospin-qa-g2-');
    expect(serializedLogs).not.toContain(storage!.dir);

    const health = await getHealth();
    expect(health.status).toBe(200);
    expect(health.headers.get('cache-control')).toContain('no-store');
    expect(await health.json()).toEqual({ status: 'ok' });
  });

  it('Policy guard (#36, #37): budgets and advances stay off in G2 profile, defaults and deployment config', () => {
    expect(getFeatureFlags()).toMatchObject({
      PROJECT_BUDGETS_ENABLED: false,
      ADVANCES_ENABLED: false,
    });
    expect(getFeatureFlags({})).toMatchObject({
      PROJECT_BUDGETS_ENABLED: false,
      ADVANCES_ENABLED: false,
    });

    for (const flag of ['PROJECT_BUDGETS_ENABLED', 'ADVANCES_ENABLED'] as const) {
      try {
        assertFeatureEnabled(flag, {});
        expect.unreachable(`${flag} should be disabled by default`);
      } catch (err) {
        expect(err).toBeInstanceOf(AppError);
        expect((err as AppError).status).toBe(403);
        expect((err as AppError).code).toBe(ERROR_CODES.FEATURE_DISABLED);
      }
    }

    const envExample = readFileSync(resolve(process.cwd(), '.env.example'), 'utf8');
    expect(envExample).toMatch(/^PROJECT_BUDGETS_ENABLED="false"/m);
    expect(envExample).toMatch(/^ADVANCES_ENABLED="false"/m);

    const compose = readFileSync(resolve(process.cwd(), 'docker-compose.yml'), 'utf8');
    expect(compose).toMatch(/PROJECT_BUDGETS_ENABLED:\s*"false"/);
    expect(compose).toMatch(/ADVANCES_ENABLED:\s*"false"/);

    // #85 OCR-first demo overlay must never enable deferred P2 budgets or advances (#36, #37).
    const demoCompose = readFileSync(resolve(process.cwd(), 'docker-compose.demo.yml'), 'utf8');
    expect(demoCompose).not.toMatch(/^\s*PROJECT_BUDGETS_ENABLED\s*:\s*(?!"false"\s*$)/im);
    expect(demoCompose).not.toMatch(/^\s*ADVANCES_ENABLED\s*:\s*(?!"false"\s*$)/im);
  });
});
