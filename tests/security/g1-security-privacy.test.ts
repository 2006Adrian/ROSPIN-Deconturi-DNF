import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFiumLibrary } from '@hyzyla/pdfium';
import {
  AttachmentAutoRedactionStatus,
  AttachmentSensitivityStatus,
  Branch,
  DocumentGenerationStatus,
  DocumentRevisionKind,
  DocumentType,
  ExpenseStatus,
  PrismaClient,
  Role,
} from '@prisma/client';
import jpeg from 'jpeg-js';
import { NextIntlClientProvider } from 'next-intl';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { PNG } from 'pngjs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { read, utils } from 'xlsx';
import { POST as postAutoRedact } from '@/app/api/attachments/[id]/auto-redact/route';
import { PATCH as patchClassification } from '@/app/api/attachments/[id]/classification/route';
import { POST as postExtract } from '@/app/api/attachments/[id]/extract/route';
import { POST as postRedacted } from '@/app/api/attachments/[id]/redacted/route';
import { GET as getAttachment } from '@/app/api/attachments/[id]/route';
import { GET as getCsrf } from '@/app/api/csrf/route';
import { POST as postResolveDuplicate } from '@/app/api/duplicate-reviews/[id]/resolve/route';
import { POST as postApprove } from '@/app/api/expenses/[id]/approve/route';
import { GET as getDuplicateReviews } from '@/app/api/expenses/[id]/duplicate-reviews/route';
import { POST as postLine } from '@/app/api/expenses/[id]/lines/route';
import { POST as postAttachment } from '@/app/api/expenses/[id]/lines/[lineId]/attachments/route';
import { POST as postVerifyCurrency } from '@/app/api/expenses/[id]/lines/[lineId]/verify-exchange-rate/route';
import { POST as postPay } from '@/app/api/expenses/[id]/pay/route';
import { POST as postSubmit } from '@/app/api/expenses/[id]/submit/route';
import { POST as postVerify } from '@/app/api/expenses/[id]/verify/route';
import { POST as postExpense } from '@/app/api/expenses/route';
import { GET as getReportsExport } from '@/app/api/reports/export/route';
import { ExpenseDetailView } from '@/components/expense-detail/ExpenseDetailView';
import { PdfRegistryPanel } from '@/components/finance/PdfRegistryPanel';
import { RospinCuiReminder } from '@/components/shared/RospinCuiReminder';
import { AttachmentUploader } from '@/components/volunteer/AttachmentUploader';
import { ExpenseFormView } from '@/components/volunteer/ExpenseFormView';
import { LocalDiskStorageProvider } from '@/infrastructure/storage/local-disk-storage.provider';
import type { ClientAttachmentDto, ViewerSessionDto, VolunteerExpenseDto } from '@/lib/client';
import {
  getAttachmentSafeDownloadForVolunteer,
  reviewableAttachments,
} from '@/lib/client/receipt-review';
import { AttachmentService } from '@/modules/attachments/attachment.service';
import { CSRF_HEADER_NAME } from '@/modules/auth/csrf';
import { loadViewerById } from '@/modules/auth/session';
import type { DuplicateReviewListDto } from '@/modules/duplicates/duplicate-review.service';
import { OCR_LIMITS, OcrError, detectPiiOnPages, isValidRomanianCnp } from '@/modules/ocr';
import { getEngineLoad, inspectForRedaction } from '@/modules/ocr/engine';
import { renderExpensePdfPair } from '@/modules/reporting/pdf';
import { ERROR_CODES, G1_ERROR_CODES } from '@/shared/contracts/errors';
import { toExpenseDto } from '@/shared/dto/expense-dto';
import type {
  AttachmentDto,
  ExpenseDto,
  ViewerSessionDto as SharedViewerSessionDto,
} from '@/shared/dto/expense-dto';
import enCatalog from '../../messages/en.json';
import roCatalog from '../../messages/ro.json';
import { SEED_IDS, runSeed } from '../../prisma/seed';
import {
  QA_MASKED_IBAN_SWEEP,
  QA_SYNTHETIC_IBAN_SWEEP,
  createSyntheticPdfWithText,
  loadQaReceiptFixture,
  loginQaUser,
  sha256Hex,
} from '../fixtures/qa/synthetic-receipts';
import { extractPdfText } from '../unit/reporting/pdf/pdf-text-extract';

(globalThis as unknown as { React: typeof React }).React = React;

vi.setConfig({ testTimeout: 90_000 });

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL?.trim());
const describePg = hasDatabaseUrl ? describe : describe.skip;

const QA_SYNTHETIC_IBAN_SWEEP_GROUPED = 'RO88 TEST 0000 0000 0000 8842';
const QA_SYNTHETIC_CNP_SEC = '1900101123457';

async function createAdversarialSecPiiMedia(): Promise<{
  readonly png: Buffer;
  readonly jpegBuf: Buffer;
  readonly digitalPdf: Buffer;
  readonly scannedPdf: Buffer;
}> {
  const digitalDoc = await PDFDocument.create();
  digitalDoc.setTitle(`Secret Metadata ${QA_SYNTHETIC_IBAN_SWEEP}`);
  digitalDoc.setAuthor(`Secret Author ${QA_SYNTHETIC_CNP_SEC}`);
  digitalDoc.setSubject(`Secret Subject ${QA_SYNTHETIC_IBAN_SWEEP}`);
  digitalDoc.setCreator(`Secret Creator ${QA_SYNTHETIC_CNP_SEC}`);
  digitalDoc.setProducer(`Secret Producer ${QA_SYNTHETIC_IBAN_SWEEP}`);
  digitalDoc.setKeywords([QA_SYNTHETIC_IBAN_SWEEP, QA_SYNTHETIC_CNP_SEC]);
  const font = await digitalDoc.embedFont(StandardFonts.Helvetica);
  const page = digitalDoc.addPage([595, 842]);
  const lines = [
    'FACTURA FISCALA',
    'Seria SEC nr. 2026',
    'Furnizor: SECURITATE ADVERSARIAL SRL',
    'CUI: RO9999901017',
    'Data emiterii: 10.12.2026',
    `IBAN: ${QA_SYNTHETIC_IBAN_SWEEP_GROUPED}`,
    `CNP delegat: ${QA_SYNTHETIC_CNP_SEC}`,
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
  scannedDoc.setTitle(`Scanned Secret ${QA_SYNTHETIC_IBAN_SWEEP}`);
  scannedDoc.setAuthor(`Scanned Author ${QA_SYNTHETIC_CNP_SEC}`);
  scannedDoc.setSubject(`Scanned Subject ${QA_SYNTHETIC_IBAN_SWEEP}`);
  const embedded = await scannedDoc.embedPng(png);
  const scanPage = scannedDoc.addPage([width * 0.5, height * 0.5]);
  scanPage.drawImage(embedded, { x: 0, y: 0, width: width * 0.5, height: height * 0.5 });
  const scannedPdf = Buffer.from(await scannedDoc.save());

  return { png, jpegBuf, digitalPdf, scannedPdf };
}

async function assertSecZeroRecoveredPii(
  bytes: Buffer,
  mimeType: 'image/png' | 'image/jpeg' | 'application/pdf'
): Promise<void> {
  const raw = bytes.toString('latin1');
  expect(raw).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);
  expect(raw).not.toContain('RO88 TEST');
  expect(raw).not.toContain(QA_SYNTHETIC_CNP_SEC);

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
    expect(pdfExtracted.decodedStreams).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);
    expect(pdfExtracted.decodedStreams).not.toContain('RO88 TEST');
    expect(pdfExtracted.decodedStreams).not.toContain(QA_SYNTHETIC_CNP_SEC);

    const parsedPdf = await PDFDocument.load(bytes, { updateMetadata: false });
    expect(parsedPdf.getTitle()).toBeUndefined();
    expect(parsedPdf.getAuthor()).toBeUndefined();
    expect(parsedPdf.getSubject()).toBeUndefined();
    expect(parsedPdf.getCreator()).toBeUndefined();
    expect(parsedPdf.getProducer()).toBeUndefined();
    expect(parsedPdf.getKeywords()).toBeUndefined();
  }

  const reRead = await inspectForRedaction(bytes, mimeType);
  expect(reRead).toHaveLength(1);
  const reDetected = detectPiiOnPages(
    reRead.map((p) => ({
      page: p.page,
      pdfWords: p.pdfWords,
      ocrWords: p.ocrWords,
      ocrRotationDegrees: p.ocrRotationDegrees,
    }))
  );
  expect(reDetected.detectedKinds).toEqual([]);
  const compact = reRead
    .flatMap((p) => [...p.pdfWords, ...p.ocrWords])
    .map((w) => w.text)
    .join('')
    .replace(/\s+/g, '');
  // Selective redaction must preserve readable non-PII receipt content (not return a blank page)
  expect(compact.toUpperCase()).toContain('FACTURA');
  expect(compact).toContain('125');
  expect(compact).not.toContain('RO88TEST');
  expect(compact).not.toContain('00008842');
  expect(compact).not.toContain(QA_SYNTHETIC_CNP_SEC);
  expect(compact).not.toContain('1900101');
}

