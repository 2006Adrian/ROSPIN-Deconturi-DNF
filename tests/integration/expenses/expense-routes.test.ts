import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AttachmentClassificationSource,
  AttachmentSensitivityStatus,
  Branch,
  DocumentType,
  ExpenseStatus,
  PrismaClient,
} from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DELETE as deleteExpense,
  GET as getExpense,
  PATCH as patchExpense,
} from '@/app/api/expenses/[id]/route';
import { POST as postLine } from '@/app/api/expenses/[id]/lines/route';
import {
  DELETE as deleteLine,
  PATCH as patchLine,
} from '@/app/api/expenses/[id]/lines/[lineId]/route';
import { GET as listExpenses, POST as createExpense } from '@/app/api/expenses/route';
import { LocalDiskStorageProvider } from '@/infrastructure/storage/local-disk-storage.provider';
import { loadViewerById } from '@/modules/auth/session';
import { ExpenseService } from '@/modules/expenses/expense.service';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import type { StorageProvider } from '@/shared/contracts/storage';
import type { ExpenseDto } from '@/shared/dto/expense-dto';
import { SEED_IDS, runSeed } from '../../../prisma/seed';
import { loginAs } from './helpers';

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL?.trim());
const describePg = hasDatabaseUrl ? describe : describe.skip;

const TEST_IBAN_1 = 'RO00TEST0000000000001234';
const TEST_IBAN_2 = 'RO00TEST0000000000005678';

