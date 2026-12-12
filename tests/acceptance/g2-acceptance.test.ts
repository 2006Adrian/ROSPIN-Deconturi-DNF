import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { read, utils } from 'xlsx';
import { GET as getRevisions } from '@/app/api/expenses/[id]/revisions/route';
import { GET as getHealth } from '@/app/api/health/route';
import { POST as postNotificationRead } from '@/app/api/notifications/[id]/read/route';
import { GET as getNotifications } from '@/app/api/notifications/route';
import { GET as getReady } from '@/app/api/ready/route';
import { GET as getReportsExport } from '@/app/api/reports/export/route';
import { GET as getSummary } from '@/app/api/reports/summary/route';
import { ERROR_CODES } from '@/shared/contracts/errors';
import { getFeatureFlags } from '@/shared/contracts/feature-flags';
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
  QA_SYNTHETIC_IBAN_AC1 as iban,
  formatBucharestYearMonth,
  loginQaUser,
  type QaHttpSession,
} from '../fixtures/qa/synthetic-receipts';

vi.setConfig({ testTimeout: 90_000 });

const describePg = process.env.DATABASE_URL?.trim() ? describe : describe.skip;

interface Inbox {
  notifications: { id: string; type: string; entityId: string }[];
}
interface Summary {
  grossPaidMinor: number;
  netReimbursedMinor: number;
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

async function inboxFor(session: QaHttpSession, expenseId: string) {
  const response = await getNotifications(get(session, '/api/notifications?pageSize=100'));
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

describePg('G2-06 acceptance gate: history, notifications, reporting and readiness (#31)', () => {
  const db = new PrismaClient();
  const ids: string[] = [];
  let storage: ReturnType<typeof temporaryStorage>;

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
    process.env.ATTACHMENTS_STORAGE_DIR = storage.dir;
  });
  afterAll(async () => {
    try {
      await deleteExpenses(db, ids);
    } finally {
      storage.restore();
      await db.$disconnect();
    }
  });

  it('REG-01 / NOT-01: the full lifecycle keeps one snapshot per submission and notifies only the next person', async () => {
    const volunteer = await loginQaUser(SEED_IDS.users.voluntarCluj);
    const coordinator = await loginQaUser(SEED_IDS.users.coordinatorCluj);
    const finance = await loginQaUser(SEED_IDS.users.financiarCluj);
    const draft = await createDraft(volunteer, {
      iban,
      lines: [
        { supplier: 'Papetărie G2 SRL', amountMinor: 4550 },
        { supplier: 'Transport G2 SA', amountMinor: 10450 },
      ],
    });
    ids.push(draft.id);
    expect(draft.totalMinor).toBe(15000);

    let version = await advance(volunteer, draft.id, 'submit', draft.version);
    expect(await eventsFor(coordinator, draft.id)).toEqual(['EXPENSE_SUBMITTED']);
    expect(await eventsFor(finance, draft.id)).toEqual([]);
    expect(await eventsFor(volunteer, draft.id)).toEqual([]);

    version = await advance(coordinator, draft.id, 'reject', version, 'Lipsește un document');
    expect(await eventsFor(volunteer, draft.id)).toEqual(['EXPENSE_REJECTED']);

    version = await advance(volunteer, draft.id, 'submit', version);
    version = await advance(coordinator, draft.id, 'approve', version);
    expect(await eventsFor(finance, draft.id)).toEqual(['EXPENSE_APPROVED']);
    version = await advance(finance, draft.id, 'verify', version);
    await advance(finance, draft.id, 'pay', version);

    expect(await eventsFor(coordinator, draft.id)).toEqual([
      'EXPENSE_RESUBMITTED',
      'EXPENSE_SUBMITTED',
    ]);
    expect(await eventsFor(volunteer, draft.id)).toEqual([
      'EXPENSE_APPROVED',
      'EXPENSE_PAID',
      'EXPENSE_REJECTED',
      'EXPENSE_VERIFIED',
    ]);

    const history = (await (
      await getRevisions(get(volunteer, `/api/expenses/${draft.id}/revisions`), {
        params: Promise.resolve({ id: draft.id }),
      })
    ).json()) as {
      total: number;
      revisions: { snapshot: { totalMinor: number; lines: unknown[] } }[];
    };
    expect(history.total).toBe(2);
    for (const { snapshot } of history.revisions) {
      expect(snapshot.totalMinor).toBe(15000);
      expect(snapshot.lines).toHaveLength(2);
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
    expect(await db.expenseRevision.count({ where: { expenseId: draft.id } })).toBe(1);
    const recipients = (await db.notification.findMany({ where: { entityId: draft.id } })).map(
      (item) => item.recipientId
    );
    expect(recipients).toContain(SEED_IDS.users.coordinatorCluj);
    expect(new Set(recipients).size).toBe(recipients.length);

    const [item] = await inboxFor(coordinator, draft.id);
    const reads = await Promise.all(
      Array.from({ length: 4 }, async () => {
        const response = await markRead(coordinator, item!.id);
        expect(response.status).toBe(200);
        return ((await response.json()) as { notification: { readAt: string } }).notification
          .readAt;
      })
    );
    expect(reads[0]).toBeTruthy();
    expect(new Set(reads).size).toBe(1);
  });

  it('REP-01 / REP-02: XLSX, CSV and dashboard agree on the same paid month, in exact RON', async () => {
    const volunteer = await loginQaUser(SEED_IDS.users.voluntarCluj);
    const coordinator = await loginQaUser(SEED_IDS.users.coordinatorCluj);
    const finance = await loginQaUser(SEED_IDS.users.financiarCluj);
    const query = `project=MASTERCLASS&month=${formatBucharestYearMonth(new Date())}`;
    const before = await summaryFor(finance, query);

    const formula = '=HYPERLINK("http://example.com","x")';
    const paid = await createDraft(volunteer, {
      project: 'MASTERCLASS',
      iban,
      lines: [
        { supplier: formula, amountMinor: 1 },
        { supplier: 'Rotunjire G2 SRL', amountMinor: 1010 },
        { supplier: 'Rotunjire G2 SRL', amountMinor: 2020 },
      ],
    });
    const unpaid = await createDraft(volunteer, {
      project: 'MASTERCLASS',
      iban,
      lines: [{ supplier: 'Neplătit G2 SRL', amountMinor: 99900 }],
    });
    ids.push(paid.id, unpaid.id);
    let version = await advance(volunteer, paid.id, 'submit', paid.version);
    version = await advance(coordinator, paid.id, 'approve', version);
    version = await advance(finance, paid.id, 'verify', version);
    await advance(finance, paid.id, 'pay', version);
    await advance(volunteer, unpaid.id, 'submit', unpaid.version);

    const after = await summaryFor(finance, query);
    expect(after.grossPaidMinor - before.grossPaidMinor).toBe(3031);
    expect(after.netReimbursedMinor).toBe(after.grossPaidMinor);

    const xlsx = await getReportsExport(get(finance, `/api/reports/export?${query}&format=xlsx`));
    expect(xlsx.status).toBe(200);
    expect(xlsx.headers.get('cache-control')).toContain('no-store');
    const book = read(Buffer.from(await xlsx.arrayBuffer()), { type: 'buffer' });
    expect(book.SheetNames).toEqual(['Expenses', 'ExpenseLines', 'Definitions']);
    const rows = utils.sheet_to_json<Record<string, unknown>>(book.Sheets.Expenses!);
    expect(rows.find((row) => row.expenseId === paid.id)).toMatchObject({
      grossRon: 30.31,
      status: 'PAID',
    });
    expect(rows.some((row) => row.expenseId === unpaid.id)).toBe(false);
    expect(rows.reduce((sum, row) => sum + Math.round(Number(row.grossRon) * 100), 0)).toBe(
      after.grossPaidMinor
    );

    const suppliers = utils
      .sheet_to_json<Record<string, unknown>>(book.Sheets.ExpenseLines!)
      .filter((row) => row.expenseId === paid.id)
      .map((row) => row.supplier);
    expect(suppliers).toEqual([`'${formula}`, 'Rotunjire G2 SRL', 'Rotunjire G2 SRL']);
    for (const sheet of Object.values(book.Sheets)) {
      for (const [address, cell] of Object.entries(sheet)) {
        if (!address.startsWith('!')) expect((cell as { f?: string }).f, address).toBeUndefined();
      }
    }

    const csv = await getReportsExport(get(finance, `/api/reports/export?${query}`));
    expect(csv.status).toBe(200);
    const csvText = await csv.text();
    for (const row of rows) expect(csvText).toContain(String(row.expenseId));
    expect(csvText).not.toContain(unpaid.id);
  });

  it('REG-01: with the flags off, G2 routes refuse, submissions write no G2 rows and CSV still works', async () => {
    vi.stubEnv('XLSX_EXPORT_ENABLED', 'false');
    vi.stubEnv('NOTIFICATIONS_ENABLED', 'false');
    const volunteer = await loginQaUser(SEED_IDS.users.voluntarCluj);
    const finance = await loginQaUser(SEED_IDS.users.financiarCluj);
    const draft = await createDraft(volunteer, {
      iban,
      lines: [{ supplier: 'Profil G0 SRL', amountMinor: 700 }],
    });
    ids.push(draft.id);
    await advance(volunteer, draft.id, 'submit', draft.version);
    expect(await db.expenseRevision.count({ where: { expenseId: draft.id } })).toBe(0);
    expect(await db.notification.count({ where: { entityId: draft.id } })).toBe(0);

    for (const response of [
      await getNotifications(get(volunteer, '/api/notifications')),
      await markRead(volunteer, randomUUID()),
      await getReportsExport(get(finance, '/api/reports/export?month=2026-12&format=xlsx')),
    ]) {
      expect(response.status).toBe(403);
      const { error } = (await response.json()) as { error: { code: string } };
      expect(error.code).toBe(ERROR_CODES.FEATURE_DISABLED);
    }
    const csv = await getReportsExport(get(finance, '/api/reports/export?month=2026-12'));
    expect(csv.status).toBe(200);
  });

  it('OPS-01 / OPS-02: readiness reports lost storage without exposing its path, liveness stays up', async () => {
    const logs: unknown[][] = [];
    for (const method of ['log', 'info', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void logs.push(args));
    }
    expect((await getReady()).status).toBe(200);

    process.env.ATTACHMENTS_STORAGE_DIR = `${storage.dir}-missing`;
    const unavailable = await getReady();
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toEqual({ status: 'unavailable' });
    expect(logs.length).toBeGreaterThan(0);
    expect(JSON.stringify(logs)).not.toContain('rospin-qa-g2-');
    expect((await getHealth()).status).toBe(200);
  });

  it('Policy guard (#36, #37): budgets and advances stay off in the G2 profile', () => {
    expect(getFeatureFlags()).toMatchObject({
      PROJECT_BUDGETS_ENABLED: false,
      ADVANCES_ENABLED: false,
    });
  });
});