function renderSecWithIntl(locale: 'ro' | 'en', element: React.ReactElement): string {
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
  'G1-08 Track 1 Independent Security & Privacy Gate (OCR E01, Auto-Redaction Fail-Closed, Cross-Branch D2 Isolation, #70-#73 Addendum & IBAN Anti-Leak)',
  () => {
    const client = new PrismaClient();
    const createdExpenseIds: string[] = [];
    const createdUserIds: string[] = [];
    const originalStorageDir = process.env.ATTACHMENTS_STORAGE_DIR;
    let qaStorageDir: string | undefined;
    let suiteStartedAt: Date;

    beforeAll(async () => {
      suiteStartedAt = new Date();
      qaStorageDir = mkdtempSync(join(tmpdir(), 'rospin-qa-g1-sec-'));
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
                ...(attIds.length > 0 ? [{ entity: 'Attachment', entityId: { in: attIds } }] : []),
                ...(dupIds.length > 0
                  ? [{ entity: 'DuplicateReview', entityId: { in: dupIds } }]
                  : []),
                ...(createdUserIds.length > 0 ? [{ actorId: { in: createdUserIds } }] : []),
              ],
            },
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

    it('E01 OCR Privacy + Auto-Redaction Fail-Closed + DB Allowlist Check Constraint (#21, #23, #69)', async () => {
      vi.stubEnv('OCR_ENABLED', 'true');
      vi.stubEnv('PDF_EXTRACTION_ENABLED', 'true');

      const vol = await loginQaUser(SEED_IDS.users.voluntarCluj);
      const coord = await loginQaUser(SEED_IDS.users.coordinatorCluj);
      const fin = await loginQaUser(SEED_IDS.users.financiarCluj);

      const cRes = await postExpense(
        new Request('http://localhost:3000/api/expenses', {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ project: 'ROSDC', iban: QA_SYNTHETIC_IBAN_SWEEP }),
        })
      );
      let expense = ((await cRes.json()) as { expense: ExpenseDto }).expense;
      createdExpenseIds.push(expense.id);

      const lRes = await postLine(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/lines`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({
            version: expense.version,
            date: '2026-12-10',
            supplier: 'Furnizor Securitate SRL',
            documentType: 'INVOICE',
            documentNumber: 'FAC-SEC-01',
            amountMinor: 5000,
          }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expense = ((await lRes.json()) as { expense: ExpenseDto }).expense;
      const secLineId = expense.lines![0]!.id;

      // Upload RESTRICTED_SENSITIVE PDF containing synthetic IBAN
      const sensitivePdf = await createSyntheticPdfWithText([
        'FURNIZOR SECURITATE SRL',
        'FACTURA NR FAC-SEC-01',
        'DATA 10.12.2026',
        `CONT SENSIBIL ${QA_SYNTHETIC_IBAN_SWEEP}`,
        'TOTAL DE PLATA 50,00 LEI',
      ]);
      const restrictedForm = new FormData();
      restrictedForm.append('version', String(expense.version));
      restrictedForm.append('confirmedNoSensitiveData', 'false');
      restrictedForm.append('containsSensitiveData', 'true');
      restrictedForm.append(
        'file',
        new File([new Uint8Array(sensitivePdf)], 'sensitive-iban.pdf', { type: 'application/pdf' })
      );
      const upRestricted = await postAttachment(
        new Request(
          `http://localhost:3000/api/expenses/${expense.id}/lines/${secLineId}/attachments`,
          { method: 'POST', headers: vol.multipartHeaders(), body: restrictedForm }
        ),
        { params: Promise.resolve({ id: expense.id, lineId: secLineId }) }
      );
      expect(upRestricted.status).toBe(201);
      const restrictedJson = (await upRestricted.json()) as {
        expense: ExpenseDto;
        attachment: { id: string };
      };
      expense = restrictedJson.expense;
      const restrictedAttId = restrictedJson.attachment.id;

      // Non-finance OCR on unverified RESTRICTED_SENSITIVE must fail closed with 403 FORBIDDEN
      const blockedExtractRes = await postExtract(
        new Request(`http://localhost:3000/api/attachments/${restrictedAttId}/extract`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
        }),
        { params: Promise.resolve({ id: restrictedAttId }) }
      );
      expect(blockedExtractRes.status).toBe(403);
      expect(((await blockedExtractRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.FORBIDDEN
      );

      // Finance uploads a clean VERIFIED redacted PDF (without the IBAN)
      const cleanRedactedPdf = await createSyntheticPdfWithText([
        'FURNIZOR SECURITATE SRL',
        'FACTURA NR FAC-SEC-01',
        'DATA 10.12.2026',
        'CONT SENSIBIL [REDACTAT]',
        'TOTAL DE PLATA 50,00 LEI',
      ]);
      const redactedForm = new FormData();
      redactedForm.append('verifyRedaction', 'true');
      redactedForm.append(
        'file',
        new File([new Uint8Array(cleanRedactedPdf)], 'clean-redacted.pdf', {
          type: 'application/pdf',
        })
      );
      const redRes = await postRedacted(
        new Request(`http://localhost:3000/api/attachments/${restrictedAttId}/redacted`, {
          method: 'POST',
          headers: fin.multipartHeaders(),
          body: redactedForm,
        }),
        { params: Promise.resolve({ id: restrictedAttId }) }
      );
      expect(redRes.status).toBe(200);

      // Now volunteer OCR reads ONLY the clean verified redacted copy and leaks ZERO IBAN
      const cleanExtractRes = await postExtract(
        new Request(`http://localhost:3000/api/attachments/${restrictedAttId}/extract`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
        }),
        { params: Promise.resolve({ id: restrictedAttId }) }
      );
      expect(cleanExtractRes.status).toBe(200);
      const cleanExtractText = await cleanExtractRes.text();
      expect(cleanExtractText).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);

      const storedExtractions = await client.receiptExtraction.findMany({
        where: { attachmentId: restrictedAttId },
      });
      expect(JSON.stringify(storedExtractions)).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);

      // DB CHECK constraint `Attachment_autoRedactionDetectedKinds_safe` rejects raw PII / invalid tokens
      await expect(
        client.$executeRaw`
          UPDATE "Attachment"
          SET "autoRedactionDetectedKinds" = ${JSON.stringify([QA_SYNTHETIC_IBAN_SWEEP])}::jsonb
          WHERE "id" = ${restrictedAttId}
        `
      ).rejects.toThrow();

      await expect(
        client.$executeRaw`
          UPDATE "Attachment"
          SET "autoRedactionDetectedKinds" = '["IBAN","IBAN"]'::jsonb
          WHERE "id" = ${restrictedAttId}
        `
      ).rejects.toThrow();

      // Valid allowlisted metadata persists cleanly
      await client.$executeRaw`
        UPDATE "Attachment"
        SET "autoRedactionDetectedKinds" = '["IBAN","CNP"]'::jsonb
        WHERE "id" = ${restrictedAttId}
      `;

      // Submit expense, then simulate fail-closed `autoRedactionStatus = FAILED` without verified redaction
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

      await client.attachment.update({
        where: { id: restrictedAttId },
        data: {
          sensitivityStatus: AttachmentSensitivityStatus.STANDARD,
          redactedStorageKey: null,
          redactionVerifiedAt: null,
          autoRedactionStatus: AttachmentAutoRedactionStatus.FAILED,
        },
      });

      // Coordinator approval MUST fail closed (409 ATTACHMENT_REVIEW_REQUIRED) even though sensitivityStatus=STANDARD
      const failClosedApprove = await postApprove(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/approve`, {
          method: 'POST',
          headers: coord.jsonHeaders(),
          body: JSON.stringify({ version: expense.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(failClosedApprove.status).toBe(409);
      expect(((await failClosedApprove.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.ATTACHMENT_REVIEW_REQUIRED
      );

      // Client helpers must also fail closed for FAILED auto-redaction
      const failedClientDto: ClientAttachmentDto = {
        id: restrictedAttId,
        expenseLineId: secLineId,
        originalName: 'sensitive-iban.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 1024,
        sensitivityStatus: 'STANDARD',
        classificationSource: 'UPLOADER_ATTESTATION',
        classifiedAt: null,
        hasVerifiedRedaction: false,
        autoRedactionStatus: 'FAILED',
        autoRedactionDetectedKinds: ['IBAN'],
        createdAt: '2026-12-12T10:00:00.000Z',
        downloadUrl: `/api/attachments/${restrictedAttId}`,
      };
      expect(reviewableAttachments([failedClientDto], true)).toEqual([]);
      expect(getAttachmentSafeDownloadForVolunteer(failedClientDto)).toBeNull();
    });

    it('Gate D2 Cross-Branch & Cross-Volunteer Privacy Isolation + E06 IBAN Rejection on Duplicate Resolution (#22)', async () => {
      vi.stubEnv('DUPLICATE_REVIEW_ENABLED', 'true');

      const volCluj = await loginQaUser(SEED_IDS.users.voluntarCluj);
      const dualCluj = await loginQaUser(SEED_IDS.users.dualVolunteerCoordinatorCluj);
      const volBuc = await loginQaUser(SEED_IDS.users.voluntarGlobal);
      const coordCluj = await loginQaUser(SEED_IDS.users.coordinatorCluj);
      const admin = await loginQaUser(SEED_IDS.users.admin);

      const identicalPng = loadQaReceiptFixture('valid-receipt.png');

      async function createSubmittedWithIdenticalPng(
        session: Awaited<ReturnType<typeof loginQaUser>>,
        tag: string,
        branch?: 'CLUJ_NAPOCA' | 'BUCURESTI'
      ): Promise<ExpenseDto> {
        const cRes = await postExpense(
          new Request('http://localhost:3000/api/expenses', {
            method: 'POST',
            headers: session.jsonHeaders(),
            body: JSON.stringify({
              project: 'ROSDC',
              iban: QA_SYNTHETIC_IBAN_SWEEP,
              ...(branch ? { branch } : {}),
            }),
          })
        );
        let exp = ((await cRes.json()) as { expense: ExpenseDto }).expense;
        createdExpenseIds.push(exp.id);

        const lRes = await postLine(
          new Request(`http://localhost:3000/api/expenses/${exp.id}/lines`, {
            method: 'POST',
            headers: session.jsonHeaders(),
            body: JSON.stringify({
              version: exp.version,
              date: '2026-12-10',
              supplier: 'Izolare Filială SRL',
              documentType: 'FISCAL_RECEIPT',
              documentNumber: 'BF-ISO-777',
              amountMinor: 3300,
            }),
          }),
          { params: Promise.resolve({ id: exp.id }) }
        );
        exp = ((await lRes.json()) as { expense: ExpenseDto }).expense;
        const isoLineId = exp.lines![0]!.id;

        const form = new FormData();
        form.append('version', String(exp.version));
        form.append('confirmedNoSensitiveData', 'true');
        form.append('containsSensitiveData', 'false');
        form.append(
          'file',
          new File([new Uint8Array(identicalPng)], `secret-${tag}.png`, { type: 'image/png' })
        );
        const aRes = await postAttachment(
          new Request(
            `http://localhost:3000/api/expenses/${exp.id}/lines/${isoLineId}/attachments`,
            { method: 'POST', headers: session.multipartHeaders(), body: form }
          ),
          { params: Promise.resolve({ id: exp.id, lineId: isoLineId }) }
        );
        exp = ((await aRes.json()) as { expense: ExpenseDto }).expense;

        const sRes = await postSubmit(
          new Request(`http://localhost:3000/api/expenses/${exp.id}/submit`, {
            method: 'POST',
            headers: session.jsonHeaders(),
            body: JSON.stringify({ version: exp.version }),
          }),
          { params: Promise.resolve({ id: exp.id }) }
        );
        return ((await sRes.json()) as { expense: ExpenseDto }).expense;
      }

      const clujVolExp = await createSubmittedWithIdenticalPng(volCluj, 'cluj-vol');
      const clujOtherAuthorExp = await createSubmittedWithIdenticalPng(dualCluj, 'cluj-other');
      const bucExp = await createSubmittedWithIdenticalPng(volBuc, 'buc-other', 'BUCURESTI');

      // Volunteer in Cluj MUST NOT learn about either Bucharest volunteer's OR another Cluj volunteer's receipt
      const volDupRes = await getDuplicateReviews(
        new Request(`http://localhost:3000/api/expenses/${clujVolExp.id}/duplicate-reviews`, {
          headers: { cookie: volCluj.cookie },
        }),
        { params: Promise.resolve({ id: clujVolExp.id }) }
      );
      expect(volDupRes.status).toBe(200);
      const volDupRaw = await volDupRes.text();
      expect(volDupRaw).not.toContain(clujOtherAuthorExp.id);
      expect(volDupRaw).not.toContain(bucExp.id);
      expect(volDupRaw).not.toContain('secret-buc-other');
      expect(volDupRaw).not.toContain('secret-cluj-other');
      expect(volDupRaw).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);

      // Coordinator in Cluj sees same-branch Cluj match ONLY — NEVER Bucharest expense
      const coordDupRes = await getDuplicateReviews(
        new Request(`http://localhost:3000/api/expenses/${clujVolExp.id}/duplicate-reviews`, {
          headers: { cookie: coordCluj.cookie },
        }),
        { params: Promise.resolve({ id: clujVolExp.id }) }
      );
      expect(coordDupRes.status).toBe(200);
      const coordDupRaw = await coordDupRes.text();
      expect(coordDupRaw).toContain(clujOtherAuthorExp.id);
      expect(coordDupRaw).not.toContain(bucExp.id);
      expect(coordDupRaw).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);

      const coordDupList = JSON.parse(coordDupRaw) as DuplicateReviewListDto;
      const clujPair = coordDupList.reviews.find(
        (r) =>
          (r.attachment.expenseId === clujVolExp.id &&
            r.candidate.expenseId === clujOtherAuthorExp.id) ||
          (r.attachment.expenseId === clujOtherAuthorExp.id &&
            r.candidate.expenseId === clujVolExp.id)
      );
      expect(clujPair).toBeDefined();

      // E06: IBAN inside duplicate resolution reason is rejected (400 SENSITIVE_DATA_FORBIDDEN_IN_TEXT)
      const ibanReasonRes = await postResolveDuplicate(
        new Request(`http://localhost:3000/api/duplicate-reviews/${clujPair!.id}/resolve`, {
          method: 'POST',
          headers: coordCluj.jsonHeaders(),
          body: JSON.stringify({
            version: clujPair!.version,
            resolution: 'DISMISSED',
            reason: `Verificat cu contul ${QA_SYNTHETIC_IBAN_SWEEP}`,
          }),
        }),
        { params: Promise.resolve({ id: clujPair!.id }) }
      );
      expect(ibanReasonRes.status).toBe(400);
      expect(((await ibanReasonRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT
      );

      // RBAC, AC-3 anti-self-resolution & resource-existence masking:
      // - Volunteer cannot resolve or probe a pair involving another author (404 RESOURCE_NOT_FOUND)
      // - Read-only Admin cannot resolve duplicate reviews (403/404 denied)
      // - Dual-role Cluj Coordinator who authored one of the paired expenses is blocked by AC-3 (403 SELF_APPROVAL_FORBIDDEN)
      const volResolveRes = await postResolveDuplicate(
        new Request(`http://localhost:3000/api/duplicate-reviews/${clujPair!.id}/resolve`, {
          method: 'POST',
          headers: volCluj.jsonHeaders(),
          body: JSON.stringify({
            version: clujPair!.version,
            resolution: 'DISMISSED',
            reason: 'Încercare voluntar pe duplicat cu alt autor.',
          }),
        }),
        { params: Promise.resolve({ id: clujPair!.id }) }
      );
      expect(volResolveRes.status).toBe(404);

      const adminResolveRes = await postResolveDuplicate(
        new Request(`http://localhost:3000/api/duplicate-reviews/${clujPair!.id}/resolve`, {
          method: 'POST',
          headers: admin.jsonHeaders(),
          body: JSON.stringify({
            version: clujPair!.version,
            resolution: 'DISMISSED',
            reason: 'Încercare admin read-only de rezolvare duplicat.',
          }),
        }),
        { params: Promise.resolve({ id: clujPair!.id }) }
      );
      expect([403, 404]).toContain(adminResolveRes.status);

      const selfResolveRes = await postResolveDuplicate(
        new Request(`http://localhost:3000/api/duplicate-reviews/${clujPair!.id}/resolve`, {
          method: 'POST',
          headers: dualCluj.jsonHeaders(),
          body: JSON.stringify({
            version: clujPair!.version,
            resolution: 'DISMISSED',
            reason: 'Auto-rezolvare interzisă pentru propriul decont.',
          }),
        }),
        { params: Promise.resolve({ id: clujPair!.id }) }
      );
      expect(selfResolveRes.status).toBe(403);
      expect(((await selfResolveRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.SELF_APPROVAL_FORBIDDEN
      );
    });

    it('G1 Full IBAN Anti-Leak Sweep across #69 DTOs and #23 OCR-first Volunteer SSR HTML (E06, E07)', () => {
      const nonFinanceViewer = {
        id: 'vol-cluj-1',
        email: 'vol@example.com',
        name: 'Voluntar Test',
        branch: 'CLUJ_NAPOCA' as const,
        birthDate: null,
        syntheticParentalConsentRecorded: false,
        roles: [{ role: 'VOLUNTAR' as const, branch: 'CLUJ_NAPOCA' as const }],
        roleNames: ['VOLUNTAR' as const],
        volunteerBranches: {
          allowedBranches: ['CLUJ_NAPOCA' as const],
          autoAssignedBranch: 'CLUJ_NAPOCA' as const,
          requiresSelection: false,
        },
      };

      // #69 DTO masking guard on additive line text fields + non-finance IBAN stripping
      const dto = toExpenseDto(
        {
          id: 'exp-dto-mask',
          authorId: nonFinanceViewer.id,
          project: 'ROSPIN_SAT_1',
          branch: 'CLUJ_NAPOCA',
          status: 'DRAFT',
          iban: QA_SYNTHETIC_IBAN_SWEEP,
          totalMinor: 49750,
          version: 1,
          expenseContentVersion: 1,
          rejectionReason: null,
          submittedAt: null,
          approvedAt: null,
          verifiedAt: null,
          paidAt: null,
          createdAt: new Date('2026-12-12T10:00:00.000Z'),
          updatedAt: new Date('2026-12-12T10:00:00.000Z'),
          lines: [
            {
              id: 'line-dto-mask',
              expenseId: 'exp-dto-mask',
              date: new Date('2026-12-10T00:00:00.000Z'),
              supplier: 'Furnizor Demo SRL',
              supplierCui: `CUI ${QA_SYNTHETIC_IBAN_SWEEP}`,
              description: `Descriere cu ${QA_SYNTHETIC_IBAN_SWEEP}`,
              documentType: 'INVOICE',
              documentNumber: 'FAC-1',
              amountMinor: 49750,
              originalCurrency: 'EUR',
              originalAmountMinor: 10000,
              exchangeRateMicros: 4975000,
              exchangeRateDate: new Date('2026-12-10T00:00:00.000Z'),
              exchangeRateSource: `BNR ${QA_SYNTHETIC_IBAN_SWEEP}`,
              exchangeRateVerifiedById: null,
              exchangeRateVerifiedAt: null,
              createdAt: new Date('2026-12-12T10:00:00.000Z'),
              updatedAt: new Date('2026-12-12T10:00:00.000Z'),
              attachments: [],
            },
          ],
        },
        nonFinanceViewer
      );
      const serializedDto = JSON.stringify(dto);
      expect(serializedDto).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);
      expect(dto.iban).toBeUndefined();

      // #23 OCR-first Volunteer SSR HTML leaks zero full IBAN and zero restricted original URLs
      const volViewer: ViewerSessionDto = nonFinanceViewer;
      const autoRedactedAtt: ClientAttachmentDto = {
        id: 'att-sec-auto',
        expenseLineId: 'line-sec-1',
        originalName: 'bon-auto-redacted.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 2048,
        sensitivityStatus: 'RESTRICTED_SENSITIVE',
        classificationSource: 'AUTO_OCR_REDACTION',
        classifiedAt: '2026-12-12T10:00:00.000Z',
        hasVerifiedRedaction: true,
        autoRedactionStatus: 'REDACTED',
        autoRedactionDetectedKinds: ['IBAN', 'CNP'],
        createdAt: '2026-12-12T10:00:00.000Z',
        downloadUrl: '/api/attachments/att-sec-auto',
      };
      const failedAtt: ClientAttachmentDto = {
        id: 'att-sec-fail',
        expenseLineId: 'line-sec-1',
        originalName: 'bon-fail.png',
        mimeType: 'image/png',
        sizeBytes: 1024,
        sensitivityStatus: 'RESTRICTED_SENSITIVE',
        classificationSource: 'UPLOADER_ATTESTATION',
        classifiedAt: null,
        hasVerifiedRedaction: false,
        autoRedactionStatus: 'FAILED',
        autoRedactionDetectedKinds: ['IBAN'],
        createdAt: '2026-12-12T10:00:00.000Z',
        downloadUrl: '/api/attachments/att-sec-fail',
      };

      const formExpense = {
        id: 'exp-ssr-g1',
        authorId: volViewer.id,
        project: 'ROSPIN_SAT_1',
        branch: 'CLUJ_NAPOCA',
        status: 'DRAFT',
        iban: QA_SYNTHETIC_IBAN_SWEEP,
        ibanMasked: 'RO88 **** 8842',
        hasIban: true,
        totalMinor: 4550,
        version: 1,
        expenseContentVersion: 1,
        rejectionReason: null,
        submittedAt: null,
        approvedAt: null,
        verifiedAt: null,
        paidAt: null,
        createdAt: '2026-12-12T10:00:00.000Z',
        updatedAt: '2026-12-12T10:00:00.000Z',
        lines: [
          {
            id: 'line-sec-1',
            expenseId: 'exp-ssr-g1',
            date: '2026-12-10',
            supplier: 'Papetărie Demo SRL',
            documentType: 'FISCAL_RECEIPT',
            documentNumber: 'BF-01',
            amountMinor: 4550,
            createdAt: '2026-12-12T10:00:00.000Z',
            updatedAt: '2026-12-12T10:00:00.000Z',
            attachments: [autoRedactedAtt, failedAtt],
          },
        ],
      } as unknown as VolunteerExpenseDto;

      const formHtml = renderToStaticMarkup(
        React.createElement(ExpenseFormView, {
          locale: 'ro',
          expenseId: formExpense.id,
          initialViewer: volViewer,
          initialExpense: formExpense,
          skipInitialFetch: true,
          receiptFeatures: { ocr: true, pdf: true, duplicates: true },
        })
      );
      expect(formHtml).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);
      expect(formHtml).toContain('RO88 **** 8842');
      expect(formHtml).toContain('href="/api/attachments/att-sec-auto?variant=redacted"');
      expect(formHtml).not.toContain('href="/api/attachments/att-sec-auto"');
      expect(formHtml).not.toContain('href="/api/attachments/att-sec-fail');

      const uploaderHtml = renderToStaticMarkup(
        React.createElement(AttachmentUploader, {
          locale: 'en',
          expenseId: formExpense.id,
          lineId: 'line-sec-1',
          expenseVersion: 1,
          attachments: [autoRedactedAtt, failedAtt],
          editable: true,
          ocrAutoEnabled: true,
          onChanged: () => undefined,
        })
      );
      expect(uploaderHtml).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);
      expect(uploaderHtml).toContain('Auto-redacted (IBAN, CNP)');
      expect(uploaderHtml).not.toContain('href="/api/attachments/att-sec-fail');
    });

    it('Track 1 Addendum — #70 (BP-03): adversarial byte-level redaction isolation, spoof block & fail-closed on decode/OCR failure', async () => {
      expect(isValidRomanianCnp(QA_SYNTHETIC_CNP_SEC)).toBe(true);
      vi.stubEnv('AUTO_REDACTION_ENABLED', 'true');

      const vol = await loginQaUser(SEED_IDS.users.voluntarCluj);
      const coordCluj = await loginQaUser(SEED_IDS.users.coordinatorCluj);
      const coordBuc = await loginQaUser(SEED_IDS.users.coordinatorBucuresti);
      const finCluj = await loginQaUser(SEED_IDS.users.financiarCluj);

      const media = await createAdversarialSecPiiMedia();
      const mediaCases: ReadonlyArray<{
        readonly label: string;
        readonly bytes: Buffer;
        readonly filename: string;
        readonly mimeType: 'image/png' | 'image/jpeg' | 'application/pdf';
      }> = [
        { label: 'PNG', bytes: media.png, filename: 'adv-sec.png', mimeType: 'image/png' },
        { label: 'JPEG', bytes: media.jpegBuf, filename: 'adv-sec.jpg', mimeType: 'image/jpeg' },
        {
          label: 'Digital PDF',
          bytes: media.digitalPdf,
          filename: 'adv-sec-digital.pdf',
          mimeType: 'application/pdf',
        },
        {
          label: 'Scanned PDF',
          bytes: media.scannedPdf,
          filename: 'adv-sec-scanned.pdf',
          mimeType: 'application/pdf',
        },
      ];

      for (const item of mediaCases) {
        const cRes = await postExpense(
          new Request('http://localhost:3000/api/expenses', {
            method: 'POST',
            headers: vol.jsonHeaders(),
            body: JSON.stringify({ project: 'ROSPIN_SAT_1', iban: QA_SYNTHETIC_IBAN_SWEEP }),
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
              supplier: 'Securitate SRL',
              documentType: 'INVOICE',
              documentNumber: `FAC-SEC-${item.label.replace(/\s+/g, '')}`,
              amountMinor: 12500,
            }),
          }),
          { params: Promise.resolve({ id: exp.id }) }
        );
        expect(lRes.status, item.label).toBe(201);
        exp = ((await lRes.json()) as { expense: ExpenseDto }).expense;
        const lineId = exp.lines![0]!.id;

        // Spoofed multipart classification fields must be rejected (400 VALIDATION_ERROR)
        for (const forbidden of [
          'autoRedactionStatus',
          'autoRedactionDetectedKinds',
          'sensitivityStatus',
        ]) {
          const spoofFd = new FormData();
          spoofFd.append(
            'file',
            new File([new Uint8Array(item.bytes)], item.filename, { type: item.mimeType })
          );
          spoofFd.append('version', String(exp.version));
          spoofFd.append(forbidden, 'REDACTED');
          const spoofRes = await postAttachment(
            new Request(
              `http://localhost:3000/api/expenses/${exp.id}/lines/${lineId}/attachments`,
              {
                method: 'POST',
                headers: vol.multipartHeaders(),
                body: spoofFd,
              }
            ),
            { params: Promise.resolve({ id: exp.id, lineId }) }
          );
          expect(spoofRes.status, `${item.label}:${forbidden}`).toBe(400);
          expect(((await spoofRes.json()) as { error: { code: string } }).error.code).toBe(
            ERROR_CODES.VALIDATION_ERROR
          );
        }

        // Upload with confirmedNoSensitiveData=true -> auto-redaction still overrides to RESTRICTED_SENSITIVE
        const fd = new FormData();
        fd.append(
          'file',
          new File([new Uint8Array(item.bytes)], item.filename, { type: item.mimeType })
        );
        fd.append('version', String(exp.version));
        fd.append('confirmedNoSensitiveData', 'true');
        const upRes = await postAttachment(
          new Request(`http://localhost:3000/api/expenses/${exp.id}/lines/${lineId}/attachments`, {
            method: 'POST',
            headers: vol.multipartHeaders(),
            body: fd,
          }),
          { params: Promise.resolve({ id: exp.id, lineId }) }
        );
        expect(upRes.status, item.label).toBe(201);
        const upBody = (await upRes.json()) as { attachment: AttachmentDto; expense: ExpenseDto };
        const attId = upBody.attachment.id;

        expect(upBody.attachment.sensitivityStatus).toBe('RESTRICTED_SENSITIVE');
        expect(upBody.attachment.autoRedactionStatus).toBe('REDACTED');
        expect(upBody.attachment.autoRedactionDetectedKinds).toEqual(['IBAN', 'CNP']);

        // Original strictly FINANCIAR-only
        expect(
          (
            await getAttachment(
              new Request(`http://localhost:3000/api/attachments/${attId}?variant=original`, {
                headers: { cookie: vol.cookie },
              }),
              { params: Promise.resolve({ id: attId }) }
            )
          ).status
        ).toBe(403);
        expect(
          (
            await getAttachment(
              new Request(`http://localhost:3000/api/attachments/${attId}?variant=original`, {
                headers: { cookie: coordCluj.cookie },
              }),
              { params: Promise.resolve({ id: attId }) }
            )
          ).status
        ).toBe(403);
        expect(
          (
            await getAttachment(
              new Request(`http://localhost:3000/api/attachments/${attId}`, {
                headers: { cookie: coordBuc.cookie },
              }),
              { params: Promise.resolve({ id: attId }) }
            )
          ).status
        ).toBe(404);

        const finOrigRes = await getAttachment(
          new Request(`http://localhost:3000/api/attachments/${attId}?variant=original`, {
            headers: { cookie: finCluj.cookie },
          }),
          { params: Promise.resolve({ id: attId }) }
        );
        expect(finOrigRes.status).toBe(200);
        expect(sha256Hex(Buffer.from(await finOrigRes.arrayBuffer()))).toBe(sha256Hex(item.bytes));

        // Redacted download recovers 0 IBAN/CNP chars
        const coordRedRes = await getAttachment(
          new Request(`http://localhost:3000/api/attachments/${attId}`, {
            headers: { cookie: coordCluj.cookie },
          }),
          { params: Promise.resolve({ id: attId }) }
        );
        expect(coordRedRes.status).toBe(200);
        await assertSecZeroRecoveredPii(
          Buffer.from(await coordRedRes.arrayBuffer()),
          item.mimeType
        );

        // AuditLog contains zero raw PII
        const attAudits = await client.auditLog.findMany({
          where: { entity: 'Attachment', entityId: attId },
        });
        const auditText = JSON.stringify(attAudits);
        expect(auditText).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);
        expect(auditText).not.toContain(QA_SYNTHETIC_CNP_SEC);
      }

      // Fail-closed on corrupt PNG, encrypted PDF, and page-limit overflow PDF + author bypass prevention
      const corruptPng = Buffer.from(media.png.subarray(0, 600));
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
        { label: 'corrupt PNG', bytes: corruptPng, filename: 'corrupt.png', mime: 'image/png' },
        {
          label: 'encrypted PDF',
          bytes: encryptedPdf,
          filename: 'encrypted.pdf',
          mime: 'application/pdf',
        },
        {
          label: 'overflow PDF',
          bytes: overflowPdf,
          filename: 'overflow.pdf',
          mime: 'application/pdf',
        },
      ]) {
        const cRes = await postExpense(
          new Request('http://localhost:3000/api/expenses', {
            method: 'POST',
            headers: vol.jsonHeaders(),
            body: JSON.stringify({ project: 'ROSPIN_SAT_1', iban: QA_SYNTHETIC_IBAN_SWEEP }),
          })
        );
        expect(cRes.status, bad.label).toBe(201);
        let exp = ((await cRes.json()) as { expense: ExpenseDto }).expense;
        createdExpenseIds.push(exp.id);
        const lRes = await postLine(
          new Request(`http://localhost:3000/api/expenses/${exp.id}/lines`, {
            method: 'POST',
            headers: vol.jsonHeaders(),
            body: JSON.stringify({
              version: exp.version,
              date: '2026-12-10',
              supplier: 'FailClosed SRL',
              documentType: 'INVOICE',
              documentNumber: `FAC-FC-${bad.label.replace(/\s+/g, '')}`,
              amountMinor: 5000,
            }),
          }),
          { params: Promise.resolve({ id: exp.id }) }
        );
        expect(lRes.status, bad.label).toBe(201);
        exp = ((await lRes.json()) as { expense: ExpenseDto }).expense;
        const lineId = exp.lines![0]!.id;

        const fd = new FormData();
        fd.append('file', new File([new Uint8Array(bad.bytes)], bad.filename, { type: bad.mime }));
        fd.append('version', String(exp.version));
        fd.append('confirmedNoSensitiveData', 'true');
        const upRes = await postAttachment(
          new Request(`http://localhost:3000/api/expenses/${exp.id}/lines/${lineId}/attachments`, {
            method: 'POST',
            headers: vol.multipartHeaders(),
            body: fd,
          }),
          { params: Promise.resolve({ id: exp.id, lineId }) }
        );
        expect(upRes.status, bad.label).toBe(201);
        const upBody = (await upRes.json()) as { attachment: AttachmentDto; expense: ExpenseDto };
        expect(upBody.attachment.autoRedactionStatus).toBe(AttachmentAutoRedactionStatus.FAILED);
        expect(upBody.attachment.sensitivityStatus).toBe(AttachmentSensitivityStatus.UNCLASSIFIED);
        expect(upBody.attachment.hasVerifiedRedaction).toBe(false);

        // Non-Finance download blocked (403)
        expect(
          (
            await getAttachment(
              new Request(`http://localhost:3000/api/attachments/${upBody.attachment.id}`, {
                headers: { cookie: coordCluj.cookie },
              }),
              { params: Promise.resolve({ id: upBody.attachment.id }) }
            )
          ).status
        ).toBe(403);

        // Author cannot bypass FAILED hold via classification attestation (409 CONFLICT)
        const bypassRes = await patchClassification(
          new Request(
            `http://localhost:3000/api/attachments/${upBody.attachment.id}/classification`,
            {
              method: 'PATCH',
              headers: vol.jsonHeaders(),
              body: JSON.stringify({
                version: upBody.expense.version,
                confirmedNoSensitiveData: true,
              }),
            }
          ),
          { params: Promise.resolve({ id: upBody.attachment.id }) }
        );
        expect(bypassRes.status).toBe(409);
        expect(((await bypassRes.json()) as { error: { code: string } }).error.code).toBe(
          ERROR_CODES.CONFLICT
        );
        const persistedBadAtt = await client.attachment.findUniqueOrThrow({
          where: { id: upBody.attachment.id },
        });
        expect(persistedBadAtt.sensitivityStatus).toBe(AttachmentSensitivityStatus.UNCLASSIFIED);
        expect(persistedBadAtt.autoRedactionStatus).toBe(AttachmentAutoRedactionStatus.FAILED);

        // Submit rejects UNCLASSIFIED/FAILED attachment (422), and defense-in-depth Coordinator approve also blocks (409 ATTACHMENT_REVIEW_REQUIRED)
        const subBadRes = await postSubmit(
          new Request(`http://localhost:3000/api/expenses/${exp.id}/submit`, {
            method: 'POST',
            headers: vol.jsonHeaders(),
            body: JSON.stringify({ version: upBody.expense.version }),
          }),
          { params: Promise.resolve({ id: exp.id }) }
        );
        expect(subBadRes.status, bad.label).toBe(422);

        const submitted = await client.expense.update({
          where: { id: exp.id },
          data: { status: ExpenseStatus.SUBMITTED, submittedAt: new Date(), totalMinor: 5000 },
        });
        const appRes = await postApprove(
          new Request(`http://localhost:3000/api/expenses/${exp.id}/approve`, {
            method: 'POST',
            headers: coordCluj.jsonHeaders(),
            body: JSON.stringify({ version: submitted.version }),
          }),
          { params: Promise.resolve({ id: exp.id }) }
        );
        expect(appRes.status).toBe(409);
        expect(((await appRes.json()) as { error: { code: string } }).error.code).toBe(
          ERROR_CODES.ATTACHMENT_REVIEW_REQUIRED
        );
      }

      // 504 OCR_TIMEOUT via AttachmentService.autoRedact also fails closed, plus route flag/RBAC guards
      const cleanPng = loadQaReceiptFixture('valid-receipt.png');
      const tCreate = await postExpense(
        new Request('http://localhost:3000/api/expenses', {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ project: 'ROSPIN_SAT_1', iban: QA_SYNTHETIC_IBAN_SWEEP }),
        })
      );
      expect(tCreate.status).toBe(201);
      let tExp = ((await tCreate.json()) as { expense: ExpenseDto }).expense;
      createdExpenseIds.push(tExp.id);
      const tLine = await postLine(
        new Request(`http://localhost:3000/api/expenses/${tExp.id}/lines`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({
            version: tExp.version,
            date: '2026-12-10',
            supplier: 'Timeout SRL',
            documentType: 'FISCAL_RECEIPT',
            documentNumber: 'BF-TIMEOUT',
            amountMinor: 1000,
          }),
        }),
        { params: Promise.resolve({ id: tExp.id }) }
      );
      expect(tLine.status).toBe(201);
      tExp = ((await tLine.json()) as { expense: ExpenseDto }).expense;
      const tLineId = tExp.lines![0]!.id;
      const tFd = new FormData();
      tFd.append('file', new File([new Uint8Array(cleanPng)], 'clean.png', { type: 'image/png' }));
      tFd.append('version', String(tExp.version));
      tFd.append('confirmedNoSensitiveData', 'true');
      const tUp = await postAttachment(
        new Request(`http://localhost:3000/api/expenses/${tExp.id}/lines/${tLineId}/attachments`, {
          method: 'POST',
          headers: vol.multipartHeaders(),
          body: tFd,
        }),
        { params: Promise.resolve({ id: tExp.id, lineId: tLineId }) }
      );
      expect(tUp.status).toBe(201);
      const tAttId = ((await tUp.json()) as { attachment: AttachmentDto }).attachment.id;

      // Route flag/CSRF/RBAC guards on POST /api/attachments/:id/auto-redact
      vi.stubEnv('AUTO_REDACTION_ENABLED', 'false');
      const arDisabled = await postAutoRedact(
        new Request(`http://localhost:3000/api/attachments/${tAttId}/auto-redact`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
        }),
        { params: Promise.resolve({ id: tAttId }) }
      );
      expect(arDisabled.status).toBe(403);
      expect(((await arDisabled.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.FEATURE_DISABLED
      );

      vi.stubEnv('AUTO_REDACTION_ENABLED', 'true');
      const arNoCsrf = await postAutoRedact(
        new Request(`http://localhost:3000/api/attachments/${tAttId}/auto-redact`, {
          method: 'POST',
          headers: vol.jsonHeaders(false),
        }),
        { params: Promise.resolve({ id: tAttId }) }
      );
      expect(arNoCsrf.status).toBe(403);
      expect(((await arNoCsrf.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.CSRF_INVALID
      );

      const arOutOfBranch = await postAutoRedact(
        new Request(`http://localhost:3000/api/attachments/${tAttId}/auto-redact`, {
          method: 'POST',
          headers: coordBuc.jsonHeaders(),
        }),
        { params: Promise.resolve({ id: tAttId }) }
      );
      expect(arOutOfBranch.status).toBe(404);
      expect(((await arOutOfBranch.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.RESOURCE_NOT_FOUND
      );

      const arCoordDenied = await postAutoRedact(
        new Request(`http://localhost:3000/api/attachments/${tAttId}/auto-redact`, {
          method: 'POST',
          headers: coordCluj.jsonHeaders(),
        }),
        { params: Promise.resolve({ id: tAttId }) }
      );
      expect(arCoordDenied.status).toBe(403);
      expect(((await arCoordDenied.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.FORBIDDEN
      );

      const finViewer = await loadViewerById(SEED_IDS.users.financiarCluj, client);
      const timeoutSvc = new AttachmentService({
        db: client,
        storage: new LocalDiskStorageProvider({ baseDir: qaStorageDir! }),
        autoRedactor: {
          redact: async () => {
            throw new OcrError('OCR_TIMEOUT');
          },
        },
      });
      await expect(timeoutSvc.autoRedact(finViewer!, tAttId)).rejects.toMatchObject({
        status: 504,
        code: G1_ERROR_CODES.OCR_TIMEOUT,
      });
      const afterTimeout = await client.attachment.findUniqueOrThrow({ where: { id: tAttId } });
      expect(afterTimeout.autoRedactionStatus).toBe(AttachmentAutoRedactionStatus.FAILED);
      expect(afterTimeout.sensitivityStatus).toBe(AttachmentSensitivityStatus.UNCLASSIFIED);
      expect(afterTimeout.redactedStorageKey).toBeNull();
      expect(afterTimeout.redactionVerifiedAt).toBeNull();
      expect(
        (
          await getAttachment(
            new Request(`http://localhost:3000/api/attachments/${tAttId}`, {
              headers: { cookie: coordCluj.cookie },
            }),
            { params: Promise.resolve({ id: tAttId }) }
          )
        ).status
      ).toBe(403);
      expect(getEngineLoad()).toEqual({ active: 0, queued: 0 });
    });

    it('Track 1 Addendum — #71 (BP-01/BP-06/BP-07): PDF redacted stream scrubs accidental IBANs & XLSX enforces RBAC, flag, formula safety & IBAN scrubbing', async () => {
      // 1. PDF redacted variant must scrub IBANs even from line text fields & decoded streams
      const rendered = await renderExpensePdfPair({
        expenseId: `qa-sec-pdf-${randomUUID()}`,
        documentNumber: 'DEC-2026-990071',
        revision: 1,
        kind: DocumentRevisionKind.FINAL,
        statusAtGeneration: DocumentGenerationStatus.PAID,
        expenseRowVersion: 5,
        expenseContentVersion: 1,
        branch: Branch.CLUJ_NAPOCA,
        project: 'ROSPIN_SAT_1',
        authorId: SEED_IDS.users.voluntarCluj,
        authorName: 'Demo Voluntar Cluj',
        iban: QA_SYNTHETIC_IBAN_SWEEP,
        totalMinor: 10_000,
        submittedAt: new Date('2026-12-10T10:00:00.000Z'),
        approvedAt: new Date('2026-12-10T11:00:00.000Z'),
        verifiedAt: new Date('2026-12-10T12:00:00.000Z'),
        paidAt: new Date('2026-12-10T13:00:00.000Z'),
        generatedAt: new Date('2026-12-10T13:05:00.000Z'),
        generatedByName: 'Demo Financiar Cluj',
        lines: [
          {
            date: new Date('2026-12-10T00:00:00.000Z'),
            supplier: `Furnizor ${QA_SYNTHETIC_IBAN_SWEEP} SRL`,
            supplierCui: QA_SYNTHETIC_IBAN_SWEEP,
            description: `Notă cu ${QA_SYNTHETIC_IBAN_SWEEP}`,
            documentType: DocumentType.INVOICE,
            documentNumber: `FAC-${QA_SYNTHETIC_IBAN_SWEEP}`,
            amountMinor: 10_000,
          },
        ],
      });
      const redactedExtracted = await extractPdfText(rendered.redactedPdfBytes);
      expect(redactedExtracted.text).toContain(QA_MASKED_IBAN_SWEEP);
      expect(redactedExtracted.text).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);
      expect(redactedExtracted.decodedStreams).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);
      expect(Buffer.from(rendered.redactedPdfBytes).toString('latin1')).not.toContain(
        QA_SYNTHETIC_IBAN_SWEEP
      );

      // 2. XLSX export RBAC, feature-flag gate, formula neutralization & IBAN scrubbing
      const vol = await loginQaUser(SEED_IDS.users.voluntarCluj);
      const coord = await loginQaUser(SEED_IDS.users.coordinatorCluj);
      const fin = await loginQaUser(SEED_IDS.users.financiarCluj);
      const admin = await loginQaUser(SEED_IDS.users.admin);

      const expId = `qa-sec-xlsx-${randomUUID()}`;
      createdExpenseIds.push(expId);
      const paidAt = new Date('2047-09-15T10:00:00.000Z');
      await client.expense.create({
        data: {
          id: expId,
          authorId: SEED_IDS.users.voluntarCluj,
          project: 'ROSPIN_SAT_1',
          branch: Branch.CLUJ_NAPOCA,
          status: ExpenseStatus.PAID,
          iban: QA_SYNTHETIC_IBAN_SWEEP,
          totalMinor: 59_750,
          version: 5,
          expenseContentVersion: 1,
          submittedAt: new Date('2047-09-10T10:00:00.000Z'),
          approvedAt: new Date('2047-09-11T10:00:00.000Z'),
          verifiedAt: new Date('2047-09-12T10:00:00.000Z'),
          paidAt,
          lines: {
            create: [
              {
                id: `qa-sec-xlsx-l1-${randomUUID()}`,
                date: new Date('2047-09-01T00:00:00.000Z'),
                supplier: '=1+2',
                supplierCui: '+DE123456789',
                description: '=HYPERLINK("http://evil.example")',
                documentType: DocumentType.INVOICE,
                documentNumber: QA_SYNTHETIC_IBAN_SWEEP,
                amountMinor: 49_750,
                originalCurrency: 'EUR',
                originalAmountMinor: 10_000,
                exchangeRateMicros: 4_975_000,
                exchangeRateDate: new Date('2047-09-01T00:00:00.000Z'),
                exchangeRateSource: 'BNR',
              },
              {
                id: `qa-sec-xlsx-l2-${randomUUID()}`,
                date: new Date('2047-09-02T00:00:00.000Z'),
                supplier: 'Furnizor Clean SRL',
                supplierCui: 'RO12345678',
                description: `Cont accidental ${QA_SYNTHETIC_IBAN_SWEEP}`,
                documentType: DocumentType.FISCAL_RECEIPT,
                documentNumber: 'BF-71-SEC',
                amountMinor: 10_000,
              },
            ],
          },
        },
      });

      const xlsxUrl =
        'http://localhost:3000/api/reports/export?month=2047-09&project=ROSPIN_SAT_1&format=xlsx';

      // Disabled flag -> 403 FEATURE_DISABLED
      vi.stubEnv('XLSX_EXPORT_ENABLED', 'false');
      const flagOffRes = await getReportsExport(
        new Request(xlsxUrl, { headers: { cookie: fin.cookie } })
      );
      expect(flagOffRes.status).toBe(403);
      expect(((await flagOffRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.FEATURE_DISABLED
      );

      vi.stubEnv('XLSX_EXPORT_ENABLED', 'true');
      for (const nonFin of [vol, coord, admin]) {
        const deniedRes = await getReportsExport(
          new Request(xlsxUrl, { headers: { cookie: nonFin.cookie } })
        );
        expect(deniedRes.status).toBe(403);
        expect(((await deniedRes.json()) as { error: { code: string } }).error.code).toBe(
          ERROR_CODES.FORBIDDEN
        );
      }

      const okRes = await getReportsExport(
        new Request(xlsxUrl, { headers: { cookie: fin.cookie } })
      );
      expect(okRes.status).toBe(200);
      expect(okRes.headers.get('cache-control')).toContain('no-store');
      const wb = read(await okRes.arrayBuffer(), { cellNF: true });
      expect(wb.SheetNames).toEqual(['Expenses', 'ExpenseLines', 'Definitions']);
      for (const sheetName of wb.SheetNames) {
        const sheetRows = utils.sheet_to_json(wb.Sheets[sheetName]!, { header: 1 });
        expect(JSON.stringify(sheetRows)).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);
      }
      const sheet = wb.Sheets.ExpenseLines!;
      const rows = utils.sheet_to_json(sheet, { header: 1 }) as unknown[][];
      const injIdx = rows.findIndex((r) => r[0] === expId && r[2] === "'=1+2");
      expect(injIdx).toBeGreaterThan(0);
      const excelRow = injIdx + 1;
      expect(sheet[`C${excelRow}`]).toMatchObject({ t: 's', v: "'=1+2" });
      expect(sheet[`C${excelRow}`]!.f).toBeUndefined();
      expect(sheet[`G${excelRow}`]).toMatchObject({ t: 's', v: "'+DE123456789" });
      expect(sheet[`H${excelRow}`]).toMatchObject({
        t: 's',
        v: '\'=HYPERLINK("http://evil.example")',
      });
    });

    it('Track 1 Addendum — #72 (G1-12): FX tampering, E06 IBAN ban, E08 CSRF, E15 scope & AC-3 verify-exchange-rate gate', async () => {
      const dualFinId = `qa-sec-dualfin-${randomUUID()}`;
      const bucFinId = `qa-sec-bucfin-${randomUUID()}`;
      createdUserIds.push(dualFinId, bucFinId);

      await client.user.create({
        data: {
          id: dualFinId,
          email: `${dualFinId}@example.com`,
          name: 'QA Sec Dual Voluntar-Financiar',
          branch: Branch.CLUJ_NAPOCA,
          roles: {
            create: [
              { id: `qa-sec-r-${randomUUID()}`, role: Role.VOLUNTAR, branch: Branch.CLUJ_NAPOCA },
              { id: `qa-sec-r-${randomUUID()}`, role: Role.FINANCIAR, branch: Branch.CLUJ_NAPOCA },
            ],
          },
        },
      });
      await client.user.create({
        data: {
          id: bucFinId,
          email: `${bucFinId}@example.com`,
          name: 'QA Sec Financiar Bucuresti',
          branch: Branch.BUCURESTI,
          roles: {
            create: [
              { id: `qa-sec-r-${randomUUID()}`, role: Role.FINANCIAR, branch: Branch.BUCURESTI },
            ],
          },
        },
      });

      const dualFin = await loginQaUser(dualFinId);
      const bucFin = await loginQaUser(bucFinId);
      const coord = await loginQaUser(SEED_IDS.users.coordinatorCluj);
      const fin = await loginQaUser(SEED_IDS.users.financiarCluj);
      const admin = await loginQaUser(SEED_IDS.users.admin);

      // 1. E06 IBAN rejection in additive line fields (zero IBAN echo)
      for (const badField of [
        { supplierCui: `CUI ${QA_SYNTHETIC_IBAN_SWEEP}` },
        { description: `Descriere ${QA_SYNTHETIC_IBAN_SWEEP}` },
        {
          originalCurrency: 'EUR',
          originalAmountMinor: 10_000,
          exchangeRateMicros: 4_975_000,
          exchangeRateDate: '2026-12-10',
          exchangeRateSource: `BNR ${QA_SYNTHETIC_IBAN_SWEEP}`,
        },
      ]) {
        const res = await postExpense(
          new Request('http://localhost:3000/api/expenses', {
            method: 'POST',
            headers: dualFin.jsonHeaders(),
            body: JSON.stringify({
              project: 'ROSPIN_SAT_1',
              lines: [{ amountMinor: 49_750, ...badField }],
            }),
          })
        );
        expect(res.status).toBe(400);
        const raw = await res.text();
        expect(raw).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);
        expect((JSON.parse(raw) as { error: { code: string } }).error.code).toBe(
          ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT
        );
      }

      // 2. Client-tampered amountMinor alongside foreign currency fails closed (400 VALIDATION_ERROR)
      const tamperRes = await postExpense(
        new Request('http://localhost:3000/api/expenses', {
          method: 'POST',
          headers: dualFin.jsonHeaders(),
          body: JSON.stringify({
            project: 'ROSPIN_SAT_1',
            iban: QA_SYNTHETIC_IBAN_SWEEP,
            lines: [
              {
                date: '2026-12-10',
                supplier: 'ESA Store GmbH',
                documentType: 'INVOICE',
                documentNumber: 'INV-TAMPER',
                amountMinor: 1,
                originalCurrency: 'EUR',
                originalAmountMinor: 10_000,
                exchangeRateMicros: 4_975_000,
                exchangeRateDate: '2026-12-10',
                exchangeRateSource: 'BNR_MANUAL',
              },
            ],
          }),
        })
      );
      expect(tamperRes.status).toBe(400);
      expect(((await tamperRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.VALIDATION_ERROR
      );

      // 3. Create valid foreign-currency expense, attach receipt, submit -> approve
      const cRes = await postExpense(
        new Request('http://localhost:3000/api/expenses', {
          method: 'POST',
          headers: dualFin.jsonHeaders(),
          body: JSON.stringify({
            project: 'ROSPIN_SAT_1',
            iban: QA_SYNTHETIC_IBAN_SWEEP,
            lines: [
              {
                date: '2026-12-10',
                supplier: 'ESA Store GmbH',
                supplierCui: 'DE123456789',
                description: 'Senzori QA',
                documentType: 'INVOICE',
                documentNumber: 'INV-SEC-72',
                originalCurrency: 'EUR',
                originalAmountMinor: 10_000,
                exchangeRateMicros: 4_975_000,
                exchangeRateDate: '2026-12-10',
                exchangeRateSource: 'BNR_MANUAL',
              },
            ],
          }),
        })
      );
      expect(cRes.status).toBe(201);
      let exp = ((await cRes.json()) as { expense: ExpenseDto }).expense;
      createdExpenseIds.push(exp.id);
      const eurLineId = exp.lines![0]!.id;

      const pngBytes = loadQaReceiptFixture('valid-receipt.png');
      const upFd = new FormData();
      upFd.append('version', String(exp.version));
      upFd.append('confirmedNoSensitiveData', 'true');
      upFd.append('containsSensitiveData', 'false');
      upFd.append(
        'file',
        new File([new Uint8Array(pngBytes)], 'fx-sec.png', { type: 'image/png' })
      );
      const upRes = await postAttachment(
        new Request(`http://localhost:3000/api/expenses/${exp.id}/lines/${eurLineId}/attachments`, {
          method: 'POST',
          headers: dualFin.multipartHeaders(),
          body: upFd,
        }),
        { params: Promise.resolve({ id: exp.id, lineId: eurLineId }) }
      );
      expect(upRes.status).toBe(201);
      exp = ((await upRes.json()) as { expense: ExpenseDto }).expense;

      const subSec72 = await postSubmit(
        new Request(`http://localhost:3000/api/expenses/${exp.id}/submit`, {
          method: 'POST',
          headers: dualFin.jsonHeaders(),
          body: JSON.stringify({ version: exp.version }),
        }),
        { params: Promise.resolve({ id: exp.id }) }
      );
      expect(subSec72.status).toBe(200);
      exp = ((await subSec72.json()) as { expense: ExpenseDto }).expense;

      const appSec72 = await postApprove(
        new Request(`http://localhost:3000/api/expenses/${exp.id}/approve`, {
          method: 'POST',
          headers: coord.jsonHeaders(),
          body: JSON.stringify({ version: exp.version }),
        }),
        { params: Promise.resolve({ id: exp.id }) }
      );
      expect(appSec72.status).toBe(200);
      exp = ((await appSec72.json()) as { expense: ExpenseDto }).expense;

      const verifyUrl = `http://localhost:3000/api/expenses/${exp.id}/lines/${eurLineId}/verify-exchange-rate`;

      // E08: Missing CSRF fails BEFORE auth (403 CSRF_INVALID)
      const noCsrfRes = await postVerifyCurrency(
        new Request(verifyUrl, {
          method: 'POST',
          headers: fin.jsonHeaders(false),
          body: JSON.stringify({ version: exp.version }),
        }),
        { params: Promise.resolve({ id: exp.id, lineId: eurLineId }) }
      );
      expect(noCsrfRes.status).toBe(403);
      expect(((await noCsrfRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.CSRF_INVALID
      );

      // E08: Pre-auth CSRF without active session cannot satisfy session-bound CSRF (403 CSRF_INVALID),
      // and untrusted Origin is rejected (403 CSRF_ORIGIN_INVALID) before auth/domain checks.
      const preCsrfRes = await getCsrf(new Request('http://localhost:3000/api/csrf'));
      const setCookies = preCsrfRes.headers.getSetCookie?.() ?? [];
      const csrfCookie = setCookies.map((c) => c.split(';')[0]).join('; ');
      const { token: preToken } = (await preCsrfRes.json()) as { token: string };
      const unauthRes = await postVerifyCurrency(
        new Request(verifyUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: 'http://localhost:3000',
            cookie: csrfCookie,
            [CSRF_HEADER_NAME]: preToken,
          },
          body: JSON.stringify({ version: exp.version }),
        }),
        { params: Promise.resolve({ id: exp.id, lineId: eurLineId }) }
      );
      expect(unauthRes.status).toBe(403);
      expect(((await unauthRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.CSRF_INVALID
      );

      const badOriginRes = await postVerifyCurrency(
        new Request(verifyUrl, {
          method: 'POST',
          headers: {
            ...fin.jsonHeaders(),
            origin: 'https://evil.example',
          },
          body: JSON.stringify({ version: exp.version }),
        }),
        { params: Promise.resolve({ id: exp.id, lineId: eurLineId }) }
      );
      expect(badOriginRes.status).toBe(403);
      expect(((await badOriginRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.CSRF_ORIGIN_INVALID
      );

      // Coordinator & Read-Only Admin -> 403 FORBIDDEN
      for (const nonFin of [coord, admin]) {
        const deniedRes = await postVerifyCurrency(
          new Request(verifyUrl, {
            method: 'POST',
            headers: nonFin.jsonHeaders(),
            body: JSON.stringify({ version: exp.version }),
          }),
          { params: Promise.resolve({ id: exp.id, lineId: eurLineId }) }
        );
        expect(deniedRes.status).toBe(403);
        expect(((await deniedRes.json()) as { error: { code: string } }).error.code).toBe(
          ERROR_CODES.FORBIDDEN
        );
      }

      // E15: Out-of-branch FINANCIAR -> 404 RESOURCE_NOT_FOUND
      const outOfBranchRes = await postVerifyCurrency(
        new Request(verifyUrl, {
          method: 'POST',
          headers: bucFin.jsonHeaders(),
          body: JSON.stringify({ version: exp.version }),
        }),
        { params: Promise.resolve({ id: exp.id, lineId: eurLineId }) }
      );
      expect(outOfBranchRes.status).toBe(404);
      expect(((await outOfBranchRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.RESOURCE_NOT_FOUND
      );

      // AC-3: Dual-role author + FINANCIAR -> 403 SELF_APPROVAL_FORBIDDEN
      const selfRes = await postVerifyCurrency(
        new Request(verifyUrl, {
          method: 'POST',
          headers: dualFin.jsonHeaders(),
          body: JSON.stringify({ version: exp.version }),
        }),
        { params: Promise.resolve({ id: exp.id, lineId: eurLineId }) }
      );
      expect(selfRes.status).toBe(403);
      expect(((await selfRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.SELF_APPROVAL_FORBIDDEN
      );

      // Independent FINANCIAR succeeds (200), then PAID terminal rejects (409 CONFLICT)
      const okVerify = await postVerifyCurrency(
        new Request(verifyUrl, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: exp.version }),
        }),
        { params: Promise.resolve({ id: exp.id, lineId: eurLineId }) }
      );
      expect(okVerify.status).toBe(200);
      exp = ((await okVerify.json()) as { expense: ExpenseDto }).expense;

      const verSec72 = await postVerify(
        new Request(`http://localhost:3000/api/expenses/${exp.id}/verify`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: exp.version }),
        }),
        { params: Promise.resolve({ id: exp.id }) }
      );
      expect(verSec72.status).toBe(200);
      exp = ((await verSec72.json()) as { expense: ExpenseDto }).expense;

      const paySec72 = await postPay(
        new Request(`http://localhost:3000/api/expenses/${exp.id}/pay`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: exp.version }),
        }),
        { params: Promise.resolve({ id: exp.id }) }
      );
      expect(paySec72.status).toBe(200);
      exp = ((await paySec72.json()) as { expense: ExpenseDto }).expense;

      const paidRetryRes = await postVerifyCurrency(
        new Request(verifyUrl, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: exp.version }),
        }),
        { params: Promise.resolve({ id: exp.id, lineId: eurLineId }) }
      );
      expect(paidRetryRes.status).toBe(409);
      expect(((await paidRetryRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.CONFLICT
      );
    });

    it('Track 1 Addendum — #73 (G1-13): SSR privacy guard for AC-3 disabled verify button, Coordinator zero full IBAN & zero provisional placeholders', () => {
      const selfFinViewer: SharedViewerSessionDto = {
        id: 'qa-sec-author-73',
        email: 'self.fin@example.com',
        name: 'QA Self Finance',
        branch: 'CLUJ_NAPOCA',
        roles: [
          { role: 'VOLUNTAR', branch: 'CLUJ_NAPOCA' },
          { role: 'FINANCIAR', branch: 'CLUJ_NAPOCA' },
        ],
        roleNames: ['VOLUNTAR', 'FINANCIAR'],
        volunteerBranches: {
          allowedBranches: ['CLUJ_NAPOCA'],
          autoAssignedBranch: 'CLUJ_NAPOCA',
          requiresSelection: false,
        },
      };
      const coordViewer: SharedViewerSessionDto = {
        id: 'qa-sec-coord-73',
        email: 'coord73@example.com',
        name: 'QA Coord',
        branch: 'CLUJ_NAPOCA',
        roles: [{ role: 'COORDONATOR_FILIALA', branch: 'CLUJ_NAPOCA' }],
        roleNames: ['COORDONATOR_FILIALA'],
        volunteerBranches: {
          allowedBranches: [],
          autoAssignedBranch: null,
          requiresSelection: false,
        },
      };

      const fxExpense: ExpenseDto = {
        id: 'qa-sec-exp-73',
        authorId: selfFinViewer.id,
        authorName: selfFinViewer.name,
        project: 'ROSPIN_SAT_1',
        branch: 'CLUJ_NAPOCA',
        status: 'APPROVED',
        iban: QA_SYNTHETIC_IBAN_SWEEP,
        ibanMasked: QA_MASKED_IBAN_SWEEP,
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
            id: 'qa-sec-line-73',
            expenseId: 'qa-sec-exp-73',
            date: '2026-12-10',
            supplier: 'ESA Store GmbH',
            supplierCui: 'DE123456789',
            description: 'Senzori QA',
            documentType: 'INVOICE',
            documentNumber: 'INV-SEC-73',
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

      const selfFinHtml = renderSecWithIntl(
        'en',
        React.createElement(ExpenseDetailView, {
          locale: 'en',
          expenseId: fxExpense.id,
          initialViewer: selfFinViewer,
          initialExpense: fxExpense,
          initialDocuments: [],
        })
      );
      expect(selfFinHtml).toMatch(/disabled=""[^>]*>Verify exchange rate<\/button>/);

      const coordHtml = renderSecWithIntl(
        'ro',
        React.createElement(ExpenseDetailView, {
          locale: 'ro',
          expenseId: fxExpense.id,
          initialViewer: coordViewer,
          initialExpense: fxExpense,
          initialDocuments: [],
        })
      );
      expect(coordHtml).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);
      expect(coordHtml).toContain(QA_MASKED_IBAN_SWEEP);
      expect(coordHtml).not.toContain('Verifică cursul valutar');

      for (const locale of ['ro', 'en'] as const) {
        const cuiHtml = renderToStaticMarkup(React.createElement(RospinCuiReminder, { locale }));
        expect(cuiHtml).toContain('45667935');
        expect(cuiHtml).not.toContain('#38');

        const regHtml = renderToStaticMarkup(
          React.createElement(PdfRegistryPanel, {
            locale,
            expense: { ...fxExpense, status: 'VERIFIED' },
            documents: [],
            isScopedFinance: false,
          })
        );
        expect(regHtml).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);
        expect(regHtml).not.toMatch(/BP-01|Provisional layout|Layout provizoriu/i);
      }
    });
  }
);
