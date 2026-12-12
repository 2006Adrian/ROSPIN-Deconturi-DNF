import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AttachmentSensitivityStatus, Branch, ExpenseStatus, PrismaClient } from '@prisma/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PATCH as patchClassification } from '@/app/api/attachments/[id]/classification/route';
import { POST as extractRoute } from '@/app/api/attachments/[id]/extract/route';
import { DELETE as deleteAttachment } from '@/app/api/attachments/[id]/route';
import { LocalDiskStorageProvider } from '@/infrastructure/storage/local-disk-storage.provider';
import { CSRF_HEADER_NAME } from '@/modules/auth/csrf';
import { loadViewerById } from '@/modules/auth/session';
import {
  LocalReceiptExtractor,
  OCR_ENGINE_VERSION,
  OCR_LIMITS,
  OcrError,
  RECEIPT_PARSER_VERSION,
} from '@/modules/ocr';
import { ABANDONED_AFTER_MS, ReceiptExtractionService } from '@/modules/ocr/extraction.service';
import { AppError } from '@/shared/contracts/errors';
import type { ReceiptExtractionV2 } from '@/shared/contracts/ocr';
import { SEED_IDS, runSeed } from '../../../prisma/seed';
import { loginAs } from '../expenses/helpers';

vi.setConfig({ testTimeout: 60_000 });

const describePg = process.env.DATABASE_URL?.trim() ? describe : describe.skip;

const FIXTURES = join(process.cwd(), 'tests', 'fixtures', 'ocr-benchmark', 'files');
const fixture = (file: string) => readFileSync(join(FIXTURES, file));
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

const PNG_RECEIPT = 'dev-01-clear.png';
const DIGITAL_INVOICE = 'dev-14-digital-pdf.pdf';
const SCANNED_INVOICE = 'dev-17-scanned-pdf.pdf';
const { users } = SEED_IDS;

const RESULT: ReceiptExtractionV2 = {
  supplier: 'MAGAZIN FICTIV SRL',
  documentDate: '2026-11-05',
  documentType: 'FISCAL_RECEIPT',
  documentNumber: '0123',
  amountMinor: 4550,
  beneficiaryCui: null,
  warnings: ['BENEFICIARY_CUI_NOT_FOUND'],
  evidence: {
    amountMinor: [
      { page: 1, snippet: 'TOTAL LEI 45,50', ruleId: 'amount.total', confidence: 'HIGH' },
    ],
  },
  engineVersion: OCR_ENGINE_VERSION,
  parserVersion: RECEIPT_PARSER_VERSION,
};

