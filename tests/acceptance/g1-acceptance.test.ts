import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { POST as postExtract } from '@/app/api/attachments/[id]/extract/route';
import { POST as postResolveDuplicate } from '@/app/api/duplicate-reviews/[id]/resolve/route';
import { GET as getDocumentDownload } from '@/app/api/documents/[id]/route';
import { GET as getExpenseById, PATCH as patchExpense } from '@/app/api/expenses/[id]/route';
import { POST as postApprove } from '@/app/api/expenses/[id]/approve/route';
import { POST as postGenerateDocument } from '@/app/api/expenses/[id]/documents/route';
import { GET as getDuplicateReviews } from '@/app/api/expenses/[id]/duplicate-reviews/route';
import { POST as postLine } from '@/app/api/expenses/[id]/lines/route';
import { POST as postAttachment } from '@/app/api/expenses/[id]/lines/[lineId]/attachments/route';
import { POST as postPay } from '@/app/api/expenses/[id]/pay/route';
import { POST as postSubmit } from '@/app/api/expenses/[id]/submit/route';
import { POST as postVerify } from '@/app/api/expenses/[id]/verify/route';
import { POST as postExpense } from '@/app/api/expenses/route';
import { GET as getReportsExport } from '@/app/api/reports/export/route';
import {
  mergeOcrSuggestionsRespectingUserEdits,
  snapshotReceiptDraft,
} from '@/lib/client/receipt-review';
import type {
  DuplicateReviewDto,
  DuplicateReviewListDto,
} from '@/modules/duplicates/duplicate-review.service';
import { OCR_ENGINE_VERSION, RECEIPT_PARSER_VERSION } from '@/modules/ocr';
import type { ExpenseDocumentRegistryDto } from '@/modules/reporting/pdf';
import { ERROR_CODES } from '@/shared/contracts/errors';
import { assertFeatureEnabled, getFeatureFlags } from '@/shared/contracts/feature-flags';
import type { ReceiptExtractionV2 } from '@/shared/contracts/ocr';
import { isValidG0ProjectCode } from '@/shared/contracts/projects';
import type { ExpenseDto } from '@/shared/dto/expense-dto';
import { SEED_IDS, runSeed } from '../../prisma/seed';
import {
  QA_MASKED_IBAN_AC1,
  QA_SYNTHETIC_IBAN_AC1,
  formatBucharestYearMonth,
  loadQaReceiptFixture,
  loginQaUser,
} from '../fixtures/qa/synthetic-receipts';
import { extractPdfText } from '../unit/reporting/pdf/pdf-text-extract';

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

describePg(
  'G1-08 Track 1 Independent Acceptance Gate (REG-01/REG-02, Gate O2, Gate D2, #69 Catalog & Policy Guard)',
  () => {
    const client = new PrismaClient();
    const createdExpenseIds: string[] = [];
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
      vi.unstubAllEnvs();
      if (qaStorageDir) {
        process.env.ATTACHMENTS_STORAGE_DIR = qaStorageDir;
      }
    });

    afterAll(async () => {
      try {
        if (createdExpenseIds.length > 0) {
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
      const coordPdfText = await extractPdfText(Buffer.from(await coordPdfRes.arrayBuffer()));
      expect(coordPdfText).not.toContain(QA_SYNTHETIC_IBAN_AC1);

      // Monthly CSV export includes ROSPIN_SAT_1 paid expense and omits IBAN
      const month = formatBucharestYearMonth(new Date());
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

      expect(() => assertFeatureEnabled('PROJECT_BUDGETS_ENABLED', {})).toThrowError();
      expect(() => assertFeatureEnabled('ADVANCES_ENABLED', {})).toThrowError();

      const envExample = readFileSync(resolve(process.cwd(), '.env.example'), 'utf8');
      expect(envExample).toContain('PROJECT_BUDGETS_ENABLED="false"');
      expect(envExample).toContain('ADVANCES_ENABLED="false"');

      const composeYml = readFileSync(resolve(process.cwd(), 'docker-compose.yml'), 'utf8');
      expect(composeYml).toContain('PROJECT_BUDGETS_ENABLED: "false"');
      expect(composeYml).toContain('ADVANCES_ENABLED: "false"');
    });
  }
);
