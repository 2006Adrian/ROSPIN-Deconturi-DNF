import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExpenseStatus, PrismaClient } from '@prisma/client';
import { NextIntlClientProvider } from 'next-intl';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import enCatalog from '../../messages/en.json';
import roCatalog from '../../messages/ro.json';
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
import { FinanceWorkspaceView } from '@/components/finance/FinanceWorkspaceView';
import { ExpenseFormView } from '@/components/volunteer/ExpenseFormView';
import { VolunteerDashboard } from '@/components/volunteer/VolunteerDashboard';
import { LocalDiskStorageProvider } from '@/infrastructure/storage/local-disk-storage.provider';
import type { VolunteerExpenseDto } from '@/lib/client';
import { AttachmentService } from '@/modules/attachments/attachment.service';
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
  createSyntheticPdfWithText,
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

function countFilesRecursively(dir: string): number {
  if (!existsSync(dir)) return 0;
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      total += countFilesRecursively(join(dir, entry.name));
    } else if (entry.isFile()) {
      total += 1;
    }
  }
  return total;
}

describePg(
  'G0-12 Independent Security, Privacy (E01/E07/E08/E10/E14/E15) & PostgreSQL Concurrency/Rollback Gate',
  () => {
    const client = new PrismaClient();
    const createdExpenseIds: string[] = [];
    const originalStorageDir = process.env.ATTACHMENTS_STORAGE_DIR;
    let qaStorageDir: string | undefined;
    let suiteStartedAt: Date;

    beforeAll(async () => {
      suiteStartedAt = new Date();
      qaStorageDir = mkdtempSync(join(tmpdir(), 'rospin-qa-sec-'));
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

    it('E14 + AC-4 + E07: synthetic full IBAN is absent across ALL non-finance surfaces (JSON, non-vacuous SSR/HTML, redacted PDF, CSV, console logs, AuditLog, errors)', async () => {
      const capturedLogs: string[] = [];
      const captureLog = (...args: unknown[]) => {
        capturedLogs.push(
          args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')
        );
      };
      const logSpy = vi.spyOn(console, 'log').mockImplementation(captureLog);
      const infoSpy = vi.spyOn(console, 'info').mockImplementation(captureLog);
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(captureLog);
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(captureLog);

      try {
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

        // Transition to SUBMITTED and capture real Coordinator DTO (active tab = SUBMITTED)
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

        const coordSubmittedDto = (
          (await (
            await getExpenseById(
              new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
                headers: { cookie: coordCluj.cookie },
              }),
              { params: Promise.resolve({ id: expense.id }) }
            )
          ).json()) as { expense: ExpenseDto }
        ).expense;

        // Approve and capture real Admin DTO (FinanceWorkspaceView default tab = APPROVED)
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

        const adminApprovedDto = (
          (await (
            await getExpenseById(
              new Request(`http://localhost:3000/api/expenses/${expense.id}`, {
                headers: { cookie: admin.cookie },
              }),
              { params: Promise.resolve({ id: expense.id }) }
            )
          ).json()) as { expense: ExpenseDto }
        ).expense;

        // Verify -> Pay -> Generate numbered FINAL PDF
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
        const capturedPaidDtos: Record<string, ExpenseDto> = {};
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
          capturedPaidDtos[label] = (JSON.parse(detailText) as { expense: ExpenseDto }).expense;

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

        // 2. Non-vacuous SSR / RSC HTML sweep across ALL non-finance UI views in both RO and EN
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
          const htmlSurfaces: Array<{ readonly name: string; readonly html: string }> = [
            {
              name: `VolunteerDashboard (${locale})`,
              html: renderLocalized(
                locale,
                React.createElement(VolunteerDashboard, {
                  locale,
                  initialViewer: volViewer,
                  initialExpenses: [capturedPaidDtos.VOLUNTAR as unknown as VolunteerExpenseDto],
                  skipInitialFetch: true,
                })
              ),
            },
            {
              name: `ExpenseFormView (${locale})`,
              html: renderLocalized(
                locale,
                React.createElement(ExpenseFormView, {
                  locale,
                  expenseId: expense.id,
                  initialViewer: volViewer,
                  initialExpense: capturedPaidDtos.VOLUNTAR as unknown as VolunteerExpenseDto,
                  skipInitialFetch: true,
                })
              ),
            },
            {
              name: `CoordinatorInboxView SUBMITTED (${locale})`,
              html: renderLocalized(
                locale,
                React.createElement(CoordinatorInboxView, {
                  locale,
                  initialViewer: coordViewer,
                  initialExpenses: [coordSubmittedDto],
                })
              ),
            },
            {
              name: `AdminOversightView (${locale})`,
              html: renderLocalized(
                locale,
                React.createElement(AdminOversightView, {
                  locale,
                  initialViewer: adminViewer,
                  initialExpenses: [capturedPaidDtos.ADMIN!],
                })
              ),
            },
            {
              name: `FinanceWorkspaceView ADMIN read-only APPROVED (${locale})`,
              html: renderLocalized(
                locale,
                React.createElement(FinanceWorkspaceView, {
                  locale,
                  initialViewer: adminViewer,
                  initialExpenses: [adminApprovedDto],
                })
              ),
            },
            {
              name: `ExpenseDetailView VOLUNTAR (${locale})`,
              html: renderLocalized(
                locale,
                React.createElement(ExpenseDetailView, {
                  locale,
                  expenseId: expense.id,
                  initialViewer: volViewer,
                  initialExpense: capturedPaidDtos.VOLUNTAR!,
                })
              ),
            },
            {
              name: `ExpenseDetailView COORDONATOR (${locale})`,
              html: renderLocalized(
                locale,
                React.createElement(ExpenseDetailView, {
                  locale,
                  expenseId: expense.id,
                  initialViewer: coordViewer,
                  initialExpense: capturedPaidDtos.COORDONATOR_FILIALA!,
                })
              ),
            },
            {
              name: `ExpenseDetailView ADMIN (${locale})`,
              html: renderLocalized(
                locale,
                React.createElement(ExpenseDetailView, {
                  locale,
                  expenseId: expense.id,
                  initialViewer: adminViewer,
                  initialExpense: capturedPaidDtos.ADMIN!,
                })
              ),
            },
          ];

          for (const surface of htmlSurfaces) {
            expect(surface.html, `${surface.name} must render masked IBAN (non-vacuous)`).toContain(
              QA_MASKED_IBAN_SWEEP
            );
            expect(surface.html, `${surface.name} must never leak full IBAN`).not.toContain(
              QA_SYNTHETIC_IBAN_SWEEP
            );
          }
        }

        // 3. Redacted PDF bytes sweep (author + coordinator + admin receive redactedPdfBytes; ?variant=full denied)
        for (const nonFin of [vol, coordCluj, admin]) {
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
          new Request(
            `http://localhost:3000/api/reports/export?project=ROSDC&month=${exportMonth}`,
            { headers: { cookie: finCluj.cookie } }
          )
        );
        expect(csvRes.status).toBe(200);
        const csvText = await csvRes.text();
        expect(csvText).toContain(expense.id);
        expect(csvText).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);

        // 5. AuditLog.details sweep across Expense, Attachment, ExpenseDocument, Report
        const auditRows = await client.auditLog.findMany({
          where: {
            OR: [
              { entity: 'Expense', entityId: expense.id },
              { entity: 'Attachment', entityId: attachmentId },
              { entity: 'ExpenseDocument', entityId: doc.id },
              {
                entity: 'Report',
                action: 'decont.exported',
                createdAt: { gte: suiteStartedAt },
              },
            ],
          },
        });
        expect(auditRows.length).toBeGreaterThanOrEqual(6);
        for (const row of auditRows) {
          expect(JSON.stringify(row.details)).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);
        }

        // 6. Error payload sweep (E06 rejection reason containing IBAN must not echo IBAN; live DB version)
        const ac3Row = await client.expense.findUniqueOrThrow({
          where: { id: SEED_IDS.expenses.ac3SelfApproval },
          select: { version: true },
        });
        const errRes = await postReject(
          new Request(
            `http://localhost:3000/api/expenses/${SEED_IDS.expenses.ac3SelfApproval}/reject`,
            {
              method: 'POST',
              headers: coordCluj.jsonHeaders(),
              body: JSON.stringify({
                version: ac3Row.version,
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

        // 8. Server console logs anti-leak check (E14 / AGENTS.md §15.4)
        expect(capturedLogs.join('\n')).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);
      } finally {
        logSpy.mockRestore();
        infoSpy.mockRestore();
        warnSpy.mockRestore();
        errorSpy.mockRestore();
      }
    });

    it('E01 + E08 + E14 + E15: restricted IBAN-in-receipt isolation, UNCLASSIFIED governance, dangerous/spoofed uploads, and CSRF vs RBAC distinction', async () => {
      const vol = await loginQaUser(SEED_IDS.users.voluntarCluj);
      const coordCluj = await loginQaUser(SEED_IDS.users.coordinatorCluj);
      const coordBuc = await loginQaUser(SEED_IDS.users.coordinatorBucuresti);
      const finCluj = await loginQaUser(SEED_IDS.users.financiarCluj);
      const admin = await loginQaUser(SEED_IDS.users.admin);
      const dual = await loginQaUser(SEED_IDS.users.dualVolunteerCoordinatorCluj);

      const ac3Row = await client.expense.findUniqueOrThrow({
        where: { id: SEED_IDS.expenses.ac3SelfApproval },
        select: { version: true },
      });

      // E08: Missing CSRF on self-approval returns CSRF_INVALID (BEFORE domain RBAC SELF_APPROVAL_FORBIDDEN)
      const noCsrfRes = await postApprove(
        new Request(
          `http://localhost:3000/api/expenses/${SEED_IDS.expenses.ac3SelfApproval}/approve`,
          {
            method: 'POST',
            headers: dual.jsonHeaders(false),
            body: JSON.stringify({ version: ac3Row.version }),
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
            body: JSON.stringify({ version: ac3Row.version }),
          }
        ),
        { params: Promise.resolve({ id: SEED_IDS.expenses.ac3SelfApproval }) }
      );
      expect(badOriginRes.status).toBe(403);
      expect(((await badOriginRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.CSRF_ORIGIN_INVALID
      );

      // E01 seeded fixture: Coordinator cannot approve pre-seeded RESTRICTED_SENSITIVE expense
      const seededRestricted = await client.expense.findUniqueOrThrow({
        where: { id: SEED_IDS.expenses.restrictedFixture },
        select: { version: true },
      });
      const seededBlockedApprove = await postApprove(
        new Request(
          `http://localhost:3000/api/expenses/${SEED_IDS.expenses.restrictedFixture}/approve`,
          {
            method: 'POST',
            headers: coordCluj.jsonHeaders(),
            body: JSON.stringify({ version: seededRestricted.version }),
          }
        ),
        { params: Promise.resolve({ id: SEED_IDS.expenses.restrictedFixture }) }
      );
      expect(seededBlockedApprove.status).toBe(409);
      expect(((await seededBlockedApprove.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.ATTACHMENT_REVIEW_REQUIRED
      );

      // Create draft expense for upload validation, UNCLASSIFIED, and RESTRICTED_SENSITIVE tests
      let draftExp = (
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
      createdExpenseIds.push(draftExp.id);

      draftExp = (
        (await (
          await patchExpense(
            new Request(`http://localhost:3000/api/expenses/${draftExp.id}`, {
              method: 'PATCH',
              headers: vol.jsonHeaders(),
              body: JSON.stringify({ version: draftExp.version, iban: QA_SYNTHETIC_IBAN_SWEEP }),
            }),
            { params: Promise.resolve({ id: draftExp.id }) }
          )
        ).json()) as { expense: ExpenseDto }
      ).expense;

      draftExp = (
        (await (
          await postLine(
            new Request(`http://localhost:3000/api/expenses/${draftExp.id}/lines`, {
              method: 'POST',
              headers: vol.jsonHeaders(),
              body: JSON.stringify({
                version: draftExp.version,
                date: '2026-12-10',
                supplier: 'Clinică Sensibilă Demo SRL',
                documentType: 'INVOICE',
                documentNumber: 'FAC-E01-1',
                amountMinor: 6000,
              }),
            }),
            { params: Promise.resolve({ id: draftExp.id }) }
          )
        ).json()) as { expense: ExpenseDto }
      ).expense;
      const lineId = draftExp.lines![0]!.id;

      // Dangerous SVG, HTML, and spoofed-magic-byte PNG all rejected with 415 UNSUPPORTED_MEDIA_TYPE
      const dangerousUploads: Array<{
        readonly fixture: 'evil-xss.svg' | 'evil-page.html' | 'fake-png.png';
        readonly mime: string;
      }> = [
        { fixture: 'evil-xss.svg', mime: 'image/svg+xml' },
        { fixture: 'evil-page.html', mime: 'text/html' },
        { fixture: 'fake-png.png', mime: 'image/png' },
      ];
      for (const item of dangerousUploads) {
        const bytes = loadQaReceiptFixture(item.fixture);
        const badFd = new FormData();
        badFd.append('file', new File([new Uint8Array(bytes)], item.fixture, { type: item.mime }));
        badFd.append('version', String(draftExp.version));
        badFd.append('confirmedNoSensitiveData', 'true');
        const badUploadRes = await postAttachment(
          new Request(
            `http://localhost:3000/api/expenses/${draftExp.id}/lines/${lineId}/attachments`,
            {
              method: 'POST',
              headers: vol.multipartHeaders(),
              body: badFd,
            }
          ),
          { params: Promise.resolve({ id: draftExp.id, lineId }) }
        );
        expect(badUploadRes.status, `${item.fixture} must be rejected`).toBe(415);
      }

      // E01 §2.3: Client cannot directly spoof `sensitivityStatus=STANDARD` in upload FormData
      const pdfBytes = loadQaReceiptFixture('valid-receipt.pdf');
      const spoofStatusFd = new FormData();
      spoofStatusFd.append(
        'file',
        new File([new Uint8Array(pdfBytes)], 'spoof.pdf', { type: 'application/pdf' })
      );
      spoofStatusFd.append('version', String(draftExp.version));
      spoofStatusFd.append('sensitivityStatus', 'STANDARD');
      const spoofStatusRes = await postAttachment(
        new Request(
          `http://localhost:3000/api/expenses/${draftExp.id}/lines/${lineId}/attachments`,
          {
            method: 'POST',
            headers: vol.multipartHeaders(),
            body: spoofStatusFd,
          }
        ),
        { params: Promise.resolve({ id: draftExp.id, lineId }) }
      );
      expect(spoofStatusRes.status).toBe(400);

      // E01 §2.3 & §2.4: Upload without attestation -> UNCLASSIFIED (denied to coord/admin, blocks submit, author may re-attest STANDARD in DRAFT)
      const unclassifiedFd = new FormData();
      unclassifiedFd.append(
        'file',
        new File([new Uint8Array(pdfBytes)], 'unclassified.pdf', { type: 'application/pdf' })
      );
      unclassifiedFd.append('version', String(draftExp.version));
      const unclassifiedRes = await postAttachment(
        new Request(
          `http://localhost:3000/api/expenses/${draftExp.id}/lines/${lineId}/attachments`,
          {
            method: 'POST',
            headers: vol.multipartHeaders(),
            body: unclassifiedFd,
          }
        ),
        { params: Promise.resolve({ id: draftExp.id, lineId }) }
      );
      expect(unclassifiedRes.status).toBe(201);
      const unclassifiedJson = (await unclassifiedRes.json()) as {
        attachment: { id: string; sensitivityStatus: string };
        expense: ExpenseDto;
      };
      expect(unclassifiedJson.attachment.sensitivityStatus).toBe('UNCLASSIFIED');
      draftExp = unclassifiedJson.expense;

      for (const nonFin of [coordCluj, admin]) {
        const deniedUnclassified = await getAttachment(
          new Request(`http://localhost:3000/api/attachments/${unclassifiedJson.attachment.id}`, {
            headers: { cookie: nonFin.cookie },
          }),
          { params: Promise.resolve({ id: unclassifiedJson.attachment.id }) }
        );
        expect(deniedUnclassified.status).toBe(403);
      }

      const submitUnclassifiedRes = await postSubmit(
        new Request(`http://localhost:3000/api/expenses/${draftExp.id}/submit`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: draftExp.version }),
        }),
        { params: Promise.resolve({ id: draftExp.id }) }
      );
      expect(submitUnclassifiedRes.status).toBe(422);

      // Author re-attests UNCLASSIFIED -> STANDARD in DRAFT
      const reattestRes = await patchClassification(
        new Request(
          `http://localhost:3000/api/attachments/${unclassifiedJson.attachment.id}/classification`,
          {
            method: 'PATCH',
            headers: vol.jsonHeaders(),
            body: JSON.stringify({ confirmedNoSensitiveData: true, version: draftExp.version }),
          }
        ),
        { params: Promise.resolve({ id: unclassifiedJson.attachment.id }) }
      );
      expect(reattestRes.status).toBe(200);
      expect(
        ((await reattestRes.json()) as { attachment: { sensitivityStatus: string } }).attachment
          .sensitivityStatus
      ).toBe('STANDARD');
      draftExp = (
        (await (
          await getExpenseById(
            new Request(`http://localhost:3000/api/expenses/${draftExp.id}`, {
              headers: { cookie: vol.cookie },
            }),
            { params: Promise.resolve({ id: draftExp.id }) }
          )
        ).json()) as { expense: ExpenseDto }
      ).expense;

      // 1. Draft with RESTRICTED_SENSITIVE attachment is blocked on submit (E09 §10.2 -> 422), and author cannot downgrade it
      const ibanBearingReceiptPdf = await createSyntheticPdfWithText([
        'Fictional Demo Receipt (E14 Restricted Fixture)',
        `Account: ${QA_SYNTHETIC_IBAN_SWEEP}`,
      ]);
      const cleanRedactedReceiptPdf = await createSyntheticPdfWithText([
        'Fictional Demo Receipt (FINANCE VERIFIED REDACTED COPY)',
        'Account: [REDACTED BY FINANCE]',
      ]);

      const restrictedDraftFd = new FormData();
      restrictedDraftFd.append(
        'file',
        new File([new Uint8Array(ibanBearingReceiptPdf)], 'sensibil-draft.pdf', {
          type: 'application/pdf',
        })
      );
      restrictedDraftFd.append('version', String(draftExp.version));
      restrictedDraftFd.append('containsSensitiveData', 'true');
      const restrictedUpload = await postAttachment(
        new Request(
          `http://localhost:3000/api/expenses/${draftExp.id}/lines/${lineId}/attachments`,
          {
            method: 'POST',
            headers: vol.multipartHeaders(),
            body: restrictedDraftFd,
          }
        ),
        { params: Promise.resolve({ id: draftExp.id, lineId }) }
      );
      expect(restrictedUpload.status).toBe(201);
      const restrictedJson = (await restrictedUpload.json()) as {
        attachment: { id: string; sensitivityStatus: string };
        expense: ExpenseDto;
      };
      expect(restrictedJson.attachment.sensitivityStatus).toBe('RESTRICTED_SENSITIVE');
      draftExp = restrictedJson.expense;

      // Author cannot downgrade RESTRICTED_SENSITIVE -> STANDARD (E01 §2.4)
      const downgradeAttempt = await patchClassification(
        new Request(
          `http://localhost:3000/api/attachments/${restrictedJson.attachment.id}/classification`,
          {
            method: 'PATCH',
            headers: vol.jsonHeaders(),
            body: JSON.stringify({ confirmedNoSensitiveData: true, version: draftExp.version }),
          }
        ),
        { params: Promise.resolve({ id: restrictedJson.attachment.id }) }
      );
      expect(downgradeAttempt.status).toBe(409);

      const blockedSubmitRes = await postSubmit(
        new Request(`http://localhost:3000/api/expenses/${draftExp.id}/submit`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: draftExp.version }),
        }),
        { params: Promise.resolve({ id: draftExp.id }) }
      );
      expect(blockedSubmitRes.status).toBe(422);
      expect(((await blockedSubmitRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.EXPENSE_INCOMPLETE
      );

      // 2. Submit a STANDARD expense with an IBAN-bearing receipt, then Finance escalates -> RESTRICTED_SENSITIVE (E01 + E14 §15)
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
        new File([new Uint8Array(ibanBearingReceiptPdf)], 'escaladat.pdf', {
          type: 'application/pdf',
        })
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
      let escalatedExp = ((await submitOkRes.json()) as { expense: ExpenseDto }).expense;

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
      escalatedExp = (
        (await (
          await getExpenseById(
            new Request(`http://localhost:3000/api/expenses/${escalatedExp.id}`, {
              headers: { cookie: coordCluj.cookie },
            }),
            { params: Promise.resolve({ id: escalatedExp.id }) }
          )
        ).json()) as { expense: ExpenseDto }
      ).expense;

      // Original IBAN-bearing PDF denied to Author (403), Coordinator (403), Admin (403), and cross-branch Coordinator (404)
      for (const nonFin of [vol, coordCluj, admin]) {
        const deniedRes = await getAttachment(
          new Request(`http://localhost:3000/api/attachments/${attId}`, {
            headers: { cookie: nonFin.cookie },
          }),
          { params: Promise.resolve({ id: attId }) }
        );
        expect(deniedRes.status).toBe(403);
        expect(await deniedRes.text()).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);
      }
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
        new Request(`http://localhost:3000/api/expenses/${escalatedExp.id}/approve`, {
          method: 'POST',
          headers: coordCluj.jsonHeaders(),
          body: JSON.stringify({ version: escalatedExp.version }),
        }),
        { params: Promise.resolve({ id: escalatedExp.id }) }
      );
      expect(blockedApproveRes.status).toBe(409);
      expect(((await blockedApproveRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.ATTACHMENT_REVIEW_REQUIRED
      );

      // Finance uploads verified clean redacted PDF -> Coordinator/Admin get ONLY clean redacted bytes (ZERO IBAN), original still 403
      const redactedFd = new FormData();
      redactedFd.append(
        'file',
        new File([new Uint8Array(cleanRedactedReceiptPdf)], 'sensibil-redacted.pdf', {
          type: 'application/pdf',
        })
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

      for (const nonFin of [coordCluj, admin]) {
        const redactedDl = await getAttachment(
          new Request(`http://localhost:3000/api/attachments/${attId}?variant=redacted`, {
            headers: { cookie: nonFin.cookie },
          }),
          { params: Promise.resolve({ id: attId }) }
        );
        expect(redactedDl.status).toBe(200);
        const redactedBytes = new Uint8Array(await redactedDl.arrayBuffer());
        expect(Buffer.from(redactedBytes).toString('latin1')).not.toContain(
          QA_SYNTHETIC_IBAN_SWEEP
        );
        const extractedRedactedReceipt = await extractPdfText(redactedBytes);
        expect(extractedRedactedReceipt.text).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);
        expect(extractedRedactedReceipt.text).toContain('REDACTED BY FINANCE');

        const origDenied = await getAttachment(
          new Request(`http://localhost:3000/api/attachments/${attId}?variant=original`, {
            headers: { cookie: nonFin.cookie },
          }),
          { params: Promise.resolve({ id: attId }) }
        );
        expect(origDenied.status).toBe(403);
      }

      // Scoped FINANCIAR CAN still read original IBAN-bearing PDF
      const finOrigDl = await getAttachment(
        new Request(`http://localhost:3000/api/attachments/${attId}?variant=original`, {
          headers: { cookie: finCluj.cookie },
        }),
        { params: Promise.resolve({ id: attId }) }
      );
      expect(finOrigDl.status).toBe(200);
      const extractedOrigReceipt = await extractPdfText(
        new Uint8Array(await finOrigDl.arrayBuffer())
      );
      expect(extractedOrigReceipt.text).toContain(QA_SYNTHETIC_IBAN_SWEEP);

      // Reload latest version (redacted upload on SUBMITTED increments version) and approve
      const refreshed = (
        (await (
          await getExpenseById(
            new Request(`http://localhost:3000/api/expenses/${escalatedExp.id}`, {
              headers: { cookie: coordCluj.cookie },
            }),
            { params: Promise.resolve({ id: escalatedExp.id }) }
          )
        ).json()) as { expense: ExpenseDto }
      ).expense;

      const okApproveRes = await postApprove(
        new Request(`http://localhost:3000/api/expenses/${escalatedExp.id}/approve`, {
          method: 'POST',
          headers: coordCluj.jsonHeaders(),
          body: JSON.stringify({ version: refreshed.version }),
        }),
        { params: Promise.resolve({ id: escalatedExp.id }) }
      );
      expect(okApproveRes.status).toBe(200);
    });

    it('E10 + E14 real PostgreSQL: fault-injected AuditLog failure rolls back approve & attachment upload (zero orphan files), and concurrent approve race yields 200 + 409', async () => {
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

      // 1. E10 + E14: Fault-injected AuditLog failure rolls back AttachmentService.upload AND cleans up staged file
      const volViewer = await loadViewerById(SEED_IDS.users.voluntarCluj, client);
      expect(volViewer).not.toBeNull();
      const isolatedRollbackDir = mkdtempSync(join(tmpdir(), 'rospin-qa-att-rb-'));
      try {
        const failingAttachmentAudit: AuditService = {
          async log() {
            throw new Error('QA_INJECTED_ATTACHMENT_AUDIT_ROLLBACK');
          },
        };
        const isolatedStorage = new LocalDiskStorageProvider({ baseDir: isolatedRollbackDir });
        const faultyAttachmentService = new AttachmentService({
          db: client,
          audit: failingAttachmentAudit,
          storage: isolatedStorage,
        });
        const pngBytesForRollback = loadQaReceiptFixture('valid-receipt.png');
        const rbFd = new FormData();
        rbFd.append(
          'file',
          new File([new Uint8Array(pngBytesForRollback)], 'rollback.png', { type: 'image/png' })
        );
        rbFd.append('version', String(expense.version));
        rbFd.append('confirmedNoSensitiveData', 'true');

        await expect(
          faultyAttachmentService.upload(volViewer!, expense.id, lineId, rbFd)
        ).rejects.toThrow('QA_INJECTED_ATTACHMENT_AUDIT_ROLLBACK');

        const persistedAttCount = await client.attachment.count({
          where: { expenseLineId: lineId },
        });
        expect(persistedAttCount).toBe(0);
        expect(countFilesRecursively(isolatedRollbackDir)).toBe(0);
      } finally {
        rmSync(isolatedRollbackDir, { recursive: true, force: true });
      }

      // Now upload valid attachment & submit for approve rollback + concurrency race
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

      // 2. Fault-injected AuditLog failure rolls back WorkflowService.approve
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

      // 3. Simultaneous approve race on same version -> exactly one 200 and one 409 CONFLICT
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