describePg('POST /api/attachments/:id/extract (real PostgreSQL)', () => {
  const client = new PrismaClient();
  const storage = new LocalDiskStorageProvider();
  const expenseIds: string[] = [];
  const attachmentIds: string[] = [];
  let storageDir: string;

  beforeAll(async () => {
    await runSeed(client);
    storageDir = await mkdtemp(join(tmpdir(), 'rospin-ocr-int-'));
  });

  beforeEach(() => {
    vi.stubEnv('ATTACHMENTS_STORAGE_DIR', storageDir);
    vi.stubEnv('OCR_ENABLED', 'true');
    vi.stubEnv('PDF_EXTRACTION_ENABLED', 'true');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await client.auditLog.deleteMany({ where: { entityId: { in: attachmentIds } } });
    await client.expense.deleteMany({ where: { id: { in: expenseIds } } });
    await rm(storageDir, { recursive: true, force: true });
    await client.$disconnect();
  });

  /** A draft of the Cluj volunteer with one attachment. */
  async function attach(
    bytes: Buffer,
    mimeType: string,
    sensitivityStatus: AttachmentSensitivityStatus = AttachmentSensitivityStatus.STANDARD
  ) {
    const staged = await storage.stage(bytes, mimeType);
    await storage.finalize(staged.storageKey);
    const expense = await client.expense.create({
      data: {
        authorId: users.voluntarCluj,
        branch: Branch.CLUJ_NAPOCA,
        project: 'ROSDC',
        totalMinor: 1234,
        lines: {
          create: {
            supplier: 'Introdus manual',
            amountMinor: 1234,
            attachments: {
              create: {
                storageKey: staged.storageKey,
                originalName: 'document-fictiv',
                mimeType,
                sizeBytes: staged.sizeBytes,
                sha256: staged.sha256,
                sensitivityStatus,
              },
            },
          },
        },
      },
      include: { lines: { include: { attachments: true } } },
    });
    const id = expense.lines[0]!.attachments[0]!.id;
    expenseIds.push(expense.id);
    attachmentIds.push(id);
    return { id, expenseId: expense.id };
  }

  async function post(id: string, userId: string, csrf = true): Promise<Response> {
    const auth = await loginAs(userId);
    return extractRoute(
      new Request(`http://localhost:3000/api/attachments/${id}/extract`, {
        method: 'POST',
        headers: {
          cookie: auth.cookie,
          ...(csrf ? { [CSRF_HEADER_NAME]: auth.csrfToken } : {}),
        },
      }),
      { params: Promise.resolve({ id }) }
    );
  }

  /** The service as used by the route, on behalf of the author, with a stand-in engine. */
  async function service(runExtractor: () => Promise<ReceiptExtractionV2>) {
    const viewer = await loadViewerById(users.voluntarCluj, client);
    const instance = new ReceiptExtractionService({ db: client, runExtractor });
    return { extract: (id: string) => instance.extract(viewer!, id) };
  }

  const rows = (attachmentId: string) =>
    client.receiptExtraction.findMany({ where: { attachmentId } });
  const audits = (entityId: string) =>
    client.auditLog.findMany({
      where: { entityId, action: 'decont.ocr_extracted' },
      orderBy: { createdAt: 'asc' },
    });
  const snapshot = (expenseId: string) =>
    client.expense.findUniqueOrThrow({
      where: { id: expenseId },
      include: { lines: { include: { attachments: true } } },
    });

  describe('reading documents', () => {
    it.each([
      ['a receipt image', PNG_RECEIPT, 'image/png', 4550],
      ['a digital PDF', DIGITAL_INVOICE, 'application/pdf', 127050],
      ['a scanned PDF', SCANNED_INVOICE, 'application/pdf', 48400],
    ])('stores and returns suggestions for %s', async (_case, file, mimeType, amountMinor) => {
      const bytes = fixture(file);
      const { id, expenseId } = await attach(bytes, mimeType);
      const before = await snapshot(expenseId);

      const response = await post(id, users.voluntarCluj);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      const body = (await response.json()) as ReceiptExtractionV2;
      expect(body).toMatchObject({
        amountMinor,
        engineVersion: OCR_ENGINE_VERSION,
        parserVersion: RECEIPT_PARSER_VERSION,
      });
      expect(body.evidence.amountMinor?.length).toBeGreaterThan(0);

      const [row, ...others] = await rows(id);
      expect(others).toEqual([]);
      expect(row).toMatchObject({
        status: 'SUCCEEDED',
        contentHash: sha256(bytes),
        errorCode: null,
        reviewedAt: null,
      });
      expect({
        ...(row!.suggestions as object),
        engineVersion: row!.engineVersion,
        parserVersion: row!.parserVersion,
      }).toEqual(body);

      // Codes and field names only: nothing that was read from the document.
      const [audit] = await audits(id);
      expect(audit).toMatchObject({
        actorId: users.voluntarCluj,
        entity: 'Attachment',
        details: { status: 'SUCCEEDED', expenseId, extractionId: row!.id },
      });
      const auditText = JSON.stringify(audit!.details);
      expect(auditText).not.toContain(body.supplier);
      expect(auditText).not.toContain(String(amountMinor));

      // The expense, its lines, total, status and version are untouched.
      expect(await snapshot(expenseId)).toEqual(before);
    });

    it('returns the stored result when the same content is read again', async () => {
      const { id } = await attach(fixture(PNG_RECEIPT), 'image/png');
      const first = await (await post(id, users.voluntarCluj)).json();
      const [row] = await rows(id);

      // The coordinator of the branch may read this document as well.
      const second = await post(id, users.coordinatorCluj);
      expect(second.status).toBe(200);
      expect(await second.json()).toEqual(first);
      expect(await rows(id)).toEqual([row]);
      expect(await audits(id)).toHaveLength(1);
    });

    it('does not share results between attachments with the same content', async () => {
      const first = await attach(fixture(DIGITAL_INVOICE), 'application/pdf');
      const second = await attach(fixture(DIGITAL_INVOICE), 'application/pdf');
      await post(first.id, users.voluntarCluj);
      expect(await rows(second.id)).toEqual([]);
      await post(second.id, users.voluntarCluj);
      expect(await rows(second.id)).toHaveLength(1);
    });
  });

  describe('access', () => {
    it('requires a session and a CSRF token', async () => {
      const { id } = await attach(fixture(PNG_RECEIPT), 'image/png');
      const anonymous = await extractRoute(
        new Request(`http://localhost:3000/api/attachments/${id}/extract`, { method: 'POST' }),
        { params: Promise.resolve({ id }) }
      );
      expect(anonymous.status).toBe(401);
      const withoutToken = await post(id, users.voluntarCluj, false);
      expect(withoutToken.status).toBe(403);
      expect(await withoutToken.json()).toMatchObject({ error: { code: 'CSRF_INVALID' } });
      expect(await rows(id)).toEqual([]);
    });

    it.each([
      ['another volunteer', users.voluntarGlobal],
      ['the coordinator of another branch', users.coordinatorBucuresti],
    ])('answers 404 to %s, also after a result was stored', async (_case, userId) => {
      const { id } = await attach(fixture(DIGITAL_INVOICE), 'application/pdf');
      expect((await post(id, userId)).status).toBe(404);
      expect(await rows(id)).toEqual([]);

      expect((await post(id, users.voluntarCluj)).status).toBe(200);
      const response = await post(id, userId);
      expect(response.status).toBe(404);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect(await response.json()).toMatchObject({ error: { code: 'RESOURCE_NOT_FOUND' } });
    });

    it('answers the same way for an attachment that does not exist', async () => {
      expect((await post('does-not-exist', users.voluntarCluj)).status).toBe(404);
    });

    it('reads the redacted copy for viewers who may not open the original (E01)', async () => {
      const original = fixture(DIGITAL_INVOICE);
      const { id } = await attach(
        original,
        'application/pdf',
        AttachmentSensitivityStatus.RESTRICTED_SENSITIVE
      );
      expect((await post(id, users.voluntarCluj)).status).toBe(403);
      expect(await rows(id)).toEqual([]);

      const redacted = fixture(PNG_RECEIPT);
      const staged = await storage.stage(redacted, 'image/png');
      await storage.finalize(staged.storageKey);
      await client.attachment.update({
        where: { id },
        data: {
          redactedStorageKey: staged.storageKey,
          redactedSha256: staged.sha256,
          redactionVerifiedById: users.financiarCluj,
          redactionVerifiedAt: new Date(),
        },
      });

      // Finance reads the original first; its stored result must not reach the author.
      const finance = await post(id, users.financiarCluj);
      expect(await finance.json()).toMatchObject({ amountMinor: 127050 });
      const author = await post(id, users.voluntarCluj);
      expect(await author.json()).toMatchObject({ amountMinor: 4550 });

      const hashes = (await rows(id)).map((row) => row.contentHash).sort();
      expect(hashes).toEqual([sha256(original), sha256(redacted)].sort());
      const accessed = await client.auditLog.count({
        where: { entityId: id, action: 'decont.attachment_accessed' },
      });
      expect(accessed).toBe(1);
    });
  });

  describe('feature flags', () => {
    it.each([
      ['OCR_ENABLED is off', 'false', 'true', PNG_RECEIPT, 'image/png'],
      ['OCR_ENABLED is off, for a PDF', 'false', 'true', DIGITAL_INVOICE, 'application/pdf'],
      ['PDF_EXTRACTION_ENABLED is off', 'true', 'false', DIGITAL_INVOICE, 'application/pdf'],
    ])('answers 403 when %s', async (_case, ocr, pdf, file, mimeType) => {
      vi.stubEnv('OCR_ENABLED', ocr);
      vi.stubEnv('PDF_EXTRACTION_ENABLED', pdf);
      const { id } = await attach(fixture(file), mimeType);
      const response = await post(id, users.voluntarCluj);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: 'FEATURE_DISABLED' } });
      expect(await rows(id)).toEqual([]);
      expect(await audits(id)).toEqual([]);
    });

    it('still reads images when only PDF extraction is off', async () => {
      vi.stubEnv('PDF_EXTRACTION_ENABLED', 'false');
      const { id } = await attach(fixture(PNG_RECEIPT), 'image/png');
      expect((await post(id, users.voluntarCluj)).status).toBe(200);
    });

    it('rejects a restricted PDF when PDF extraction is off without reading or auditing access', async () => {
      vi.stubEnv('OCR_ENABLED', 'true');
      vi.stubEnv('PDF_EXTRACTION_ENABLED', 'false');
      const { id } = await attach(
        fixture(DIGITAL_INVOICE),
        'application/pdf',
        AttachmentSensitivityStatus.RESTRICTED_SENSITIVE
      );
      const response = await post(id, users.financiarCluj);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: 'FEATURE_DISABLED' } });
      expect(await rows(id)).toEqual([]);
      expect(
        await client.auditLog.count({
          where: { entityId: id, action: 'decont.attachment_accessed' },
        })
      ).toBe(0);
    });
  });

  describe('documents that cannot be read', () => {
    it('records a corrupt file and retries in the same row', async () => {
      const truncated = Buffer.from(fixture(PNG_RECEIPT).subarray(0, 2000));
      const { id, expenseId } = await attach(truncated, 'image/png');
      const before = await snapshot(expenseId);
      const response = await post(id, users.voluntarCluj);
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        error: { code: 'VALIDATION_ERROR', details: { reason: 'CORRUPT_FILE' } },
      });
      const [failed] = await rows(id);
      expect(failed).toMatchObject({
        status: 'FAILED',
        errorCode: 'CORRUPT_FILE',
        suggestions: null,
      });
      expect(await snapshot(expenseId)).toEqual(before);

      // The same content is tried again, here with an engine that manages to read it.
      await expect((await service(async () => RESULT)).extract(id)).resolves.toEqual(RESULT);
      expect(await rows(id)).toEqual([
        expect.objectContaining({ id: failed!.id, status: 'SUCCEEDED', errorCode: null }),
      ]);
      expect((await audits(id)).map((entry) => entry.details)).toEqual([
        expect.objectContaining({ status: 'FAILED', errorCode: 'CORRUPT_FILE' }),
        expect.objectContaining({ status: 'SUCCEEDED' }),
      ]);
    });

    it('refuses an image over the decoded size limit', async () => {
      const bytes = Buffer.from(fixture(PNG_RECEIPT));
      bytes.writeUInt32BE(5000, 16);
      bytes.writeUInt32BE(5000, 20);
      const { id } = await attach(bytes, 'image/png');
      const response = await post(id, users.voluntarCluj);
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        error: { details: { reason: 'IMAGE_TOO_LARGE' } },
      });
      expect(await rows(id)).toMatchObject([{ status: 'FAILED', errorCode: 'IMAGE_TOO_LARGE' }]);
    });

    it('refuses a PDF with too many pages', async () => {
      const { PDFDocument } = await import('pdf-lib');
      const pdf = await PDFDocument.create();
      for (let i = 0; i <= OCR_LIMITS.maxOcrPages; i += 1) pdf.addPage([200, 200]);
      const { id } = await attach(Buffer.from(await pdf.save()), 'application/pdf');
      const response = await post(id, users.voluntarCluj);
      expect(response.status).toBe(422);
      expect(await rows(id)).toMatchObject([{ status: 'FAILED', errorCode: 'TOO_MANY_PAGES' }]);
    });

    it('answers 504 when the real engine runs out of time, and can be retried', async () => {
      const bytes = fixture('dev-19-clear.jpg');
      const { id } = await attach(bytes, 'image/jpeg');
      const slow = new LocalReceiptExtractor({
        flags: { OCR_ENABLED: true, PDF_EXTRACTION_ENABLED: true },
        timeoutMs: 300,
      });
      const attempt = (await service(() => slow.extract(bytes, 'image/jpeg'))).extract(id);
      await expect(attempt).rejects.toMatchObject({ status: 504, code: 'OCR_TIMEOUT' });
      const [timedOut] = await rows(id);
      expect(timedOut).toMatchObject({ status: 'TIMED_OUT', errorCode: 'OCR_TIMEOUT' });

      expect((await post(id, users.voluntarCluj)).status).toBe(200);
      expect(await rows(id)).toMatchObject([{ id: timedOut!.id, status: 'SUCCEEDED' }]);
    });

    it('reports a busy engine as temporarily unavailable', async () => {
      const { id } = await attach(fixture(PNG_RECEIPT), 'image/png');
      const busy = await service(() => Promise.reject(new OcrError('OCR_BUSY')));
      await expect(busy.extract(id)).rejects.toMatchObject({
        status: 503,
        details: { reason: 'OCR_BUSY' },
      });
    });

    it('never stores or returns a result that contains an IBAN', async () => {
      const iban = 'RO00TEST0000000000001234';
      const { id } = await attach(fixture(PNG_RECEIPT), 'image/png');
      const leaking = await service(async () => ({ ...RESULT, supplier: `SRL ${iban}` }));
      const error = await leaking.extract(id).catch((err: unknown) => err);
      expect(error).toBeInstanceOf(AppError);
      expect(JSON.stringify((error as AppError).toResponseBody())).not.toContain(iban);
      expect(await rows(id)).toMatchObject([{ status: 'FAILED', errorCode: 'OCR_FAILED' }]);
      expect(JSON.stringify(await audits(id))).not.toContain(iban);
    });
  });

  describe('consistency', () => {
    it('stores nothing when the audit entry cannot be written', async () => {
      const { id } = await attach(fixture(PNG_RECEIPT), 'image/png');
      const viewer = await loadViewerById(users.voluntarCluj, client);
      const failing = new ReceiptExtractionService({
        db: client,
        runExtractor: async () => RESULT,
        audit: { log: () => Promise.reject(new Error('INJECTED_AUDIT_FAILURE')) },
      });
      await expect(failing.extract(viewer!, id)).rejects.toThrow('INJECTED_AUDIT_FAILURE');
      expect(await rows(id)).toEqual([]);
      expect(await audits(id)).toEqual([]);

      // Nothing blocks the next attempt.
      await expect((await service(async () => RESULT)).extract(id)).resolves.toEqual(RESULT);
    });

    it('runs the engine outside any database transaction', async () => {
      const { id } = await attach(fixture(PNG_RECEIPT), 'image/png');
      const probe = await service(async () => {
        // Visible from another connection, so the claim is already committed, and the row is free.
        const other = new PrismaClient();
        try {
          const locked = await other.$queryRaw<{ status: string }[]>`
            SELECT "status"::text FROM "ReceiptExtraction"
            WHERE "attachmentId" = ${id} FOR UPDATE NOWAIT`;
          expect(locked).toEqual([{ status: 'PENDING' }]);
        } finally {
          await other.$disconnect();
        }
        return RESULT;
      });
      await expect(probe.extract(id)).resolves.toEqual(RESULT);
    });

    it('lets only one of two simultaneous requests run', async () => {
      const { id } = await attach(fixture(PNG_RECEIPT), 'image/png');
      const run = vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 500));
        return RESULT;
      });
      const racing = await service(run);
      const results = await Promise.allSettled([racing.extract(id), racing.extract(id)]);
      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      const refused = results.find((r) => r.status === 'rejected');
      expect(refused?.reason).toMatchObject({ status: 409, code: 'CONFLICT' });
      expect(run).toHaveBeenCalledTimes(1);
      expect(await rows(id)).toMatchObject([{ status: 'SUCCEEDED' }]);
    });

    it('takes over an abandoned attempt, whose late result is then ignored', async () => {
      const { id } = await attach(fixture(PNG_RECEIPT), 'image/png');
      let finishLate: (result: ReceiptExtractionV2) => void = () => {};
      let started: () => void = () => {};
      const isRunning = new Promise<void>((resolve) => (started = resolve));
      const abandoned = await service(() => {
        started();
        return new Promise((resolve) => (finishLate = resolve));
      });
      const late = abandoned.extract(id);
      await isRunning;
      await client.receiptExtraction.updateMany({
        where: { attachmentId: id },
        data: { updatedAt: new Date(Date.now() - ABANDONED_AFTER_MS - 1000) },
      });

      await expect((await service(async () => RESULT)).extract(id)).resolves.toEqual(RESULT);
      finishLate({ ...RESULT, amountMinor: 1 });
      await expect(late).rejects.toMatchObject({ status: 409 });
      const [row, ...others] = await rows(id);
      expect(others).toEqual([]);
      expect(row!.suggestions).toMatchObject({ amountMinor: 4550 });
      expect(await audits(id)).toHaveLength(1);
    });

    it('discards the result when the attachment is deleted meanwhile', async () => {
      const { id, expenseId } = await attach(fixture(PNG_RECEIPT), 'image/png');
      const auth = await loginAs(users.voluntarCluj);
      const interrupted = await service(async () => {
        const { version } = await snapshot(expenseId);
        const response = await deleteAttachment(
          new Request(`http://localhost:3000/api/attachments/${id}?version=${version}`, {
            method: 'DELETE',
            headers: auth.jsonHeaders(),
          }),
          { params: Promise.resolve({ id }) }
        );
        expect(response.status).toBe(200);
        return RESULT;
      });
      await expect(interrupted.extract(id)).rejects.toMatchObject({
        status: 404,
        code: 'RESOURCE_NOT_FOUND',
      });
      expect(await rows(id)).toEqual([]);
      expect(await audits(id)).toEqual([]);
    });

    it('discards the result when the viewer loses access to the original meanwhile', async () => {
      const { id, expenseId } = await attach(fixture(PNG_RECEIPT), 'image/png');
      await client.expense.update({
        where: { id: expenseId },
        data: { status: ExpenseStatus.SUBMITTED },
      });
      const finance = await loginAs(users.financiarCluj);
      const interrupted = await service(async () => {
        const response = await patchClassification(
          new Request(`http://localhost:3000/api/attachments/${id}/classification`, {
            method: 'PATCH',
            headers: finance.jsonHeaders(),
            body: JSON.stringify({ sensitivityStatus: 'RESTRICTED_SENSITIVE' }),
          }),
          { params: Promise.resolve({ id }) }
        );
        expect(response.status).toBe(200);
        return RESULT;
      });
      await expect(interrupted.extract(id)).rejects.toMatchObject({ status: 403 });
      expect(await rows(id)).toEqual([]);
      expect(await audits(id)).toEqual([]);
    });

    it('discards the result when the file is replaced meanwhile', async () => {
      const { id } = await attach(fixture(PNG_RECEIPT), 'image/png');
      const interrupted = await service(async () => {
        const staged = await storage.stage(fixture('dev-02-clear.jpg'), 'image/jpeg');
        await storage.finalize(staged.storageKey);
        await client.attachment.update({
          where: { id },
          data: { storageKey: staged.storageKey, sha256: staged.sha256, mimeType: 'image/jpeg' },
        });
        return RESULT;
      });
      await expect(interrupted.extract(id)).rejects.toMatchObject({ status: 409 });
      expect(await rows(id)).toEqual([]);
      expect(await audits(id)).toEqual([]);
    });
  });
});
