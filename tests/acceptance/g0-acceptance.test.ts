import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DocumentLifecycleStatus, ExpenseStatus, PrismaClient } from '@prisma/client';
import { NextIntlClientProvider } from 'next-intl';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import enCatalog from '../../messages/en.json';
import roCatalog from '../../messages/ro.json';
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
import { CoordinatorInboxView } from '@/components/coordinator/CoordinatorInboxView';
import { ExpenseDetailView } from '@/components/expense-detail/ExpenseDetailView';
import type { ExpenseDocumentRegistryDto } from '@/modules/reporting/pdf';
import { ERROR_CODES } from '@/shared/contracts/errors';
import { checkMinorAccountEligibility } from '@/shared/contracts/minor-eligibility';
import type { ExpenseDto, ViewerSessionDto } from '@/shared/dto/expense-dto';
import { SEED_IDS, runSeed } from '../../prisma/seed';
import {
  QA_MASKED_IBAN_AC1,
  QA_MASKED_IBAN_MULTI,
  QA_SYNTHETIC_IBAN_AC1,
  QA_SYNTHETIC_IBAN_MULTI,
  formatBucharestYearMonth,
  loadQaReceiptFixture,
  loginQaUser,
  logoutQaUser,
  sha256Hex,
} from '../fixtures/qa/synthetic-receipts';
import { extractPdfText } from '../unit/reporting/pdf/pdf-text-extract';

// Classic JSX transform compatibility under Vitest when tsconfig.json uses jsx: "preserve"
(globalThis as unknown as { React: typeof React }).React = React;

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL?.trim());
const describePg = hasDatabaseUrl ? describe : describe.skip;

