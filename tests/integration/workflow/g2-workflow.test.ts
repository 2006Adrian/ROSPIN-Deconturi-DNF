import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { POST as submit } from '@/app/api/expenses/[id]/submit/route';
import { GET as revisions } from '@/app/api/expenses/[id]/revisions/route';
import { GET as queue } from '@/app/api/expenses/route';
import { GET as summary } from '@/app/api/reports/summary/route';
import { GET as inbox } from '@/app/api/notifications/route';
import { POST as markRead } from '@/app/api/notifications/[id]/read/route';
import { SEED_IDS, runSeed } from '../../../prisma/seed';
import { loginAs } from '../expenses/helpers';

const describePg = process.env.DATABASE_URL ? describe : describe.skip;

describePg('G2 workflow effects on PostgreSQL', () => {
  const db = new PrismaClient();
  const ids: string[] = [];
  const reviewerId = `g2-reviewer-${randomUUID()}`;
  const authorId = SEED_IDS.users.voluntarCluj;
  const demoIban = 'RO00TEST0000000000001234';
  const base = 'http://localhost:3000';

  beforeAll(async () => {
    await runSeed(db);
    await db.user.create({
      data: {
        id: reviewerId,
        name: 'Coordonator test G2',
        email: `${reviewerId}@example.com`,
        roles: { create: { role: 'COORDONATOR_FILIALA', branch: 'CLUJ_NAPOCA' } },
      },
    });
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    await db.notification.deleteMany({ where: { entityId: { in: ids } } });
    await db.expenseRevision.deleteMany({ where: { expenseId: { in: ids } } });
    await db.auditLog.deleteMany({ where: { entity: 'Expense', entityId: { in: ids } } });
    await db.expense.deleteMany({ where: { id: { in: ids } } });
    await db.user.deleteMany({ where: { id: reviewerId } });
    await db.$disconnect();
  });

  async function draft() {
    const id = `g2-exp-${randomUUID()}`;
    ids.push(id);
    await db.expense.create({
      data: {
        id,
        authorId,
        branch: 'CLUJ_NAPOCA',
        project: 'ROSDC',
        totalMinor: 4550,
        iban: demoIban,
        lines: {
          create: {
            date: new Date('2026-12-10T00:00:00Z'),
            supplier: 'Papetărie Demo',
            documentType: 'FISCAL_RECEIPT',
            documentNumber: demoIban,
            amountMinor: 4550,
            attachments: {
              create: {
                storageKey: `${id}.png`,
                originalName: 'demo.png',
                mimeType: 'image/png',
                sizeBytes: 512,
                sensitivityStatus: 'STANDARD',
              },
            },
          },
        },
      },
    });
    return id;
  }

  async function send(id: string) {
    const auth = await loginAs(authorId);
    return submit(
      new Request(`${base}/api/expenses/${id}/submit`, {
        method: 'POST',
        headers: auth.jsonHeaders(true),
        body: JSON.stringify({ version: 1 }),
      }),
      { params: Promise.resolve({ id }) }
    );
  }

  it('records sanitized revisions and scoped, idempotently readable notifications', async () => {
    vi.stubEnv('NOTIFICATIONS_ENABLED', 'true');
    const id = await draft();
    expect((await send(id)).status).toBe(200);
    expect((await send(id)).status).toBe(409);
    expect(await db.notification.count({ where: { recipientId: reviewerId, entityId: id } })).toBe(
      1
    );
    const author = await loginAs(authorId);
    const response = await revisions(
      new Request(`${base}/api/expenses/${id}/revisions`, {
        headers: { cookie: author.cookie },
      }),
      { params: Promise.resolve({ id }) }
    );
    expect(response.status).toBe(200);
    const history = await response.json();
    expect(history.revisions[0]).toMatchObject({
      expenseVersion: 2,
      snapshot: { totalMinor: 4550, lines: [{ documentNumber: null }] },
    });
    expect(JSON.stringify(history)).not.toContain(demoIban);
    const staff = await loginAs(reviewerId);
    const request = () =>
      new Request(`${base}/api/notifications`, { headers: { cookie: staff.cookie } });
    const list = await (await inbox(request())).json();
    const target = list.notifications.find((item: { entityId: string }) => item.entityId === id);
    expect(target.type).toBe('EXPENSE_SUBMITTED');
    const context = { params: Promise.resolve({ id: target.id }) };
    const read = () =>
      markRead(
        new Request(`${base}/api/notifications/${target.id}/read`, {
          method: 'POST',
          headers: staff.jsonHeaders(true),
        }),
        context
      );
    const first = await (await read()).json();
    const next = await (await read()).json();
    expect(first.notification.readAt).toBeTruthy();
    expect(next.notification.readAt).toBe(first.notification.readAt);
    expect(
      (
        await markRead(
          new Request(`${base}/api/notifications/${target.id}/read`, {
            method: 'POST',
            headers: author.jsonHeaders(true),
          }),
          context
        )
      ).status
    ).toBe(404);
    const scopedQueue = await queue(
      new Request(`${base}/api/expenses?page=1&pageSize=1&q=${id}`, {
        headers: { cookie: staff.cookie },
      })
    );
    expect(await scopedQueue.json()).toMatchObject({ total: 1, expenses: [{ id }] });
    const scopedSummary = await summary(
      new Request(`${base}/api/reports/summary?project=ROSDC`, {
        headers: { cookie: staff.cookie },
      })
    );
    expect((await scopedSummary.json()).statuses).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: 'SUBMITTED', totalMinor: expect.any(Number) }),
      ])
    );
    await db.userRole.deleteMany({ where: { userId: reviewerId } });
    try {
      expect((await (await inbox(request())).json()).notifications).toEqual([]);
      expect((await read()).status).toBe(404);
    } finally {
      await db.userRole.create({
        data: { userId: reviewerId, role: 'COORDONATOR_FILIALA', branch: 'CLUJ_NAPOCA' },
      });
    }
  });

  it('rolls back the expense transition and snapshot when PostgreSQL rejects the notification', async () => {
    vi.stubEnv('NOTIFICATIONS_ENABLED', 'true');
    const id = await draft();
    const constraint = 'test_g2_reject_notification';
    await db.$executeRawUnsafe(
      `ALTER TABLE "Notification" ADD CONSTRAINT "${constraint}" CHECK ("entityId" <> '${id}')`
    );
    try {
      expect((await send(id)).status).toBe(500);
      expect(
        await db.expense.findUnique({ where: { id }, select: { status: true, version: true } })
      ).toEqual({ status: 'DRAFT', version: 1 });
      expect(await db.expenseRevision.count({ where: { expenseId: id } })).toBe(0);
      expect(await db.auditLog.count({ where: { entityId: id, action: 'decont.submitted' } })).toBe(
        0
      );
    } finally {
      await db.$executeRawUnsafe(`ALTER TABLE "Notification" DROP CONSTRAINT "${constraint}"`);
    }
  });
});