describePg('G0-03 Expense & ExpenseLine CRUD Integration (real PostgreSQL)', () => {
  const client = new PrismaClient();
  const createdExpenseIds: string[] = [];

  beforeAll(async () => {
    await runSeed(client);
  });

  afterAll(async () => {
    if (createdExpenseIds.length > 0) {
      await client.auditLog.deleteMany({
        where: { entity: 'Expense', entityId: { in: createdExpenseIds } },
      });
      await client.expense.deleteMany({
        where: { id: { in: createdExpenseIds } },
      });
    }
    await client.$disconnect();
  });

  it('creates a partial DRAFT (0 lines, no project, no IBAN) and sums AC-1 lines 4550 + 10450 = 15000', async () => {
    const vol = await loginAs(SEED_IDS.users.voluntarCluj);

    // Partial DRAFT (E09)
    const createRes = await createExpense(
      new Request('http://localhost:3000/api/expenses', {
        method: 'POST',
        headers: vol.jsonHeaders(),
        body: JSON.stringify({}),
      })
    );
    expect(createRes.status).toBe(201);
    expect(createRes.headers.get('cache-control')).toContain('no-store');
    const createdBody = (await createRes.json()) as { expense: ExpenseDto };
    const expenseId = createdBody.expense.id;
    createdExpenseIds.push(expenseId);

    expect(createdBody.expense.branch).toBe(Branch.CLUJ_NAPOCA);
    expect(createdBody.expense.status).toBe(ExpenseStatus.DRAFT);
    expect(createdBody.expense.project).toBeNull();
    expect(createdBody.expense.hasIban).toBe(false);
    expect(createdBody.expense.totalMinor).toBe(0);
    expect(createdBody.expense.version).toBe(1);

    // Reject client-supplied totalMinor (strict schema)
    const badCreateRes = await createExpense(
      new Request('http://localhost:3000/api/expenses', {
        method: 'POST',
        headers: vol.jsonHeaders(),
        body: JSON.stringify({ totalMinor: 999999 }),
      })
    );
    expect(badCreateRes.status).toBe(400);

    // Add line 1: 45.50 RON -> 4550 minor
    const line1Res = await postLine(
      new Request(`http://localhost:3000/api/expenses/${expenseId}/lines`, {
        method: 'POST',
        headers: vol.jsonHeaders(),
        body: JSON.stringify({
          version: 1,
          date: '2026-12-10',
          supplier: 'Papetărie Demo SRL',
          documentType: DocumentType.FISCAL_RECEIPT,
          documentNumber: 'BF-AC1-1',
          amountMinor: 4550,
        }),
      }),
      { params: Promise.resolve({ id: expenseId }) }
    );
    expect(line1Res.status).toBe(201);
    const afterLine1 = (await line1Res.json()) as { expense: ExpenseDto };
    expect(afterLine1.expense.totalMinor).toBe(4550);
    expect(afterLine1.expense.version).toBe(2);

    // Add line 2: 104.50 RON -> 10450 minor; sum = 15000 (AC-1)
    const line2Res = await postLine(
      new Request(`http://localhost:3000/api/expenses/${expenseId}/lines`, {
        method: 'POST',
        headers: vol.jsonHeaders(),
        body: JSON.stringify({
          version: 2,
          date: '2026-12-10',
          supplier: 'Transport Demo SA',
          documentType: DocumentType.INVOICE,
          documentNumber: 'FAC-AC1-2',
          amountMinor: 10450,
        }),
      }),
      { params: Promise.resolve({ id: expenseId }) }
    );
    expect(line2Res.status).toBe(201);
    const afterLine2 = (await line2Res.json()) as { expense: ExpenseDto };
    expect(afterLine2.expense.totalMinor).toBe(15000);
    expect(afterLine2.expense.version).toBe(3);

    // Update line 2 then delete it and verify server recalculation
    const line2Id = afterLine2.expense.lines![1]!.id;
    const patchLineRes = await patchLine(
      new Request(`http://localhost:3000/api/expenses/${expenseId}/lines/${line2Id}`, {
        method: 'PATCH',
        headers: vol.jsonHeaders(),
        body: JSON.stringify({ version: 3, amountMinor: 5450 }),
      }),
      { params: Promise.resolve({ id: expenseId, lineId: line2Id }) }
    );
    expect(patchLineRes.status).toBe(200);
    const afterPatchLine = (await patchLineRes.json()) as { expense: ExpenseDto };
    expect(afterPatchLine.expense.totalMinor).toBe(10000);
    expect(afterPatchLine.expense.version).toBe(4);

    const delLineRes = await deleteLine(
      new Request(`http://localhost:3000/api/expenses/${expenseId}/lines/${line2Id}?version=4`, {
        method: 'DELETE',
        headers: vol.jsonHeaders(),
      }),
      { params: Promise.resolve({ id: expenseId, lineId: line2Id }) }
    );
    expect(delLineRes.status).toBe(200);
    const afterDelLine = (await delLineRes.json()) as { expense: ExpenseDto };
    expect(afterDelLine.expense.totalMinor).toBe(4550);
    expect(afterDelLine.expense.version).toBe(5);
  });

  it('enforces E07 PATCH IBAN semantics, masks IBAN for non-FINANCIAR, and rejects forbidden PATCH fields', async () => {
    const vol = await loginAs(SEED_IDS.users.voluntarCluj);
    const finCluj = await loginAs(SEED_IDS.users.financiarCluj);

    const createRes = await createExpense(
      new Request('http://localhost:3000/api/expenses', {
        method: 'POST',
        headers: vol.jsonHeaders(),
        body: JSON.stringify({ project: 'ROSDC', iban: TEST_IBAN_1 }),
      })
    );
    expect(createRes.status).toBe(201);
    const createdRaw = await createRes.text();
    // Volunteer must NOT receive full IBAN in response (AC-4 / E07)
    expect(createdRaw).not.toContain(TEST_IBAN_1);
    const { expense } = JSON.parse(createdRaw) as { expense: ExpenseDto };
    createdExpenseIds.push(expense.id);
    expect(expense.ibanMasked).toBe('RO00 **** 1234');

    // FINANCIAR in scope DOES receive full IBAN
    const finGetRes = await getExpense(
      new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
        headers: { cookie: finCluj.cookie },
      }),
      { params: Promise.resolve({ id: expense.id }) }
    );
    expect(finGetRes.status).toBe(200);
    const finBody = (await finGetRes.json()) as { expense: ExpenseDto };
    expect(finBody.expense.iban).toBe(TEST_IBAN_1);

    // PATCH omitting iban preserves existing DB IBAN
    const patchOmitRes = await patchExpense(
      new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
        method: 'PATCH',
        headers: vol.jsonHeaders(),
        body: JSON.stringify({ version: 1, project: 'MASTERCLASS' }),
      }),
      { params: Promise.resolve({ id: expense.id }) }
    );
    expect(patchOmitRes.status).toBe(200);
    const dbRow = await client.expense.findUniqueOrThrow({ where: { id: expense.id } });
    expect(dbRow.iban).toBe(TEST_IBAN_1);
    expect(dbRow.project).toBe('MASTERCLASS');

    // Masked placeholder rejected with 400 IBAN_MASKED_PLACEHOLDER_NOT_ACCEPTED
    const maskedRes = await patchExpense(
      new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
        method: 'PATCH',
        headers: vol.jsonHeaders(),
        body: JSON.stringify({ version: 2, iban: 'RO00 **** 1234' }),
      }),
      { params: Promise.resolve({ id: expense.id }) }
    );
    expect(maskedRes.status).toBe(400);
    expect(((await maskedRes.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.IBAN_MASKED_PLACEHOLDER_NOT_ACCEPTED
    );

    // Empty string rejected with 400 IBAN_EMPTY
    const emptyRes = await patchExpense(
      new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
        method: 'PATCH',
        headers: vol.jsonHeaders(),
        body: JSON.stringify({ version: 2, iban: '   ' }),
      }),
      { params: Promise.resolve({ id: expense.id }) }
    );
    expect(emptyRes.status).toBe(400);
    expect(((await emptyRes.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.IBAN_EMPTY
    );

    // Generic overwrites of status, authorId, branch, totalMinor are rejected
    for (const forbidden of [
      { version: 2, status: ExpenseStatus.APPROVED },
      { version: 2, authorId: SEED_IDS.users.admin },
      { version: 2, branch: Branch.BUCURESTI },
      { version: 2, totalMinor: 1 },
    ]) {
      const badRes = await patchExpense(
        new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
          method: 'PATCH',
          headers: vol.jsonHeaders(),
          body: JSON.stringify(forbidden),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(badRes.status).toBe(400);
    }

    // Valid replacement works and audit contains zero IBAN
    const replaceRes = await patchExpense(
      new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
        method: 'PATCH',
        headers: vol.jsonHeaders(),
        body: JSON.stringify({ version: 2, iban: TEST_IBAN_2 }),
      }),
      { params: Promise.resolve({ id: expense.id }) }
    );
    expect(replaceRes.status).toBe(200);
    const audits = await client.auditLog.findMany({
      where: { entity: 'Expense', entityId: expense.id },
    });
    expect(JSON.stringify(audits)).not.toContain(TEST_IBAN_1);
    expect(JSON.stringify(audits)).not.toContain(TEST_IBAN_2);
  });

  it('enforces CSRF, RBAC, branch scope, non-editable status guards, and DRAFT-only delete', async () => {
    const volCluj = await loginAs(SEED_IDS.users.voluntarCluj);
    const volMulti = await loginAs(SEED_IDS.users.voluntarMultiBranch);
    const participant = await loginAs(SEED_IDS.users.participant);
    const coordBuc = await loginAs(SEED_IDS.users.coordinatorBucuresti);

    // Missing CSRF -> 403 CSRF_INVALID
    const noCsrfRes = await createExpense(
      new Request('http://localhost:3000/api/expenses', {
        method: 'POST',
        headers: volCluj.jsonHeaders(false),
        body: JSON.stringify({}),
      })
    );
    expect(noCsrfRes.status).toBe(403);
    expect(((await noCsrfRes.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.CSRF_INVALID
    );

    // Non-VOLUNTAR create -> 403 BRANCH_NOT_ALLOWED
    const partCreateRes = await createExpense(
      new Request('http://localhost:3000/api/expenses', {
        method: 'POST',
        headers: participant.jsonHeaders(),
        body: JSON.stringify({}),
      })
    );
    expect(partCreateRes.status).toBe(403);
    expect(((await partCreateRes.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.BRANCH_NOT_ALLOWED
    );

    // Wrong branch requested -> 403 BRANCH_NOT_ALLOWED
    const wrongBranchRes = await createExpense(
      new Request('http://localhost:3000/api/expenses', {
        method: 'POST',
        headers: volCluj.jsonHeaders(),
        body: JSON.stringify({ branch: Branch.TIMISOARA }),
      })
    );
    expect(wrongBranchRes.status).toBe(403);
    expect(((await wrongBranchRes.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.BRANCH_NOT_ALLOWED
    );

    // Create a fresh Cluj draft
    const createRes = await createExpense(
      new Request('http://localhost:3000/api/expenses', {
        method: 'POST',
        headers: volCluj.jsonHeaders(),
        body: JSON.stringify({ project: 'ROSDC' }),
      })
    );
    const { expense } = (await createRes.json()) as { expense: ExpenseDto };
    createdExpenseIds.push(expense.id);

    // Cross-branch coordinator GET -> 404 RESOURCE_NOT_FOUND
    const crossBranchGet = await getExpense(
      new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
        headers: { cookie: coordBuc.cookie },
      }),
      { params: Promise.resolve({ id: expense.id }) }
    );
    expect(crossBranchGet.status).toBe(404);

    // Another volunteer editing -> 404 (not visible)
    const otherVolPatch = await patchExpense(
      new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
        method: 'PATCH',
        headers: volMulti.jsonHeaders(),
        body: JSON.stringify({ version: 1, project: 'MASTERCLASS' }),
      }),
      { params: Promise.resolve({ id: expense.id }) }
    );
    expect(otherVolPatch.status).toBe(404);

    // Scoped list returns own expense for author, hides from Bucuresti coordinator
    const listOwn = await listExpenses(
      new Request('http://localhost:3000/api/expenses', {
        headers: { cookie: volCluj.cookie },
      })
    );
    expect(listOwn.status).toBe(200);
    const listOwnBody = (await listOwn.json()) as { expenses: ExpenseDto[] };
    expect(listOwnBody.expenses.some((e) => e.id === expense.id)).toBe(true);

    const listBuc = await listExpenses(
      new Request('http://localhost:3000/api/expenses', {
        headers: { cookie: coordBuc.cookie },
      })
    );
    const listBucBody = (await listBuc.json()) as { expenses: ExpenseDto[] };
    expect(listBucBody.expenses.some((e) => e.id === expense.id)).toBe(false);

    // Promote directly to SUBMITTED to verify edit & delete refusal
    await client.expense.update({
      where: { id: expense.id },
      data: { status: ExpenseStatus.SUBMITTED },
    });

    const editSubmitted = await patchExpense(
      new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
        method: 'PATCH',
        headers: volCluj.jsonHeaders(),
        body: JSON.stringify({ version: 1, project: 'MASTERCLASS' }),
      }),
      { params: Promise.resolve({ id: expense.id }) }
    );
    expect(editSubmitted.status).toBe(409);

    const delSubmitted = await deleteExpense(
      new Request(`http://localhost:3000/api/expenses/${expense.id}?version=1`, {
        method: 'DELETE',
        headers: volCluj.jsonHeaders(),
      }),
      { params: Promise.resolve({ id: expense.id }) }
    );
    expect(delSubmitted.status).toBe(409);

    // Author CAN delete own DRAFT
    const draftRes = await createExpense(
      new Request('http://localhost:3000/api/expenses', {
        method: 'POST',
        headers: volCluj.jsonHeaders(),
        body: JSON.stringify({}),
      })
    );
    const { expense: draft } = (await draftRes.json()) as { expense: ExpenseDto };
    createdExpenseIds.push(draft.id);

    const delDraftRes = await deleteExpense(
      new Request(`http://localhost:3000/api/expenses/${draft.id}?version=1`, {
        method: 'DELETE',
        headers: volCluj.jsonHeaders(),
      }),
      { params: Promise.resolve({ id: draft.id }) }
    );
    expect(delDraftRes.status).toBe(200);
    expect(await client.expense.findUnique({ where: { id: draft.id } })).toBeNull();

    // Draft containing persisted attachments MUST NOT be blindly cascade-deleted without storage cleanup
    const origKey = `test-draft-del-orig-${randomUUID()}.png`;
    const redactedKey = `test-draft-del-redacted-${randomUUID()}.png`;
    const draftWithAttachment = await client.expense.create({
      data: {
        authorId: SEED_IDS.users.voluntarCluj,
        project: 'ROSDC',
        branch: Branch.CLUJ_NAPOCA,
        status: ExpenseStatus.DRAFT,
        iban: TEST_IBAN_1,
        totalMinor: 4550,
        version: 1,
        expenseContentVersion: 1,
        lines: {
          create: [
            {
              date: new Date(Date.UTC(2026, 11, 10)),
              supplier: 'Papetărie Demo SRL',
              documentType: DocumentType.FISCAL_RECEIPT,
              documentNumber: 'BF-ATT-DEL',
              amountMinor: 4550,
              attachments: {
                create: {
                  storageKey: origKey,
                  redactedStorageKey: redactedKey,
                  originalName: 'bon-orphan-guard.png',
                  mimeType: 'image/png',
                  sizeBytes: 1024,
                  sensitivityStatus: AttachmentSensitivityStatus.STANDARD,
                  classificationSource: AttachmentClassificationSource.UPLOADER_ATTESTATION,
                },
              },
            },
          ],
        },
      },
    });
    createdExpenseIds.push(draftWithAttachment.id);

    // Without StorageProvider -> 409 CONFLICT (EXPENSE_HAS_ATTACHMENTS), draft preserved
    const volViewer = await loadViewerById(SEED_IDS.users.voluntarCluj, client);
    const serviceWithoutStorage = new ExpenseService({ db: client });
    try {
      await serviceWithoutStorage.remove(volViewer!, draftWithAttachment.id, 1);
      throw new Error('Expected EXPENSE_HAS_ATTACHMENTS conflict');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      const appErr = err as AppError;
      expect(appErr.status).toBe(409);
      expect(appErr.code).toBe(ERROR_CODES.CONFLICT);
      expect((appErr.details as { reason?: string } | undefined)?.reason).toBe(
        'EXPENSE_HAS_ATTACHMENTS'
      );
    }
    expect(
      await client.expense.findUnique({ where: { id: draftWithAttachment.id } })
    ).not.toBeNull();

    // Wired route DELETE /api/expenses/:id uses localDiskStorageProvider -> atomic DB delete + disk cleanup
    const tempStorageDir = mkdtempSync(join(tmpdir(), 'rospin-exp-del-'));
    const prevStorageEnv = process.env.ATTACHMENTS_STORAGE_DIR;
    process.env.ATTACHMENTS_STORAGE_DIR = tempStorageDir;
    try {
      const diskProvider = new LocalDiskStorageProvider({ baseDir: tempStorageDir });
      const stagedOrig = await diskProvider.stage(Buffer.from('orig-bytes'), 'image/png');
      await diskProvider.finalize(stagedOrig.storageKey);
      const stagedRed = await diskProvider.stage(Buffer.from('red-bytes'), 'image/png');
      await diskProvider.finalize(stagedRed.storageKey);

      await client.attachment.updateMany({
        where: { expenseLine: { expenseId: draftWithAttachment.id } },
        data: {
          storageKey: stagedOrig.storageKey,
          redactedStorageKey: stagedRed.storageKey,
        },
      });

      const delWithAttRes = await deleteExpense(
        new Request(`http://localhost:3000/api/expenses/${draftWithAttachment.id}?version=1`, {
          method: 'DELETE',
          headers: volCluj.jsonHeaders(),
        }),
        { params: Promise.resolve({ id: draftWithAttachment.id }) }
      );
      expect(delWithAttRes.status).toBe(200);
      expect(await client.expense.findUnique({ where: { id: draftWithAttachment.id } })).toBeNull();
      expect(await diskProvider.exists(stagedOrig.storageKey)).toBe(false);
      expect(await diskProvider.exists(stagedRed.storageKey)).toBe(false);
    } finally {
      if (prevStorageEnv === undefined) {
        delete process.env.ATTACHMENTS_STORAGE_DIR;
      } else {
        process.env.ATTACHMENTS_STORAGE_DIR = prevStorageEnv;
      }
      rmSync(tempStorageDir, { recursive: true, force: true });
    }

    // With custom StorageProvider injected -> atomic DB delete + post-commit cleanup of both original & redacted keys
    const draftWithAttachment2 = await client.expense.create({
      data: {
        authorId: SEED_IDS.users.voluntarCluj,
        project: 'ROSDC',
        branch: Branch.CLUJ_NAPOCA,
        status: ExpenseStatus.DRAFT,
        iban: TEST_IBAN_1,
        totalMinor: 4550,
        version: 1,
        expenseContentVersion: 1,
        lines: {
          create: [
            {
              date: new Date(Date.UTC(2026, 11, 10)),
              supplier: 'Papetărie Demo SRL',
              documentType: DocumentType.FISCAL_RECEIPT,
              documentNumber: 'BF-ATT-DEL-2',
              amountMinor: 4550,
              attachments: {
                create: {
                  storageKey: origKey,
                  redactedStorageKey: redactedKey,
                  originalName: 'bon-orphan-guard-2.png',
                  mimeType: 'image/png',
                  sizeBytes: 1024,
                  sensitivityStatus: AttachmentSensitivityStatus.STANDARD,
                  classificationSource: AttachmentClassificationSource.UPLOADER_ATTESTATION,
                },
              },
            },
          ],
        },
      },
    });
    createdExpenseIds.push(draftWithAttachment2.id);

    const deletedKeys: string[] = [];
    const fakeStorage: StorageProvider = {
      async stage() {
        throw new Error('unused');
      },
      async finalize() {},
      async read() {
        throw new Error('unused');
      },
      async delete(key: string) {
        deletedKeys.push(key);
      },
      async exists() {
        return false;
      },
      async cleanupOrphans() {
        return [];
      },
    };
    const serviceWithStorage = new ExpenseService({ db: client, storage: fakeStorage });
    await serviceWithStorage.remove(volViewer!, draftWithAttachment2.id, 1);

    expect(await client.expense.findUnique({ where: { id: draftWithAttachment2.id } })).toBeNull();
    expect(deletedKeys.sort()).toEqual([origKey, redactedKey].sort());
  });

  it('prevents concurrent PATCH lost updates with optimistic locking (one 200, one 409)', async () => {
    const vol = await loginAs(SEED_IDS.users.voluntarCluj);

    const createRes = await createExpense(
      new Request('http://localhost:3000/api/expenses', {
        method: 'POST',
        headers: vol.jsonHeaders(),
        body: JSON.stringify({ project: 'ROSDC' }),
      })
    );
    const { expense } = (await createRes.json()) as { expense: ExpenseDto };
    createdExpenseIds.push(expense.id);

    const [resA, resB] = await Promise.all([
      patchExpense(
        new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
          method: 'PATCH',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: 1, project: 'MASTERCLASS' }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      ),
      patchExpense(
        new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
          method: 'PATCH',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: 1, project: 'ROSPIN_ACADEMY' }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      ),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const finalRow = await client.expense.findUniqueOrThrow({ where: { id: expense.id } });
    expect(finalRow.version).toBe(2);
  });
});
