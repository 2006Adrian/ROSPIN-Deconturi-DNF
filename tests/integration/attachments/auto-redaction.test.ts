import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFiumLibrary } from '@hyzyla/pdfium';
import {
  AttachmentAutoRedactionStatus,
  AttachmentClassificationSource,
  AttachmentSensitivityStatus,
  DocumentType,
  ExpenseStatus,
  PrismaClient,
} from '@prisma/client';
import jpeg from 'jpeg-js';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { PNG } from 'pngjs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as postAutoRedact } from '@/app/api/attachments/[id]/auto-redact/route';
import { PATCH as patchClassification } from '@/app/api/attachments/[id]/classification/route';
import { GET as getAttachment } from '@/app/api/attachments/[id]/route';
import { POST as postApprove } from '@/app/api/expenses/[id]/approve/route';
import { POST as postAttachment } from '@/app/api/expenses/[id]/lines/[lineId]/attachments/route';
import { POST as postLine } from '@/app/api/expenses/[id]/lines/route';
import { POST as postSubmit } from '@/app/api/expenses/[id]/submit/route';
import { POST as createExpense } from '@/app/api/expenses/route';
import { LocalDiskStorageProvider } from '@/infrastructure/storage/local-disk-storage.provider';
import { AttachmentService } from '@/modules/attachments/attachment.service';
import type { AuditService } from '@/modules/audit/audit.service';
import { CSRF_HEADER_NAME } from '@/modules/auth/csrf';
import { loadViewerById } from '@/modules/auth/session';
import { OCR_LIMITS, OcrError, detectPiiOnPages } from '@/modules/ocr';
import { getEngineLoad, inspectForRedaction } from '@/modules/ocr/engine';
import { ERROR_CODES, G1_ERROR_CODES } from '@/shared/contracts/errors';
import type { AttachmentDto, ExpenseDto } from '@/shared/dto/expense-dto';
import { SEED_IDS, runSeed } from '../../../prisma/seed';
import { loginAs, type TestAuthHeaders } from '../expenses/helpers';

vi.setConfig({ testTimeout: 60_000 });

const describePg = process.env.DATABASE_URL?.trim() ? describe : describe.skip;

const SYNTHETIC_IBAN_GROUPED = 'RO49 TEST 0000 0000 0000 1234';
const SYNTHETIC_IBAN_COMPACT = 'RO49TEST0000000000001234';
const SYNTHETIC_CNP = '1900101123457';

const BENCHMARK_DIR = join(process.cwd(), 'tests', 'fixtures', 'ocr-benchmark', 'files');
const loadBenchmark = (name: string) => readFileSync(join(BENCHMARK_DIR, name));

function multipartHeaders(auth: TestAuthHeaders, includeCsrf = true): Record<string, string> {
  return {
    cookie: auth.cookie,
    ...(includeCsrf ? { [CSRF_HEADER_NAME]: auth.csrfToken } : {}),
  };
}

async function createPiiDigitalPdf(): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.setTitle('Secret Title RO49TEST0000000000001234');
  pdf.setAuthor('Secret Author 1900101123457');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  const lines = [
    'FACTURA FISCALA',
    'Seria DEMO nr. 2026',
    'Furnizor: PAPETARIE DEMO SRL',
    'CUI: RO9999901017',
    'Data emiterii: 05.11.2026',
    `IBAN: ${SYNTHETIC_IBAN_GROUPED}`,
    `CNP delegat: ${SYNTHETIC_CNP}`,
    'Total de plata 125,00 lei',
  ];
  lines.forEach((line, idx) => {
    page.drawText(line, { x: 60, y: 740 - idx * 32, size: 14, font });
  });
  return Buffer.from(await pdf.save());
}

async function rasterizeFirstPage(pdfBytes: Buffer): Promise<{
  png: Buffer;
  jpegBuf: Buffer;
  width: number;
  height: number;
}> {
  const lib = await PDFiumLibrary.init();
  const doc = await lib.loadDocument(pdfBytes);
  try {
    const page = doc.getPage(0);
    const render = await page.render({ scale: 2.2, colorSpace: 'RGBA', render: 'bitmap' });
    page.close();
    const png = new PNG({ width: render.width, height: render.height });
    png.data = Buffer.from(render.data.buffer, render.data.byteOffset, render.data.byteLength);
    return {
      png: PNG.sync.write(png, { colorType: 2 }),
      jpegBuf: Buffer.from(
        jpeg.encode({ width: render.width, height: render.height, data: render.data }, 92).data
      ),
      width: render.width,
      height: render.height,
    };
  } finally {
    doc.destroy();
  }
}

