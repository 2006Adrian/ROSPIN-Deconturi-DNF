import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExpenseStatus, PrismaClient } from '@prisma/client';
import { NextIntlClientProvider } from 'next-intl';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PATCH as patchClassification } from '@/app/api/attachments/[id]/classification/route';
import { POST as postRedacted } from '@/app/api/attachments/[id]/redacted/route';
import { GET as getAttachment } from '@/app/api/attachments/[id]/route';
import { GET as getDocumentDownload } from '@/app/api/documents/[id]/route';
import { GET as getExpenseById, PATCH as patchExpense } from '@/app/api/expenses/[id]/route';
import { POST as postApprove } from '@/app/api/expenses/[id]/approve/route';
import { POST as postGenerateDocument } from '@/app/api/expenses/[id]/documents/route';
import { POST as postLine } from '@/app/api/expenses/[id]/lines/route';
import { POST as postAttachment } from '@/app/api/expenses/[id]/lines/[lineId]/attachments/route';
import { POST as postPay } from '@/app/api/expenses/[id]/pay/route';
import { POST as postReject } from '@/app/api/expenses/[id]/reject/route';
import { POST as postSubmit } from '@/app/api/expenses/[id]/submit/route';
import { POST as postVerify } from '@/app/api/expenses/[id]/verify/route';
import { GET as getExpenses, POST as postExpense } from '@/app/api/expenses/route';
import { GET as getReportsExport } from '@/app/api/reports/export/route';
import { AdminOversightView } from '@/components/admin/AdminOversightView';
import { CoordinatorInboxView } from '@/components/coordinator/CoordinatorInboxView';
import { ExpenseDetailView } from '@/components/expense-detail/ExpenseDetailView';
import { ExpenseFormView } from '@/components/volunteer/ExpenseFormView';
import { VolunteerDashboard } from '@/components/volunteer/VolunteerDashboard';
import type { VolunteerExpenseDto } from '@/lib/client';
import type { AuditService } from '@/modules/audit/audit.service';
import { loadViewerById } from '@/modules/auth/session';
import type { ExpenseDocumentRegistryDto } from '@/modules/reporting/pdf';
import { WorkflowService } from '@/modules/workflow/workflow.service';
import { ERROR_CODES } from '@/shared/contracts/errors';
import type { ExpenseDto, ViewerSessionDto } from '@/shared/dto/expense-dto';
import { SEED_IDS, runSeed } from '../../prisma/seed';
import {
  QA_MASKED_IBAN_SWEEP,
  QA_SYNTHETIC_IBAN_SWEEP,
  formatBucharestYearMonth,
  loadQaReceiptFixture,
  loginQaUser,
} from '../fixtures/qa/synthetic-receipts';
import { extractPdfText } from '../unit/reporting/pdf/pdf-text-extract';

// Classic JSX transform compatibility under Vitest when tsconfig.json uses jsx: "preserve"
(globalThis as unknown as { React: typeof React }).React = React;

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL?.trim());
const describePg = hasDatabaseUrl ? describe : describe.skip;

function renderLocalized(locale: 'ro' | 'en', element: React.ReactElement): string {
  const Provider = NextIntlClientProvider as React.ComponentType<{
    locale: string;
    timeZone: string;
    children?: React.ReactNode;
  }>;
  return renderToStaticMarkup(
    React.createElement(Provider, { locale, timeZone: 'Europe/Bucharest' }, element)
  );
}

