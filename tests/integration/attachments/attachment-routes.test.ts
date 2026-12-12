import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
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
import { POST as postAttachment } from '@/app/api/expenses/[id]/lines/[lineId]/attachments/route';
import { POST as postLine } from '@/app/api/expenses/[id]/lines/route';
import { POST as createExpense } from '@/app/api/expenses/route';
import { PATCH as patchClassification } from '@/app/api/attachments/[id]/classification/route';
import { POST as postRedacted } from '@/app/api/attachments/[id]/redacted/route';
import { DELETE as deleteAttachment, GET as getAttachment } from '@/app/api/attachments/[id]/route';
import { LocalDiskStorageProvider } from '@/infrastructure/storage/local-disk-storage.provider';
import type { AuditService } from '@/modules/audit/audit.service';
import { AttachmentService } from '@/modules/attachments/attachment.service';
import { CSRF_HEADER_NAME } from '@/modules/auth/csrf';
import { loadViewerById } from '@/modules/auth/session';
import { ERROR_CODES } from '@/shared/contracts/errors';
import type { AttachmentDto, ExpenseDto } from '@/shared/dto/expense-dto';
import { SEED_IDS, runSeed } from '../../../prisma/seed';
import { loginAs, type TestAuthHeaders } from '../expenses/helpers';

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL?.trim());
const describePg = hasDatabaseUrl ? describe : describe.skip;

const FIXTURES_DIR = join(process.cwd(), 'tests', 'fixtures', 'receipts');

function loadFixture(name: string): Buffer {
  return readFileSync(join(FIXTURES_DIR, name));
}

function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function multipartHeaders(
  auth: TestAuthHeaders,
  includeCsrf: boolean = true
): Record<string, string> {
  return {
    cookie: auth.cookie,
    ...(includeCsrf ? { [CSRF_HEADER_NAME]: auth.csrfToken } : {}),
  };
}

async function createDraftWithLine(auth: TestAuthHeaders): Promise<{
  readonly expense: ExpenseDto;
  readonly lineId: string;
}> {
  const createRes = await createExpense(
    new Request('http://localhost:3000/api/expenses', {
      method: 'POST',
      headers: auth.jsonHeaders(),
      body: JSON.stringify({
        project: 'ROSDC',
        iban: 'RO00TEST0000000000001234',
      }),
    })
  );
  expect(createRes.status).toBe(201);
  const { expense } = (await createRes.json()) as { expense: ExpenseDto };

  const lineRes = await postLine(
    new Request(`http://localhost:3000/api/expenses/${expense.id}/lines`, {
      method: 'POST',
      headers: auth.jsonHeaders(),
      body: JSON.stringify({
        version: expense.version,
        date: '2026-12-10',
        supplier: 'Papetărie Demo SRL',
        documentType: DocumentType.FISCAL_RECEIPT,
        documentNumber: `BF-${randomUUID().slice(0, 8)}`,
        amountMinor: 4550,
      }),
    }),
    { params: Promise.resolve({ id: expense.id }) }
  );
  expect(lineRes.status).toBe(201);
  const lineBody = (await lineRes.json()) as { expense: ExpenseDto };
  return {
    expense: lineBody.expense,
    lineId: lineBody.expense.lines![0]!.id,
  };
}

