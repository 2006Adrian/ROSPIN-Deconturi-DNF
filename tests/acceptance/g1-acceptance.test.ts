import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PDFiumLibrary } from '@hyzyla/pdfium';
import { Branch, PrismaClient, Role } from '@prisma/client';
import jpeg from 'jpeg-js';
import { NextIntlClientProvider } from 'next-intl';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { PNG } from 'pngjs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { read, utils } from 'xlsx';
import { POST as postAutoRedact } from '@/app/api/attachments/[id]/auto-redact/route';
import { POST as postExtract } from '@/app/api/attachments/[id]/extract/route';
import { GET as getAttachment } from '@/app/api/attachments/[id]/route';
import { POST as postResolveDuplicate } from '@/app/api/duplicate-reviews/[id]/resolve/route';
import { GET as getDocumentDownload } from '@/app/api/documents/[id]/route';
import { GET as getExpenseById, PATCH as patchExpense } from '@/app/api/expenses/[id]/route';
import { POST as postApprove } from '@/app/api/expenses/[id]/approve/route';
import { POST as postGenerateDocument } from '@/app/api/expenses/[id]/documents/route';
import { GET as getDuplicateReviews } from '@/app/api/expenses/[id]/duplicate-reviews/route';
import { POST as postLine } from '@/app/api/expenses/[id]/lines/route';
import { POST as postAttachment } from '@/app/api/expenses/[id]/lines/[lineId]/attachments/route';
import { POST as postVerifyCurrency } from '@/app/api/expenses/[id]/lines/[lineId]/verify-exchange-rate/route';
import { POST as postPay } from '@/app/api/expenses/[id]/pay/route';
import { GET as getExpenseRevisions } from '@/app/api/expenses/[id]/revisions/route';
import { POST as postSubmit } from '@/app/api/expenses/[id]/submit/route';
import { POST as postVerify } from '@/app/api/expenses/[id]/verify/route';
import { POST as postExpense } from '@/app/api/expenses/route';
import { GET as getReportsExport } from '@/app/api/reports/export/route';
import { ExpenseDetailView } from '@/components/expense-detail/ExpenseDetailView';
import { PdfRegistryPanel } from '@/components/finance/PdfRegistryPanel';
import { RospinCuiReminder } from '@/components/shared/RospinCuiReminder';
import { ExpenseFormView } from '@/components/volunteer/ExpenseFormView';
import type { ViewerSessionDto, VolunteerExpenseDto } from '@/lib/client';
import {
  mergeOcrSuggestionsRespectingUserEdits,
  snapshotReceiptDraft,
} from '@/lib/client/receipt-review';
import type {
  DuplicateReviewDto,
  DuplicateReviewListDto,
} from '@/modules/duplicates/duplicate-review.service';
import {
  OCR_ENGINE_VERSION,
  RECEIPT_PARSER_VERSION,
  detectPiiOnPages,
  isValidRomanianCnp,
} from '@/modules/ocr';
import { getEngineLoad, inspectForRedaction } from '@/modules/ocr/engine';
import type { ExpenseDocumentRegistryDto } from '@/modules/reporting/pdf';
import { ERROR_CODES } from '@/shared/contracts/errors';
import { assertFeatureEnabled, getFeatureFlags } from '@/shared/contracts/feature-flags';
import type { ReceiptExtractionV2 } from '@/shared/contracts/ocr';
import { G0_DEMO_PROJECTS, isValidG0ProjectCode } from '@/shared/contracts/projects';
import type {
  AttachmentDto,
  ExpenseDto,
  ViewerSessionDto as SharedViewerSessionDto,
} from '@/shared/dto/expense-dto';
import enCatalog from '../../messages/en.json';
import roCatalog from '../../messages/ro.json';
import { SEED_IDS, runSeed } from '../../prisma/seed';
import {
  QA_MASKED_IBAN_AC1,
  QA_SYNTHETIC_IBAN_AC1,
  formatBucharestYearMonth,
  loadQaReceiptFixture,
  loginQaUser,
  sha256Hex,
} from '../fixtures/qa/synthetic-receipts';
import { extractPdfText } from '../unit/reporting/pdf/pdf-text-extract';

(globalThis as unknown as { React: typeof React }).React = React;

vi.setConfig({ testTimeout: 90_000 });

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL?.trim());
const describePg = hasDatabaseUrl ? describe : describe.skip;

const OCR_FIXTURES_DIR = resolve(process.cwd(), 'tests', 'fixtures', 'ocr-benchmark', 'files');

function loadOcrFixture(filename: string): Buffer {
  return readFileSync(resolve(OCR_FIXTURES_DIR, filename));
}

function makeStandardUploadFormData(
  version: number,
  bytes: Buffer,
  filename: string,
  mimeType: string
): FormData {
  const form = new FormData();
  form.append('version', String(version));
  form.append('confirmedNoSensitiveData', 'true');
  form.append('containsSensitiveData', 'false');
  form.append('file', new File([new Uint8Array(bytes)], filename, { type: mimeType }));
  return form;
}

const QA_SYNTHETIC_IBAN_GROUPED = 'RO99 TEST 0000 0000 0000 9999';
const QA_SYNTHETIC_CNP = '1900101123457';

async function createAdversarialPiiMedia(): Promise<{
  readonly png: Buffer;
  readonly jpegBuf: Buffer;
  readonly digitalPdf: Buffer;
  readonly scannedPdf: Buffer;
}> {
  const digitalDoc = await PDFDocument.create();
  digitalDoc.setTitle(`Secret Metadata ${QA_SYNTHETIC_IBAN_AC1}`);
  digitalDoc.setAuthor(`Secret Author ${QA_SYNTHETIC_CNP}`);
  digitalDoc.setSubject(`Secret Subject ${QA_SYNTHETIC_IBAN_AC1}`);
  digitalDoc.setCreator(`Secret Creator ${QA_SYNTHETIC_CNP}`);
  digitalDoc.setProducer(`Secret Producer ${QA_SYNTHETIC_IBAN_AC1}`);
  digitalDoc.setKeywords([QA_SYNTHETIC_IBAN_AC1, QA_SYNTHETIC_CNP]);
  const font = await digitalDoc.embedFont(StandardFonts.Helvetica);
  const page = digitalDoc.addPage([595, 842]);
  const lines = [
    'FACTURA FISCALA',
    'Seria QA nr. 2026',
    'Furnizor: PAPETARIE ADVERSARIAL SRL',
    'CUI: RO9999901017',
    'Data emiterii: 10.12.2026',
    `IBAN: ${QA_SYNTHETIC_IBAN_GROUPED}`,
    `CNP delegat: ${QA_SYNTHETIC_CNP}`,
    'Total de plata 125,00 lei',
  ];
  lines.forEach((line, idx) => {
    page.drawText(line, { x: 60, y: 740 - idx * 32, size: 14, font });
  });
  const digitalPdf = Buffer.from(await digitalDoc.save());

  const lib = await PDFiumLibrary.init();
  const loaded = await lib.loadDocument(digitalPdf);
  let png: Buffer;
  let jpegBuf: Buffer;
  let width: number;
  let height: number;
  try {
    const p = loaded.getPage(0);
    let bitmap: Awaited<ReturnType<typeof p.render>>;
    try {
      bitmap = await p.render({ scale: 2.2, colorSpace: 'RGBA', render: 'bitmap' });
    } finally {
      p.close();
    }
    width = bitmap.width;
    height = bitmap.height;
    const pngImg = new PNG({ width, height });
    pngImg.data = Buffer.from(bitmap.data.buffer, bitmap.data.byteOffset, bitmap.data.byteLength);
    png = PNG.sync.write(pngImg, { colorType: 2 });
    jpegBuf = Buffer.from(jpeg.encode({ width, height, data: bitmap.data }, 92).data);
  } finally {
    loaded.destroy();
  }

  const scannedDoc = await PDFDocument.create();
  scannedDoc.setTitle(`Scanned Secret ${QA_SYNTHETIC_IBAN_AC1}`);
  scannedDoc.setAuthor(`Scanned Author ${QA_SYNTHETIC_CNP}`);
  scannedDoc.setSubject(`Scanned Subject ${QA_SYNTHETIC_IBAN_AC1}`);
  const embedded = await scannedDoc.embedPng(png);
  const scanPage = scannedDoc.addPage([width * 0.5, height * 0.5]);
  scanPage.drawImage(embedded, { x: 0, y: 0, width: width * 0.5, height: height * 0.5 });
  const scannedPdf = Buffer.from(await scannedDoc.save());

  return { png, jpegBuf, digitalPdf, scannedPdf };
}

