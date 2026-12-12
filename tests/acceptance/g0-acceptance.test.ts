import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DocumentLifecycleStatus, ExpenseStatus, PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GET as getDocumentDownload } from '@/app/api/documents/[id]/route';
import { GET as getExpenseById, PATCH as patchExpense } from '@/app/api/expenses/[id]/route';
import { POST as postApprove } from '@/app/api/expenses/[id]/approve/route';
import {
  GET as getExpenseDocuments,
  POST as postGenerateDocument,
} from '@/app/api/expenses/[id]/documents/route';
import { POST as postLine } from '@/app/api/expenses/[id]/lines/route';
import { POST as postAttachment } from '@/app/api/expenses/[id]/lines/[lineId]/attachments/route';
import { POST as postPay } from '@/app/api/expenses/[id]/pay/route';
import { POST as postReject } from '@/app/api/expenses/[id]/reject/route';
import { POST as postSubmit } from '@/app/api/expenses/[id]/submit/route';
import { POST as postVerify } from '@/app/api/expenses/[id]/verify/route';
import { POST as postExpense } from '@/app/api/expenses/route';
import { GET as getReportsExport } from '@/app/api/reports/export/route';
import type { ExpenseDocumentRegistryDto } from '@/modules/reporting/pdf';
import { ERROR_CODES } from '@/shared/contracts/errors';
import { checkMinorAccountEligibility } from '@/shared/contracts/minor-eligibility';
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

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL?.trim());
const describePg = hasDatabaseUrl ? describe : describe.skip;