describePg(
  'G0-05 Attachments, LocalDiskStorageProvider & E01 Integration (real PostgreSQL)',
  () => {
    const client = new PrismaClient();
    const createdExpenseIds: string[] = [];
    const createdAttachmentIds: string[] = [];
    let suiteStorageDir: string;
    let prevStorageDirEnv: string | undefined;

    beforeAll(async () => {
      suiteStorageDir = await mkdtemp(join(tmpdir(), 'rospin-att-int-'));
      prevStorageDirEnv = process.env.ATTACHMENTS_STORAGE_DIR;
      process.env.ATTACHMENTS_STORAGE_DIR = suiteStorageDir;
      await runSeed(client);
    });

    afterAll(async () => {
      if (createdAttachmentIds.length > 0) {
        await client.auditLog.deleteMany({
          where: { entity: 'Attachment', entityId: { in: createdAttachmentIds } },
        });
      }
      if (createdExpenseIds.length > 0) {
        await client.auditLog.deleteMany({
          where: { entity: 'Expense', entityId: { in: createdExpenseIds } },
        });
        await client.expense.deleteMany({
          where: { id: { in: createdExpenseIds } },
        });
      }
      if (prevStorageDirEnv === undefined) {
        delete process.env.ATTACHMENTS_STORAGE_DIR;
      } else {
        process.env.ATTACHMENTS_STORAGE_DIR = prevStorageDirEnv;
      }
      if (suiteStorageDir) {
        await rm(suiteStorageDir, { recursive: true, force: true });
      }
      await client.$disconnect();
    });

    it('uploads valid PNG/JPEG/PDF as STANDARD via explicit confirmation, saves SHA-256, and serves to scoped coordinator before approval', async () => {
      const vol = await loginAs(SEED_IDS.users.voluntarCluj);
      const coordCluj = await loginAs(SEED_IDS.users.coordinatorCluj);
      const finCluj = await loginAs(SEED_IDS.users.financiarCluj);

      const { expense, lineId } = await createDraftWithLine(vol);
      createdExpenseIds.push(expense.id);

      const pngBytes = loadFixture('valid-receipt.png');
      const jpgBytes = loadFixture('valid-receipt.jpg');
      const pdfBytes = loadFixture('valid-receipt.pdf');

      const uploads = [
        { bytes: pngBytes, name: 'bon-1.png', mime: 'image/png', expectedDisp: /^inline;/ },
        { bytes: jpgBytes, name: 'bon-2.jpg', mime: 'image/jpeg', expectedDisp: /^inline;/ },
        {
          bytes: pdfBytes,
          name: 'factura-3.pdf',
          mime: 'application/pdf',
          expectedDisp: /^attachment;/,
        },
      ];

      let currentVersion = expense.version;
      const provider = new LocalDiskStorageProvider({ baseDir: suiteStorageDir });

      for (const item of uploads) {
        const fd = new FormData();
        fd.append('file', new File([new Uint8Array(item.bytes)], item.name, { type: item.mime }));
        fd.append('version', String(currentVersion));
        fd.append('confirmedNoSensitiveData', 'true');
        fd.append('containsSensitiveData', 'false');

        const res = await postAttachment(
          new Request(
            `http://localhost:3000/api/expenses/${expense.id}/lines/${lineId}/attachments`,
            {
              method: 'POST',
              headers: multipartHeaders(vol),
              body: fd,
            }
          ),
          { params: Promise.resolve({ id: expense.id, lineId }) }
        );
        expect(res.status).toBe(201);
        const rawText = await res.text();
        expect(rawText).not.toContain('storageKey');
        expect(rawText).not.toContain(suiteStorageDir);

        const body = JSON.parse(rawText) as { attachment: AttachmentDto; expense: ExpenseDto };
        createdAttachmentIds.push(body.attachment.id);
        currentVersion = body.expense.version;

        expect(body.attachment.sensitivityStatus).toBe(AttachmentSensitivityStatus.STANDARD);
        expect(body.attachment.classificationSource).toBe(
          AttachmentClassificationSource.UPLOADER_ATTESTATION
        );
        expect(body.attachment.downloadUrl).toBe(`/api/attachments/${body.attachment.id}`);

        // DB record persists SHA-256 and UUID storage key
        const dbAtt = await client.attachment.findUniqueOrThrow({
          where: { id: body.attachment.id },
        });
        expect(dbAtt.sha256).toBe(sha256Hex(item.bytes));
        expect(dbAtt.storageKey).not.toContain(item.name);
        expect(await provider.exists(dbAtt.storageKey)).toBe(true);

        // AuditLog recorded atomically
        const addedAudit = await client.auditLog.findFirst({
          where: {
            entity: 'Attachment',
            entityId: body.attachment.id,
            action: 'decont.attachment_added',
          },
        });
        expect(addedAudit).not.toBeNull();

        // Scoped Coordinator downloads STANDARD original before approval
        const coordGet = await getAttachment(
          new Request(`http://localhost:3000/api/attachments/${body.attachment.id}`, {
            headers: { cookie: coordCluj.cookie },
          }),
          { params: Promise.resolve({ id: body.attachment.id }) }
        );
        expect(coordGet.status).toBe(200);
        expect(coordGet.headers.get('cache-control')).toBe('private, no-store');
        expect(coordGet.headers.get('x-content-type-options')).toBe('nosniff');
        expect(coordGet.headers.get('content-type')).toBe(item.mime);
        expect(coordGet.headers.get('content-disposition')).toMatch(item.expectedDisp);
        const downloaded = Buffer.from(await coordGet.arrayBuffer());
        expect(downloaded.equals(item.bytes)).toBe(true);

        // Scoped Finance also downloads STANDARD original
        const finGet = await getAttachment(
          new Request(`http://localhost:3000/api/attachments/${body.attachment.id}`, {
            headers: { cookie: finCluj.cookie },
          }),
          { params: Promise.resolve({ id: body.attachment.id }) }
        );
        expect(finGet.status).toBe(200);
      }
    });

    it('stores UNCLASSIFIED when unchecked, restricts original to FINANCIAR with audit, and serves Finance-verified redacted copy to non-finance', async () => {
      const vol = await loginAs(SEED_IDS.users.voluntarCluj);
      const coordCluj = await loginAs(SEED_IDS.users.coordinatorCluj);
      const finCluj = await loginAs(SEED_IDS.users.financiarCluj);

      const { expense, lineId } = await createDraftWithLine(vol);
      createdExpenseIds.push(expense.id);

      const origPng = loadFixture('valid-receipt.png');
      const redactedPdf = loadFixture('valid-receipt.pdf');

      // Upload with confirmation checkbox unchecked -> UNCLASSIFIED
      const fd = new FormData();
      fd.append(
        'file',
        new File([new Uint8Array(origPng)], 'neconfirmat.png', { type: 'image/png' })
      );
      fd.append('version', String(expense.version));
      fd.append('confirmedNoSensitiveData', 'false');
      fd.append('containsSensitiveData', 'false');

      const uploadRes = await postAttachment(
        new Request(
          `http://localhost:3000/api/expenses/${expense.id}/lines/${lineId}/attachments`,
          {
            method: 'POST',
            headers: multipartHeaders(vol),
            body: fd,
          }
        ),
        { params: Promise.resolve({ id: expense.id, lineId }) }
      );
      expect(uploadRes.status).toBe(201);
      const { attachment } = (await uploadRes.json()) as { attachment: AttachmentDto };
      createdAttachmentIds.push(attachment.id);
      expect(attachment.sensitivityStatus).toBe(AttachmentSensitivityStatus.UNCLASSIFIED);
      expect(attachment.hasVerifiedRedaction).toBe(false);

      // Coordinator & Volunteer are DENIED access to unconfirmed UNCLASSIFIED original
      const coordDeny = await getAttachment(
        new Request(`http://localhost:3000/api/attachments/${attachment.id}`, {
          headers: { cookie: coordCluj.cookie },
        }),
        { params: Promise.resolve({ id: attachment.id }) }
      );
      expect(coordDeny.status).toBe(403);

      const volDeny = await getAttachment(
        new Request(`http://localhost:3000/api/attachments/${attachment.id}`, {
          headers: { cookie: vol.cookie },
        }),
        { params: Promise.resolve({ id: attachment.id }) }
      );
      expect(volDeny.status).toBe(403);

      // Scoped FINANCIAR CAN access restricted original and triggers decont.attachment_accessed audit
      const finOrig = await getAttachment(
        new Request(`http://localhost:3000/api/attachments/${attachment.id}`, {
          headers: { cookie: finCluj.cookie },
        }),
        { params: Promise.resolve({ id: attachment.id }) }
      );
      expect(finOrig.status).toBe(200);
      expect(Buffer.from(await finOrig.arrayBuffer()).equals(origPng)).toBe(true);
      const accessAudit = await client.auditLog.findFirst({
        where: {
          entity: 'Attachment',
          entityId: attachment.id,
          action: 'decont.attachment_accessed',
        },
      });
      expect(accessAudit).not.toBeNull();
      expect(JSON.stringify(accessAudit?.details)).not.toContain('TEST');

      // Non-finance CANNOT upload redacted copy
      const coordRedactedFd = new FormData();
      coordRedactedFd.append(
        'file',
        new File([new Uint8Array(redactedPdf)], 'redacted.pdf', { type: 'application/pdf' })
      );
      coordRedactedFd.append('verifyRedaction', 'true');
      const coordRedactedRes = await postRedacted(
        new Request(`http://localhost:3000/api/attachments/${attachment.id}/redacted`, {
          method: 'POST',
          headers: multipartHeaders(coordCluj),
          body: coordRedactedFd,
        }),
        { params: Promise.resolve({ id: attachment.id }) }
      );
      expect(coordRedactedRes.status).toBe(403);

      // Finance escalates UNCLASSIFIED -> RESTRICTED_SENSITIVE (redacted copies are only valid there)
      const escalateRes = await patchClassification(
        new Request(`http://localhost:3000/api/attachments/${attachment.id}/classification`, {
          method: 'PATCH',
          headers: finCluj.jsonHeaders(),
          body: JSON.stringify({ sensitivityStatus: 'RESTRICTED_SENSITIVE' }),
        }),
        { params: Promise.resolve({ id: attachment.id }) }
      );
      expect(escalateRes.status).toBe(200);

      // Finance uploads UNVERIFIED redacted copy first -> non-finance STILL denied
      const unverifiedFd = new FormData();
      unverifiedFd.append(
        'file',
        new File([new Uint8Array(redactedPdf)], 'draft-redacted.pdf', { type: 'application/pdf' })
      );
      unverifiedFd.append('verifyRedaction', 'false');
      const unverifiedRes = await postRedacted(
        new Request(`http://localhost:3000/api/attachments/${attachment.id}/redacted`, {
          method: 'POST',
          headers: multipartHeaders(finCluj),
          body: unverifiedFd,
        }),
        { params: Promise.resolve({ id: attachment.id }) }
      );
      expect(unverifiedRes.status).toBe(200);
      expect(
        ((await unverifiedRes.json()) as { attachment: AttachmentDto }).attachment
          .hasVerifiedRedaction
      ).toBe(false);

      const stillDenied = await getAttachment(
        new Request(`http://localhost:3000/api/attachments/${attachment.id}?variant=redacted`, {
          headers: { cookie: coordCluj.cookie },
        }),
        { params: Promise.resolve({ id: attachment.id }) }
      );
      expect(stillDenied.status).toBe(403);

      // Finance uploads & verifies redacted copy -> now downloadable by Coordinator & Volunteer
      const verifiedFd = new FormData();
      verifiedFd.append(
        'file',
        new File([new Uint8Array(redactedPdf)], 'verified-redacted.pdf', {
          type: 'application/pdf',
        })
      );
      verifiedFd.append('verifyRedaction', 'true');
      const verifiedRes = await postRedacted(
        new Request(`http://localhost:3000/api/attachments/${attachment.id}/redacted`, {
          method: 'POST',
          headers: multipartHeaders(finCluj),
          body: verifiedFd,
        }),
        { params: Promise.resolve({ id: attachment.id }) }
      );
      expect(verifiedRes.status).toBe(200);
      const verifiedDto = ((await verifiedRes.json()) as { attachment: AttachmentDto }).attachment;
      expect(verifiedDto.hasVerifiedRedaction).toBe(true);

      // E01 §2.4: once verified, a later `verifyRedaction=false` upload must NOT un-verify it (409)
      const revertFd = new FormData();
      revertFd.append(
        'file',
        new File([new Uint8Array(redactedPdf)], 'revert-redacted.pdf', { type: 'application/pdf' })
      );
      revertFd.append('verifyRedaction', 'false');
      const revertRes = await postRedacted(
        new Request(`http://localhost:3000/api/attachments/${attachment.id}/redacted`, {
          method: 'POST',
          headers: multipartHeaders(finCluj),
          body: revertFd,
        }),
        { params: Promise.resolve({ id: attachment.id }) }
      );
      expect(revertRes.status).toBe(409);
      expect(((await revertRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.CONFLICT
      );

      // Coordinator gets verified redacted PDF via ?variant=redacted
      const coordRedactedGet = await getAttachment(
        new Request(`http://localhost:3000/api/attachments/${attachment.id}?variant=redacted`, {
          headers: { cookie: coordCluj.cookie },
        }),
        { params: Promise.resolve({ id: attachment.id }) }
      );
      expect(coordRedactedGet.status).toBe(200);
      expect(coordRedactedGet.headers.get('content-type')).toBe('application/pdf');
      expect(coordRedactedGet.headers.get('content-disposition')).toMatch(/^attachment;/);
      expect(Buffer.from(await coordRedactedGet.arrayBuffer()).equals(redactedPdf)).toBe(true);

      // Volunteer clicking default downloadUrl gets verified redacted copy (never original)
      const volDefaultGet = await getAttachment(
        new Request(`http://localhost:3000/api/attachments/${attachment.id}`, {
          headers: { cookie: vol.cookie },
        }),
        { params: Promise.resolve({ id: attachment.id }) }
      );
      expect(volDefaultGet.status).toBe(200);
      expect(Buffer.from(await volDefaultGet.arrayBuffer()).equals(redactedPdf)).toBe(true);

      // Explicitly requesting ?variant=original as non-finance is STILL forbidden
      const volOrigDeny = await getAttachment(
        new Request(`http://localhost:3000/api/attachments/${attachment.id}?variant=original`, {
          headers: { cookie: vol.cookie },
        }),
        { params: Promise.resolve({ id: attachment.id }) }
      );
      expect(volOrigDeny.status).toBe(403);
    });

    it('enforces Finance escalation to RESTRICTED_SENSITIVE, blocks auto-downgrade, and allows author deletion with DB-first + disk cleanup', async () => {
      const vol = await loginAs(SEED_IDS.users.voluntarCluj);
      const coordCluj = await loginAs(SEED_IDS.users.coordinatorCluj);
      const finCluj = await loginAs(SEED_IDS.users.financiarCluj);

      const { expense, lineId } = await createDraftWithLine(vol);
      createdExpenseIds.push(expense.id);

      const pngBytes = loadFixture('valid-receipt.png');
      const fd = new FormData();
      fd.append(
        'file',
        new File([new Uint8Array(pngBytes)], 'bon-escalat.png', { type: 'image/png' })
      );
      fd.append('version', String(expense.version));
      fd.append('confirmedNoSensitiveData', 'true');

      const upRes = await postAttachment(
        new Request(
          `http://localhost:3000/api/expenses/${expense.id}/lines/${lineId}/attachments`,
          {
            method: 'POST',
            headers: multipartHeaders(vol),
            body: fd,
          }
        ),
        { params: Promise.resolve({ id: expense.id, lineId }) }
      );
      expect(upRes.status).toBe(201);
      const { attachment, expense: afterUploadExp } = (await upRes.json()) as {
        attachment: AttachmentDto;
        expense: ExpenseDto;
      };
      createdAttachmentIds.push(attachment.id);

      // Non-Finance cannot escalate via Finance endpoint
      const coordEscalate = await patchClassification(
        new Request(`http://localhost:3000/api/attachments/${attachment.id}/classification`, {
          method: 'PATCH',
          headers: coordCluj.jsonHeaders(),
          body: JSON.stringify({ sensitivityStatus: 'RESTRICTED_SENSITIVE' }),
        }),
        { params: Promise.resolve({ id: attachment.id }) }
      );
      expect(coordEscalate.status).toBe(403);

      // Finance escalates STANDARD -> RESTRICTED_SENSITIVE
      const finEscalate = await patchClassification(
        new Request(`http://localhost:3000/api/attachments/${attachment.id}/classification`, {
          method: 'PATCH',
          headers: finCluj.jsonHeaders(),
          body: JSON.stringify({ sensitivityStatus: 'RESTRICTED_SENSITIVE' }),
        }),
        { params: Promise.resolve({ id: attachment.id }) }
      );
      expect(finEscalate.status).toBe(200);
      const escalated = ((await finEscalate.json()) as { attachment: AttachmentDto }).attachment;
      expect(escalated.sensitivityStatus).toBe(AttachmentSensitivityStatus.RESTRICTED_SENSITIVE);
      expect(escalated.classificationSource).toBe(AttachmentClassificationSource.FINANCE_REVIEW);

      // Cannot downgrade RESTRICTED_SENSITIVE back to STANDARD (Finance or Author)
      const finDowngrade = await patchClassification(
        new Request(`http://localhost:3000/api/attachments/${attachment.id}/classification`, {
          method: 'PATCH',
          headers: finCluj.jsonHeaders(),
          body: JSON.stringify({ sensitivityStatus: 'STANDARD' }),
        }),
        { params: Promise.resolve({ id: attachment.id }) }
      );
      expect(finDowngrade.status).toBe(409);

      const authorDowngrade = await patchClassification(
        new Request(`http://localhost:3000/api/attachments/${attachment.id}/classification`, {
          method: 'PATCH',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({
            confirmedNoSensitiveData: true,
            version: afterUploadExp.version + 1,
          }),
        }),
        { params: Promise.resolve({ id: attachment.id }) }
      );
      expect(authorDowngrade.status).toBe(409);

      // Attach redacted copy too so we verify delete removes BOTH original and redacted disk files
      const redFd = new FormData();
      redFd.append(
        'file',
        new File([new Uint8Array(pngBytes)], 'redacted.png', { type: 'image/png' })
      );
      redFd.append('verifyRedaction', 'true');
      const redRes = await postRedacted(
        new Request(`http://localhost:3000/api/attachments/${attachment.id}/redacted`, {
          method: 'POST',
          headers: multipartHeaders(finCluj),
          body: redFd,
        }),
        { params: Promise.resolve({ id: attachment.id }) }
      );
      expect(redRes.status).toBe(200);

      const dbBeforeDelete = await client.attachment.findUniqueOrThrow({
        where: { id: attachment.id },
      });
      const provider = new LocalDiskStorageProvider({ baseDir: suiteStorageDir });
      expect(await provider.exists(dbBeforeDelete.storageKey)).toBe(true);
      expect(await provider.exists(dbBeforeDelete.redactedStorageKey!)).toBe(true);

      // Author deletes attachment in DRAFT -> DB row + audit removed first, then both files deleted
      const delRes = await deleteAttachment(
        new Request(`http://localhost:3000/api/attachments/${attachment.id}`, {
          method: 'DELETE',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: afterUploadExp.version + 1 }),
        }),
        { params: Promise.resolve({ id: attachment.id }) }
      );
      expect(delRes.status).toBe(200);
      expect(await client.attachment.findUnique({ where: { id: attachment.id } })).toBeNull();
      expect(await provider.exists(dbBeforeDelete.storageKey)).toBe(false);
      expect(await provider.exists(dbBeforeDelete.redactedStorageKey!)).toBe(false);

      const removedAudit = await client.auditLog.findFirst({
        where: {
          entity: 'Attachment',
          entityId: attachment.id,
          action: 'decont.attachment_removed',
        },
      });
      expect(removedAudit).not.toBeNull();
    });

    it('rejects spoofed sensitivityStatus, fake magic bytes, SVG/HTML, >10MB, path traversal, missing CSRF, cross-branch 404, and non-editable 409', async () => {
      const vol = await loginAs(SEED_IDS.users.voluntarCluj);
      const coordCluj = await loginAs(SEED_IDS.users.coordinatorCluj);
      const coordBuc = await loginAs(SEED_IDS.users.coordinatorBucuresti);
      const volMulti = await loginAs(SEED_IDS.users.voluntarMultiBranch);

      // Seeded STANDARD fixture is physically provisioned and downloadable by scoped Coordinator
      const seedStdCoordGet = await getAttachment(
        new Request(
          `http://localhost:3000/api/attachments/${SEED_IDS.attachments.standardFixture}`,
          {
            headers: { cookie: coordCluj.cookie },
          }
        ),
        { params: Promise.resolve({ id: SEED_IDS.attachments.standardFixture }) }
      );
      expect(seedStdCoordGet.status).toBe(200);
      expect(seedStdCoordGet.headers.get('content-type')).toBe('image/png');
      expect((await seedStdCoordGet.arrayBuffer()).byteLength).toBeGreaterThan(0);

      // Seeded RESTRICTED_SENSITIVE denies Coordinator & Volunteer, but scoped FINANCIAR downloads physical PDF
      const finClujSeed = await loginAs(SEED_IDS.users.financiarCluj);
      const seedFinGet = await getAttachment(
        new Request(
          `http://localhost:3000/api/attachments/${SEED_IDS.attachments.restrictedFixture}`,
          {
            headers: { cookie: finClujSeed.cookie },
          }
        ),
        { params: Promise.resolve({ id: SEED_IDS.attachments.restrictedFixture }) }
      );
      expect(seedFinGet.status).toBe(200);
      expect(seedFinGet.headers.get('content-type')).toBe('application/pdf');
      expect((await seedFinGet.arrayBuffer()).byteLength).toBeGreaterThan(0);

      const seedCoordGet = await getAttachment(
        new Request(
          `http://localhost:3000/api/attachments/${SEED_IDS.attachments.restrictedFixture}`,
          {
            headers: { cookie: coordCluj.cookie },
          }
        ),
        { params: Promise.resolve({ id: SEED_IDS.attachments.restrictedFixture }) }
      );
      expect(seedCoordGet.status).toBe(403);

      const seedVolGet = await getAttachment(
        new Request(
          `http://localhost:3000/api/attachments/${SEED_IDS.attachments.restrictedFixture}`,
          {
            headers: { cookie: vol.cookie },
          }
        ),
        { params: Promise.resolve({ id: SEED_IDS.attachments.restrictedFixture }) }
      );
      expect(seedVolGet.status).toBe(403);

      // Cross-branch coordinator gets 404 on seeded Cluj attachment
      const crossBranchSeedGet = await getAttachment(
        new Request(
          `http://localhost:3000/api/attachments/${SEED_IDS.attachments.restrictedFixture}`,
          {
            headers: { cookie: coordBuc.cookie },
          }
        ),
        { params: Promise.resolve({ id: SEED_IDS.attachments.restrictedFixture }) }
      );
      expect(crossBranchSeedGet.status).toBe(404);

      const { expense, lineId } = await createDraftWithLine(vol);
      createdExpenseIds.push(expense.id);
      const pngBytes = loadFixture('valid-receipt.png');

      // 1. Missing CSRF on multipart upload -> 403 CSRF_INVALID
      const noCsrfFd = new FormData();
      noCsrfFd.append(
        'file',
        new File([new Uint8Array(pngBytes)], 'bon.png', { type: 'image/png' })
      );
      const noCsrfRes = await postAttachment(
        new Request(
          `http://localhost:3000/api/expenses/${expense.id}/lines/${lineId}/attachments`,
          {
            method: 'POST',
            headers: multipartHeaders(vol, false),
            body: noCsrfFd,
          }
        ),
        { params: Promise.resolve({ id: expense.id, lineId }) }
      );
      expect(noCsrfRes.status).toBe(403);
      expect(((await noCsrfRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.CSRF_INVALID
      );

      // 2. Arbitrary client sensitivityStatus=STANDARD -> 400
      const spoofStatusFd = new FormData();
      spoofStatusFd.append(
        'file',
        new File([new Uint8Array(pngBytes)], 'bon.png', { type: 'image/png' })
      );
      spoofStatusFd.append('sensitivityStatus', 'STANDARD');
      const spoofStatusRes = await postAttachment(
        new Request(
          `http://localhost:3000/api/expenses/${expense.id}/lines/${lineId}/attachments`,
          {
            method: 'POST',
            headers: multipartHeaders(vol),
            body: spoofStatusFd,
          }
        ),
        { params: Promise.resolve({ id: expense.id, lineId }) }
      );
      expect(spoofStatusRes.status).toBe(400);

      // 3. Fake MIME/magic bytes, SVG, HTML -> 415
      for (const badCase of [
        { bytes: loadFixture('fake-png.png'), name: 'fake.png', type: 'image/png' },
        { bytes: loadFixture('evil-xss.svg'), name: 'evil.svg', type: 'image/svg+xml' },
        { bytes: loadFixture('evil-page.html'), name: 'evil.html', type: 'text/html' },
        { bytes: loadFixture('evil-page.html'), name: 'spoof.pdf', type: 'application/pdf' },
      ]) {
        const badFd = new FormData();
        badFd.append(
          'file',
          new File([new Uint8Array(badCase.bytes)], badCase.name, { type: badCase.type })
        );
        badFd.append('version', String(expense.version));
        const badRes = await postAttachment(
          new Request(
            `http://localhost:3000/api/expenses/${expense.id}/lines/${lineId}/attachments`,
            {
              method: 'POST',
              headers: multipartHeaders(vol),
              body: badFd,
            }
          ),
          { params: Promise.resolve({ id: expense.id, lineId }) }
        );
        expect(badRes.status).toBe(415);
      }

      // 4. Oversized > 10 MB -> 413 PAYLOAD_TOO_LARGE
      const tooBig = Buffer.alloc(10 * 1024 * 1024 + 1, 0);
      pngBytes.copy(tooBig, 0);
      const bigFd = new FormData();
      bigFd.append('file', new File([new Uint8Array(tooBig)], 'huge.png', { type: 'image/png' }));
      bigFd.append('version', String(expense.version));
      const bigRes = await postAttachment(
        new Request(
          `http://localhost:3000/api/expenses/${expense.id}/lines/${lineId}/attachments`,
          {
            method: 'POST',
            headers: multipartHeaders(vol),
            body: bigFd,
          }
        ),
        { params: Promise.resolve({ id: expense.id, lineId }) }
      );
      expect(bigRes.status).toBe(413);

      // 5. Path traversal filename -> 400
      const travFd = new FormData();
      travFd.append(
        'file',
        new File([new Uint8Array(pngBytes)], '../../etc/passwd.png', { type: 'image/png' })
      );
      travFd.append('version', String(expense.version));
      const travRes = await postAttachment(
        new Request(
          `http://localhost:3000/api/expenses/${expense.id}/lines/${lineId}/attachments`,
          {
            method: 'POST',
            headers: multipartHeaders(vol),
            body: travFd,
          }
        ),
        { params: Promise.resolve({ id: expense.id, lineId }) }
      );
      expect(travRes.status).toBe(400);

      // 6. Cross-branch / non-owner upload -> 404
      for (const intruder of [coordBuc, volMulti]) {
        const intrFd = new FormData();
        intrFd.append(
          'file',
          new File([new Uint8Array(pngBytes)], 'bon.png', { type: 'image/png' })
        );
        intrFd.append('version', String(expense.version));
        const intrRes = await postAttachment(
          new Request(
            `http://localhost:3000/api/expenses/${expense.id}/lines/${lineId}/attachments`,
            {
              method: 'POST',
              headers: multipartHeaders(intruder),
              body: intrFd,
            }
          ),
          { params: Promise.resolve({ id: expense.id, lineId }) }
        );
        expect(intrRes.status).toBe(404);
      }

      // Upload one valid attachment, then promote expense to SUBMITTED and PAID -> upload/delete return 409
      const validFd = new FormData();
      validFd.append('file', new File([new Uint8Array(pngBytes)], 'ok.png', { type: 'image/png' }));
      validFd.append('version', String(expense.version));
      validFd.append('confirmedNoSensitiveData', 'true');
      const validRes = await postAttachment(
        new Request(
          `http://localhost:3000/api/expenses/${expense.id}/lines/${lineId}/attachments`,
          {
            method: 'POST',
            headers: multipartHeaders(vol),
            body: validFd,
          }
        ),
        { params: Promise.resolve({ id: expense.id, lineId }) }
      );
      expect(validRes.status).toBe(201);
      const validBody = (await validRes.json()) as {
        attachment: AttachmentDto;
        expense: ExpenseDto;
      };
      const validAttId = validBody.attachment.id;
      const versionAfterUpload = validBody.expense.version;
      createdAttachmentIds.push(validAttId);

      for (const lockedStatus of [ExpenseStatus.SUBMITTED, ExpenseStatus.PAID]) {
        await client.expense.update({
          where: { id: expense.id },
          data: { status: lockedStatus },
        });

        const lockedUpFd = new FormData();
        lockedUpFd.append(
          'file',
          new File([new Uint8Array(pngBytes)], 'late.png', { type: 'image/png' })
        );
        lockedUpFd.append('version', String(versionAfterUpload));
        const lockedUpRes = await postAttachment(
          new Request(
            `http://localhost:3000/api/expenses/${expense.id}/lines/${lineId}/attachments`,
            {
              method: 'POST',
              headers: multipartHeaders(vol),
              body: lockedUpFd,
            }
          ),
          { params: Promise.resolve({ id: expense.id, lineId }) }
        );
        expect(lockedUpRes.status).toBe(409);

        const lockedDelRes = await deleteAttachment(
          new Request(`http://localhost:3000/api/attachments/${validAttId}`, {
            method: 'DELETE',
            headers: vol.jsonHeaders(),
            body: JSON.stringify({ version: 2 }),
          }),
          { params: Promise.resolve({ id: validAttId }) }
        );
        expect(lockedDelRes.status).toBe(409);
      }
    });

    it('rolls back Attachment + Expense version and deletes staged file when AuditLog insert fails (E10, E14)', async () => {
      const viewer = await loadViewerById(SEED_IDS.users.voluntarCluj, client);
      expect(viewer).not.toBeNull();

      const isolatedDir = await mkdtemp(join(tmpdir(), 'rospin-att-rollback-'));
      try {
        const expense = await client.expense.create({
          data: {
            authorId: SEED_IDS.users.voluntarCluj,
            project: 'ROSDC',
            branch: Branch.CLUJ_NAPOCA,
            status: ExpenseStatus.DRAFT,
            version: 1,
            expenseContentVersion: 1,
            lines: {
              create: [
                {
                  date: new Date(Date.UTC(2026, 11, 10)),
                  supplier: 'Rollback Test SRL',
                  documentType: DocumentType.FISCAL_RECEIPT,
                  documentNumber: `RB-${randomUUID().slice(0, 8)}`,
                  amountMinor: 2500,
                },
              ],
            },
          },
          include: { lines: true },
        });
        createdExpenseIds.push(expense.id);
        const lineId = expense.lines[0]!.id;

        const failingAudit: AuditService = {
          async log() {
            throw new Error('INJECTED_AUDIT_FAILURE');
          },
        };
        const storage = new LocalDiskStorageProvider({ baseDir: isolatedDir });
        const faultyService = new AttachmentService({
          db: client,
          audit: failingAudit,
          storage,
        });

        const pngBytes = loadFixture('valid-receipt.png');
        const fd = new FormData();
        fd.append(
          'file',
          new File([new Uint8Array(pngBytes)], 'rollback.png', { type: 'image/png' })
        );
        fd.append('version', '1');
        fd.append('confirmedNoSensitiveData', 'true');

        await expect(faultyService.upload(viewer!, expense.id, lineId, fd)).rejects.toThrow(
          'INJECTED_AUDIT_FAILURE'
        );

        // DB completely rolled back
        const afterExpense = await client.expense.findUniqueOrThrow({
          where: { id: expense.id },
          include: { lines: { include: { attachments: true } } },
        });
        expect(afterExpense.version).toBe(1);
        expect(afterExpense.lines[0]!.attachments).toHaveLength(0);

        // Zero staged or finalized orphan files remain in storage
        const stagingEntries = await readdir(join(isolatedDir, 'staging')).catch(() => []);
        const objectsEntries = await readdir(join(isolatedDir, 'objects')).catch(() => []);
        expect(stagingEntries).toHaveLength(0);
        expect(objectsEntries).toHaveLength(0);

        // Also test orphan reconciliation helper on isolated storage
        const validFile = await storage.stage(pngBytes, 'image/png');
        await storage.finalize(validFile.storageKey);
        const createdAtt = await client.attachment.create({
          data: {
            expenseLineId: lineId,
            storageKey: validFile.storageKey,
            originalName: 'valid-reconcile.png',
            mimeType: 'image/png',
            sizeBytes: pngBytes.length,
            sha256: validFile.sha256,
            sensitivityStatus: AttachmentSensitivityStatus.STANDARD,
            classificationSource: AttachmentClassificationSource.UPLOADER_ATTESTATION,
          },
        });
        createdAttachmentIds.push(createdAtt.id);

        const orphanFile = join(isolatedDir, 'objects', `orphan-${randomUUID()}.png`);
        await writeFile(orphanFile, Buffer.from('stale-orphan'));

        const normalService = new AttachmentService({ db: client, storage });
        const cleaned = await normalService.reconcileOrphanedStorageFiles();
        expect(cleaned.some((k) => k.startsWith('orphan-'))).toBe(true);
        expect(await storage.exists(validFile.storageKey)).toBe(true);
      } finally {
        await rm(isolatedDir, { recursive: true, force: true });
      }
    });
  }
);
