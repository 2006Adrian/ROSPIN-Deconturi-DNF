import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { read } from 'xlsx';
import { GET as getRevisions } from '@/app/api/expenses/[id]/revisions/route';
import { GET as getExpenses } from '@/app/api/expenses/route';
import { POST as postNotificationRead } from '@/app/api/notifications/[id]/read/route';
import { GET as getNotifications } from '@/app/api/notifications/route';
import { GET as getReportsExport } from '@/app/api/reports/export/route';
import { GET as getSummary } from '@/app/api/reports/summary/route';
import { auditService } from '@/modules/audit/audit.service';
import { ERROR_CODES } from '@/shared/contracts/errors';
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
  QA_SYNTHETIC_IBAN_SWEEP as iban,
  formatBucharestYearMonth,
  loginQaUser,
  type QaHttpSession,
} from '../fixtures/qa/synthetic-receipts';

vi.setConfig({ testTimeout: 90_000 });

const describePg = process.env.DATABASE_URL?.trim() ? describe : describe.skip;
const XLSX_PATH = '/api/reports/export?month=2026-12&format=xlsx';

const request = (path: string, session?: QaHttpSession) =>
  new Request(`${QA_ORIGIN}${path}`, session ? { headers: { cookie: session.cookie } } : {});

const revisionsOf = (id: string, session?: QaHttpSession) =>
  getRevisions(request(`/api/expenses/${encodeURIComponent(id)}/revisions`, session), {
    params: Promise.resolve({ id }),
  });

const markRead = (id: string, session: QaHttpSession, csrf = true) =>
  postNotificationRead(
    new Request(`${QA_ORIGIN}/api/notifications/${encodeURIComponent(id)}/read`, {
      method: 'POST',
      headers: session.jsonHeaders(csrf),
    }),
    { params: Promise.resolve({ id }) }
  );

const errorCode = async (response: Response) =>
  ((await response.json()) as { error: { code: string } }).error.code;

