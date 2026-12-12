import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DELETE as deleteAttachment } from '@/app/api/attachments/[id]/route';
import { POST as uploadRedacted } from '@/app/api/attachments/[id]/redacted/route';
import { POST as reject } from '@/app/api/expenses/[id]/reject/route';
import { POST as submit } from '@/app/api/expenses/[id]/submit/route';
import { GET as revisions } from '@/app/api/expenses/[id]/revisions/route';
import { GET as queue } from '@/app/api/expenses/route';
import { GET as summary } from '@/app/api/reports/summary/route';
import { GET as inbox } from '@/app/api/notifications/route';
import { POST as markRead } from '@/app/api/notifications/[id]/read/route';
import { localDiskStorageProvider } from '@/infrastructure/storage/local-disk-storage.provider';
import { attachmentService } from '@/modules/attachments/attachment.service';
import { SEED_IDS, runSeed } from '../../../prisma/seed';
import { loadQaReceiptFixture } from '../../fixtures/qa/synthetic-receipts';
import { loginAs } from '../expenses/helpers';

const describePg = process.env.DATABASE_URL ? describe : describe.skip;

describePg('G2 workflow effects on PostgreSQL', () => {
  const db = new PrismaClient();
  const ids: string[] = [];
  const reviewerId = `g2-reviewer-${randomUUID()}`;
  const authorId = SEED_IDS.users.voluntarCluj;
  const financeId = SEED_IDS.users.financiarCluj;
  const demoIban = 'RO00TEST0000000000001234';
  const base = 'http://localhost:3000';
  const originalStorageDir = process.env.ATTACHMENTS_STORAGE_DIR;
  let storageDir: string | undefined;

  beforeAll(async () => {
    storageDir = mkdtempSync(join(tmpdir(), 'rospin-g2-workflow-'));
    process.env.ATTACHMENTS_STORAGE_DIR = storageDir;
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
    try {
      const attIds = (
        await db.attachment.findMany({
          where: { expenseLine: { expenseId: { in: ids } } },
          select: { id: true },
        })
      ).map((a) => a.id);
      await db.notification.deleteMany({ where: { entityId: { in: ids } } });
      await db.expenseRevisionAttachment.deleteMany({
        where: { expenseRevision: { expenseId: { in: ids } } },
      });
      await db.expenseRevision.deleteMany({ where: { expenseId: { in: ids } } });
      await db.auditLog.deleteMany({
        where: {
          OR: [
            { entity: 'Expense', entityId: { in: ids } },
            ...(attIds.length > 0 ? [{ entity: 'Attachment', entityId: { in: attIds } }] : []),
          ],
        },
      });
      await db.expense.deleteMany({ where: { id: { in: ids } } });
      await db.user.deleteMany({ where: { id: reviewerId } });
    } finally {
      if (originalStorageDir === undefined) {
        delete process.env.ATTACHMENTS_STORAGE_DIR;
      } else {
        process.env.ATTACHMENTS_STORAGE_DIR = originalStorageDir;
      }
      if (storageDir) {
        rmSync(storageDir, { recursive: true, force: true });
      }
      await db.$disconnect();
    }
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

  it('retains historically submitted original and redacted files across reject, replace, delete, and orphan cleanup', async () => {
    vi.stubEnv('NOTIFICATIONS_ENABLED', 'true');
    const pngBytes = loadQaReceiptFixture('valid-receipt.png');
    const jpgBytes = loadQaReceiptFixture('valid-receipt.jpg');

    const stdOriginal = await localDiskStorageProvider.stage(pngBytes, 'image/png');
    await localDiskStorageProvider.finalize(stdOriginal.storageKey);
    const restrictedOriginal = await localDiskStorageProvider.stage(pngBytes, 'image/png');
    await localDiskStorageProvider.finalize(restrictedOriginal.storageKey);
    const restrictedRedactedV1 = await localDiskStorageProvider.stage(jpgBytes, 'image/jpeg');
    await localDiskStorageProvider.finalize(restrictedRedactedV1.storageKey);
    const orphanFile = await localDiskStorageProvider.stage(pngBytes, 'image/png');
    await localDiskStorageProvider.finalize(orphanFile.storageKey);

    const id = `g2-retain-${randomUUID()}`;
    ids.push(id);
    const created = await db.expense.create({
      data: {
        id,
        authorId,
        branch: 'CLUJ_NAPOCA',
        project: 'ROSDC',
        totalMinor: 8500,
        iban: demoIban,
        lines: {
          create: {
            date: new Date('2026-12-10T00:00:00Z'),
            supplier: 'Furnizor Retentie SRL',
            documentType: 'INVOICE',
            documentNumber: 'INV-2026-99',
            amountMinor: 8500,
            attachments: {
              create: [
                {
                  storageKey: stdOriginal.storageKey,
                  originalName: 'standard.png',
                  mimeType: 'image/png',
                  sizeBytes: stdOriginal.sizeBytes,
                  sha256: stdOriginal.sha256,
                  sensitivityStatus: 'STANDARD',
                },
                {
                  storageKey: restrictedOriginal.storageKey,
                  redactedStorageKey: restrictedRedactedV1.storageKey,
                  originalName: 'restricted.png',
                  mimeType: 'image/png',
                  sizeBytes: restrictedOriginal.sizeBytes,
                  sha256: restrictedOriginal.sha256,
                  redactedSha256: restrictedRedactedV1.sha256,
                  sensitivityStatus: 'RESTRICTED_SENSITIVE',
                  redactionVerifiedById: financeId,
                  redactionVerifiedAt: new Date(),
                },
              ],
            },
          },
        },
      },
      include: { lines: { include: { attachments: true } } },
    });
    const [stdAtt, restrictedAtt] = created.lines[0]!.attachments.sort((a, b) =>
      a.originalName.localeCompare(b.originalName)
    );
    // restricted.png sorts before standard.png
    const standardAttachment = stdAtt!.originalName === 'standard.png' ? stdAtt! : restrictedAtt!;
    const restrictedAttachment =
      stdAtt!.originalName === 'restricted.png' ? stdAtt! : restrictedAtt!;

    // 1. Submit (v1 -> v2) creates ExpenseRevision + 2 ExpenseRevisionAttachment rows
    expect((await send(id)).status).toBe(200);
    const retainedRows = await db.expenseRevisionAttachment.findMany({
      where: { expenseRevision: { expenseId: id } },
    });
    expect(retainedRows).toHaveLength(2);
    expect(retainedRows.map((r) => r.storageKey)).toEqual(
      expect.arrayContaining([stdOriginal.storageKey, restrictedOriginal.storageKey])
    );
    expect(
      retainedRows.find((r) => r.sourceAttachmentId === restrictedAttachment.id)?.redactedStorageKey
    ).toBe(restrictedRedactedV1.storageKey);

    // Revision response must never expose server-side storage keys
    const author = await loginAs(authorId);
    const revRes = await revisions(
      new Request(`${base}/api/expenses/${id}/revisions`, { headers: { cookie: author.cookie } }),
      { params: Promise.resolve({ id }) }
    );
    const revBody = JSON.stringify(await revRes.json());
    expect(revBody).not.toContain(stdOriginal.storageKey);
    expect(revBody).not.toContain(restrictedOriginal.storageKey);
    expect(revBody).not.toContain(restrictedRedactedV1.storageKey);

    // 2. Reject (v2 -> v3)
    const staff = await loginAs(reviewerId);
    const rejectRes = await reject(
      new Request(`${base}/api/expenses/${id}/reject`, {
        method: 'POST',
        headers: staff.jsonHeaders(true),
        body: JSON.stringify({ version: 2, reason: 'Inlocuieste copia redactata' }),
      }),
      { params: Promise.resolve({ id }) }
    );
    expect(rejectRes.status).toBe(200);

    // 3. Finance replaces the redacted copy on the restricted attachment
    const finance = await loginAs(financeId);
    const formData = new FormData();
    formData.set(
      'file',
      new File([new Uint8Array(pngBytes)], 'redacted-v2.png', { type: 'image/png' })
    );
    formData.set('verifyRedaction', 'true');
    const redactedRes = await uploadRedacted(
      new Request(`${base}/api/attachments/${restrictedAttachment.id}/redacted`, {
        method: 'POST',
        headers: { cookie: finance.cookie, 'x-csrf-token': finance.csrfToken },
        body: formData,
      }),
      { params: Promise.resolve({ id: restrictedAttachment.id }) }
    );
    expect(redactedRes.status).toBe(200);

    // 4. Author removes the standard attachment on the REJECTED expense (v3 -> v4)
    const deleteRes = await deleteAttachment(
      new Request(`${base}/api/attachments/${standardAttachment.id}?version=3`, {
        method: 'DELETE',
        headers: author.jsonHeaders(true),
      }),
      { params: Promise.resolve({ id: standardAttachment.id }) }
    );
    expect(deleteRes.status).toBe(200);

    // 5. Reconcile orphans: deletes the unrelated orphan while retaining BOTH historical files
    const removed = await attachmentService.reconcileOrphanedStorageFiles({ stagingMinAgeMs: 0 });
    expect(removed).toContain(orphanFile.storageKey);
    expect(removed).not.toContain(stdOriginal.storageKey);
    expect(removed).not.toContain(restrictedRedactedV1.storageKey);
    expect((await localDiskStorageProvider.read(stdOriginal.storageKey)).equals(pngBytes)).toBe(
      true
    );
    expect(
      (await localDiskStorageProvider.read(restrictedRedactedV1.storageKey)).equals(jpgBytes)
    ).toBe(true);

    // 6. Resubmit (v4 -> v5) records EXPENSE_RESUBMITTED and a second revision
    const resubmitRes = await submit(
      new Request(`${base}/api/expenses/${id}/submit`, {
        method: 'POST',
        headers: author.jsonHeaders(true),
        body: JSON.stringify({ version: 4 }),
      }),
      { params: Promise.resolve({ id }) }
    );
    expect(resubmitRes.status).toBe(200);
    expect(await db.expenseRevision.count({ where: { expenseId: id } })).toBe(2);
    expect(
      await db.notification.count({
        where: { recipientId: reviewerId, entityId: id, type: 'EXPENSE_RESUBMITTED' },
      })
    ).toBe(1);
  });

  it('marks ATTACHMENTS checklist item as BLOCKING when an expense draft has zero lines', async () => {
    const id = `g2-empty-${randomUUID()}`;
    ids.push(id);
    await db.expense.create({
      data: { id, authorId, branch: 'CLUJ_NAPOCA', totalMinor: 0 },
    });
    const author = await loginAs(authorId);
    const res = await revisions(
      new Request(`${base}/api/expenses/${id}/revisions`, { headers: { cookie: author.cookie } }),
      { params: Promise.resolve({ id }) }
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      checklist: Array<{ code: string; level: string; passed: boolean }>;
    };
    expect(body.checklist).toContainEqual({
      code: 'ATTACHMENTS',
      level: 'BLOCKING',
      passed: false,
    });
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
      expect(
        await db.expenseRevisionAttachment.count({ where: { expenseRevision: { expenseId: id } } })
      ).toBe(0);
      expect(await db.auditLog.count({ where: { entityId: id, action: 'decont.submitted' } })).toBe(
        0
      );
    } finally {
      await db.$executeRawUnsafe(`ALTER TABLE "Notification" DROP CONSTRAINT "${constraint}"`);
    }
  });
});