async function createPiiScannedPdf(): Promise<Buffer> {
  const digital = await createPiiDigitalPdf();
  const { png, width, height } = await rasterizeFirstPage(digital);
  const pdf = await PDFDocument.create();
  const embedded = await pdf.embedPng(png);
  const page = pdf.addPage([width * 0.5, height * 0.5]);
  page.drawImage(embedded, { x: 0, y: 0, width: width * 0.5, height: height * 0.5 });
  return Buffer.from(await pdf.save());
}

async function assertIrreversibleRedactedBytes(
  bytes: Buffer,
  mimeType: 'image/png' | 'image/jpeg' | 'application/pdf'
) {
  const raw = bytes.toString('latin1');
  expect(raw).not.toContain(SYNTHETIC_IBAN_COMPACT);
  expect(raw).not.toContain('RO49 TEST');
  expect(raw).not.toContain(SYNTHETIC_CNP);

  if (mimeType === 'application/pdf') {
    const lib = await PDFiumLibrary.init();
    const doc = await lib.loadDocument(bytes);
    try {
      for (let i = 0; i < doc.getPageCount(); i += 1) {
        const p = doc.getPage(i);
        expect(p.getText().trim()).toBe('');
        for (const obj of p.objects()) {
          expect(obj.type).not.toBe('text');
        }
        p.close();
      }
    } finally {
      doc.destroy();
    }
    const reloaded = await PDFDocument.load(bytes, { updateMetadata: false });
    expect(reloaded.getTitle()).toBeUndefined();
    expect(reloaded.getAuthor()).toBeUndefined();
    expect(reloaded.getProducer()).toBeUndefined();
  }

  const reInspected = await inspectForRedaction(bytes, mimeType);
  const reDetected = detectPiiOnPages(
    reInspected.map((p) => ({
      page: p.page,
      pdfWords: p.pdfWords,
      ocrWords: p.ocrWords,
      ocrRotationDegrees: p.ocrRotationDegrees,
    }))
  );
  expect(reDetected.detectedKinds).toEqual([]);
  const allOcrText = reInspected
    .flatMap((p) => [...p.pdfWords, ...p.ocrWords])
    .map((w) => w.text)
    .join('')
    .replace(/\s+/g, '');
  expect(allOcrText).not.toContain('RO49TEST');
  expect(allOcrText).not.toContain('00001234');
  expect(allOcrText).not.toContain(SYNTHETIC_CNP);
  expect(allOcrText).not.toContain('1900101');
}