describePg(
  'G0-12 Independent Acceptance Gate (AC-1, AC-2, AC-3, AC-4, E04, E05, E06, E09, E12)',
  () => {
    const client = new PrismaClient();
    const createdExpenseIds: string[] = [];
    const originalStorageDir = process.env.ATTACHMENTS_STORAGE_DIR;
    let qaStorageDir: string;

    beforeAll(async () => {
      qaStorageDir = mkdtempSync(join(tmpdir(), 'rospin-qa-ac-'));
      process.env.ATTACHMENTS_STORAGE_DIR = qaStorageDir;
      await runSeed(client);
    });

    afterAll(async () => {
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

        await client.auditLog.deleteMany({
          where: {
            OR: [
              { entity: 'Expense', entityId: { in: createdExpenseIds } },
              ...(docIds.length > 0
                ? [{ entity: 'ExpenseDocument', entityId: { in: docIds } }]
                : []),
              ...(attIds.length > 0 ? [{ entity: 'Attachment', entityId: { in: attIds } }] : []),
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

      if (originalStorageDir === undefined) {
        delete process.env.ATTACHMENTS_STORAGE_DIR;
      } else {
        process.env.ATTACHMENTS_STORAGE_DIR = originalStorageDir;
      }
      rmSync(qaStorageDir, { recursive: true, force: true });
      await client.$disconnect();
    });

    it('AC-1 + AC-2 + AC-4 + E05 + E12: 45.50 + 104.50 = 150.00 RON -> approve -> verify -> PDF -> pay -> FINAL PDF -> CSV', async () => {
      const vol = await loginQaUser(SEED_IDS.users.voluntarCluj);
      const coord = await loginQaUser(SEED_IDS.users.coordinatorCluj);
      const fin = await loginQaUser(SEED_IDS.users.financiarCluj);
      const admin = await loginQaUser(SEED_IDS.users.admin);

      // E09: Create empty partial DRAFT first
      const createRes = await postExpense(
        new Request('http://localhost:3000/api/expenses', {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({}),
        })
      );
      expect(createRes.status).toBe(201);
      let expense = ((await createRes.json()) as { expense: ExpenseDto }).expense;
      createdExpenseIds.push(expense.id);
      expect(expense.status).toBe('DRAFT');
      expect(expense.totalMinor).toBe(0);

      // E09 negative: incomplete draft cannot be submitted
      const incompleteSubmitRes = await postSubmit(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/submit`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: expense.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(incompleteSubmitRes.status).toBe(422);
      expect(((await incompleteSubmitRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.EXPENSE_INCOMPLETE
      );

      // Fill project + synthetic TEST IBAN
      const patchRes = await patchExpense(
        new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
          method: 'PATCH',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({
            version: expense.version,
            project: 'ROSDC',
            iban: QA_SYNTHETIC_IBAN_AC1,
          }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(patchRes.status).toBe(200);
      expense = ((await patchRes.json()) as { expense: ExpenseDto }).expense;
      // AC-4: Volunteer sees masked IBAN only (full IBAN omitted)
      expect(expense.iban).toBeUndefined();
      expect(expense.ibanMasked).toBe(QA_MASKED_IBAN_AC1);

      // AC-1 Line 1: 45.50 RON (4550 minor units) with Romanian diacritics
      const line1Res = await postLine(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/lines`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({
            version: expense.version,
            date: '2026-12-10',
            supplier: 'Papetărie Știință SRL',
            documentType: 'FISCAL_RECEIPT',
            documentNumber: 'BF-AC1-001',
            amountMinor: 4550,
          }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(line1Res.status).toBe(201);
      expense = ((await line1Res.json()) as { expense: ExpenseDto }).expense;
      expect(expense.totalMinor).toBe(4550);
      const line1Id = expense.lines![0]!.id;

      // Upload STANDARD PNG receipt for Line 1
      const pngBytes = loadQaReceiptFixture('valid-receipt.png');
      const fd1 = new FormData();
      fd1.append(
        'file',
        new File([new Uint8Array(pngBytes)], 'bon-ac1.png', { type: 'image/png' })
      );
      fd1.append('version', String(expense.version));
      fd1.append('confirmedNoSensitiveData', 'true');
      const att1Res = await postAttachment(
        new Request(
          `http://localhost:3000/api/expenses/${expense.id}/lines/${line1Id}/attachments`,
          {
            method: 'POST',
            headers: vol.multipartHeaders(),
            body: fd1,
          }
        ),
        { params: Promise.resolve({ id: expense.id, lineId: line1Id }) }
      );
      expect(att1Res.status).toBe(201);
      expense = ((await att1Res.json()) as { expense: ExpenseDto }).expense;

      // AC-1 Line 2: 104.50 RON (10450 minor units)
      const line2Res = await postLine(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/lines`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({
            version: expense.version,
            date: '2026-12-11',
            supplier: 'Transport Țară Împreună SA',
            documentType: 'INVOICE',
            documentNumber: 'FAC-AC1-002',
            amountMinor: 10450,
          }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(line2Res.status).toBe(201);
      expense = ((await line2Res.json()) as { expense: ExpenseDto }).expense;
      // AC-1 exact integer sum: 45.50 + 104.50 = 150.00 RON (15000 minor units)
      expect(expense.totalMinor).toBe(15000);
      const line2Id = expense.lines!.find((l) => l.id !== line1Id)!.id;

      // Upload STANDARD PDF receipt for Line 2
      const pdfBytes = loadQaReceiptFixture('valid-receipt.pdf');
      const fd2 = new FormData();
      fd2.append(
        'file',
        new File([new Uint8Array(pdfBytes)], 'factura-ac1.pdf', { type: 'application/pdf' })
      );
      fd2.append('version', String(expense.version));
      fd2.append('confirmedNoSensitiveData', 'true');
      const att2Res = await postAttachment(
        new Request(
          `http://localhost:3000/api/expenses/${expense.id}/lines/${line2Id}/attachments`,
          {
            method: 'POST',
            headers: vol.multipartHeaders(),
            body: fd2,
          }
        ),
        { params: Promise.resolve({ id: expense.id, lineId: line2Id }) }
      );
      expect(att2Res.status).toBe(201);
      expense = ((await att2Res.json()) as { expense: ExpenseDto }).expense;

      // Submit (AC-1 complete)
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
      expect(expense.totalMinor).toBe(15000);

      // AC-4 check across roles before payment
      const coordViewRes = await getExpenseById(
        new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
          headers: { cookie: coord.cookie },
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(coordViewRes.status).toBe(200);
      const coordDto = ((await coordViewRes.json()) as { expense: ExpenseDto }).expense;
      expect(coordDto.iban).toBeUndefined();
      expect(coordDto.ibanMasked).toBe(QA_MASKED_IBAN_AC1);

      const adminViewRes = await getExpenseById(
        new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
          headers: { cookie: admin.cookie },
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(adminViewRes.status).toBe(200);
      const adminDto = ((await adminViewRes.json()) as { expense: ExpenseDto }).expense;
      expect(adminDto.iban).toBeUndefined();
      expect(adminDto.ibanMasked).toBe(QA_MASKED_IBAN_AC1);

      const finViewRes = await getExpenseById(
        new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
          headers: { cookie: fin.cookie },
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(finViewRes.status).toBe(200);
      const finDto = ((await finViewRes.json()) as { expense: ExpenseDto }).expense;
      expect(finDto.iban).toBe(QA_SYNTHETIC_IBAN_AC1);

      // AC-2: Coordinator approves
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
      expect(expense.status).toBe('APPROVED');

      // AC-2: Finance verifies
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
      expect(expense.status).toBe('VERIFIED');

      // E05 + E12: Generate numbered PRE_PAYMENT PDF (rev 1) with Romanian diacritics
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
      expect(preDoc.documentNumber).toMatch(/^DEC-\d{4}-\d{6}$/);
      expect(preDoc.revisions[0]?.kind).toBe('PRE_PAYMENT');
      expect(preDoc.revisions[0]?.revision).toBe(1);

      const fullPreDlRes = await getDocumentDownload(
        new Request(`http://localhost:3000/api/documents/${preDoc.id}?variant=full`, {
          headers: { cookie: fin.cookie },
        }),
        { params: Promise.resolve({ id: preDoc.id }) }
      );
      expect(fullPreDlRes.status).toBe(200);
      const fullPreBytes = new Uint8Array(await fullPreDlRes.arrayBuffer());
      const extractedPre = await extractPdfText(fullPreBytes);
      expect(extractedPre.text).toContain(preDoc.documentNumber);
      expect(extractedPre.text).toContain('150.00');
      expect(extractedPre.text).toContain('Papetărie Știință SRL');
      expect(extractedPre.text).toContain('Transport Țară Împreună SA');

      // AC-2: Finance marks PAID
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
      expect(expense.paidAt).toBeTruthy();

      // E05: Requesting current=true on PAID expense before FINAL generation returns 409
      const staleCurrentRes = await getExpenseDocuments(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/documents?current=true`, {
          headers: { cookie: fin.cookie },
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(staleCurrentRes.status).toBe(409);
      expect(((await staleCurrentRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.FINAL_DOCUMENT_NOT_GENERATED
      );

      // E05: Generate FINAL PDF (rev 2 under the SAME documentNumber)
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
      expect(finalDoc.revisions).toHaveLength(2);
      expect(finalDoc.revisions.some((r) => r.revision === 2 && r.kind === 'FINAL')).toBe(true);

      // AC-2: Monthly CSV export includes paid 150.00 RON expense and omits IBAN
      const exportMonth = formatBucharestYearMonth(new Date(expense.paidAt!));
      const csvRes = await getReportsExport(
        new Request(`http://localhost:3000/api/reports/export?project=ROSDC&month=${exportMonth}`, {
          headers: { cookie: fin.cookie },
        })
      );
      expect(csvRes.status).toBe(200);
      expect(csvRes.headers.get('content-type')).toContain('text/csv');
      expect(csvRes.headers.get('cache-control')).toBe('private, no-store');
      const csvText = await csvRes.text();
      expect(csvText).toContain(expense.id);
      expect(csvText).toContain('150.00');
      expect(csvText).not.toContain(QA_SYNTHETIC_IBAN_AC1);
    });

    it('AC-3: dual-role Coordinator-Volunteer cannot approve own expense via direct HTTP with valid cookie + CSRF', async () => {
      const dual = await loginQaUser(SEED_IDS.users.dualVolunteerCoordinatorCluj);
      const before = await client.expense.findUniqueOrThrow({
        where: { id: SEED_IDS.expenses.ac3SelfApproval },
      });
      const beforeAuditCount = await client.auditLog.count({
        where: { entity: 'Expense', entityId: before.id },
      });

      const res = await postApprove(
        new Request(`http://localhost:3000/api/expenses/${before.id}/approve`, {
          method: 'POST',
          headers: dual.jsonHeaders(true),
          body: JSON.stringify({ version: before.version }),
        }),
        { params: Promise.resolve({ id: before.id }) }
      );

      expect(res.status).toBe(403);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe(ERROR_CODES.SELF_APPROVAL_FORBIDDEN);

      const after = await client.expense.findUniqueOrThrow({ where: { id: before.id } });
      const afterAuditCount = await client.auditLog.count({
        where: { entity: 'Expense', entityId: before.id },
      });
      expect(after.status).toBe(ExpenseStatus.SUBMITTED);
      expect(after.version).toBe(before.version);
      expect(afterAuditCount).toBe(beforeAuditCount);
    });

    it('E04 + E05 + E06: minor eligibility, free-text/real IBAN rejection, and VERIFIED->REJECTED PDF VOIDED lifecycle', async () => {
      // E04 minor eligibility check
      const refDate = new Date(Date.UTC(2026, 11, 12));
      expect(
        checkMinorAccountEligibility(new Date(Date.UTC(2011, 5, 15)), false, refDate).allowed
      ).toBe(false);
      expect(
        checkMinorAccountEligibility(new Date(Date.UTC(2011, 5, 15)), true, refDate).allowed
      ).toBe(true);
      expect(
        checkMinorAccountEligibility(new Date(Date.UTC(2009, 5, 15)), false, refDate).allowed
      ).toBe(true);

      const vol = await loginQaUser(SEED_IDS.users.voluntarCluj);
      const coord = await loginQaUser(SEED_IDS.users.coordinatorCluj);
      const fin = await loginQaUser(SEED_IDS.users.financiarCluj);

      const createRes = await postExpense(
        new Request('http://localhost:3000/api/expenses', {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ project: 'MASTERCLASS' }),
        })
      );
      expect(createRes.status).toBe(201);
      let expense = ((await createRes.json()) as { expense: ExpenseDto }).expense;
      createdExpenseIds.push(expense.id);

      // E06 / V1 §4.3: non-synthetic IBAN rejected
      const realIbanRes = await patchExpense(
        new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
          method: 'PATCH',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({
            version: expense.version,
            iban: 'RO49AAAA1B31007593840000',
          }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(realIbanRes.status).toBe(400);

      // E06: IBAN inside free-text rejectionReason rejected with SENSITIVE_DATA_FORBIDDEN_IN_TEXT
      const freeTextIbanRes = await postReject(
        new Request(
          `http://localhost:3000/api/expenses/${SEED_IDS.expenses.ac3SelfApproval}/reject`,
          {
            method: 'POST',
            headers: coord.jsonHeaders(),
            body: JSON.stringify({
              version: 1,
              reason: `Respingere cu cont ${QA_SYNTHETIC_IBAN_AC1}`,
            }),
          }
        ),
        { params: Promise.resolve({ id: SEED_IDS.expenses.ac3SelfApproval }) }
      );
      expect(freeTextIbanRes.status).toBe(400);
      const freeTextErr = (await freeTextIbanRes.json()) as {
        error: { code: string; message: string };
      };
      expect(freeTextErr.error.code).toBe(ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT);
      expect(JSON.stringify(freeTextErr)).not.toContain(QA_SYNTHETIC_IBAN_AC1);

      // Complete expense -> submit -> approve -> verify -> generate PRE_PAYMENT PDF -> reject (VOIDED)
      const okPatch = await patchExpense(
        new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
          method: 'PATCH',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: expense.version, iban: QA_SYNTHETIC_IBAN_AC1 }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expense = ((await okPatch.json()) as { expense: ExpenseDto }).expense;

      const okLine = await postLine(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/lines`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({
            version: expense.version,
            date: '2026-12-10',
            supplier: 'Furnizor E05 SRL',
            documentType: 'FISCAL_RECEIPT',
            documentNumber: 'BF-E05-1',
            amountMinor: 5000,
          }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expense = ((await okLine.json()) as { expense: ExpenseDto }).expense;
      const lineId = expense.lines![0]!.id;

      const pngBytes = loadQaReceiptFixture('valid-receipt.png');
      const fd = new FormData();
      fd.append('file', new File([new Uint8Array(pngBytes)], 'e05.png', { type: 'image/png' }));
      fd.append('version', String(expense.version));
      fd.append('confirmedNoSensitiveData', 'true');
      const attRes = await postAttachment(
        new Request(
          `http://localhost:3000/api/expenses/${expense.id}/lines/${lineId}/attachments`,
          {
            method: 'POST',
            headers: vol.multipartHeaders(),
            body: fd,
          }
        ),
        { params: Promise.resolve({ id: expense.id, lineId }) }
      );
      expense = ((await attRes.json()) as { expense: ExpenseDto }).expense;

      expense = (
        (await (
          await postSubmit(
            new Request(`http://localhost:3000/api/expenses/${expense.id}/submit`, {
              method: 'POST',
              headers: vol.jsonHeaders(),
              body: JSON.stringify({ version: expense.version }),
            }),
            { params: Promise.resolve({ id: expense.id }) }
          )
        ).json()) as { expense: ExpenseDto }
      ).expense;

      expense = (
        (await (
          await postApprove(
            new Request(`http://localhost:3000/api/expenses/${expense.id}/approve`, {
              method: 'POST',
              headers: coord.jsonHeaders(),
              body: JSON.stringify({ version: expense.version }),
            }),
            { params: Promise.resolve({ id: expense.id }) }
          )
        ).json()) as { expense: ExpenseDto }
      ).expense;

      expense = (
        (await (
          await postVerify(
            new Request(`http://localhost:3000/api/expenses/${expense.id}/verify`, {
              method: 'POST',
              headers: fin.jsonHeaders(),
              body: JSON.stringify({ version: expense.version }),
            }),
            { params: Promise.resolve({ id: expense.id }) }
          )
        ).json()) as { expense: ExpenseDto }
      ).expense;

      const firstPdfRes = await postGenerateDocument(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/documents`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: expense.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(firstPdfRes.status).toBe(201);
      const firstDoc = ((await firstPdfRes.json()) as { document: ExpenseDocumentRegistryDto })
        .document;

      // VERIFIED -> REJECTED voids the active PDF
      const rejectRes = await postReject(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/reject`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({
            version: expense.version,
            reason: 'Corecție sumă necesară înainte de plată.',
          }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(rejectRes.status).toBe(200);
      expense = ((await rejectRes.json()) as { expense: ExpenseDto }).expense;

      const voidedRow = await client.expenseDocument.findUniqueOrThrow({
        where: { id: firstDoc.id },
      });
      expect(voidedRow.lifecycleStatus).toBe(DocumentLifecycleStatus.VOIDED);

      // Non-finance cannot download VOIDED PDF; Finance receives watermarked VOIDED PDF
      const volVoidDl = await getDocumentDownload(
        new Request(`http://localhost:3000/api/documents/${firstDoc.id}`, {
          headers: { cookie: vol.cookie },
        }),
        { params: Promise.resolve({ id: firstDoc.id }) }
      );
      expect(volVoidDl.status).toBe(403);

      const finVoidDl = await getDocumentDownload(
        new Request(`http://localhost:3000/api/documents/${firstDoc.id}?variant=full`, {
          headers: { cookie: fin.cookie },
        }),
        { params: Promise.resolve({ id: firstDoc.id }) }
      );
      expect(finVoidDl.status).toBe(200);
      const voidedText = await extractPdfText(new Uint8Array(await finVoidDl.arrayBuffer()));
      expect(voidedText.text).toContain('ANULAT');

      // Resubmit -> approve -> verify -> new sequence number allocated
      expense = (
        (await (
          await postSubmit(
            new Request(`http://localhost:3000/api/expenses/${expense.id}/submit`, {
              method: 'POST',
              headers: vol.jsonHeaders(),
              body: JSON.stringify({ version: expense.version }),
            }),
            { params: Promise.resolve({ id: expense.id }) }
          )
        ).json()) as { expense: ExpenseDto }
      ).expense;

      expense = (
        (await (
          await postApprove(
            new Request(`http://localhost:3000/api/expenses/${expense.id}/approve`, {
              method: 'POST',
              headers: coord.jsonHeaders(),
              body: JSON.stringify({ version: expense.version }),
            }),
            { params: Promise.resolve({ id: expense.id }) }
          )
        ).json()) as { expense: ExpenseDto }
      ).expense;

      expense = (
        (await (
          await postVerify(
            new Request(`http://localhost:3000/api/expenses/${expense.id}/verify`, {
              method: 'POST',
              headers: fin.jsonHeaders(),
              body: JSON.stringify({ version: expense.version }),
            }),
            { params: Promise.resolve({ id: expense.id }) }
          )
        ).json()) as { expense: ExpenseDto }
      ).expense;

      const secondPdfRes = await postGenerateDocument(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/documents`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: expense.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(secondPdfRes.status).toBe(201);
      const secondDoc = ((await secondPdfRes.json()) as { document: ExpenseDocumentRegistryDto })
        .document;
      expect(secondDoc.documentNumber).not.toBe(firstDoc.documentNumber);
    });
  }
);