async function assertIrreversibleZeroRecoveredPii(
  bytes: Buffer,
  mimeType: 'image/png' | 'image/jpeg' | 'application/pdf'
): Promise<void> {
  const raw = bytes.toString('latin1');
  expect(raw).not.toContain(QA_SYNTHETIC_IBAN_AC1);
  expect(raw).not.toContain('RO99 TEST');
  expect(raw).not.toContain(QA_SYNTHETIC_CNP);

  if (mimeType === 'application/pdf') {
    const lib = await PDFiumLibrary.init();
    const doc = await lib.loadDocument(bytes);
    try {
      expect(doc.getPageCount()).toBe(1);
      for (let i = 0; i < doc.getPageCount(); i += 1) {
        const page = doc.getPage(i);
        try {
          expect(page.getText().trim()).toBe('');
          for (const obj of page.objects()) {
            expect(obj.type).not.toBe('text');
          }
        } finally {
          page.close();
        }
      }
    } finally {
      doc.destroy();
    }
    const pdfExtracted = await extractPdfText(bytes);
    expect(pdfExtracted.text.trim()).toBe('');
    expect(pdfExtracted.decodedStreams).not.toContain(QA_SYNTHETIC_IBAN_AC1);
    expect(pdfExtracted.decodedStreams).not.toContain('RO99 TEST');
    expect(pdfExtracted.decodedStreams).not.toContain(QA_SYNTHETIC_CNP);

    const parsedPdf = await PDFDocument.load(bytes, { updateMetadata: false });
    expect(parsedPdf.getTitle()).toBeUndefined();
    expect(parsedPdf.getAuthor()).toBeUndefined();
    expect(parsedPdf.getSubject()).toBeUndefined();
    expect(parsedPdf.getCreator()).toBeUndefined();
    expect(parsedPdf.getProducer()).toBeUndefined();
    expect(parsedPdf.getKeywords()).toBeUndefined();
  }

  const reReadPages = await inspectForRedaction(bytes, mimeType);
  expect(reReadPages).toHaveLength(1);
  const reDetected = detectPiiOnPages(
    reReadPages.map((p) => ({
      page: p.page,
      pdfWords: p.pdfWords,
      ocrWords: p.ocrWords,
      ocrRotationDegrees: p.ocrRotationDegrees,
    }))
  );
  expect(reDetected.detectedKinds).toEqual([]);
  const recoveredCompact = reReadPages
    .flatMap((p) => [...p.pdfWords, ...p.ocrWords])
    .map((w) => w.text)
    .join('')
    .replace(/\s+/g, '');
  // Selective redaction must preserve readable non-PII receipt content (not return a blank page)
  expect(recoveredCompact.toUpperCase()).toContain('FACTURA');
  expect(recoveredCompact).toContain('125');
  expect(recoveredCompact).not.toContain('RO99TEST');
  expect(recoveredCompact).not.toContain('00009999');
  expect(recoveredCompact).not.toContain(QA_SYNTHETIC_CNP);
  expect(recoveredCompact).not.toContain('1900101');
}

function renderWithIntl(locale: 'ro' | 'en', element: React.ReactElement): string {
  const messages = locale === 'en' ? enCatalog : roCatalog;
  const Provider = NextIntlClientProvider as React.ComponentType<{
    locale: string;
    messages: Record<string, unknown>;
    timeZone: string;
    children?: React.ReactNode;
  }>;
  return renderToStaticMarkup(
    React.createElement(Provider, { locale, messages, timeZone: 'Europe/Bucharest' }, element)
  );
}