describePg(
  'G0-12 Independent Security, Privacy (E01/E07/E08/E14/E15) & PostgreSQL Concurrency/Rollback Gate',
  () => {
    const client = new PrismaClient();
    const createdExpenseIds: string[] = [];
    const originalStorageDir = process.env.ATTACHMENTS_STORAGE_DIR;
    let qaStorageDir: string;

    beforeAll(async () => {
      qaStorageDir = mkdtempSync(join(tmpdir(), 'rospin-qa-sec-'));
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

    it('E14 + AC-4 + E07: synthetic full IBAN is absent across ALL non-finance surfaces (JSON, SSR/HTML, redacted PDF, CSV, AuditLog, errors)', async () => {
      const vol = await loginQaUser(SEED_IDS.users.voluntarCluj);
      const coordCluj = await loginQaUser(SEED_IDS.users.coordinatorCluj);
      const coordBuc = await loginQaUser(SEED_IDS.users.coordinatorBucuresti);
      const finCluj = await loginQaUser(SEED_IDS.users.financiarCluj);
      const admin = await loginQaUser(SEED_IDS.users.admin);
      const participant = await loginQaUser(SEED_IDS.users.participant);

      // Build a complete PAID expense with unique synthetic IBAN `QA_SYNTHETIC_IBAN_SWEEP`
      let expense = (
        (await (
          await postExpense(
            new Request('http://localhost:3000/api/expenses', {
              method: 'POST',
              headers: vol.jsonHeaders(),
              body: JSON.stringify({ project: 'ROSDC' }),
            })
          )
        ).json()) as { expense: ExpenseDto }
      ).expense;
      createdExpenseIds.push(expense.id);

      expense = (
        (await (
          await patchExpense(
            new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
              method: 'PATCH',
              headers: vol.jsonHeaders(),
              body: JSON.stringify({ version: expense.version, iban: QA_SYNTHETIC_IBAN_SWEEP }),
            }),
            { params: Promise.resolve({ id: expense.id }) }
          )
        ).json()) as { expense: ExpenseDto }
      ).expense;

      expense = (
        (await (
          await postLine(
            new Request(`http://localhost:3000/api/expenses/${expense.id}/lines`, {
              method: 'POST',
              headers: vol.jsonHeaders(),
              body: JSON.stringify({
                version: expense.version,
                date: '2026-12-10',
                supplier: 'Furnizor Anti-Leak SRL',
                documentType: 'FISCAL_RECEIPT',
                documentNumber: 'BF-SWEEP-1',
                amountMinor: 8900,
              }),
            }),
            { params: Promise.resolve({ id: expense.id }) }
          )
        ).json()) as { expense: ExpenseDto }
      ).expense;
      const lineId = expense.lines![0]!.id;

      const pngBytes = loadQaReceiptFixture('valid-receipt.png');
      const fd = new FormData();
      fd.append('file', new File([new Uint8Array(pngBytes)], 'sweep.png', { type: 'image/png' }));
      fd.append('version', String(expense.version));
      fd.append('confirmedNoSensitiveData', 'true');
      const uploadJson = (await (
        await postAttachment(
          new Request(
            `http://localhost:3000/api/expenses/${expense.id}/lines/${lineId}/attachments`,
            {
              method: 'POST',
              headers: vol.multipartHeaders(),
              body: fd,
            }
          ),
          { params: Promise.resolve({ id: expense.id, lineId }) }
        )
      ).json()) as { attachment: { id: string }; expense: ExpenseDto };
      expense = uploadJson.expense;
      const attachmentId = uploadJson.attachment.id;

      // Transition to PAID and generate numbered FINAL PDF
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
              headers: coordCluj.jsonHeaders(),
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

      const docRes = await postGenerateDocument(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/documents`, {
          method: 'POST',
          headers: finCluj.jsonHeaders(),
          body: JSON.stringify({ version: expense.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(docRes.status).toBe(201);
      const doc = ((await docRes.json()) as { document: ExpenseDocumentRegistryDto }).document;

      // 1. JSON API sweep across non-finance roles (detail + list)
      const nonFinanceSessions = [
        { label: 'VOLUNTAR', session: vol },
        { label: 'COORDONATOR_FILIALA', session: coordCluj },
        { label: 'ADMIN', session: admin },
      ];
      const capturedDtos: Record<string, ExpenseDto> = {};
      for (const { label, session } of nonFinanceSessions) {
        const detailRes = await getExpenseById(
          new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
            headers: { cookie: session.cookie },
          }),
          { params: Promise.resolve({ id: expense.id }) }
        );
        expect(detailRes.status, `${label} detail`).toBe(200);
        expect(detailRes.headers.get('cache-control')).toBe('private, no-store');
        const detailText = await detailRes.text();
        expect(detailText, `${label} detail JSON must not leak full IBAN`).not.toContain(
          QA_SYNTHETIC_IBAN_SWEEP
        );
        expect(detailText).toContain(QA_MASKED_IBAN_SWEEP);
        capturedDtos[label] = (JSON.parse(detailText) as { expense: ExpenseDto }).expense;

        const listRes = await getExpenses(
          new Request('http://localhost:3000/api/expenses', {
            headers: { cookie: session.cookie },
          })
        );
        expect(listRes.status, `${label} list`).toBe(200);
        const listText = await listRes.text();
        expect(listText, `${label} list JSON must not leak full IBAN`).not.toContain(
          QA_SYNTHETIC_IBAN_SWEEP
        );
      }

      // E15 out-of-scope masking: cross-branch coordinator & participant get 404 (never leaking IBAN)
      for (const outOfScope of [coordBuc, participant]) {
        const deniedRes = await getExpenseById(
          new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
            headers: { cookie: outOfScope.cookie },
          }),
          { params: Promise.resolve({ id: expense.id }) }
        );
        expect(deniedRes.status).toBe(404);
        const deniedBody = await deniedRes.text();
        expect(deniedBody).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);
      }

      // Authorized FINANCIAR in scope DOES receive full IBAN
      const finDetailRes = await getExpenseById(
        new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
          headers: { cookie: finCluj.cookie },
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(finDetailRes.status).toBe(200);
      expect(await finDetailRes.text()).toContain(QA_SYNTHETIC_IBAN_SWEEP);

      // 2. SSR / RSC HTML sweep across non-finance UI views in both RO and EN
      const makeViewerDto = (
        id: string,
        role: ViewerSessionDto['roles'][number]['role'],
        branch: ViewerSessionDto['roles'][number]['branch']
      ): ViewerSessionDto => ({
        id,
        email: `${id}@example.com`,
        name: `QA ${id}`,
        branch,
        roles: [{ role, branch }],
        roleNames: [role],
        volunteerBranches: {
          allowedBranches: branch ? [branch] : ['CLUJ_NAPOCA'],
          autoAssignedBranch: branch ?? 'CLUJ_NAPOCA',
          requiresSelection: false,
        },
      });

      const volViewer = makeViewerDto(SEED_IDS.users.voluntarCluj, 'VOLUNTAR', 'CLUJ_NAPOCA');
      const coordViewer = makeViewerDto(
        SEED_IDS.users.coordinatorCluj,
        'COORDONATOR_FILIALA',
        'CLUJ_NAPOCA'
      );
      const adminViewer = makeViewerDto(SEED_IDS.users.admin, 'ADMIN', null);

      for (const locale of ['ro', 'en'] as const) {
        const htmlSurfaces = [
          renderLocalized(
            locale,
            React.createElement(VolunteerDashboard, {
              locale,
              initialViewer: volViewer,
              initialExpenses: [capturedDtos.VOLUNTAR as unknown as VolunteerExpenseDto],
              skipInitialFetch: true,
            })
          ),
          renderLocalized(
            locale,
            React.createElement(ExpenseFormView, {
              locale,
              expenseId: expense.id,
              initialViewer: volViewer,
              initialExpense: capturedDtos.VOLUNTAR as unknown as VolunteerExpenseDto,
              skipInitialFetch: true,
            })
          ),
          renderLocalized(
            locale,
            React.createElement(CoordinatorInboxView, {
              locale,
              initialViewer: coordViewer,
              initialExpenses: [capturedDtos.COORDONATOR_FILIALA!],
            })
          ),
          renderLocalized(
            locale,
            React.createElement(AdminOversightView, {
              locale,
              initialViewer: adminViewer,
              initialExpenses: [capturedDtos.ADMIN!],
            })
          ),
          renderLocalized(
            locale,
            React.createElement(ExpenseDetailView, {
              locale,
              expenseId: expense.id,
              initialViewer: coordViewer,
              initialExpense: capturedDtos.COORDONATOR_FILIALA!,
            })
          ),
        ];

        for (const html of htmlSurfaces) {
          expect(html).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);
        }
      }

      // 3. Redacted PDF bytes sweep (author + coordinator receive redactedPdfBytes; ?variant=full denied)
      for (const nonFin of [vol, coordCluj]) {
        const fullDenied = await getDocumentDownload(
          new Request(`http://localhost:3000/api/documents/${doc.id}?variant=full`, {
            headers: { cookie: nonFin.cookie },
          }),
          { params: Promise.resolve({ id: doc.id }) }
        );
        expect(fullDenied.status).toBe(403);

        const redactedRes = await getDocumentDownload(
          new Request(`http://localhost:3000/api/documents/${doc.id}`, {
            headers: { cookie: nonFin.cookie },
          }),
          { params: Promise.resolve({ id: doc.id }) }
        );
        expect(redactedRes.status).toBe(200);
        expect(redactedRes.headers.get('cache-control')).toBe('private, no-store');
        expect(redactedRes.headers.get('x-content-type-options')).toBe('nosniff');
        const redactedBuf = Buffer.from(await redactedRes.arrayBuffer());
        expect(redactedBuf.toString('latin1')).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);
        const extractedRedacted = await extractPdfText(new Uint8Array(redactedBuf));
        expect(extractedRedacted.text).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);
        expect(extractedRedacted.text).toContain(QA_MASKED_IBAN_SWEEP);
      }

      // 4. Monthly CSV export sweep
      const exportMonth = formatBucharestYearMonth(new Date(expense.paidAt!));
      const csvRes = await getReportsExport(
        new Request(`http://localhost:3000/api/reports/export?project=ROSDC&month=${exportMonth}`, {
          headers: { cookie: finCluj.cookie },
        })
      );
      expect(csvRes.status).toBe(200);
      const csvText = await csvRes.text();
      expect(csvText).toContain(expense.id);
      expect(csvText).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);

      // 5. AuditLog.details sweep across Expense, Attachment, ExpenseDocument
      const auditRows = await client.auditLog.findMany({
        where: {
          OR: [
            { entity: 'Expense', entityId: expense.id },
            { entity: 'Attachment', entityId: attachmentId },
            { entity: 'ExpenseDocument', entityId: doc.id },
          ],
        },
      });
      expect(auditRows.length).toBeGreaterThanOrEqual(5);
      for (const row of auditRows) {
        expect(JSON.stringify(row.details)).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);
      }

      // 6. Error payload sweep (E06 rejection reason containing IBAN must not echo IBAN)
      const errRes = await postReject(
        new Request(
          `http://localhost:3000/api/expenses/${SEED_IDS.expenses.ac3SelfApproval}/reject`,
          {
            method: 'POST',
            headers: coordCluj.jsonHeaders(),
            body: JSON.stringify({
              version: 1,
              reason: `Respingere cu IBAN ${QA_SYNTHETIC_IBAN_SWEEP}`,
            }),
          }
        ),
        { params: Promise.resolve({ id: SEED_IDS.expenses.ac3SelfApproval }) }
      );
      expect(errRes.status).toBe(400);
      const errText = await errRes.text();
      expect(errText).toContain(ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT);
      expect(errText).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);

      // 7. Attachment download security headers
      const attRes = await getAttachment(
        new Request(`http://localhost:3000/api/attachments/${attachmentId}`, {
          headers: { cookie: vol.cookie },
        }),
        { params: Promise.resolve({ id: attachmentId }) }
      );
      expect(attRes.status).toBe(200);
      expect(attRes.headers.get('cache-control')).toBe('private, no-store');
      expect(attRes.headers.get('x-content-type-options')).toBe('nosniff');
    });

    it('E01 + E08 + E15: restricted attachment isolation, approval block until verified redaction, dangerous MIME block, and CSRF vs RBAC distinction', async () => {
      const vol = await loginQaUser(SEED_IDS.users.voluntarCluj);
      const coordCluj = await loginQaUser(SEED_IDS.users.coordinatorCluj);
      const coordBuc = await loginQaUser(SEED_IDS.users.coordinatorBucuresti);
      const finCluj = await loginQaUser(SEED_IDS.users.financiarCluj);
      const admin = await loginQaUser(SEED_IDS.users.admin);
      const dual = await loginQaUser(SEED_IDS.users.dualVolunteerCoordinatorCluj);

      // E08: Missing CSRF on self-approval returns CSRF_INVALID (BEFORE domain RBAC SELF_APPROVAL_FORBIDDEN)
      const noCsrfRes = await postApprove(
        new Request(
          `http://localhost:3000/api/expenses/${SEED_IDS.expenses.ac3SelfApproval}/approve`,
          {
            method: 'POST',
            headers: dual.jsonHeaders(false),
            body: JSON.stringify({ version: 1 }),
          }
        ),
        { params: Promise.resolve({ id: SEED_IDS.expenses.ac3SelfApproval }) }
      );
      expect(noCsrfRes.status).toBe(403);
      expect(((await noCsrfRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.CSRF_INVALID
      );

      // E08: Mismatched Origin returns CSRF_ORIGIN_INVALID
      const badOriginRes = await postApprove(
        new Request(
          `http://localhost:3000/api/expenses/${SEED_IDS.expenses.ac3SelfApproval}/approve`,
          {
            method: 'POST',
            headers: {
              ...dual.jsonHeaders(true),
              origin: 'https://evil.example.org',
            },
            body: JSON.stringify({ version: 1 }),
          }
        ),
        { params: Promise.resolve({ id: SEED_IDS.expenses.ac3SelfApproval }) }
      );
      expect(badOriginRes.status).toBe(403);
      expect(((await badOriginRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.CSRF_ORIGIN_INVALID
      );

      // Create expense with a RESTRICTED_SENSITIVE attachment
      let expense = (
        (await (
          await postExpense(
            new Request('http://localhost:3000/api/expenses', {
              method: 'POST',
              headers: vol.jsonHeaders(),
              body: JSON.stringify({ project: 'ROSPIN_ACADEMY' }),
            })
          )
        ).json()) as { expense: ExpenseDto }
      ).expense;
      createdExpenseIds.push(expense.id);

      expense = (
        (await (
          await patchExpense(
            new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
              method: 'PATCH',
              headers: vol.jsonHeaders(),
              body: JSON.stringify({ version: expense.version, iban: QA_SYNTHETIC_IBAN_SWEEP }),
            }),
            { params: Promise.resolve({ id: expense.id }) }
          )
        ).json()) as { expense: ExpenseDto }
      ).expense;

      expense = (
        (await (
          await postLine(
            new Request(`http://localhost:3000/api/expenses/${expense.id}/lines`, {
              method: 'POST',
              headers: vol.jsonHeaders(),
              body: JSON.stringify({
                version: expense.version,
                date: '2026-12-10',
                supplier: 'Clinică Sensibilă Demo SRL',
                documentType: 'INVOICE',
                documentNumber: 'FAC-E01-1',
                amountMinor: 6000,
              }),
            }),
            { params: Promise.resolve({ id: expense.id }) }
          )
        ).json()) as { expense: ExpenseDto }
      ).expense;
      const lineId = expense.lines![0]!.id;

      // Dangerous SVG upload rejected with 415 UNSUPPORTED_MEDIA_TYPE
      const svgBytes = loadQaReceiptFixture('evil-xss.svg');
      const badFd = new FormData();
      badFd.append(
        'file',
        new File([new Uint8Array(svgBytes)], 'evil.svg', { type: 'image/svg+xml' })
      );
      badFd.append('version', String(expense.version));
      badFd.append('confirmedNoSensitiveData', 'true');
      const badUploadRes = await postAttachment(
        new Request(
          `http://localhost:3000/api/expenses/${expense.id}/lines/${lineId}/attachments`,
          {
            method: 'POST',
            headers: vol.multipartHeaders(),
            body: badFd,
          }
        ),
        { params: Promise.resolve({ id: expense.id, lineId }) }
      );
      expect(badUploadRes.status).toBe(415);

      // 1. Draft with RESTRICTED_SENSITIVE attachment is blocked on submit (E09 §10.2 -> 422)
      const pdfBytes = loadQaReceiptFixture('valid-receipt.pdf');
      const restrictedDraftFd = new FormData();
      restrictedDraftFd.append(
        'file',
        new File([new Uint8Array(pdfBytes)], 'sensibil-draft.pdf', { type: 'application/pdf' })
      );
      restrictedDraftFd.append('version', String(expense.version));
      restrictedDraftFd.append('containsSensitiveData', 'true');
      const restrictedUpload = await postAttachment(
        new Request(
          `http://localhost:3000/api/expenses/${expense.id}/lines/${lineId}/attachments`,
          {
            method: 'POST',
            headers: vol.multipartHeaders(),
            body: restrictedDraftFd,
          }
        ),
        { params: Promise.resolve({ id: expense.id, lineId }) }
      );
      expect(restrictedUpload.status).toBe(201);
      const restrictedJson = (await restrictedUpload.json()) as {
        attachment: { id: string; sensitivityStatus: string };
        expense: ExpenseDto;
      };
      expect(restrictedJson.attachment.sensitivityStatus).toBe('RESTRICTED_SENSITIVE');
      expense = restrictedJson.expense;

      const blockedSubmitRes = await postSubmit(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/submit`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: expense.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(blockedSubmitRes.status).toBe(422);
      expect(((await blockedSubmitRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.EXPENSE_INCOMPLETE
      );

      // 2. Submit a STANDARD expense, then Finance escalates its attachment -> RESTRICTED_SENSITIVE
      let submittedExp = (
        (await (
          await postExpense(
            new Request('http://localhost:3000/api/expenses', {
              method: 'POST',
              headers: vol.jsonHeaders(),
              body: JSON.stringify({ project: 'ROSPIN_ACADEMY' }),
            })
          )
        ).json()) as { expense: ExpenseDto }
      ).expense;
      createdExpenseIds.push(submittedExp.id);

      submittedExp = (
        (await (
          await patchExpense(
            new Request(`http://localhost:3000/api/expenses/${submittedExp.id}`, {
              method: 'PATCH',
              headers: vol.jsonHeaders(),
              body: JSON.stringify({
                version: submittedExp.version,
                iban: QA_SYNTHETIC_IBAN_SWEEP,
              }),
            }),
            { params: Promise.resolve({ id: submittedExp.id }) }
          )
        ).json()) as { expense: ExpenseDto }
      ).expense;

      submittedExp = (
        (await (
          await postLine(
            new Request(`http://localhost:3000/api/expenses/${submittedExp.id}/lines`, {
              method: 'POST',
              headers: vol.jsonHeaders(),
              body: JSON.stringify({
                version: submittedExp.version,
                date: '2026-12-10',
                supplier: 'Clinică Escaladare Demo SRL',
                documentType: 'INVOICE',
                documentNumber: 'FAC-E01-2',
                amountMinor: 6000,
              }),
            }),
            { params: Promise.resolve({ id: submittedExp.id }) }
          )
        ).json()) as { expense: ExpenseDto }
      ).expense;
      const submittedLineId = submittedExp.lines![0]!.id;

      const standardFd = new FormData();
      standardFd.append(
        'file',
        new File([new Uint8Array(pdfBytes)], 'escaladat.pdf', { type: 'application/pdf' })
      );
      standardFd.append('version', String(submittedExp.version));
      standardFd.append('confirmedNoSensitiveData', 'true');
      const standardUpload = (await (
        await postAttachment(
          new Request(
            `http://localhost:3000/api/expenses/${submittedExp.id}/lines/${submittedLineId}/attachments`,
            {
              method: 'POST',
              headers: vol.multipartHeaders(),
              body: standardFd,
            }
          ),
          { params: Promise.resolve({ id: submittedExp.id, lineId: submittedLineId }) }
        )
      ).json()) as { attachment: { id: string }; expense: ExpenseDto };
      submittedExp = standardUpload.expense;
      const attId = standardUpload.attachment.id;

      const submitOkRes = await postSubmit(
        new Request(`http://localhost:3000/api/expenses/${submittedExp.id}/submit`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: submittedExp.version }),
        }),
        { params: Promise.resolve({ id: submittedExp.id }) }
      );
      expect(submitOkRes.status).toBe(200);
      expense = ((await submitOkRes.json()) as { expense: ExpenseDto }).expense;

      // Finance escalates STANDARD -> RESTRICTED_SENSITIVE (increments Expense.version under FOR UPDATE lock)
      const escalateRes = await patchClassification(
        new Request(`http://localhost:3000/api/attachments/${attId}/classification`, {
          method: 'PATCH',
          headers: finCluj.jsonHeaders(),
          body: JSON.stringify({ sensitivityStatus: 'RESTRICTED_SENSITIVE' }),
        }),
        { params: Promise.resolve({ id: attId }) }
      );
      expect(escalateRes.status).toBe(200);
      expense = (
        (await (
          await getExpenseById(
            new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
              headers: { cookie: coordCluj.cookie },
            }),
            { params: Promise.resolve({ id: expense.id }) }
          )
        ).json()) as { expense: ExpenseDto }
      ).expense;

      // Original download denied to Coordinator (403), Admin (403), and cross-branch Coordinator (404)
      expect(
        (
          await getAttachment(
            new Request(`http://localhost:3000/api/attachments/${attId}`, {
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
              headers: { cookie: admin.cookie },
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

      // Coordinator approve blocked with 409 ATTACHMENT_REVIEW_REQUIRED
      const blockedApproveRes = await postApprove(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/approve`, {
          method: 'POST',
          headers: coordCluj.jsonHeaders(),
          body: JSON.stringify({ version: expense.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(blockedApproveRes.status).toBe(409);
      expect(((await blockedApproveRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.ATTACHMENT_REVIEW_REQUIRED
      );

      // Finance uploads verified redacted copy -> Coordinator can read redacted (still NOT original) and approve
      const redactedFd = new FormData();
      redactedFd.append(
        'file',
        new File([new Uint8Array(pdfBytes)], 'sensibil-redacted.pdf', { type: 'application/pdf' })
      );
      redactedFd.append('verifyRedaction', 'true');
      const redactedRes = await postRedacted(
        new Request(`http://localhost:3000/api/attachments/${attId}/redacted`, {
          method: 'POST',
          headers: finCluj.multipartHeaders(),
          body: redactedFd,
        }),
        { params: Promise.resolve({ id: attId }) }
      );
      expect(redactedRes.status).toBe(200);

      expect(
        (
          await getAttachment(
            new Request(`http://localhost:3000/api/attachments/${attId}?variant=redacted`, {
              headers: { cookie: coordCluj.cookie },
            }),
            { params: Promise.resolve({ id: attId }) }
          )
        ).status
      ).toBe(200);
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

      // Reload latest version (redacted upload on SUBMITTED increments version) and approve
      const refreshed = (
        (await (
          await getExpenseById(
            new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
              headers: { cookie: coordCluj.cookie },
            }),
            { params: Promise.resolve({ id: expense.id }) }
          )
        ).json()) as { expense: ExpenseDto }
      ).expense;

      const okApproveRes = await postApprove(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/approve`, {
          method: 'POST',
          headers: coordCluj.jsonHeaders(),
          body: JSON.stringify({ version: refreshed.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(okApproveRes.status).toBe(200);
    });

    it('E14 real PostgreSQL: fault-injected AuditLog failure rolls back approve, and concurrent approve race yields 200 + 409', async () => {
      const vol = await loginQaUser(SEED_IDS.users.voluntarCluj);
      const coord = await loginQaUser(SEED_IDS.users.coordinatorCluj);

      let expense = (
        (await (
          await postExpense(
            new Request('http://localhost:3000/api/expenses', {
              method: 'POST',
              headers: vol.jsonHeaders(),
              body: JSON.stringify({ project: 'ROSDC' }),
            })
          )
        ).json()) as { expense: ExpenseDto }
      ).expense;
      createdExpenseIds.push(expense.id);

      expense = (
        (await (
          await patchExpense(
            new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
              method: 'PATCH',
              headers: vol.jsonHeaders(),
              body: JSON.stringify({ version: expense.version, iban: QA_SYNTHETIC_IBAN_SWEEP }),
            }),
            { params: Promise.resolve({ id: expense.id }) }
          )
        ).json()) as { expense: ExpenseDto }
      ).expense;

      expense = (
        (await (
          await postLine(
            new Request(`http://localhost:3000/api/expenses/${expense.id}/lines`, {
              method: 'POST',
              headers: vol.jsonHeaders(),
              body: JSON.stringify({
                version: expense.version,
                date: '2026-12-10',
                supplier: 'Concurrency QA SRL',
                documentType: 'FISCAL_RECEIPT',
                documentNumber: 'BF-RACE-1',
                amountMinor: 3500,
              }),
            }),
            { params: Promise.resolve({ id: expense.id }) }
          )
        ).json()) as { expense: ExpenseDto }
      ).expense;
      const lineId = expense.lines![0]!.id;

      const pngBytes = loadQaReceiptFixture('valid-receipt.png');
      const fd = new FormData();
      fd.append('file', new File([new Uint8Array(pngBytes)], 'race.png', { type: 'image/png' }));
      fd.append('version', String(expense.version));
      fd.append('confirmedNoSensitiveData', 'true');
      expense = (
        (await (
          await postAttachment(
            new Request(
              `http://localhost:3000/api/expenses/${expense.id}/lines/${lineId}/attachments`,
              {
                method: 'POST',
                headers: vol.multipartHeaders(),
                body: fd,
              }
            ),
            { params: Promise.resolve({ id: expense.id, lineId }) }
          )
        ).json()) as { expense: ExpenseDto }
      ).expense;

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

      // 1. Fault-injected AuditLog failure rolls back WorkflowService.approve
      const coordViewer = await loadViewerById(SEED_IDS.users.coordinatorCluj, client);
      expect(coordViewer).not.toBeNull();
      const failingAudit: AuditService = {
        async log() {
          throw new Error('QA_INJECTED_AUDIT_ROLLBACK');
        },
      };
      const faultyWorkflow = new WorkflowService({ db: client, audit: failingAudit });
      await expect(
        faultyWorkflow.approve(coordViewer!, expense.id, { version: expense.version })
      ).rejects.toThrow('QA_INJECTED_AUDIT_ROLLBACK');

      const afterRollback = await client.expense.findUniqueOrThrow({ where: { id: expense.id } });
      expect(afterRollback.status).toBe(ExpenseStatus.SUBMITTED);
      expect(afterRollback.version).toBe(expense.version);

      // 2. Simultaneous approve race on same version -> exactly one 200 and one 409 CONFLICT
      const [r1, r2] = await Promise.all([
        postApprove(
          new Request(`http://localhost:3000/api/expenses/${expense.id}/approve`, {
            method: 'POST',
            headers: coord.jsonHeaders(),
            body: JSON.stringify({ version: expense.version }),
          }),
          { params: Promise.resolve({ id: expense.id }) }
        ),
        postApprove(
          new Request(`http://localhost:3000/api/expenses/${expense.id}/approve`, {
            method: 'POST',
            headers: coord.jsonHeaders(),
            body: JSON.stringify({ version: expense.version }),
          }),
          { params: Promise.resolve({ id: expense.id }) }
        ),
      ]);

      const statuses = [r1.status, r2.status].sort((a, b) => a - b);
      expect(statuses).toEqual([200, 409]);

      const approvedAuditCount = await client.auditLog.count({
        where: { entity: 'Expense', entityId: expense.id, action: 'decont.approved' },
      });
      expect(approvedAuditCount).toBe(1);
    });
  }
);