describePg('G1-10 Auto-Redaction & Local OCR Integration (real PostgreSQL)', () => {
  const client = new PrismaClient();
  const createdExpenseIds: string[] = [];
  const createdAttachmentIds: string[] = [];
  let suiteStorageDir: string;

  beforeAll(async () => {
    suiteStorageDir = await mkdtemp(join(tmpdir(), `rospin-autoredact-${randomUUID()}-`));
    await runSeed(client);
  });

  beforeEach(() => {
    vi.stubEnv('ATTACHMENTS_STORAGE_DIR', suiteStorageDir);
    vi.stubEnv('AUTO_REDACTION_ENABLED', 'true');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    expect(getEngineLoad()).toEqual({ active: 0, queued: 0 });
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
    if (suiteStorageDir) {
      await rm(suiteStorageDir, { recursive: true, force: true });
    }
    await client.$disconnect();
  });

  async function createDraftWithLine(auth: TestAuthHeaders): Promise<{
    expense: ExpenseDto;
    lineId: string;
  }> {
    const createRes = await createExpense(
      new Request('http://localhost:3000/api/expenses', {
        method: 'POST',
        headers: auth.jsonHeaders(),
        body: JSON.stringify({
          project: 'ROSPIN_SAT_1',
          iban: 'RO00TEST0000000000005678',
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const { expense } = (await createRes.json()) as { expense: ExpenseDto };
    createdExpenseIds.push(expense.id);

    const lineRes = await postLine(
      new Request(`http://localhost:3000/api/expenses/${expense.id}/lines`, {
        method: 'POST',
        headers: auth.jsonHeaders(),
        body: JSON.stringify({
          version: expense.version,
          date: '2026-12-10',
          supplier: 'Papetărie Demo SRL',
          supplierCui: 'RO9999901017',
          description: `Workshop ${randomUUID().slice(0, 6)}`,
          documentType: DocumentType.INVOICE,
          documentNumber: `AR-${randomUUID().slice(0, 8)}`,
          amountMinor: 12500,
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

  it('auto-redacts PNG, JPEG, digital PDF, and scanned PDF on upload, isolates originals to FINANCIAR, and lets Coordinator download redacted copy & approve', async () => {
    const vol = await loginAs(SEED_IDS.users.voluntarCluj);
    const coordCluj = await loginAs(SEED_IDS.users.coordinatorCluj);
    const coordBuc = await loginAs(SEED_IDS.users.coordinatorBucuresti);
    const finCluj = await loginAs(SEED_IDS.users.financiarCluj);

    const digitalPdf = await createPiiDigitalPdf();
    const { png, jpegBuf } = await rasterizeFirstPage(digitalPdf);
    const scannedPdf = await createPiiScannedPdf();

    const cases: Array<{
      label: string;
      bytes: Buffer;
      name: string;
      mimeType: 'image/png' | 'image/jpeg' | 'application/pdf';
    }> = [
      {
        label: 'PNG',
        bytes: png,
        name: `pii-${randomUUID().slice(0, 6)}.png`,
        mimeType: 'image/png',
      },
      {
        label: 'JPEG',
        bytes: jpegBuf,
        name: `pii-${randomUUID().slice(0, 6)}.jpg`,
        mimeType: 'image/jpeg',
      },
      {
        label: 'Digital PDF',
        bytes: digitalPdf,
        name: `pii-dig-${randomUUID().slice(0, 6)}.pdf`,
        mimeType: 'application/pdf',
      },
      {
        label: 'Scanned PDF',
        bytes: scannedPdf,
        name: `pii-scan-${randomUUID().slice(0, 6)}.pdf`,
        mimeType: 'application/pdf',
      },
    ];

    for (const item of cases) {
      const { expense, lineId } = await createDraftWithLine(vol);
      const fd = new FormData();
      fd.append('file', new File([new Uint8Array(item.bytes)], item.name, { type: item.mimeType }));
      fd.append('version', String(expense.version));
      // Even if uploader tries confirming no sensitive data, auto-redaction enforces RESTRICTED_SENSITIVE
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
      expect(upRes.status, item.label).toBe(201);
      const upBody = (await upRes.json()) as { attachment: AttachmentDto; expense: ExpenseDto };
      createdAttachmentIds.push(upBody.attachment.id);

      expect(upBody.attachment.sensitivityStatus).toBe(
        AttachmentSensitivityStatus.RESTRICTED_SENSITIVE
      );
      expect(upBody.attachment.classificationSource).toBe(
        AttachmentClassificationSource.AUTO_OCR_REDACTION
      );
      expect(upBody.attachment.hasVerifiedRedaction).toBe(true);
      expect(upBody.attachment.autoRedactionStatus).toBe(AttachmentAutoRedactionStatus.REDACTED);
      expect(upBody.attachment.autoRedactionDetectedKinds).toEqual(['IBAN', 'CNP']);

      // DB check: redactedStorageKey, sha256, server redactionVerifiedAt, and safe AuditLog
      const dbAtt = await client.attachment.findUniqueOrThrow({
        where: { id: upBody.attachment.id },
      });
      expect(dbAtt.redactedStorageKey).toBeTruthy();
      expect(dbAtt.redactedSha256).toHaveLength(64);
      expect(dbAtt.redactionVerifiedAt).not.toBeNull();
      expect(dbAtt.redactionVerifiedById).toBeNull();

      const autoAudit = await client.auditLog.findFirstOrThrow({
        where: {
          entity: 'Attachment',
          entityId: upBody.attachment.id,
          action: 'decont.attachment_auto_redacted',
        },
      });
      const auditStr = JSON.stringify(autoAudit.details);
      expect(auditStr).toContain('REDACTED');
      expect(auditStr).toContain('IBAN');
      expect(auditStr).toContain('CNP');
      expect(auditStr).not.toContain(SYNTHETIC_IBAN_COMPACT);
      expect(auditStr).not.toContain(SYNTHETIC_CNP);
      expect(auditStr).not.toContain('FACTURA');

      // 1. Original stays strictly FINANCIAR-only
      const coordOrigRes = await getAttachment(
        new Request(
          `http://localhost:3000/api/attachments/${upBody.attachment.id}?variant=original`,
          {
            headers: { cookie: coordCluj.cookie },
          }
        ),
        { params: Promise.resolve({ id: upBody.attachment.id }) }
      );
      expect(coordOrigRes.status).toBe(403);

      const crossBranchRes = await getAttachment(
        new Request(`http://localhost:3000/api/attachments/${upBody.attachment.id}`, {
          headers: { cookie: coordBuc.cookie },
        }),
        { params: Promise.resolve({ id: upBody.attachment.id }) }
      );
      expect(crossBranchRes.status).toBe(404);

      const finOrigRes = await getAttachment(
        new Request(
          `http://localhost:3000/api/attachments/${upBody.attachment.id}?variant=original`,
          {
            headers: { cookie: finCluj.cookie },
          }
        ),
        { params: Promise.resolve({ id: upBody.attachment.id }) }
      );
      expect(finOrigRes.status).toBe(200);
      expect(
        createHash('sha256')
          .update(Buffer.from(await finOrigRes.arrayBuffer()))
          .digest('hex')
      ).toBe(createHash('sha256').update(item.bytes).digest('hex'));

      // 2. Scoped Coordinator downloads redacted copy & recovers 0 IBAN/CNP chars
      const coordRedactedRes = await getAttachment(
        new Request(`http://localhost:3000/api/attachments/${upBody.attachment.id}`, {
          headers: { cookie: coordCluj.cookie },
        }),
        { params: Promise.resolve({ id: upBody.attachment.id }) }
      );
      expect(coordRedactedRes.status).toBe(200);
      const redactedBytes = Buffer.from(await coordRedactedRes.arrayBuffer());
      await assertIrreversibleRedactedBytes(redactedBytes, item.mimeType);

      // 3. Author submits and Coordinator approves without manual Finance intervention
      const submitRes = await postSubmit(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/submit`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: upBody.expense.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(submitRes.status).toBe(200);
      const submittedExp = ((await submitRes.json()) as { expense: ExpenseDto }).expense;

      const approveRes = await postApprove(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/approve`, {
          method: 'POST',
          headers: coordCluj.jsonHeaders(),
          body: JSON.stringify({ version: submittedExp.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(approveRes.status).toBe(200);
      expect(((await approveRes.json()) as { expense: ExpenseDto }).expense.status).toBe(
        ExpenseStatus.APPROVED
      );
    }
  });

  it('fails closed on corrupt image, encrypted PDF, and page-limit overflow: autoRedactionStatus=FAILED, Coordinator gets 403 download and 409 ATTACHMENT_REVIEW_REQUIRED', async () => {
    const vol = await loginAs(SEED_IDS.users.voluntarCluj);
    const coordCluj = await loginAs(SEED_IDS.users.coordinatorCluj);

    const corruptPng = Buffer.from(loadBenchmark('dev-01-clear.png').subarray(0, 600));
    const encryptedPdf = Buffer.from(
      `%PDF-1.4
1 0 obj <</Type/Catalog/Pages 2 0 R>> endobj
2 0 obj <</Type/Pages/Kids[3 0 R]/Count 1>> endobj
3 0 obj <</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>> endobj
4 0 obj <</Filter/Standard/V 2/R 3/Length 128/P -44/O<${'11'.repeat(32)}>/U<${'22'.repeat(32)}>>> endobj
trailer <</Root 1 0 R/Encrypt 4 0 R/ID[<${'33'.repeat(16)}><${'33'.repeat(16)}>]/Size 5>>
%%EOF`
    );
    const overflowDoc = await PDFDocument.create();
    for (let i = 0; i <= OCR_LIMITS.maxOcrPages; i += 1) overflowDoc.addPage([200, 200]);
    const overflowPdf = Buffer.from(await overflowDoc.save());

    for (const bad of [
      { label: 'corrupt PNG', bytes: corruptPng, name: 'corrupt.png', mime: 'image/png' },
      { label: 'encrypted PDF', bytes: encryptedPdf, name: 'enc.pdf', mime: 'application/pdf' },
      { label: 'overflow PDF', bytes: overflowPdf, name: 'overflow.pdf', mime: 'application/pdf' },
    ]) {
      const { expense, lineId } = await createDraftWithLine(vol);
      const fd = new FormData();
      fd.append('file', new File([new Uint8Array(bad.bytes)], bad.name, { type: bad.mime }));
      fd.append('version', String(expense.version));
      // Even when uploader checks confirmedNoSensitiveData=true, failure must fail CLOSED!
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
      expect(upRes.status, bad.label).toBe(201);
      const upBody = (await upRes.json()) as { attachment: AttachmentDto; expense: ExpenseDto };
      createdAttachmentIds.push(upBody.attachment.id);

      expect(upBody.attachment.autoRedactionStatus).toBe(AttachmentAutoRedactionStatus.FAILED);
      expect(upBody.attachment.sensitivityStatus).toBe(AttachmentSensitivityStatus.UNCLASSIFIED);
      expect(upBody.attachment.hasVerifiedRedaction).toBe(false);

      // Coordinator cannot download
      const dlRes = await getAttachment(
        new Request(`http://localhost:3000/api/attachments/${upBody.attachment.id}`, {
          headers: { cookie: coordCluj.cookie },
        }),
        { params: Promise.resolve({ id: upBody.attachment.id }) }
      );
      expect(dlRes.status).toBe(403);

      // Even if moved to SUBMITTED, Coordinator approve MUST return 409 ATTACHMENT_REVIEW_REQUIRED
      const moved = await client.expense.update({
        where: { id: expense.id },
        data: { status: ExpenseStatus.SUBMITTED, submittedAt: new Date(), totalMinor: 12500 },
      });
      const approveRes = await postApprove(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/approve`, {
          method: 'POST',
          headers: coordCluj.jsonHeaders(),
          body: JSON.stringify({ version: moved.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(approveRes.status).toBe(409);
      expect(((await approveRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.ATTACHMENT_REVIEW_REQUIRED
      );
    }
  });

  it('handles POST /api/attachments/:id/auto-redact feature flag, auth, CSRF, and 504 OCR_TIMEOUT fail-closed', async () => {
    const vol = await loginAs(SEED_IDS.users.voluntarCluj);
    const coordCluj = await loginAs(SEED_IDS.users.coordinatorCluj);
    const coordBuc = await loginAs(SEED_IDS.users.coordinatorBucuresti);
    const finCluj = await loginAs(SEED_IDS.users.financiarCluj);

    // Upload in G0 profile (flag off)
    vi.stubEnv('AUTO_REDACTION_ENABLED', 'false');
    const { expense, lineId } = await createDraftWithLine(vol);
    const cleanPng = loadBenchmark('dev-01-clear.png');
    const fd = new FormData();
    fd.append('file', new File([new Uint8Array(cleanPng)], 'bon.png', { type: 'image/png' }));
    fd.append('version', String(expense.version));
    fd.append('confirmedNoSensitiveData', 'true');
    const upRes = await postAttachment(
      new Request(`http://localhost:3000/api/expenses/${expense.id}/lines/${lineId}/attachments`, {
        method: 'POST',
        headers: multipartHeaders(vol),
        body: fd,
      }),
      { params: Promise.resolve({ id: expense.id, lineId }) }
    );
    expect(upRes.status).toBe(201);
    const { attachment } = (await upRes.json()) as { attachment: AttachmentDto };
    createdAttachmentIds.push(attachment.id);
    expect(attachment.autoRedactionStatus).toBe(AttachmentAutoRedactionStatus.NONE);

    // 401 without session
    const unauth = await postAutoRedact(
      new Request(`http://localhost:3000/api/attachments/${attachment.id}/auto-redact`, {
        method: 'POST',
      }),
      { params: Promise.resolve({ id: attachment.id }) }
    );
    expect(unauth.status).toBe(401);

    // 403 CSRF_INVALID without CSRF token
    const noCsrf = await postAutoRedact(
      new Request(`http://localhost:3000/api/attachments/${attachment.id}/auto-redact`, {
        method: 'POST',
        headers: { cookie: vol.cookie },
      }),
      { params: Promise.resolve({ id: attachment.id }) }
    );
    expect(noCsrf.status).toBe(403);
    expect(((await noCsrf.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.CSRF_INVALID
    );

    // 403 FEATURE_DISABLED when AUTO_REDACTION_ENABLED=false
    const disabledRes = await postAutoRedact(
      new Request(`http://localhost:3000/api/attachments/${attachment.id}/auto-redact`, {
        method: 'POST',
        headers: vol.jsonHeaders(),
      }),
      { params: Promise.resolve({ id: attachment.id }) }
    );
    expect(disabledRes.status).toBe(403);
    expect(((await disabledRes.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.FEATURE_DISABLED
    );

    // Enable flag and verify RBAC/scope
    vi.stubEnv('AUTO_REDACTION_ENABLED', 'true');
    const outOfScope = await postAutoRedact(
      new Request(`http://localhost:3000/api/attachments/${attachment.id}/auto-redact`, {
        method: 'POST',
        headers: coordBuc.jsonHeaders(),
      }),
      { params: Promise.resolve({ id: attachment.id }) }
    );
    expect(outOfScope.status).toBe(404);

    const coordForbidden = await postAutoRedact(
      new Request(`http://localhost:3000/api/attachments/${attachment.id}/auto-redact`, {
        method: 'POST',
        headers: coordCluj.jsonHeaders(),
      }),
      { params: Promise.resolve({ id: attachment.id }) }
    );
    expect(coordForbidden.status).toBe(403);

    // Simulated OCR_TIMEOUT via AttachmentService -> 504 OCR_TIMEOUT + FAILED persisted + Coordinator blocked
    const finViewer = await loadViewerById(SEED_IDS.users.financiarCluj, client);
    const timeoutService = new AttachmentService({
      db: client,
      storage: new LocalDiskStorageProvider({ baseDir: suiteStorageDir }),
      autoRedactor: {
        redact: async () => {
          throw new OcrError('OCR_TIMEOUT');
        },
      },
    });
    await expect(timeoutService.autoRedact(finViewer!, attachment.id)).rejects.toMatchObject({
      status: 504,
      code: G1_ERROR_CODES.OCR_TIMEOUT,
    });

    const failedDb = await client.attachment.findUniqueOrThrow({ where: { id: attachment.id } });
    expect(failedDb.autoRedactionStatus).toBe(AttachmentAutoRedactionStatus.FAILED);
    expect(failedDb.sensitivityStatus).toBe(AttachmentSensitivityStatus.UNCLASSIFIED);
    expect(failedDb.redactedStorageKey).toBeNull();
    expect(failedDb.redactionVerifiedAt).toBeNull();

    const coordDeniedAfterTimeout = await getAttachment(
      new Request(`http://localhost:3000/api/attachments/${attachment.id}`, {
        headers: { cookie: coordCluj.cookie },
      }),
      { params: Promise.resolve({ id: attachment.id }) }
    );
    expect(coordDeniedAfterTimeout.status).toBe(403);

    const moved = await client.expense.update({
      where: { id: expense.id },
      data: { status: ExpenseStatus.SUBMITTED, submittedAt: new Date(), totalMinor: 12500 },
    });
    const approveDenied = await postApprove(
      new Request(`http://localhost:3000/api/expenses/${expense.id}/approve`, {
        method: 'POST',
        headers: coordCluj.jsonHeaders(),
        body: JSON.stringify({ version: moved.version }),
      }),
      { params: Promise.resolve({ id: expense.id }) }
    );
    expect(approveDenied.status).toBe(409);
    expect(((await approveDenied.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.ATTACHMENT_REVIEW_REQUIRED
    );

    // Finance re-running auto-redact on clean file preserves UNCLASSIFIED (0 detections never promote to STANDARD)
    const retryRes = await postAutoRedact(
      new Request(`http://localhost:3000/api/attachments/${attachment.id}/auto-redact`, {
        method: 'POST',
        headers: finCluj.jsonHeaders(),
      }),
      { params: Promise.resolve({ id: attachment.id }) }
    );
    expect(retryRes.status).toBe(200);
    const retryBody = (await retryRes.json()) as { attachment: AttachmentDto };
    expect(retryBody.attachment.autoRedactionStatus).toBe(AttachmentAutoRedactionStatus.NONE);
    expect(retryBody.attachment.sensitivityStatus).toBe(AttachmentSensitivityStatus.UNCLASSIFIED);
  });

  it('enforces E01 safety (rejects spoofed autoRedactionStatus, 0 detections never downgrade RESTRICTED_SENSITIVE) and E10/E11/E14 outside-tx + rollback compensation', async () => {
    const vol = await loginAs(SEED_IDS.users.voluntarCluj);
    const { expense, lineId } = await createDraftWithLine(vol);
    const cleanPng = loadBenchmark('dev-01-clear.png');

    // 1. Rejects client-submitted autoRedactionStatus / sensitivityStatus
    for (const forbiddenField of [
      'autoRedactionStatus',
      'autoRedactionDetectedKinds',
      'sensitivityStatus',
    ]) {
      const spoofFd = new FormData();
      spoofFd.append(
        'file',
        new File([new Uint8Array(cleanPng)], 'spoof.png', { type: 'image/png' })
      );
      spoofFd.append('version', String(expense.version));
      spoofFd.append(forbiddenField, 'REDACTED');
      const res = await postAttachment(
        new Request(
          `http://localhost:3000/api/expenses/${expense.id}/lines/${lineId}/attachments`,
          {
            method: 'POST',
            headers: multipartHeaders(vol),
            body: spoofFd,
          }
        ),
        { params: Promise.resolve({ id: expense.id, lineId }) }
      );
      expect(res.status, forbiddenField).toBe(400);
    }

    // 2. 0 detections NEVER downgrade RESTRICTED_SENSITIVE to STANDARD
    const sensFd = new FormData();
    sensFd.append(
      'file',
      new File([new Uint8Array(cleanPng)], 'declared-sens.png', { type: 'image/png' })
    );
    sensFd.append('version', String(expense.version));
    sensFd.append('containsSensitiveData', 'true');
    const sensRes = await postAttachment(
      new Request(`http://localhost:3000/api/expenses/${expense.id}/lines/${lineId}/attachments`, {
        method: 'POST',
        headers: multipartHeaders(vol),
        body: sensFd,
      }),
      { params: Promise.resolve({ id: expense.id, lineId }) }
    );
    expect(sensRes.status).toBe(201);
    const sensBody = (await sensRes.json()) as { attachment: AttachmentDto; expense: ExpenseDto };
    createdAttachmentIds.push(sensBody.attachment.id);
    expect(sensBody.attachment.sensitivityStatus).toBe(
      AttachmentSensitivityStatus.RESTRICTED_SENSITIVE
    );
    expect(sensBody.attachment.autoRedactionStatus).toBe(AttachmentAutoRedactionStatus.NONE);
    expect(sensBody.attachment.hasVerifiedRedaction).toBe(false);

    // 3. OCR/redaction runs outside DB transaction (E11) AND AuditLog failure deletes BOTH staged original and redacted files (E10, E14)
    const isolatedDir = await mkdtemp(join(tmpdir(), `rospin-redact-rb-${randomUUID()}-`));
    try {
      const viewer = await loadViewerById(SEED_IDS.users.voluntarCluj, client);
      const isolatedStorage = new LocalDiskStorageProvider({ baseDir: isolatedDir });
      const failingAudit: AuditService = {
        async log() {
          throw new Error('INJECTED_REDACTION_AUDIT_FAILURE');
        },
      };

      const probeService = new AttachmentService({
        db: client,
        audit: failingAudit,
        storage: isolatedStorage,
        autoRedactor: {
          redact: async () => {
            // Verify Expense row is NOT locked by an open transaction while OCR/redaction executes (E11)
            const other = new PrismaClient();
            try {
              const rows = await other.$queryRaw<Array<{ id: string }>>`
                SELECT id FROM "Expense" WHERE id = ${expense.id} FOR UPDATE NOWAIT`;
              expect(rows).toHaveLength(1);
            } finally {
              await other.$disconnect();
            }
            return {
              status: 'REDACTED',
              detectedKinds: ['IBAN'],
              pageCount: 1,
              redactedBuffer: cleanPng,
              mimeType: 'image/png',
            };
          },
        },
      });

      const rbFd = new FormData();
      rbFd.append('file', new File([new Uint8Array(cleanPng)], 'rb.png', { type: 'image/png' }));
      rbFd.append('version', String(sensBody.expense.version));
      rbFd.append('confirmedNoSensitiveData', 'true');

      await expect(probeService.upload(viewer!, expense.id, lineId, rbFd)).rejects.toThrow(
        'INJECTED_REDACTION_AUDIT_FAILURE'
      );

      // DB unchanged
      const afterAttCount = await client.attachment.count({ where: { expenseLineId: lineId } });
      expect(afterAttCount).toBe(1);

      // ZERO staged or finalized files left on disk
      const stagingFiles = await readdir(join(isolatedDir, 'staging')).catch(() => []);
      const objectFiles = await readdir(join(isolatedDir, 'objects')).catch(() => []);
      expect(stagingFiles).toHaveLength(0);
      expect(objectFiles).toHaveLength(0);
    } finally {
      await rm(isolatedDir, { recursive: true, force: true });
    }
  });

  it('blocks author STANDARD bypass on FAILED auto-redaction, fails closed on download, and protects Finance manual redactions', async () => {
    const vol = await loginAs(SEED_IDS.users.voluntarCluj);
    const { expense, lineId } = await createDraftWithLine(vol);
    const cleanPng = loadBenchmark('dev-01-clear.png');

    const fd = new FormData();
    fd.append('file', new File([new Uint8Array(cleanPng)], 'clean.png', { type: 'image/png' }));
    fd.append('version', String(expense.version));
    fd.append('confirmedNoSensitiveData', 'true');
    const upRes = await postAttachment(
      new Request(`http://localhost:3000/api/expenses/${expense.id}/lines/${lineId}/attachments`, {
        method: 'POST',
        headers: multipartHeaders(vol),
        body: fd,
      }),
      { params: Promise.resolve({ id: expense.id, lineId }) }
    );
    expect(upRes.status).toBe(201);
    const uploaded = (await upRes.json()) as { attachment: AttachmentDto; expense: ExpenseDto };
    createdAttachmentIds.push(uploaded.attachment.id);

    // 2. Simulate FAILED auto-redaction even on a STANDARD row: non-Finance download MUST fail closed (403)
    await client.attachment.update({
      where: { id: uploaded.attachment.id },
      data: {
        sensitivityStatus: AttachmentSensitivityStatus.STANDARD,
        autoRedactionStatus: AttachmentAutoRedactionStatus.FAILED,
        redactedStorageKey: null,
        redactionVerifiedAt: null,
      },
    });
    const failedDlRes = await getAttachment(
      new Request(`http://localhost:3000/api/attachments/${uploaded.attachment.id}`, {
        headers: { cookie: vol.cookie },
      }),
      { params: Promise.resolve({ id: uploaded.attachment.id }) }
    );
    expect(failedDlRes.status).toBe(403);

    // 3. Author cannot bypass a FAILED auto-redaction hold by self-attesting STANDARD (409 CONFLICT)
    await client.attachment.update({
      where: { id: uploaded.attachment.id },
      data: { sensitivityStatus: AttachmentSensitivityStatus.UNCLASSIFIED },
    });
    const bypassClassRes = await patchClassification(
      new Request(
        `http://localhost:3000/api/attachments/${uploaded.attachment.id}/classification`,
        {
          method: 'PATCH',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({
            version: uploaded.expense.version,
            confirmedNoSensitiveData: true,
          }),
        }
      ),
      { params: Promise.resolve({ id: uploaded.attachment.id }) }
    );
    expect(bypassClassRes.status).toBe(409);

    // 4. Author cannot overwrite a manually Finance-verified redaction via auto-redact (409 CONFLICT)
    await client.attachment.update({
      where: { id: uploaded.attachment.id },
      data: {
        sensitivityStatus: AttachmentSensitivityStatus.RESTRICTED_SENSITIVE,
        redactedStorageKey: 'manual-redacted-key.png',
        redactedSha256: 'f'.repeat(64),
        redactionVerifiedById: SEED_IDS.users.financiarCluj,
        redactionVerifiedAt: new Date(),
        autoRedactionStatus: AttachmentAutoRedactionStatus.NONE,
      },
    });
    const overwriteRes = await postAutoRedact(
      new Request(`http://localhost:3000/api/attachments/${uploaded.attachment.id}/auto-redact`, {
        method: 'POST',
        headers: vol.jsonHeaders(),
      }),
      { params: Promise.resolve({ id: uploaded.attachment.id }) }
    );
    expect(overwriteRes.status).toBe(409);
  });
});