describePg('G2-06 security gate: scope, privacy and fault isolation (#31)', () => {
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
  });
  afterAll(async () => {
    try {
      await deleteExpenses(db, ids);
    } finally {
      storage.restore();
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

  it('SEC-01: another branch, another volunteer and non-expense roles learn nothing from any G2 read', async () => {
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
      expect(await existing.json(), userId).toEqual(await missing.json());

      const queue = await getExpenses(
        request(`/api/expenses?page=1&pageSize=100&q=${id}`, outsider)
      );
      expect(await queue.json(), userId).toMatchObject({ total: 0, expenses: [] });
      const inbox = await getNotifications(request('/api/notifications?pageSize=100', outsider));
      expect(inbox.status, userId).toBe(200);
      expect(await inbox.text(), userId).not.toContain(id);
      expect((await markRead(notificationId, outsider)).status, userId).toBe(404);
    }
    expect(await readAt(notificationId)).toBeNull();

    // Asking for another branch narrows to nothing; it never widens the viewer's scope.
    const bucharest = await loginQaUser(SEED_IDS.users.coordinatorBucuresti);
    const summary = await getSummary(request('/api/reports/summary?branch=CLUJ_NAPOCA', bucharest));
    expect(await summary.json()).toMatchObject({ statuses: [], grossPaidMinor: 0 });

    const coordinator = await loginQaUser(SEED_IDS.users.coordinatorCluj);
    expect((await revisionsOf(id, coordinator)).status).toBe(200);
  });

  it('SEC-01 / SEC-03: G2 routes need a session, marking as read needs CSRF, hostile input is refused', async () => {
    const { id, notificationId } = await submitted('Intrări G2 SRL');
    const coordinator = await loginQaUser(SEED_IDS.users.coordinatorCluj);
    const finance = await loginQaUser(SEED_IDS.users.financiarCluj);

    for (const response of [
      await revisionsOf(id),
      await getNotifications(request('/api/notifications')),
      await getSummary(request('/api/reports/summary')),
      await getReportsExport(request(XLSX_PATH)),
    ]) {
      expect(response.status).toBe(401);
    }
    expect((await markRead(notificationId, coordinator, false)).status).toBe(403);
    expect(await readAt(notificationId)).toBeNull();

    const hostile = "' OR 1=1 --";
    expect((await markRead(hostile, coordinator)).status).toBe(404);
    expect((await revisionsOf('../../etc/passwd', coordinator)).status).toBe(404);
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
    ]) {
      const response = await getReportsExport(request(`/api/reports/export?${query}`, finance));
      expect(response.status, query).toBe(400);
    }
  });

  it('SEC-01 (#34): XLSX is FINANCIAR-only and branch-scoped; ADMIN oversight has no export, IBAN or approval', async () => {
    const { id, version } = await submitted('Roluri G2 SRL');
    for (const userId of [
      SEED_IDS.users.admin,
      SEED_IDS.users.coordinatorCluj,
      SEED_IDS.users.voluntarCluj,
    ]) {
      const response = await getReportsExport(request(XLSX_PATH, await loginQaUser(userId)));
      expect(response.status, userId).toBe(403);
      expect(await errorCode(response), userId).toBe(ERROR_CODES.FORBIDDEN);
    }
    const finance = await loginQaUser(SEED_IDS.users.financiarCluj);
    const otherBranch = await getReportsExport(request(`${XLSX_PATH}&branch=BUCURESTI`, finance));
    expect(otherBranch.status).toBe(403);
    expect(await errorCode(otherBranch)).toBe(ERROR_CODES.BRANCH_NOT_ALLOWED);

    const admin = await loginQaUser(SEED_IDS.users.admin);
    const queue = await getExpenses(request(`/api/expenses?page=1&pageSize=10&q=${id}`, admin));
    const queueText = await queue.text();
    expect(queueText).toContain(id);
    expect(queueText).not.toContain(iban);
    expect((await revisionsOf(id, admin)).status).toBe(200);
    expect((await transition(admin, id, 'approve', { version })).status).toBe(403);
    expect((await db.expense.findUniqueOrThrow({ where: { id } })).status).toBe('SUBMITTED');
  });

  it('SEC-02 / E07: the full IBAN never reaches a G2 response, workbook, snapshot, event, audit row or log', async () => {
    const logs: unknown[][] = [];
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void logs.push(args));
    }
    const { id, version, volunteer } = await submitted('Confidențial G2 SRL');
    const coordinator = await loginQaUser(SEED_IDS.users.coordinatorCluj);
    const finance = await loginQaUser(SEED_IDS.users.financiarCluj);

    // Stands in for rows written before the free-text guard: G2 outputs must still drop the value.
    let next = await advance(coordinator, id, 'reject', version, 'Corectează documentul');
    next = await advance(volunteer, id, 'submit', next);
    next = await advance(coordinator, id, 'approve', next);
    next = await advance(finance, id, 'verify', next);
    await advance(finance, id, 'pay', next);
    const spaced = iban.replace(/(.{4})/g, '$1 ').trim();
    await db.expenseLine.updateMany({
      where: { expenseId: id },
      data: { supplier: `Plată ${spaced}`, documentNumber: iban },
    });

    const month = formatBucharestYearMonth(new Date());
    const exported = await getReportsExport(
      request(`/api/reports/export?month=${month}&project=ROSDC&format=xlsx`, finance)
    );
    expect(exported.status).toBe(200);
    const book = read(Buffer.from(await exported.arrayBuffer()), { type: 'buffer' });

    const outputs = {
      workbook: JSON.stringify(book.Sheets),
      revisions: await (await revisionsOf(id, coordinator)).text(),
      financeRevisions: await (await revisionsOf(id, finance)).text(),
      inbox: await (
        await getNotifications(request('/api/notifications?pageSize=100', volunteer))
      ).text(),
      summary: await (await getSummary(request('/api/reports/summary', finance))).text(),
      storedRevisions: JSON.stringify(
        await db.expenseRevision.findMany({ where: { expenseId: id } })
      ),
      storedEvents: JSON.stringify(await db.notification.findMany({ where: { entityId: id } })),
      audit: JSON.stringify(
        await db.auditLog.findMany({ where: { entityId: { in: [id, `xlsx:ROSDC:${month}`] } } })
      ),
      logs: JSON.stringify(logs),
    };
    // Guards against a vacuous sweep: the expense really is in each of these outputs.
    for (const name of ['workbook', 'inbox', 'storedRevisions', 'storedEvents', 'audit'] as const) {
      expect(outputs[name], name).toContain(id);
    }
    for (const [name, text] of Object.entries(outputs)) {
      const compact = text.toUpperCase().replace(/[\s.-]+/g, '');
      expect(compact.includes(iban), `${name} contains the full IBAN`).toBe(false);
    }
  });

  it('OPS-02 / E14: a failed audit write withholds the workbook and rolls back the transition with its events', async () => {
    const { id, version } = await submitted('Audit G2 SRL');
    const coordinator = await loginQaUser(SEED_IDS.users.coordinatorCluj);
    const finance = await loginQaUser(SEED_IDS.users.financiarCluj);
    const events = await db.notification.count({ where: { entityId: id } });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(auditService, 'log').mockRejectedValue(new Error(`audit offline ${iban}`));

    const exported = await getReportsExport(request(XLSX_PATH, finance));
    expect(exported.status).toBe(500);
    expect(exported.headers.get('content-type')).toContain('application/json');
    expect(await exported.text()).not.toContain(iban);

    const approval = await transition(coordinator, id, 'approve', { version });
    expect(approval.status).toBe(500);
    expect(await approval.text()).not.toContain(iban);
    expect(await db.expense.findUniqueOrThrow({ where: { id } })).toMatchObject({
      status: 'SUBMITTED',
      version,
    });
    expect(await db.notification.count({ where: { entityId: id } })).toBe(events);
  });
});