function renderLocalized(locale: 'ro' | 'en', element: React.ReactElement): string {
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
  'G0-12 Independent Acceptance Gate (AC-1, AC-2, AC-3, AC-4, E04, E05, E06, E07, E09, E12, E15)',
  () => {
    const client = new PrismaClient();
    const createdExpenseIds: string[] = [];
    const originalStorageDir = process.env.ATTACHMENTS_STORAGE_DIR;
    let qaStorageDir: string | undefined;
    let suiteStartedAt: Date;

    beforeAll(async () => {
      suiteStartedAt = new Date();
      qaStorageDir = mkdtempSync(join(tmpdir(), 'rospin-qa-ac-'));
      process.env.ATTACHMENTS_STORAGE_DIR = qaStorageDir;
      await runSeed(client);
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

        // Remove Report export audit rows emitted by this test suite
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

    it('AC-1 + AC-2 + AC-4 + E05 + E12: 45.50 + 104.50 = 150.00 RON -> approve -> verify -> PDF -> pay -> FINAL PDF -> CSV & terminal PAID', async () => {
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

      // E05 §6.2: Repeated generate in same status returns 200 without renumbering or duplicating revision
      const prePdfRepeatRes = await postGenerateDocument(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/documents`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: expense.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(prePdfRepeatRes.status).toBe(200);
      const preDocRepeat = (
        (await prePdfRepeatRes.json()) as { document: ExpenseDocumentRegistryDto }
      ).document;
      expect(preDocRepeat.documentNumber).toBe(preDoc.documentNumber);
      expect(preDocRepeat.revisions).toHaveLength(1);

      // E05 §6.5: Re-download returns byte-identical archived bytes & identical SHA-256
      const fullPreDlRes1 = await getDocumentDownload(
        new Request(`http://localhost:3000/api/documents/${preDoc.id}?variant=full`, {
          headers: { cookie: fin.cookie },
        }),
        { params: Promise.resolve({ id: preDoc.id }) }
      );
      expect(fullPreDlRes1.status).toBe(200);
      const fullPreBytes1 = new Uint8Array(await fullPreDlRes1.arrayBuffer());

      const fullPreDlRes2 = await getDocumentDownload(
        new Request(`http://localhost:3000/api/documents/${preDoc.id}?variant=full`, {
          headers: { cookie: fin.cookie },
        }),
        { params: Promise.resolve({ id: preDoc.id }) }
      );
      expect(fullPreDlRes2.status).toBe(200);
      const fullPreBytes2 = new Uint8Array(await fullPreDlRes2.arrayBuffer());
      expect(sha256Hex(fullPreBytes2)).toBe(sha256Hex(fullPreBytes1));

      const extractedPre = await extractPdfText(fullPreBytes1);
      expect(extractedPre.text).toContain(preDoc.documentNumber);
      expect(extractedPre.text).toContain('150.00');
      expect(extractedPre.text).toContain(QA_SYNTHETIC_IBAN_AC1);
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

      // V1 §5 / E05 §6.3: PAID is terminal — cannot reject or edit after payment
      const rejectPaidRes = await postReject(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/reject`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({
            version: expense.version,
            reason: 'Încercare nepermisă de respingere după plată.',
          }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(rejectPaidRes.status).toBe(409);

      const editPaidRes = await patchExpense(
        new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
          method: 'PATCH',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: expense.version, project: 'MASTERCLASS' }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(editPaidRes.status).toBe(409);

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

      // AC-2: Monthly CSV export is FINANCIAR-only, includes PAID 150.00 RON expense, excludes unpaid, omits IBAN
      const exportMonth = formatBucharestYearMonth(new Date(expense.paidAt!));
      for (const nonFin of [vol, coord, admin]) {
        const deniedCsv = await getReportsExport(
          new Request(
            `http://localhost:3000/api/reports/export?project=ROSDC&month=${exportMonth}`,
            { headers: { cookie: nonFin.cookie } }
          )
        );
        expect(deniedCsv.status).toBe(403);
        expect(((await deniedCsv.json()) as { error: { code: string } }).error.code).toBe(
          ERROR_CODES.FORBIDDEN
        );
      }

      const csvRes = await getReportsExport(
        new Request(`http://localhost:3000/api/reports/export?project=ROSDC&month=${exportMonth}`, {
          headers: { cookie: fin.cookie },
        })
      );
      expect(csvRes.status).toBe(200);
      expect(csvRes.headers.get('content-type')).toContain('text/csv');
      expect(csvRes.headers.get('cache-control')).toBe('private, no-store');
      expect(csvRes.headers.get('x-content-type-options')).toBe('nosniff');
      const csvText = await csvRes.text();
      const csvHeaderLine = csvText.split(/\r?\n/)[0] ?? '';
      expect(csvHeaderLine.toLowerCase()).not.toContain('iban');
      expect(csvText).toContain(expense.id);
      expect(csvText).toContain('150.00');
      expect(csvText).not.toContain(SEED_IDS.expenses.ac3SelfApproval);
      expect(csvText).not.toContain(QA_SYNTHETIC_IBAN_AC1);
    });

    it('AC-3 (UI + direct HTTP): dual-role Coordinator-Volunteer cannot approve or reject own expense, and UI blocks self-approval in RO & EN', async () => {
      const dual = await loginQaUser(SEED_IDS.users.dualVolunteerCoordinatorCluj);
      const before = await client.expense.findUniqueOrThrow({
        where: { id: SEED_IDS.expenses.ac3SelfApproval },
      });
      const beforeAuditCount = await client.auditLog.count({
        where: { entity: 'Expense', entityId: before.id },
      });

      // 1. Direct HTTP self-approve with valid cookie + CSRF -> 403 SELF_APPROVAL_FORBIDDEN
      const approveRes = await postApprove(
        new Request(`http://localhost:3000/api/expenses/${before.id}/approve`, {
          method: 'POST',
          headers: dual.jsonHeaders(true),
          body: JSON.stringify({ version: before.version }),
        }),
        { params: Promise.resolve({ id: before.id }) }
      );
      expect(approveRes.status).toBe(403);
      expect(((await approveRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.SELF_APPROVAL_FORBIDDEN
      );

      // 2. Direct HTTP self-reject with valid cookie + CSRF -> 403 SELF_APPROVAL_FORBIDDEN
      const rejectRes = await postReject(
        new Request(`http://localhost:3000/api/expenses/${before.id}/reject`, {
          method: 'POST',
          headers: dual.jsonHeaders(true),
          body: JSON.stringify({
            version: before.version,
            reason: 'Încercare auto-respingere nepermisă AC-3.',
          }),
        }),
        { params: Promise.resolve({ id: before.id }) }
      );
      expect(rejectRes.status).toBe(403);
      expect(((await rejectRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.SELF_APPROVAL_FORBIDDEN
      );

      // Status, version, and AuditLog count are strictly unchanged
      const after = await client.expense.findUniqueOrThrow({ where: { id: before.id } });
      const afterAuditCount = await client.auditLog.count({
        where: { entity: 'Expense', entityId: before.id },
      });
      expect(after.status).toBe(ExpenseStatus.SUBMITTED);
      expect(after.version).toBe(before.version);
      expect(afterAuditCount).toBe(beforeAuditCount);

      // 3. UI verification (RO + EN): CoordinatorInboxView & ExpenseDetailView show self-approval notice & disable approve
      const ownDtoRes = await getExpenseById(
        new Request(`http://localhost:3000/api/expenses/${before.id}`, {
          headers: { cookie: dual.cookie },
        }),
        { params: Promise.resolve({ id: before.id }) }
      );
      expect(ownDtoRes.status).toBe(200);
      const ownDto = ((await ownDtoRes.json()) as { expense: ExpenseDto }).expense;
      expect(ownDto.iban).toBeUndefined();

      const dualViewer: ViewerSessionDto = {
        id: SEED_IDS.users.dualVolunteerCoordinatorCluj,
        email: 'dual.coord.voluntar@example.com',
        name: 'Demo Coordonator-Voluntar Cluj (AC-3)',
        branch: 'CLUJ_NAPOCA',
        roles: [
          { role: 'VOLUNTAR', branch: 'CLUJ_NAPOCA' },
          { role: 'COORDONATOR_FILIALA', branch: 'CLUJ_NAPOCA' },
        ],
        roleNames: ['VOLUNTAR', 'COORDONATOR_FILIALA'],
        volunteerBranches: {
          allowedBranches: ['CLUJ_NAPOCA'],
          autoAssignedBranch: 'CLUJ_NAPOCA',
          requiresSelection: false,
        },
      };

      for (const locale of ['ro', 'en'] as const) {
        const expectedNotice =
          locale === 'en'
            ? enCatalog.staff.coordinator.selfApprovalNotice
            : roCatalog.staff.coordinator.selfApprovalNotice;
        const expectedApproveLabel =
          locale === 'en'
            ? enCatalog.staff.coordinator.approveBtn
            : roCatalog.staff.coordinator.approveBtn;

        const inboxHtml = renderLocalized(
          locale,
          React.createElement(CoordinatorInboxView, {
            locale,
            initialViewer: dualViewer,
            initialExpenses: [ownDto],
          })
        );
        expect(inboxHtml).toContain(expectedNotice);
        expect(inboxHtml).toMatch(
          new RegExp(`<button[^>]*disabled=""[^>]*>${expectedApproveLabel}</button>`)
        );

        const detailHtml = renderLocalized(
          locale,
          React.createElement(ExpenseDetailView, {
            locale,
            expenseId: ownDto.id,
            initialViewer: dualViewer,
            initialExpense: ownDto,
            initialDocuments: [],
          })
        );
        expect(detailHtml).toContain(expectedNotice);
        expect(detailHtml).toMatch(
          new RegExp(`<button[^>]*disabled=""[^>]*>${expectedApproveLabel}</button>`)
        );
      }

      // 4. Logout clears session cleanly
      const logoutRes = await logoutQaUser(dual);
      expect(logoutRes.status).toBe(200);
      expect(((await logoutRes.json()) as { loggedOut: boolean }).loggedOut).toBe(true);
    });

    it('E04 + E05 + E06 + E07 + E15: minors, 5-case PATCH IBAN, E06 false-positive safety, multi-branch scope, VOIDED PDF & direct-PAID FINAL PDF', async () => {
      // E04 minor eligibility check (pure + persisted seed records)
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

      const [minor15, minor17] = await Promise.all([
        client.user.findUniqueOrThrow({ where: { id: SEED_IDS.users.minor15 } }),
        client.user.findUniqueOrThrow({ where: { id: SEED_IDS.users.minor17 } }),
      ]);
      expect(minor15.birthDate).not.toBeNull();
      expect(minor15.syntheticParentalConsentRecorded).toBe(true);
      expect(minor17.birthDate).not.toBeNull();

      const vol = await loginQaUser(SEED_IDS.users.voluntarCluj);
      const volMulti = await loginQaUser(SEED_IDS.users.voluntarMultiBranch);
      const volGlobal = await loginQaUser(SEED_IDS.users.voluntarGlobal);
      const coord = await loginQaUser(SEED_IDS.users.coordinatorCluj);
      const finCluj = await loginQaUser(SEED_IDS.users.financiarCluj);
      const finGlobal = await loginQaUser(SEED_IDS.users.financiarGlobal);
      const participant = await loginQaUser(SEED_IDS.users.participant);

      // E15: Non-volunteer cannot create expenses; multi-branch requires valid branch; out-of-scope FINANCIAR gets 404
      for (const nonVol of [coord, participant]) {
        const deniedCreate = await postExpense(
          new Request('http://localhost:3000/api/expenses', {
            method: 'POST',
            headers: nonVol.jsonHeaders(),
            body: JSON.stringify({ project: 'ROSDC' }),
          })
        );
        expect(deniedCreate.status).toBe(403);
      }

      const missingBranchRes = await postExpense(
        new Request('http://localhost:3000/api/expenses', {
          method: 'POST',
          headers: volMulti.jsonHeaders(),
          body: JSON.stringify({ project: 'ROSDC' }),
        })
      );
      expect(missingBranchRes.status).toBe(400);

      const disallowedBranchRes = await postExpense(
        new Request('http://localhost:3000/api/expenses', {
          method: 'POST',
          headers: volMulti.jsonHeaders(),
          body: JSON.stringify({ project: 'ROSDC', branch: 'BUCURESTI' }),
        })
      );
      expect(disallowedBranchRes.status).toBe(403);
      expect(((await disallowedBranchRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.BRANCH_NOT_ALLOWED
      );

      const timisoaraCreateRes = await postExpense(
        new Request('http://localhost:3000/api/expenses', {
          method: 'POST',
          headers: volMulti.jsonHeaders(),
          body: JSON.stringify({
            project: 'ROSDC',
            branch: 'TIMISOARA',
            iban: QA_SYNTHETIC_IBAN_MULTI,
          }),
        })
      );
      expect(timisoaraCreateRes.status).toBe(201);
      const timisoaraExp = ((await timisoaraCreateRes.json()) as { expense: ExpenseDto }).expense;
      createdExpenseIds.push(timisoaraExp.id);
      expect(timisoaraExp.branch).toBe('TIMISOARA');
      expect(timisoaraExp.ibanMasked).toBe(QA_MASKED_IBAN_MULTI);

      // Out-of-scope FINANCIAR (Cluj only) gets 404 on Timisoara expense; global FINANCIAR sees full IBAN
      const finClujOutOfScope = await getExpenseById(
        new Request(`http://localhost:3000/api/expenses/${timisoaraExp.id}`, {
          headers: { cookie: finCluj.cookie },
        }),
        { params: Promise.resolve({ id: timisoaraExp.id }) }
      );
      expect(finClujOutOfScope.status).toBe(404);
      expect(await finClujOutOfScope.text()).not.toContain(QA_SYNTHETIC_IBAN_MULTI);

      const finGlobalInScope = await getExpenseById(
        new Request(`http://localhost:3000/api/expenses/${timisoaraExp.id}`, {
          headers: { cookie: finGlobal.cookie },
        }),
        { params: Promise.resolve({ id: timisoaraExp.id }) }
      );
      expect(finGlobalInScope.status).toBe(200);
      expect(((await finGlobalInScope.json()) as { expense: ExpenseDto }).expense.iban).toBe(
        QA_SYNTHETIC_IBAN_MULTI
      );

      // Global volunteer can create for any branch (e.g., PITESTI)
      const globalCreateRes = await postExpense(
        new Request('http://localhost:3000/api/expenses', {
          method: 'POST',
          headers: volGlobal.jsonHeaders(),
          body: JSON.stringify({ project: 'ROSPIN_ACADEMY', branch: 'PITESTI' }),
        })
      );
      expect(globalCreateRes.status).toBe(201);
      const globalExp = ((await globalCreateRes.json()) as { expense: ExpenseDto }).expense;
      createdExpenseIds.push(globalExp.id);
      expect(globalExp.branch).toBe('PITESTI');

      // E07 5-case PATCH IBAN semantics + tampering rejection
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

      // Case 1: Non-synthetic real-looking IBAN rejected (V1 §4.3)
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

      // Case 2: Empty / whitespace IBAN rejected with 400 IBAN_EMPTY
      const emptyIbanRes = await patchExpense(
        new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
          method: 'PATCH',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: expense.version, iban: '   ' }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(emptyIbanRes.status).toBe(400);
      expect(((await emptyIbanRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.IBAN_EMPTY
      );

      // Case 3: Masked placeholder rejected with 400 IBAN_MASKED_PLACEHOLDER_NOT_ACCEPTED
      const maskedIbanRes = await patchExpense(
        new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
          method: 'PATCH',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: expense.version, iban: QA_MASKED_IBAN_AC1 }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(maskedIbanRes.status).toBe(400);
      expect(((await maskedIbanRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.IBAN_MASKED_PLACEHOLDER_NOT_ACCEPTED
      );

      // Generic status / totalMinor spoofing rejected
      const tamperRes = await patchExpense(
        new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
          method: 'PATCH',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: expense.version, status: 'APPROVED', totalMinor: 1 }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(tamperRes.status).toBe(400);

      // Case 4: Valid synthetic IBAN saved -> omitting `iban` on subsequent PATCH preserves stored IBAN in DB
      const setIbanRes = await patchExpense(
        new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
          method: 'PATCH',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: expense.version, iban: QA_SYNTHETIC_IBAN_AC1 }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(setIbanRes.status).toBe(200);
      expense = ((await setIbanRes.json()) as { expense: ExpenseDto }).expense;

      const omitIbanRes = await patchExpense(
        new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
          method: 'PATCH',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: expense.version, project: 'ROSDC' }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(omitIbanRes.status).toBe(200);
      expense = ((await omitIbanRes.json()) as { expense: ExpenseDto }).expense;
      const dbAfterOmit = await client.expense.findUniqueOrThrow({ where: { id: expense.id } });
      expect(dbAfterOmit.iban).toBe(QA_SYNTHETIC_IBAN_AC1);

      // Case 5: `iban: null` clears IBAN in DRAFT, then restore for E05 lifecycle
      const clearIbanRes = await patchExpense(
        new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
          method: 'PATCH',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: expense.version, iban: null }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(clearIbanRes.status).toBe(200);
      expense = ((await clearIbanRes.json()) as { expense: ExpenseDto }).expense;
      expect(expense.hasIban).toBe(false);

      // E06: IBAN inside free-text rejectionReason rejected with SENSITIVE_DATA_FORBIDDEN_IN_TEXT (live version)
      const ac3Row = await client.expense.findUniqueOrThrow({
        where: { id: SEED_IDS.expenses.ac3SelfApproval },
        select: { version: true },
      });
      const freeTextIbanRes = await postReject(
        new Request(
          `http://localhost:3000/api/expenses/${SEED_IDS.expenses.ac3SelfApproval}/reject`,
          {
            method: 'POST',
            headers: coord.jsonHeaders(),
            body: JSON.stringify({
              version: ac3Row.version,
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
      const restoreIbanRes = await patchExpense(
        new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
          method: 'PATCH',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({
            version: expense.version,
            project: 'MASTERCLASS',
            iban: QA_SYNTHETIC_IBAN_AC1,
          }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(restoreIbanRes.status).toBe(200);
      expense = ((await restoreIbanRes.json()) as { expense: ExpenseDto }).expense;

      const okLine = await postLine(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/lines`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({
            version: expense.version,
            date: '2026-12-10',
            supplier: 'Furnizor E05 SRL',
            documentType: 'FISCAL_RECEIPT',
            documentNumber: 'BF-E05-202600001234',
            amountMinor: 5000,
          }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(okLine.status).toBe(201);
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
      expect(attRes.status).toBe(201);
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
              headers: finCluj.jsonHeaders(),
              body: JSON.stringify({ version: expense.version }),
            }),
            { params: Promise.resolve({ id: expense.id }) }
          )
        ).json()) as { expense: ExpenseDto }
      ).expense;

      const firstPdfRes = await postGenerateDocument(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/documents`, {
          method: 'POST',
          headers: finCluj.jsonHeaders(),
          body: JSON.stringify({ version: expense.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(firstPdfRes.status).toBe(201);
      const firstDoc = ((await firstPdfRes.json()) as { document: ExpenseDocumentRegistryDto })
        .document;

      // VERIFIED -> REJECTED with non-IBAN structured order reference (E06 false-positive safety) voids active PDF
      const rejectRes = await postReject(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/reject`, {
          method: 'POST',
          headers: finCluj.jsonHeaders(),
          body: JSON.stringify({
            version: expense.version,
            reason: 'Corecție sumă necesară pentru comanda ORD-2026-99887766 înainte de plată.',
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
          headers: { cookie: finCluj.cookie },
        }),
        { params: Promise.resolve({ id: firstDoc.id }) }
      );
      expect(finVoidDl.status).toBe(200);
      const voidedText = await extractPdfText(new Uint8Array(await finVoidDl.arrayBuffer()));
      expect(voidedText.text).toContain('ANULAT');

      // Resubmit -> approve -> verify -> pay directly (without PRE_PAYMENT) -> first generation yields revision 1 FINAL with NEW documentNumber (E05 §6.5)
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
              headers: finCluj.jsonHeaders(),
              body: JSON.stringify({ version: expense.version }),
            }),
            { params: Promise.resolve({ id: expense.id }) }
          )
        ).json()) as { expense: ExpenseDto }
      ).expense;

      expense = (
        (await (
          await postPay(
            new Request(`http://localhost:3000/api/expenses/${expense.id}/pay`, {
              method: 'POST',
              headers: finCluj.jsonHeaders(),
              body: JSON.stringify({ version: expense.version }),
            }),
            { params: Promise.resolve({ id: expense.id }) }
          )
        ).json()) as { expense: ExpenseDto }
      ).expense;

      const secondPdfRes = await postGenerateDocument(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/documents`, {
          method: 'POST',
          headers: finCluj.jsonHeaders(),
          body: JSON.stringify({ version: expense.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(secondPdfRes.status).toBe(201);
      const secondDoc = ((await secondPdfRes.json()) as { document: ExpenseDocumentRegistryDto })
        .document;
      expect(secondDoc.documentNumber).not.toBe(firstDoc.documentNumber);
      expect(secondDoc.revisions).toHaveLength(1);
      expect(secondDoc.revisions[0]?.revision).toBe(1);
      expect(secondDoc.revisions[0]?.kind).toBe('FINAL');
    });
  }
);