describePg(
  'G1-08 Track 1 Independent Acceptance Gate (REG-01/REG-02, Gate O2, Gate D2, #69 Catalog, #70-#73 Addendum & Policy Guard)',
  () => {
    const client = new PrismaClient();
    const createdExpenseIds: string[] = [];
    const createdUserIds: string[] = [];
    const originalStorageDir = process.env.ATTACHMENTS_STORAGE_DIR;
    let qaStorageDir: string | undefined;
    let suiteStartedAt: Date;

    beforeAll(async () => {
      suiteStartedAt = new Date();
      qaStorageDir = mkdtempSync(join(tmpdir(), 'rospin-qa-g1-ac-'));
      process.env.ATTACHMENTS_STORAGE_DIR = qaStorageDir;
      await runSeed(client);
    });

    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      if (qaStorageDir) {
        process.env.ATTACHMENTS_STORAGE_DIR = qaStorageDir;
      }
    });

    afterAll(async () => {
      try {
        if (createdExpenseIds.length > 0) {
          await client.notification.deleteMany({
            where: { entityId: { in: createdExpenseIds } },
          });
          await client.expenseRevisionAttachment.deleteMany({
            where: { expenseRevision: { expenseId: { in: createdExpenseIds } } },
          });
          await client.expenseRevision.deleteMany({
            where: { expenseId: { in: createdExpenseIds } },
          });

          const docs = await client.expenseDocument.findMany({
            where: { expenseId: { in: createdExpenseIds } },
            select: { id: true },
          });
          const docIds = docs.map((d) => d.id);
          const attachments = await client.attachment.findMany({
            where: { expenseLine: { expenseId: { in: createdExpenseIds } } },
            select: { id: true },
          });
          const attIds = attachments.map((a) => a.id);
          const dupReviews =
            attIds.length > 0
              ? await client.duplicateReview.findMany({
                  where: {
                    OR: [
                      { attachmentId: { in: attIds } },
                      { candidateAttachmentId: { in: attIds } },
                    ],
                  },
                  select: { id: true },
                })
              : [];
          const dupIds = dupReviews.map((r) => r.id);

          await client.auditLog.deleteMany({
            where: {
              OR: [
                { entity: 'Expense', entityId: { in: createdExpenseIds } },
                ...(docIds.length > 0
                  ? [{ entity: 'ExpenseDocument', entityId: { in: docIds } }]
                  : []),
                ...(attIds.length > 0 ? [{ entity: 'Attachment', entityId: { in: attIds } }] : []),
                ...(dupIds.length > 0
                  ? [{ entity: 'DuplicateReview', entityId: { in: dupIds } }]
                  : []),
                ...(createdUserIds.length > 0 ? [{ actorId: { in: createdUserIds } }] : []),
              ],
            },
          });
          if (docIds.length > 0) {
            await client.expenseDocumentRevision.deleteMany({
              where: { expenseDocumentId: { in: docIds } },
            });
          }
          await client.expenseDocument.deleteMany({
            where: { expenseId: { in: createdExpenseIds } },
          });
          await client.expense.deleteMany({
            where: { id: { in: createdExpenseIds } },
          });
        }

        if (createdUserIds.length > 0) {
          await client.notification.deleteMany({
            where: { recipientId: { in: createdUserIds } },
          });
          await client.auditLog.deleteMany({
            where: { actorId: { in: createdUserIds } },
          });
          await client.user.deleteMany({
            where: { id: { in: createdUserIds } },
          });
        }

        if (suiteStartedAt) {
          await client.auditLog.deleteMany({
            where: {
              entity: 'Report',
              action: 'decont.exported',
              actorId: { in: [SEED_IDS.users.financiarCluj, SEED_IDS.users.financiarGlobal] },
              createdAt: { gte: suiteStartedAt },
            },
          });
        }
      } finally {
        if (originalStorageDir === undefined) {
          delete process.env.ATTACHMENTS_STORAGE_DIR;
        } else {
          process.env.ATTACHMENTS_STORAGE_DIR = originalStorageDir;
        }
        if (qaStorageDir) {
          rmSync(qaStorageDir, { recursive: true, force: true });
        }
        await client.$disconnect();
      }
    });

    it('REG-01 & REG-02 + #69: AC-1..AC-4 workflow passes under combined G1 flags with official ROSPIN_SAT_1 project and refuses disabled flags', async () => {
      // Verify #69 expanded official ROSPIN projects alongside legacy G0 codes
      for (const code of ['ROSPIN_SAT_1', 'FAST_EXPO', 'FILIALA_CLUJ_NAPOCA', 'OTHER', 'ROSDC']) {
        expect(isValidG0ProjectCode(code), `Project ${code} should be accepted`).toBe(true);
      }

      // Combined G1 Track 1 OCR-first demo profile (P2 deferred flags remain strictly false)
      vi.stubEnv('OCR_ENABLED', 'true');
      vi.stubEnv('PDF_EXTRACTION_ENABLED', 'true');
      vi.stubEnv('DUPLICATE_REVIEW_ENABLED', 'true');
      vi.stubEnv('PROJECT_BUDGETS_ENABLED', 'false');
      vi.stubEnv('ADVANCES_ENABLED', 'false');

      const vol = await loginQaUser(SEED_IDS.users.voluntarCluj);
      const coord = await loginQaUser(SEED_IDS.users.coordinatorCluj);
      const fin = await loginQaUser(SEED_IDS.users.financiarCluj);

      const createRes = await postExpense(
        new Request('http://localhost:3000/api/expenses', {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ project: 'ROSPIN_SAT_1', iban: QA_SYNTHETIC_IBAN_AC1 }),
        })
      );
      expect(createRes.status).toBe(201);
      let expense = ((await createRes.json()) as { expense: ExpenseDto }).expense;
      createdExpenseIds.push(expense.id);
      expect(expense.project).toBe('ROSPIN_SAT_1');
      expect(expense.ibanMasked).toBe(QA_MASKED_IBAN_AC1);
      expect(expense.iban).toBeUndefined();

      // Add AC-1 lines: 45.50 + 104.50 = 150.00 RON (15000 minor units)
      const line1Res = await postLine(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/lines`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({
            version: expense.version,
            date: '2026-12-10',
            supplier: 'Papetărie Satelit SRL',
            documentType: 'FISCAL_RECEIPT',
            documentNumber: 'BF-G1-001',
            amountMinor: 4550,
          }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(line1Res.status).toBe(201);
      expense = ((await line1Res.json()) as { expense: ExpenseDto }).expense;
      const line1Id = expense.lines![0]!.id;

      const line2Res = await postLine(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/lines`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({
            version: expense.version,
            date: '2026-12-11',
            supplier: 'Electronică Spațială SA',
            documentType: 'INVOICE',
            documentNumber: 'FAC-G1-002',
            amountMinor: 10450,
          }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(line2Res.status).toBe(201);
      expense = ((await line2Res.json()) as { expense: ExpenseDto }).expense;
      const line2Id = expense.lines!.find((l) => l.id !== line1Id)!.id;
      expect(expense.totalMinor).toBe(15000);

      // Attach STANDARD receipts to both lines
      const pngBytes = loadQaReceiptFixture('valid-receipt.png');
      const att1Res = await postAttachment(
        new Request(
          `http://localhost:3000/api/expenses/${expense.id}/lines/${line1Id}/attachments`,
          {
            method: 'POST',
            headers: vol.multipartHeaders(),
            body: makeStandardUploadFormData(expense.version, pngBytes, 'bon-1.png', 'image/png'),
          }
        ),
        { params: Promise.resolve({ id: expense.id, lineId: line1Id }) }
      );
      expect(att1Res.status).toBe(201);
      const att1Json = (await att1Res.json()) as {
        expense: ExpenseDto;
        attachment: { id: string };
      };
      expense = att1Json.expense;

      const pdfBytes = loadQaReceiptFixture('valid-receipt.pdf');
      const att2Res = await postAttachment(
        new Request(
          `http://localhost:3000/api/expenses/${expense.id}/lines/${line2Id}/attachments`,
          {
            method: 'POST',
            headers: vol.multipartHeaders(),
            body: makeStandardUploadFormData(
              expense.version,
              pdfBytes,
              'factura-2.pdf',
              'application/pdf'
            ),
          }
        ),
        { params: Promise.resolve({ id: expense.id, lineId: line2Id }) }
      );
      expect(att2Res.status).toBe(201);
      expense = ((await att2Res.json()) as { expense: ExpenseDto }).expense;

      // REG-01 flag-off contract: when G1 flags are disabled, OCR and duplicate endpoints return 403 FEATURE_DISABLED
      vi.stubEnv('OCR_ENABLED', 'false');
      vi.stubEnv('DUPLICATE_REVIEW_ENABLED', 'false');
      const ocrOffRes = await postExtract(
        new Request(`http://localhost:3000/api/attachments/${att1Json.attachment.id}/extract`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
        }),
        { params: Promise.resolve({ id: att1Json.attachment.id }) }
      );
      expect(ocrOffRes.status).toBe(403);
      expect(((await ocrOffRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.FEATURE_DISABLED
      );

      const dupOffRes = await getDuplicateReviews(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/duplicate-reviews`, {
          headers: { cookie: vol.cookie },
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(dupOffRes.status).toBe(403);
      expect(((await dupOffRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.FEATURE_DISABLED
      );

      // Re-enable G1 flags and complete AC-2..AC-4 workflow
      vi.stubEnv('OCR_ENABLED', 'true');
      vi.stubEnv('PDF_EXTRACTION_ENABLED', 'true');
      vi.stubEnv('DUPLICATE_REVIEW_ENABLED', 'true');

      const submitRes = await postSubmit(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/submit`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: expense.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(submitRes.status).toBe(200);
      expense = ((await submitRes.json()) as { expense: ExpenseDto }).expense;
      expect(expense.status).toBe('SUBMITTED');

      // AC-3 under G1 flags: dual-role author cannot self-approve
      const dual = await loginQaUser(SEED_IDS.users.dualVolunteerCoordinatorCluj);
      const ac3Res = await postApprove(
        new Request(
          `http://localhost:3000/api/expenses/${SEED_IDS.expenses.ac3SelfApproval}/approve`,
          {
            method: 'POST',
            headers: dual.jsonHeaders(),
            body: JSON.stringify({ version: 1 }),
          }
        ),
        { params: Promise.resolve({ id: SEED_IDS.expenses.ac3SelfApproval }) }
      );
      expect(ac3Res.status).toBe(403);
      expect(((await ac3Res.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.SELF_APPROVAL_FORBIDDEN
      );

      // Coordinator approves (AC-4: sees masked IBAN only)
      const coordRead = await getExpenseById(
        new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
          headers: { cookie: coord.cookie },
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      const coordExpense = ((await coordRead.json()) as { expense: ExpenseDto }).expense;
      expect(coordExpense.iban).toBeUndefined();
      expect(coordExpense.ibanMasked).toBe(QA_MASKED_IBAN_AC1);

      const approveRes = await postApprove(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/approve`, {
          method: 'POST',
          headers: coord.jsonHeaders(),
          body: JSON.stringify({ version: expense.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(approveRes.status).toBe(200);
      expense = ((await approveRes.json()) as { expense: ExpenseDto }).expense;

      // Finance verifies (AC-4: sees full IBAN), generates PRE_PAYMENT PDF, pays, generates FINAL PDF, exports CSV
      const verifyRes = await postVerify(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/verify`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: expense.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(verifyRes.status).toBe(200);
      expense = ((await verifyRes.json()) as { expense: ExpenseDto }).expense;
      expect(expense.iban).toBe(QA_SYNTHETIC_IBAN_AC1);

      const prePdfRes = await postGenerateDocument(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/documents`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: expense.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(prePdfRes.status).toBe(201);
      const prePdfDoc = ((await prePdfRes.json()) as { document: ExpenseDocumentRegistryDto })
        .document;

      const payRes = await postPay(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/pay`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: expense.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(payRes.status).toBe(200);
      expense = ((await payRes.json()) as { expense: ExpenseDto }).expense;
      expect(expense.status).toBe('PAID');

      const finalPdfRes = await postGenerateDocument(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/documents`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: expense.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(finalPdfRes.status).toBe(201);
      const finalDoc = ((await finalPdfRes.json()) as { document: ExpenseDocumentRegistryDto })
        .document;
      expect(finalDoc.documentNumber).toBe(prePdfDoc.documentNumber);

      // Coordinator downloading PDF receives redacted copy without full IBAN
      const coordPdfRes = await getDocumentDownload(
        new Request(`http://localhost:3000/api/documents/${finalDoc.id}`, {
          headers: { cookie: coord.cookie },
        }),
        { params: Promise.resolve({ id: finalDoc.id }) }
      );
      expect(coordPdfRes.status).toBe(200);
      const coordPdf = await extractPdfText(Buffer.from(await coordPdfRes.arrayBuffer()));
      expect(coordPdf.text).toContain(QA_MASKED_IBAN_AC1);
      expect(coordPdf.text).not.toContain(QA_SYNTHETIC_IBAN_AC1);
      expect(coordPdf.decodedStreams).not.toContain(QA_SYNTHETIC_IBAN_AC1);

      // Monthly CSV export includes ROSPIN_SAT_1 paid expense and omits IBAN
      const month = formatBucharestYearMonth(new Date(expense.paidAt!));
      const csvRes = await getReportsExport(
        new Request(
          `http://localhost:3000/api/reports/export?project=ROSPIN_SAT_1&month=${encodeURIComponent(month)}`,
          { headers: { cookie: fin.cookie } }
        )
      );
      expect(csvRes.status).toBe(200);
      const csvText = await csvRes.text();
      expect(csvText).toContain(expense.id);
      expect(csvText).toContain('150.00');
      expect(csvText).not.toContain(QA_SYNTHETIC_IBAN_AC1);

      // Terminal PAID rejects mutation
      const mutatePaidRes = await patchExpense(
        new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
          method: 'PATCH',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: expense.version, project: 'ROSDC' }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect([403, 409]).toContain(mutatePaidRes.status);
    });

    it('Gate O2 (#21 + #23): local offline OCR extracts PNG, digital PDF & scanned PDF, caches result, never mutates lines, and preserves manual edits', async () => {
      vi.stubEnv('OCR_ENABLED', 'true');
      vi.stubEnv('PDF_EXTRACTION_ENABLED', 'true');

      const vol = await loginQaUser(SEED_IDS.users.voluntarCluj);
      const createRes = await postExpense(
        new Request('http://localhost:3000/api/expenses', {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ project: 'ROSDC' }),
        })
      );
      let expense = ((await createRes.json()) as { expense: ExpenseDto }).expense;
      createdExpenseIds.push(expense.id);

      const lineRes = await postLine(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/lines`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({
            version: expense.version,
            supplier: 'Manual Initial SRL',
            amountMinor: 1000,
          }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expense = ((await lineRes.json()) as { expense: ExpenseDto }).expense;
      const ocrLineId = expense.lines![0]!.id;

      const cases = [
        { file: 'dev-01-clear.png', mime: 'image/png', expectedMinor: 4550 },
        { file: 'dev-14-digital-pdf.pdf', mime: 'application/pdf', expectedMinor: 127050 },
        { file: 'dev-17-scanned-pdf.pdf', mime: 'application/pdf', expectedMinor: 48400 },
      ] as const;

      const uploadedIds: string[] = [];
      for (const item of cases) {
        const upRes = await postAttachment(
          new Request(
            `http://localhost:3000/api/expenses/${expense.id}/lines/${ocrLineId}/attachments`,
            {
              method: 'POST',
              headers: vol.multipartHeaders(),
              body: makeStandardUploadFormData(
                expense.version,
                loadOcrFixture(item.file),
                item.file,
                item.mime
              ),
            }
          ),
          { params: Promise.resolve({ id: expense.id, lineId: ocrLineId }) }
        );
        expect(upRes.status).toBe(201);
        const upJson = (await upRes.json()) as {
          expense: ExpenseDto;
          attachment: { id: string };
        };
        expense = upJson.expense;
        uploadedIds.push(upJson.attachment.id);
      }

      const persistedBefore = await client.expense.findUniqueOrThrow({
        where: { id: expense.id },
        include: { lines: true },
      });

      // Run real local OCR across PNG, digital PDF, and scanned PDF
      let firstPngResult: ReceiptExtractionV2 | null = null;
      for (let i = 0; i < cases.length; i += 1) {
        const attId = uploadedIds[i]!;
        const expectedMinor = cases[i]!.expectedMinor;
        const res = await postExtract(
          new Request(`http://localhost:3000/api/attachments/${attId}/extract`, {
            method: 'POST',
            headers: vol.jsonHeaders(),
          }),
          { params: Promise.resolve({ id: attId }) }
        );
        expect(res.status).toBe(200);
        expect(res.headers.get('cache-control')).toBe('private, no-store');
        const extracted = (await res.json()) as ReceiptExtractionV2;
        expect(extracted.amountMinor).toBe(expectedMinor);
        expect(extracted.engineVersion).toBe(OCR_ENGINE_VERSION);
        expect(extracted.parserVersion).toBe(RECEIPT_PARSER_VERSION);
        if (i === 0) firstPngResult = extracted;
      }

      // Second extraction on PNG reuses cached ReceiptExtraction row without creating duplicates
      const cachedRes = await postExtract(
        new Request(`http://localhost:3000/api/attachments/${uploadedIds[0]!}/extract`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
        }),
        { params: Promise.resolve({ id: uploadedIds[0]! }) }
      );
      expect(cachedRes.status).toBe(200);
      expect(await cachedRes.json()).toEqual(firstPngResult);
      const extractionRows = await client.receiptExtraction.count({
        where: { attachmentId: uploadedIds[0]! },
      });
      expect(extractionRows).toBe(1);

      // Human-in-the-loop invariant: OCR NEVER mutates ExpenseLine or Expense.totalMinor
      const persistedAfter = await client.expense.findUniqueOrThrow({
        where: { id: expense.id },
        include: { lines: true },
      });
      expect(persistedAfter.totalMinor).toBe(persistedBefore.totalMinor);
      expect(persistedAfter.version).toBe(persistedBefore.version);
      expect(persistedAfter.lines[0]?.supplier).toBe('Manual Initial SRL');
      expect(persistedAfter.lines[0]?.amountMinor).toBe(1000);

      // #23 stale-result & manual-edit guard: manual user edit during OCR is preserved untouched
      const baseline = snapshotReceiptDraft({
        localKey: ocrLineId,
        persistedId: ocrLineId,
        date: '',
        supplier: '',
        documentType: 'FISCAL_RECEIPT',
        documentNumber: '',
        amountInput: '',
      });
      const currentAfterManualEdit = { ...baseline, supplier: 'Edited By Volunteer SRL' };
      const merged = mergeOcrSuggestionsRespectingUserEdits(
        firstPngResult!,
        currentAfterManualEdit,
        baseline
      );
      expect(merged.patch.amountInput).toBe('45.50');
      expect(merged.patch.supplier).toBeUndefined();
      expect(merged.preservedUserFields).toContain('supplier');

      // PDF_EXTRACTION_ENABLED=false blocks PDF extraction cleanly with 403 FEATURE_DISABLED
      vi.stubEnv('PDF_EXTRACTION_ENABLED', 'false');
      const pdfBlockedRes = await postExtract(
        new Request(`http://localhost:3000/api/attachments/${uploadedIds[1]!}/extract`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
        }),
        { params: Promise.resolve({ id: uploadedIds[1]! }) }
      );
      expect(pdfBlockedRes.status).toBe(403);
      expect(((await pdfBlockedRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.FEATURE_DISABLED
      );
    });

    it('Gate D2 (#22): detects exact & metadata duplicates, audits resolution, and keeps workflow non-blocking', async () => {
      vi.stubEnv('DUPLICATE_REVIEW_ENABLED', 'true');

      const vol = await loginQaUser(SEED_IDS.users.voluntarCluj);
      const coord = await loginQaUser(SEED_IDS.users.coordinatorCluj);
      const sharedReceiptBytes = loadOcrFixture('dev-01-clear.png');

      async function createSubmittedExpense(tag: string): Promise<ExpenseDto> {
        const cRes = await postExpense(
          new Request('http://localhost:3000/api/expenses', {
            method: 'POST',
            headers: vol.jsonHeaders(),
            body: JSON.stringify({ project: 'ROSDC', iban: QA_SYNTHETIC_IBAN_AC1 }),
          })
        );
        let exp = ((await cRes.json()) as { expense: ExpenseDto }).expense;
        createdExpenseIds.push(exp.id);

        const lRes = await postLine(
          new Request(`http://localhost:3000/api/expenses/${exp.id}/lines`, {
            method: 'POST',
            headers: vol.jsonHeaders(),
            body: JSON.stringify({
              version: exp.version,
              date: '2026-12-10',
              supplier: 'Duplicat Test SRL',
              documentType: 'FISCAL_RECEIPT',
              documentNumber: 'BF-DUP-QA-991',
              amountMinor: 4550,
            }),
          }),
          { params: Promise.resolve({ id: exp.id }) }
        );
        exp = ((await lRes.json()) as { expense: ExpenseDto }).expense;
        const dupLineId = exp.lines![0]!.id;

        const aRes = await postAttachment(
          new Request(
            `http://localhost:3000/api/expenses/${exp.id}/lines/${dupLineId}/attachments`,
            {
              method: 'POST',
              headers: vol.multipartHeaders(),
              body: makeStandardUploadFormData(
                exp.version,
                sharedReceiptBytes,
                `bon-${tag}.png`,
                'image/png'
              ),
            }
          ),
          { params: Promise.resolve({ id: exp.id, lineId: dupLineId }) }
        );
        exp = ((await aRes.json()) as { expense: ExpenseDto }).expense;

        const sRes = await postSubmit(
          new Request(`http://localhost:3000/api/expenses/${exp.id}/submit`, {
            method: 'POST',
            headers: vol.jsonHeaders(),
            body: JSON.stringify({ version: exp.version }),
          }),
          { params: Promise.resolve({ id: exp.id }) }
        );
        expect(sRes.status).toBe(200);
        return ((await sRes.json()) as { expense: ExpenseDto }).expense;
      }

      const first = await createSubmittedExpense('first');
      const second = await createSubmittedExpense('second');

      const listRes = await getDuplicateReviews(
        new Request(`http://localhost:3000/api/expenses/${second.id}/duplicate-reviews`, {
          headers: { cookie: coord.cookie },
        }),
        { params: Promise.resolve({ id: second.id }) }
      );
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as DuplicateReviewListDto;
      const matchingReview = listBody.reviews.find(
        (r) =>
          (r.attachment.expenseId === first.id && r.candidate.expenseId === second.id) ||
          (r.attachment.expenseId === second.id && r.candidate.expenseId === first.id)
      );
      expect(matchingReview).toBeDefined();
      expect(matchingReview!.signals.map((s) => s.type)).toEqual(
        expect.arrayContaining(['EXACT_SHA256', 'METADATA_MATCH'])
      );
      expect(matchingReview!.resolution).toBe('NEEDS_REVIEW');

      // Coordinator records audited resolution
      const resolveRes = await postResolveDuplicate(
        new Request(`http://localhost:3000/api/duplicate-reviews/${matchingReview!.id}/resolve`, {
          method: 'POST',
          headers: coord.jsonHeaders(),
          body: JSON.stringify({
            version: matchingReview!.version,
            resolution: 'DISMISSED',
            reason: 'Verificat: achiziții separate pentru două ateliere distincte.',
          }),
        }),
        { params: Promise.resolve({ id: matchingReview!.id }) }
      );
      expect(resolveRes.status).toBe(200);
      const resolved = ((await resolveRes.json()) as { review: DuplicateReviewDto }).review;
      expect(resolved.resolution).toBe('DISMISSED');

      const resolveAudits = await client.auditLog.findMany({
        where: { entity: 'DuplicateReview', entityId: matchingReview!.id },
      });
      expect(resolveAudits.length).toBeGreaterThanOrEqual(1);

      // Non-blocking guarantee: Coordinator can still approve the flagged expense cleanly
      const approveRes = await postApprove(
        new Request(`http://localhost:3000/api/expenses/${second.id}/approve`, {
          method: 'POST',
          headers: coord.jsonHeaders(),
          body: JSON.stringify({ version: second.version }),
        }),
        { params: Promise.resolve({ id: second.id }) }
      );
      expect(approveRes.status).toBe(200);
    });

    it('Policy Guard (#36, #37): PROJECT_BUDGETS_ENABLED and ADVANCES_ENABLED remain false by default in code, .env.example, and docker-compose.yml', () => {
      const defaults = getFeatureFlags({});
      expect(defaults.PROJECT_BUDGETS_ENABLED).toBe(false);
      expect(defaults.ADVANCES_ENABLED).toBe(false);
      expect(defaults.OCR_ENABLED).toBe(false);
      expect(defaults.PDF_EXTRACTION_ENABLED).toBe(false);
      expect(defaults.DUPLICATE_REVIEW_ENABLED).toBe(false);
      expect(defaults.AUTO_REDACTION_ENABLED).toBe(false);
      expect(defaults.XLSX_EXPORT_ENABLED).toBe(false);

      expect(() => assertFeatureEnabled('PROJECT_BUDGETS_ENABLED', {})).toThrowError();
      expect(() => assertFeatureEnabled('ADVANCES_ENABLED', {})).toThrowError();

      const envExample = readFileSync(resolve(process.cwd(), '.env.example'), 'utf8');
      expect(envExample).toContain('PROJECT_BUDGETS_ENABLED="false"');
      expect(envExample).toContain('ADVANCES_ENABLED="false"');

      const composeYml = readFileSync(resolve(process.cwd(), 'docker-compose.yml'), 'utf8');
      expect(composeYml).toContain('PROJECT_BUDGETS_ENABLED: "false"');
      expect(composeYml).toContain('ADVANCES_ENABLED: "false"');
    });

    it('Track 1 Addendum — #70 (BP-03): auto-redacts synthetic IBAN + CNP across PNG, JPEG, digital PDF & scanned PDF with 0 recovered chars and Coordinator approval', async () => {
      expect(isValidRomanianCnp(QA_SYNTHETIC_CNP)).toBe(true);
      vi.stubEnv('AUTO_REDACTION_ENABLED', 'true');

      const vol = await loginQaUser(SEED_IDS.users.voluntarCluj);
      const coord = await loginQaUser(SEED_IDS.users.coordinatorCluj);
      const fin = await loginQaUser(SEED_IDS.users.financiarCluj);

      const media = await createAdversarialPiiMedia();
      const formats: ReadonlyArray<{
        readonly label: string;
        readonly bytes: Buffer;
        readonly filename: string;
        readonly mimeType: 'image/png' | 'image/jpeg' | 'application/pdf';
      }> = [
        { label: 'PNG', bytes: media.png, filename: 'pii-test.png', mimeType: 'image/png' },
        { label: 'JPEG', bytes: media.jpegBuf, filename: 'pii-test.jpg', mimeType: 'image/jpeg' },
        {
          label: 'Digital PDF',
          bytes: media.digitalPdf,
          filename: 'pii-digital.pdf',
          mimeType: 'application/pdf',
        },
        {
          label: 'Scanned PDF',
          bytes: media.scannedPdf,
          filename: 'pii-scanned.pdf',
          mimeType: 'application/pdf',
        },
      ];

      for (const item of formats) {
        const cRes = await postExpense(
          new Request('http://localhost:3000/api/expenses', {
            method: 'POST',
            headers: vol.jsonHeaders(),
            body: JSON.stringify({ project: 'ROSPIN_SAT_1', iban: QA_SYNTHETIC_IBAN_AC1 }),
          })
        );
        expect(cRes.status, item.label).toBe(201);
        let exp = ((await cRes.json()) as { expense: ExpenseDto }).expense;
        createdExpenseIds.push(exp.id);

        const lRes = await postLine(
          new Request(`http://localhost:3000/api/expenses/${exp.id}/lines`, {
            method: 'POST',
            headers: vol.jsonHeaders(),
            body: JSON.stringify({
              version: exp.version,
              date: '2026-12-10',
              supplier: 'Papetărie Demo SRL',
              documentType: 'INVOICE',
              documentNumber: `FAC-AR-${item.label.replace(/\s+/g, '')}`,
              amountMinor: 12500,
            }),
          }),
          { params: Promise.resolve({ id: exp.id }) }
        );
        expect(lRes.status, item.label).toBe(201);
        exp = ((await lRes.json()) as { expense: ExpenseDto }).expense;
        const lineId = exp.lines![0]!.id;

        const upRes = await postAttachment(
          new Request(`http://localhost:3000/api/expenses/${exp.id}/lines/${lineId}/attachments`, {
            method: 'POST',
            headers: vol.multipartHeaders(),
            body: makeStandardUploadFormData(exp.version, item.bytes, item.filename, item.mimeType),
          }),
          { params: Promise.resolve({ id: exp.id, lineId }) }
        );
        expect(upRes.status, item.label).toBe(201);
        const upBody = (await upRes.json()) as { expense: ExpenseDto; attachment: AttachmentDto };
        exp = upBody.expense;

        expect(upBody.attachment.sensitivityStatus).toBe('RESTRICTED_SENSITIVE');
        expect(upBody.attachment.classificationSource).toBe('AUTO_OCR_REDACTION');
        expect(upBody.attachment.hasVerifiedRedaction).toBe(true);
        expect(upBody.attachment.autoRedactionStatus).toBe('REDACTED');
        expect(upBody.attachment.autoRedactionDetectedKinds).toEqual(['IBAN', 'CNP']);

        // Original remains strictly FINANCIAR-only with exact uploaded bytes
        const coordOrigRes = await getAttachment(
          new Request(
            `http://localhost:3000/api/attachments/${upBody.attachment.id}?variant=original`,
            {
              headers: { cookie: coord.cookie },
            }
          ),
          { params: Promise.resolve({ id: upBody.attachment.id }) }
        );
        expect(coordOrigRes.status).toBe(403);

        const finOrigRes = await getAttachment(
          new Request(
            `http://localhost:3000/api/attachments/${upBody.attachment.id}?variant=original`,
            {
              headers: { cookie: fin.cookie },
            }
          ),
          { params: Promise.resolve({ id: upBody.attachment.id }) }
        );
        expect(finOrigRes.status).toBe(200);
        expect(sha256Hex(Buffer.from(await finOrigRes.arrayBuffer()))).toBe(sha256Hex(item.bytes));

        // Scoped Coordinator downloads redacted copy and recovers 0 PII chars across raw stream, PDFium, and OCR re-read
        const coordRedRes = await getAttachment(
          new Request(`http://localhost:3000/api/attachments/${upBody.attachment.id}`, {
            headers: { cookie: coord.cookie },
          }),
          { params: Promise.resolve({ id: upBody.attachment.id }) }
        );
        expect(coordRedRes.status).toBe(200);
        const redactedBytes = Buffer.from(await coordRedRes.arrayBuffer());
        await assertIrreversibleZeroRecoveredPii(redactedBytes, item.mimeType);

        // Submit and Coordinator approve cleanly without manual Finance redaction
        const subRes = await postSubmit(
          new Request(`http://localhost:3000/api/expenses/${exp.id}/submit`, {
            method: 'POST',
            headers: vol.jsonHeaders(),
            body: JSON.stringify({ version: exp.version }),
          }),
          { params: Promise.resolve({ id: exp.id }) }
        );
        expect(subRes.status).toBe(200);
        exp = ((await subRes.json()) as { expense: ExpenseDto }).expense;

        const appRes = await postApprove(
          new Request(`http://localhost:3000/api/expenses/${exp.id}/approve`, {
            method: 'POST',
            headers: coord.jsonHeaders(),
            body: JSON.stringify({ version: exp.version }),
          }),
          { params: Promise.resolve({ id: exp.id }) }
        );
        expect(appRes.status).toBe(200);
        expect(((await appRes.json()) as { expense: ExpenseDto }).expense.status).toBe('APPROVED');
      }

      // On-demand POST /api/attachments/:id/auto-redact on an attachment uploaded while flag was off
      vi.stubEnv('AUTO_REDACTION_ENABLED', 'false');
      const offCreate = await postExpense(
        new Request('http://localhost:3000/api/expenses', {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ project: 'ROSPIN_SAT_1', iban: QA_SYNTHETIC_IBAN_AC1 }),
        })
      );
      expect(offCreate.status).toBe(201);
      let offExp = ((await offCreate.json()) as { expense: ExpenseDto }).expense;
      createdExpenseIds.push(offExp.id);
      const offLine = await postLine(
        new Request(`http://localhost:3000/api/expenses/${offExp.id}/lines`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({
            version: offExp.version,
            date: '2026-12-10',
            supplier: 'Papetărie Demo SRL',
            documentType: 'INVOICE',
            documentNumber: 'FAC-ON-DEMAND',
            amountMinor: 12500,
          }),
        }),
        { params: Promise.resolve({ id: offExp.id }) }
      );
      expect(offLine.status).toBe(201);
      offExp = ((await offLine.json()) as { expense: ExpenseDto }).expense;
      const offLineId = offExp.lines![0]!.id;
      const offUp = await postAttachment(
        new Request(
          `http://localhost:3000/api/expenses/${offExp.id}/lines/${offLineId}/attachments`,
          {
            method: 'POST',
            headers: vol.multipartHeaders(),
            body: makeStandardUploadFormData(
              offExp.version,
              media.png,
              'ondemand-pii.png',
              'image/png'
            ),
          }
        ),
        { params: Promise.resolve({ id: offExp.id, lineId: offLineId }) }
      );
      expect(offUp.status).toBe(201);
      const offAtt = ((await offUp.json()) as { attachment: AttachmentDto }).attachment;
      expect(offAtt.autoRedactionStatus).toBe('NONE');

      vi.stubEnv('AUTO_REDACTION_ENABLED', 'true');
      const onDemandRes = await postAutoRedact(
        new Request(`http://localhost:3000/api/attachments/${offAtt.id}/auto-redact`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
        }),
        { params: Promise.resolve({ id: offAtt.id }) }
      );
      expect(onDemandRes.status).toBe(200);
      const onDemandBody = (await onDemandRes.json()) as { attachment: AttachmentDto };
      expect(onDemandBody.attachment.autoRedactionStatus).toBe('REDACTED');
      expect(onDemandBody.attachment.sensitivityStatus).toBe('RESTRICTED_SENSITIVE');
      expect(onDemandBody.attachment.hasVerifiedRedaction).toBe(true);
      expect(onDemandBody.attachment.autoRedactionDetectedKinds).toEqual(['IBAN', 'CNP']);

      const onDemandDownload = await getAttachment(
        new Request(`http://localhost:3000/api/attachments/${offAtt.id}`, {
          headers: { cookie: coord.cookie },
        }),
        { params: Promise.resolve({ id: offAtt.id }) }
      );
      expect(onDemandDownload.status).toBe(200);
      await assertIrreversibleZeroRecoveredPii(
        Buffer.from(await onDemandDownload.arrayBuffer()),
        'image/png'
      );
      expect(getEngineLoad()).toEqual({ active: 0, queued: 0 });
    });

    it('Track 1 Addendum — #71 (BP-01/BP-06/BP-07): finalized v1-rospin-hackathon PDF & XLSX ExpenseLines columns export', async () => {
      vi.stubEnv('XLSX_EXPORT_ENABLED', 'true');
      vi.stubEnv('PROJECT_BUDGETS_ENABLED', 'false');
      vi.stubEnv('ADVANCES_ENABLED', 'false');

      const vol = await loginQaUser(SEED_IDS.users.voluntarCluj);
      const coord = await loginQaUser(SEED_IDS.users.coordinatorCluj);
      const fin = await loginQaUser(SEED_IDS.users.financiarCluj);

      const createRes = await postExpense(
        new Request('http://localhost:3000/api/expenses', {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ project: 'ROSPIN_SAT_1', iban: QA_SYNTHETIC_IBAN_AC1 }),
        })
      );
      expect(createRes.status).toBe(201);
      let expense = ((await createRes.json()) as { expense: ExpenseDto }).expense;
      createdExpenseIds.push(expense.id);

      const line1Res = await postLine(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/lines`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({
            version: expense.version,
            date: '2026-12-10',
            supplier: 'ESA Store GmbH — București & Iași',
            supplierCui: 'DE123456789',
            description: 'Senzori telemetrie ăâîșțȘȚ',
            documentType: 'INVOICE',
            documentNumber: 'INV-71-01',
            originalCurrency: 'EUR',
            originalAmountMinor: 10000,
            exchangeRateMicros: 4_975_000,
            exchangeRateDate: '2026-12-10',
            exchangeRateSource: 'BNR',
          }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(line1Res.status).toBe(201);
      expense = ((await line1Res.json()) as { expense: ExpenseDto }).expense;
      const line1Id = expense.lines![0]!.id;

      const line2Res = await postLine(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/lines`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({
            version: expense.version,
            date: '2026-12-11',
            supplier: 'Papetărie Științifică SRL',
            supplierCui: 'RO12345678',
            description: 'Șuruburi și cabluri',
            documentType: 'FISCAL_RECEIPT',
            documentNumber: 'BF-71-02',
            amountMinor: 10000,
          }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(line2Res.status).toBe(201);
      expense = ((await line2Res.json()) as { expense: ExpenseDto }).expense;
      const line2Id = expense.lines!.find((l) => l.id !== line1Id)!.id;
      expect(expense.totalMinor).toBe(59750);

      const pngBytes = loadQaReceiptFixture('valid-receipt.png');
      for (const [idx, targetLineId] of [line1Id, line2Id].entries()) {
        const upRes = await postAttachment(
          new Request(
            `http://localhost:3000/api/expenses/${expense.id}/lines/${targetLineId}/attachments`,
            {
              method: 'POST',
              headers: vol.multipartHeaders(),
              body: makeStandardUploadFormData(
                expense.version,
                pngBytes,
                `bon-71-${idx + 1}.png`,
                'image/png'
              ),
            }
          ),
          { params: Promise.resolve({ id: expense.id, lineId: targetLineId }) }
        );
        expect(upRes.status).toBe(201);
        expense = ((await upRes.json()) as { expense: ExpenseDto }).expense;
      }

      const sub71Res = await postSubmit(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/submit`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: expense.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(sub71Res.status).toBe(200);
      expense = ((await sub71Res.json()) as { expense: ExpenseDto }).expense;

      const app71Res = await postApprove(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/approve`, {
          method: 'POST',
          headers: coord.jsonHeaders(),
          body: JSON.stringify({ version: expense.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(app71Res.status).toBe(200);
      expense = ((await app71Res.json()) as { expense: ExpenseDto }).expense;

      const ver71Res = await postVerify(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/verify`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: expense.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(ver71Res.status).toBe(200);
      expense = ((await ver71Res.json()) as { expense: ExpenseDto }).expense;

      const prePdfRes = await postGenerateDocument(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/documents`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: expense.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(prePdfRes.status).toBe(201);
      const preDoc = ((await prePdfRes.json()) as { document: ExpenseDocumentRegistryDto })
        .document;

      const pay71Res = await postPay(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/pay`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: expense.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(pay71Res.status).toBe(200);
      expense = ((await pay71Res.json()) as { expense: ExpenseDto }).expense;

      const finalPdfRes = await postGenerateDocument(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/documents`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: expense.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(finalPdfRes.status).toBe(201);
      const finalDoc = ((await finalPdfRes.json()) as { document: ExpenseDocumentRegistryDto })
        .document;
      expect(finalDoc.documentNumber).toBe(preDoc.documentNumber);

      const coordPdfRes = await getDocumentDownload(
        new Request(`http://localhost:3000/api/documents/${finalDoc.id}`, {
          headers: { cookie: coord.cookie },
        }),
        { params: Promise.resolve({ id: finalDoc.id }) }
      );
      expect(coordPdfRes.status).toBe(200);
      const coordPdf = await extractPdfText(new Uint8Array(await coordPdfRes.arrayBuffer()));

      const finPdfRes = await getDocumentDownload(
        new Request(`http://localhost:3000/api/documents/${finalDoc.id}?variant=full`, {
          headers: { cookie: fin.cookie },
        }),
        { params: Promise.resolve({ id: finalDoc.id }) }
      );
      expect(finPdfRes.status).toBe(200);
      const finPdf = await extractPdfText(new Uint8Array(await finPdfRes.arrayBuffer()));

      for (const compact of [
        coordPdf.text.replace(/\s+/g, ' '),
        finPdf.text.replace(/\s+/g, ' '),
      ]) {
        expect(compact).toContain('Asociația Romanian Space Initiative · CIF/CUI 45667935');
        expect(compact).toContain('v1-rospin-hackathon');
        expect(compact).toContain('ROSPIN-SAT-1 (ROSPIN_SAT_1)');
        expect(compact).toContain('CUI/CIF: DE123456789');
        expect(compact).toContain('Senzori telemetrie ăâîșțȘȚ');
        expect(compact).toContain('Sumă valută: 100.00 EUR');
        expect(compact).toContain('Curs: 4.9750 RON/EUR');
        expect(compact).toContain('497.50 RON');
        expect(compact).toContain('597.50 RON');
        for (const ch of ['ă', 'â', 'î', 'ș', 'ț', 'Ș', 'Ț']) {
          expect(compact).toContain(ch);
        }
        expect(compact).not.toContain('ȘABLON PROVIZORIU');
        expect(compact).not.toContain('v0-provisional-bp01');
        expect(compact).not.toContain('BP-01');
      }
      expect(coordPdf.text).toContain(QA_MASKED_IBAN_AC1);
      expect(coordPdf.text).not.toContain(QA_SYNTHETIC_IBAN_AC1);
      expect(finPdf.text).toContain(QA_SYNTHETIC_IBAN_AC1);

      // XLSX export verification
      const month = formatBucharestYearMonth(new Date(expense.paidAt!));
      const xlsxRes = await getReportsExport(
        new Request(
          `http://localhost:3000/api/reports/export?project=ROSPIN_SAT_1&month=${encodeURIComponent(month)}&format=xlsx`,
          { headers: { cookie: fin.cookie } }
        )
      );
      expect(xlsxRes.status).toBe(200);
      expect(xlsxRes.headers.get('cache-control')).toContain('no-store');
      const workbook = read(await xlsxRes.arrayBuffer(), { cellNF: true });
      expect(workbook.SheetNames).toEqual(['Expenses', 'ExpenseLines', 'Definitions']);

      const expenseRows = utils.sheet_to_json(workbook.Sheets.Expenses!, {
        header: 1,
      }) as unknown[][];
      const matchingExpenseRow = expenseRows.find((r) => r[0] === expense.id);
      expect(matchingExpenseRow).toBeDefined();
      expect(matchingExpenseRow).toContain(597.5);

      const lineSheet = workbook.Sheets.ExpenseLines!;
      const lineRows = utils.sheet_to_json(lineSheet, { header: 1 }) as unknown[][];
      expect(lineRows[0]).toEqual([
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

      const eurRowZeroBased = lineRows.findIndex(
        (r) => r[0] === expense.id && r[4] === 'INV-71-01'
      );
      expect(eurRowZeroBased).toBeGreaterThan(0);
      expect(lineRows[eurRowZeroBased]).toEqual([
        expense.id,
        '2026-12-10',
        'ESA Store GmbH — București & Iași',
        'INVOICE',
        'INV-71-01',
        497.5,
        'DE123456789',
        'Senzori telemetrie ăâîșțȘȚ',
        'EUR',
        100,
        4.975,
        '2026-12-10',
      ]);
      const excelRowNum = eurRowZeroBased + 1;
      expect(lineSheet[`J${excelRowNum}`]).toMatchObject({
        t: 'n',
        v: 100,
        w: '100.00',
        z: '0.00',
      });
      expect(lineSheet[`K${excelRowNum}`]).toMatchObject({
        t: 'n',
        v: 4.975,
        w: '4.9750',
        z: '0.0000',
      });

      const ronRow = lineRows.find((r) => r[0] === expense.id && r[4] === 'BF-71-02');
      expect(ronRow).toBeDefined();
      expect(ronRow!.slice(0, 8)).toEqual([
        expense.id,
        '2026-12-11',
        'Papetărie Științifică SRL',
        'FISCAL_RECEIPT',
        'BF-71-02',
        100,
        'RO12345678',
        'Șuruburi și cabluri',
      ]);
      expect(ronRow![8] ?? '').toBe('');
      expect(ronRow![9] ?? '').toBe('');
      expect(ronRow![10] ?? '').toBe('');
      expect(ronRow![11] ?? '').toBe('');

      for (const sheetName of workbook.SheetNames) {
        const sheetRows = utils.sheet_to_json(workbook.Sheets[sheetName]!, { header: 1 });
        expect(JSON.stringify(sheetRows)).not.toContain(QA_SYNTHETIC_IBAN_AC1);
      }
    });

    it('Track 1 Addendum — #72 (G1-12): PostgreSQL BigInt BNR conversion, historical immutability, Finance rate verification & AC-3', async () => {
      const dualFinId = `qa-g1-dualfin-${randomUUID()}`;
      createdUserIds.push(dualFinId);
      await client.user.create({
        data: {
          id: dualFinId,
          email: `${dualFinId}@example.com`,
          name: 'QA Dual Voluntar-Financiar Cluj',
          branch: Branch.CLUJ_NAPOCA,
          roles: {
            create: [
              { id: `qa-role-${randomUUID()}`, role: Role.VOLUNTAR, branch: Branch.CLUJ_NAPOCA },
              { id: `qa-role-${randomUUID()}`, role: Role.FINANCIAR, branch: Branch.CLUJ_NAPOCA },
            ],
          },
        },
      });

      const dualFin = await loginQaUser(dualFinId);
      const coord = await loginQaUser(SEED_IDS.users.coordinatorCluj);
      const fin = await loginQaUser(SEED_IDS.users.financiarCluj);

      const createRes = await postExpense(
        new Request('http://localhost:3000/api/expenses', {
          method: 'POST',
          headers: dualFin.jsonHeaders(),
          body: JSON.stringify({
            project: 'ROSPIN_SAT_1',
            iban: QA_SYNTHETIC_IBAN_AC1,
            lines: [
              {
                date: '2026-12-10',
                supplier: 'ESA Store GmbH',
                supplierCui: 'DE123456789',
                description: 'Half-up BigInt tie test',
                documentType: 'INVOICE',
                documentNumber: 'INV-72-TIE',
                originalCurrency: 'eur',
                originalAmountMinor: 100,
                exchangeRateMicros: 4_955_000,
                exchangeRateDate: '2026-12-10',
                exchangeRateSource: 'BNR_MANUAL',
              },
              {
                date: '2026-12-10',
                supplier: 'Cloud US Corp',
                supplierCui: 'US99887766',
                description: 'Server telemetry',
                documentType: 'INVOICE',
                documentNumber: 'INV-72-USD',
                originalCurrency: 'usd',
                originalAmountMinor: 10_000,
                exchangeRateMicros: 4_600_000,
                exchangeRateDate: '2026-12-10',
                exchangeRateSource: 'BNR_MANUAL',
              },
            ],
          }),
        })
      );
      expect(createRes.status).toBe(201);
      let expense = ((await createRes.json()) as { expense: ExpenseDto }).expense;
      createdExpenseIds.push(expense.id);

      // 100 * 4_955_000 = 495_500_000 -> half-up = 496 bani; 10_000 * 4_600_000 -> 46_000 bani; total = 46_496
      const eurLine = expense.lines!.find((l) => l.documentNumber === 'INV-72-TIE')!;
      const usdLine = expense.lines!.find((l) => l.documentNumber === 'INV-72-USD')!;
      expect(eurLine.originalCurrency).toBe('EUR');
      expect(eurLine.amountMinor).toBe(496);
      expect(usdLine.originalCurrency).toBe('USD');
      expect(usdLine.amountMinor).toBe(46_000);
      expect(expense.totalMinor).toBe(46_496);

      const pngBytes = loadQaReceiptFixture('valid-receipt.png');
      for (const [idx, lineId] of [eurLine.id, usdLine.id].entries()) {
        const upRes = await postAttachment(
          new Request(
            `http://localhost:3000/api/expenses/${expense.id}/lines/${lineId}/attachments`,
            {
              method: 'POST',
              headers: dualFin.multipartHeaders(),
              body: makeStandardUploadFormData(
                expense.version,
                pngBytes,
                `fx-${idx + 1}.png`,
                'image/png'
              ),
            }
          ),
          { params: Promise.resolve({ id: expense.id, lineId }) }
        );
        expect(upRes.status).toBe(201);
        expense = ((await upRes.json()) as { expense: ExpenseDto }).expense;
      }

      // Submit + Approve
      const subRes = await postSubmit(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/submit`, {
          method: 'POST',
          headers: dualFin.jsonHeaders(),
          body: JSON.stringify({ version: expense.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(subRes.status).toBe(200);
      expense = ((await subRes.json()) as { expense: ExpenseDto }).expense;

      const appRes = await postApprove(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/approve`, {
          method: 'POST',
          headers: coord.jsonHeaders(),
          body: JSON.stringify({ version: expense.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(appRes.status).toBe(200);
      expense = ((await appRes.json()) as { expense: ExpenseDto }).expense;

      // Check non-blocking CUI checklist on revisions endpoint with synthetic Extraction row matching attachment SHA-256
      const attId = expense.lines!.find((l) => l.id === eurLine.id)!.attachments![0]!.id;
      await client.receiptExtraction.create({
        data: {
          id: `qa-ocr-cui-${randomUUID()}`,
          attachmentId: attId,
          contentHash: sha256Hex(pngBytes),
          engineVersion: OCR_ENGINE_VERSION,
          parserVersion: RECEIPT_PARSER_VERSION,
          status: 'SUCCEEDED',
          suggestions: {
            supplier: 'ESA Store GmbH',
            documentDate: '2026-12-10',
            documentType: 'INVOICE',
            documentNumber: 'INV-72-TIE',
            amountMinor: 496,
            beneficiaryCui: 'RO 45667935',
            warnings: [],
            evidence: {},
          },
        },
      });
      const revRes = await getExpenseRevisions(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/revisions`, {
          headers: { cookie: fin.cookie },
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(revRes.status).toBe(200);
      const revJson = (await revRes.json()) as {
        checklist: Array<{ code: string; level: string; passed: boolean }>;
      };
      expect(revJson.checklist).toContainEqual({
        code: 'BENEFICIARY_CUI',
        level: 'INFO',
        passed: true,
      });

      // AC-3: Dual-role author + FINANCIAR cannot verify their own exchange rate
      const selfVerifyRes = await postVerifyCurrency(
        new Request(
          `http://localhost:3000/api/expenses/${expense.id}/lines/${eurLine.id}/verify-exchange-rate`,
          {
            method: 'POST',
            headers: dualFin.jsonHeaders(),
            body: JSON.stringify({ version: expense.version }),
          }
        ),
        { params: Promise.resolve({ id: expense.id, lineId: eurLine.id }) }
      );
      expect(selfVerifyRes.status).toBe(403);
      expect(((await selfVerifyRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.SELF_APPROVAL_FORBIDDEN
      );

      // Independent FINANCIAR verifies both foreign-currency lines
      for (const targetLineId of [eurLine.id, usdLine.id]) {
        const verFxRes = await postVerifyCurrency(
          new Request(
            `http://localhost:3000/api/expenses/${expense.id}/lines/${targetLineId}/verify-exchange-rate`,
            {
              method: 'POST',
              headers: fin.jsonHeaders(),
              body: JSON.stringify({ version: expense.version }),
            }
          ),
          { params: Promise.resolve({ id: expense.id, lineId: targetLineId }) }
        );
        expect(verFxRes.status).toBe(200);
        expense = ((await verFxRes.json()) as { expense: ExpenseDto }).expense;
        const verifiedLine = expense.lines!.find((l) => l.id === targetLineId)!;
        expect(verifiedLine.exchangeRateVerifiedById).toBe(SEED_IDS.users.financiarCluj);
        expect(verifiedLine.exchangeRateVerifiedAt).toBeTruthy();
      }
      expect(expense.totalMinor).toBe(46_496);

      const fxAudits = await client.auditLog.findMany({
        where: {
          entity: 'Expense',
          entityId: expense.id,
          action: 'decont.currency_conversion_verified',
        },
      });
      expect(fxAudits).toHaveLength(2);

      // Complete Verify -> Pay and check historical immutability in PostgreSQL
      const ver72Res = await postVerify(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/verify`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: expense.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(ver72Res.status).toBe(200);
      expense = ((await ver72Res.json()) as { expense: ExpenseDto }).expense;

      const pay72Res = await postPay(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/pay`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: expense.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(pay72Res.status).toBe(200);
      expense = ((await pay72Res.json()) as { expense: ExpenseDto }).expense;
      expect(expense.status).toBe('PAID');

      const finalRead = await getExpenseById(
        new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
          headers: { cookie: fin.cookie },
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(finalRead.status).toBe(200);
      const finalExpense = ((await finalRead.json()) as { expense: ExpenseDto }).expense;
      expect(finalExpense.totalMinor).toBe(46_496);
      expect(finalExpense.lines!.find((l) => l.id === eurLine.id)).toMatchObject({
        originalCurrency: 'EUR',
        originalAmountMinor: 100,
        exchangeRateMicros: 4_955_000,
        exchangeRateDate: '2026-12-10',
        exchangeRateSource: 'BNR_MANUAL',
        amountMinor: 496,
        exchangeRateVerifiedById: SEED_IDS.users.financiarCluj,
      });
      expect(finalExpense.lines!.find((l) => l.id === usdLine.id)).toMatchObject({
        originalCurrency: 'USD',
        originalAmountMinor: 10_000,
        exchangeRateMicros: 4_600_000,
        exchangeRateDate: '2026-12-10',
        exchangeRateSource: 'BNR_MANUAL',
        amountMinor: 46_000,
        exchangeRateVerifiedById: SEED_IDS.users.financiarCluj,
      });

      const dbLines = await client.expenseLine.findMany({
        where: { expenseId: expense.id },
      });
      expect(dbLines).toHaveLength(2);
      expect(dbLines.find((l) => l.id === eurLine.id)).toMatchObject({
        originalCurrency: 'EUR',
        originalAmountMinor: 100,
        exchangeRateMicros: 4_955_000,
        amountMinor: 496,
        exchangeRateVerifiedById: SEED_IDS.users.financiarCluj,
      });
      expect(dbLines.find((l) => l.id === usdLine.id)).toMatchObject({
        originalCurrency: 'USD',
        originalAmountMinor: 10_000,
        exchangeRateMicros: 4_600_000,
        amountMinor: 46_000,
        exchangeRateVerifiedById: SEED_IDS.users.financiarCluj,
      });
    });

    it('Track 1 Addendum — #73 (G1-13): official ROSPIN CUI 45667935 reminder, expanded projects & currency UI SSR acceptance', () => {
      const volViewer: ViewerSessionDto = {
        id: 'qa-vol-73',
        email: 'vol73@example.com',
        name: 'QA Voluntar',
        branch: 'CLUJ_NAPOCA',
        roles: [{ role: 'VOLUNTAR', branch: 'CLUJ_NAPOCA' }],
        roleNames: ['VOLUNTAR'],
        volunteerBranches: {
          allowedBranches: ['CLUJ_NAPOCA'],
          autoAssignedBranch: 'CLUJ_NAPOCA',
          requiresSelection: false,
        },
      };
      const finViewer: SharedViewerSessionDto = {
        id: 'qa-fin-73',
        email: 'fin73@example.com',
        name: 'QA Financiar',
        branch: 'CLUJ_NAPOCA',
        roles: [{ role: 'FINANCIAR', branch: 'CLUJ_NAPOCA' }],
        roleNames: ['FINANCIAR'],
        volunteerBranches: {
          allowedBranches: [],
          autoAssignedBranch: null,
          requiresSelection: false,
        },
      };

      for (const locale of ['ro', 'en'] as const) {
        const cuiHtml = renderToStaticMarkup(React.createElement(RospinCuiReminder, { locale }));
        expect(cuiHtml).toContain('Asociația Romanian Space Initiative');
        expect(cuiHtml).toContain('CIF / CUI:');
        expect(cuiHtml).toContain('45667935');
        expect(cuiHtml).not.toContain('#38');
        expect(cuiHtml).not.toContain('pending mentor');

        const newFormHtml = renderWithIntl(
          locale,
          React.createElement(ExpenseFormView, {
            locale,
            initialViewer: volViewer,
            initialExpense: null,
            skipInitialFetch: true,
          })
        );
        expect(newFormHtml).toContain('Asociația Romanian Space Initiative');
        expect(newFormHtml).toContain('45667935');
        expect(G0_DEMO_PROJECTS).toHaveLength(10);
        for (const proj of G0_DEMO_PROJECTS) {
          expect(newFormHtml).toContain(`value="${proj.code}"`);
          expect(newFormHtml).toContain(locale === 'en' ? proj.nameEn : proj.nameRo);
        }
      }

      const fxExpense: ExpenseDto = {
        id: 'qa-exp-73',
        authorId: volViewer.id,
        authorName: volViewer.name,
        project: 'ROSPIN_SAT_1',
        branch: 'CLUJ_NAPOCA',
        status: 'APPROVED',
        iban: QA_SYNTHETIC_IBAN_AC1,
        ibanMasked: QA_MASKED_IBAN_AC1,
        hasIban: true,
        totalMinor: 49_750,
        version: 3,
        expenseContentVersion: 1,
        rejectionReason: null,
        submittedAt: '2026-12-10T10:00:00.000Z',
        approvedAt: '2026-12-11T10:00:00.000Z',
        verifiedAt: null,
        paidAt: null,
        createdAt: '2026-12-10T09:00:00.000Z',
        updatedAt: '2026-12-11T10:00:00.000Z',
        lines: [
          {
            id: 'qa-line-eur-73',
            expenseId: 'qa-exp-73',
            date: '2026-12-10',
            supplier: 'ESA Store GmbH',
            supplierCui: 'DE123456789',
            description: 'Senzori ROSPIN-SAT-1',
            documentType: 'INVOICE',
            documentNumber: 'INV-73',
            amountMinor: 49_750,
            originalCurrency: 'EUR',
            originalAmountMinor: 10_000,
            exchangeRateMicros: 4_975_000,
            exchangeRateDate: '2026-12-10',
            exchangeRateSource: 'BNR_MANUAL',
            exchangeRateVerifiedById: null,
            exchangeRateVerifiedAt: null,
            createdAt: '2026-12-10T09:00:00.000Z',
            updatedAt: '2026-12-10T09:00:00.000Z',
            attachments: [],
          },
        ],
      };

      const draftFormHtml = renderWithIntl(
        'ro',
        React.createElement(ExpenseFormView, {
          locale: 'ro',
          expenseId: fxExpense.id,
          initialViewer: volViewer,
          initialExpense: { ...fxExpense, status: 'DRAFT' } as unknown as VolunteerExpenseDto,
          skipInitialFetch: true,
        })
      );
      expect(draftFormHtml).toContain('497,50 RON');
      expect(draftFormHtml).toContain('data-testid="line-ron-preview-qa-line-eur-73"');
      expect(draftFormHtml).toContain('BNR_MANUAL');

      const detailFinHtml = renderWithIntl(
        'ro',
        React.createElement(ExpenseDetailView, {
          locale: 'ro',
          expenseId: fxExpense.id,
          initialViewer: finViewer,
          initialExpense: fxExpense,
          initialDocuments: [],
        })
      );
      expect(detailFinHtml).toContain('100,00 EUR');
      expect(detailFinHtml).toContain('1 EUR = 4,9750 RON');
      expect(detailFinHtml).toContain('Verifică cursul valutar');
      expect(detailFinHtml).not.toMatch(
        /<button[^>]*\bdisabled(?:=""|\s|>)[^>]*>Verifică cursul valutar<\/button>/
      );

      const registryHtml = renderToStaticMarkup(
        React.createElement(PdfRegistryPanel, {
          locale: 'en',
          expense: { ...fxExpense, status: 'VERIFIED' },
          documents: [],
          isScopedFinance: true,
        })
      );
      expect(registryHtml).toContain('Asociația Romanian Space Initiative');
      expect(registryHtml).toContain('45667935');
      expect(registryHtml).not.toMatch(/BP-01|Provisional layout|pending official/i);
    });
  }
);
