import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AttachmentUploader } from '@/components/volunteer/AttachmentUploader';
import { ExpenseFormView } from '@/components/volunteer/ExpenseFormView';
import {
  evaluateSubmitReadiness,
  type ClientAttachmentDto,
  type ViewerSessionDto,
  type VolunteerExpenseDto,
} from '@/lib/client';

(globalThis as unknown as { React: typeof React }).React = React;

const VOLUNTEER_VIEWER: ViewerSessionDto = {
  id: 'seed-user-voluntar-cluj',
  email: 'voluntar.cluj@example.com',
  name: 'Demo Voluntar Cluj',
  branch: 'CLUJ_NAPOCA',
  roles: [{ role: 'VOLUNTAR', branch: 'CLUJ_NAPOCA' }],
  roleNames: ['VOLUNTAR'],
  volunteerBranches: {
    allowedBranches: ['CLUJ_NAPOCA'],
    autoAssignedBranch: 'CLUJ_NAPOCA',
    requiresSelection: false,
  },
};

function makeAttachment(overrides: Partial<ClientAttachmentDto> = {}): ClientAttachmentDto {
  return {
    id: 'att-ocr-1',
    expenseLineId: 'line-ocr-1',
    originalName: 'bon-demo.png',
    mimeType: 'image/png',
    sizeBytes: 2048,
    sensitivityStatus: 'STANDARD',
    classificationSource: 'UPLOADER_ATTESTATION',
    classifiedAt: '2026-12-12T10:00:00.000Z',
    hasVerifiedRedaction: false,
    createdAt: '2026-12-12T10:00:00.000Z',
    downloadUrl: '/api/attachments/att-ocr-1',
    ...overrides,
  };
}

function makeDraftExpense(attachments: readonly ClientAttachmentDto[]): VolunteerExpenseDto {
  return {
    id: 'exp-ocr-1',
    authorId: VOLUNTEER_VIEWER.id,
    project: 'ROSDC',
    branch: 'CLUJ_NAPOCA',
    status: 'DRAFT',
    ibanMasked: 'RO00 **** 1234',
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
        id: 'line-ocr-1',
        expenseId: 'exp-ocr-1',
        date: '2026-12-10',
        supplier: 'Papetărie Demo SRL',
        documentType: 'FISCAL_RECEIPT',
        documentNumber: 'BF-0042',
        amountMinor: 4550,
        createdAt: '2026-12-12T10:00:00.000Z',
        updatedAt: '2026-12-12T10:00:00.000Z',
        attachments,
      },
    ],
  };
}

describe('G1-06 Streamlined OCR-first UX, Auto-Redaction Status & Privacy (#23)', () => {
  it('renders inline OCR-first assistant in RO & EN with accessible labels when OCR_ENABLED=true, and omits it when OCR_ENABLED=false', () => {
    const expense = makeDraftExpense([
      makeAttachment({ id: 'att-1', originalName: 'bon-1.png' }),
      makeAttachment({ id: 'att-2', originalName: 'factura-2.pdf', mimeType: 'application/pdf' }),
    ]);

    const roHtml = renderToStaticMarkup(
      React.createElement(ExpenseFormView, {
        locale: 'ro',
        expenseId: expense.id,
        initialViewer: VOLUNTEER_VIEWER,
        initialExpense: expense,
        skipInitialFetch: true,
        receiptFeatures: { ocr: true, pdf: true, duplicates: false },
      })
    );
    expect(roHtml).toContain('data-testid="ocr-inline-assistant"');
    expect(roHtml).toContain('Asistent OCR bon / factură');
    expect(roHtml).toContain('accept="image/*,application/pdf,.jpg,.jpeg,.png,.pdf"');
    expect(roHtml).not.toContain('<dialog');

    // Every <input id="..."> and <select id="..."> must have a bound <label for="...">
    for (const match of roHtml.matchAll(/<(?:input|select)[^>]*\sid="([^"]+)"/g)) {
      const id = match[1];
      expect(roHtml, `Missing <label for="${id}">`).toContain(`for="${id}"`);
    }

    const enHtml = renderToStaticMarkup(
      React.createElement(ExpenseFormView, {
        locale: 'en',
        expenseId: expense.id,
        initialViewer: VOLUNTEER_VIEWER,
        initialExpense: expense,
        skipInitialFetch: true,
        receiptFeatures: { ocr: true, pdf: true, duplicates: false },
      })
    );
    expect(enHtml).toContain('data-testid="ocr-inline-assistant"');
    expect(enHtml).toContain('Receipt OCR assistant');
    expect(enHtml).toContain('Read receipt');

    // Disabled flags keep G0 UI untouched (no inline OCR assistant rendered)
    const g0Html = renderToStaticMarkup(
      React.createElement(ExpenseFormView, {
        locale: 'ro',
        expenseId: expense.id,
        initialViewer: VOLUNTEER_VIEWER,
        initialExpense: expense,
        skipInitialFetch: true,
        receiptFeatures: { ocr: false, pdf: false, duplicates: false },
      })
    );
    expect(g0Html).not.toContain('data-testid="ocr-inline-assistant"');
  });

  it('displays AUTO_OCR_REDACTION status with redacted-only download link and blocks restricted/failed originals (E01 / #70)', () => {
    const autoRedacted = makeAttachment({
      id: 'att-auto-redacted',
      originalName: 'extras-mascat.pdf',
      mimeType: 'application/pdf',
      sensitivityStatus: 'RESTRICTED_SENSITIVE',
      classificationSource: 'AUTO_OCR_REDACTION',
      hasVerifiedRedaction: true,
      autoRedactionStatus: 'REDACTED',
      autoRedactionDetectedKinds: ['IBAN', 'CNP'],
      downloadUrl: '/api/attachments/att-auto-redacted',
    });

    const failedRedaction = makeAttachment({
      id: 'att-failed-redaction',
      originalName: 'buletin-eroare.png',
      sensitivityStatus: 'RESTRICTED_SENSITIVE',
      hasVerifiedRedaction: false,
      autoRedactionStatus: 'FAILED',
      autoRedactionDetectedKinds: ['CNP'],
      downloadUrl: '/api/attachments/att-failed-redaction',
    });

    const htmlRo = renderToStaticMarkup(
      React.createElement(AttachmentUploader, {
        locale: 'ro',
        expenseId: 'exp-1',
        lineId: 'line-1',
        expenseVersion: 1,
        attachments: [autoRedacted, failedRedaction],
        editable: true,
        ocrAutoEnabled: true,
        onChanged: () => undefined,
      })
    );

    expect(htmlRo).toContain('data-testid="auto-redaction-status-att-auto-redacted"');
    expect(htmlRo).toContain('Redactat automat (IBAN, CNP)');
    expect(htmlRo).toContain('href="/api/attachments/att-auto-redacted?variant=redacted"');
    expect(htmlRo).not.toContain('href="/api/attachments/att-auto-redacted"');

    // Failed auto-redaction: fail-closed badge and ZERO clickable original link
    expect(htmlRo).toContain('data-testid="auto-redaction-failed-att-failed-redaction"');
    expect(htmlRo).toContain('data-testid="restricted-blocked-att-failed-redaction"');
    expect(htmlRo).not.toContain('href="/api/attachments/att-failed-redaction');

    // English copy check
    const htmlEn = renderToStaticMarkup(
      React.createElement(AttachmentUploader, {
        locale: 'en',
        expenseId: 'exp-1',
        lineId: 'line-1',
        expenseVersion: 1,
        attachments: [autoRedacted, failedRedaction],
        editable: true,
        ocrAutoEnabled: true,
        onChanged: () => undefined,
      })
    );
    expect(htmlEn).toContain('Auto-redacted (IBAN, CNP)');
    expect(htmlEn).toContain('Download redacted copy');
    expect(htmlEn).toContain('Auto-redaction failed — Finance review required');

    // Submit readiness accepts verified AUTO_OCR_REDACTION and blocks FAILED auto-redaction
    const readyExpense = makeDraftExpense([autoRedacted]);
    expect(evaluateSubmitReadiness(readyExpense, readyExpense.lines!).canSubmit).toBe(true);

    const failedExpense = makeDraftExpense([failedRedaction]);
    expect(evaluateSubmitReadiness(failedExpense, failedExpense.lines!).canSubmit).toBe(false);
    expect(
      evaluateSubmitReadiness(failedExpense, failedExpense.lines!).allAttachmentsClassifiedSafe
    ).toBe(false);
  });

  it('enforces static privacy, zero-Prisma, zero-browser-storage, and 360px CSS overflow guards across #23 files', () => {
    const codeFiles = [
      'src/components/receipt-review/OcrReview.tsx',
      'src/components/receipt-review/DuplicateReviewPanel.tsx',
      'src/lib/client/receipt-review.ts',
      'src/components/volunteer/AttachmentUploader.tsx',
    ];
    for (const rel of codeFiles) {
      const src = readFileSync(resolve(process.cwd(), rel), 'utf8');
      const stripped = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(stripped, `Prisma import in ${rel}`).not.toMatch(
        /from\s+['"]@prisma\/client['"]|@\/infrastructure\/db\/prisma/
      );
      expect(stripped, `Browser storage usage in ${rel}`).not.toMatch(
        /\blocalStorage\b|\bsessionStorage\b/
      );
    }

    const css = readFileSync(
      resolve(process.cwd(), 'src/components/receipt-review/Review.module.css'),
      'utf8'
    );
    expect(css).toContain('overflow-wrap: anywhere');
    expect(css).toContain('min-width: 0');
    expect(css).toContain('box-sizing: border-box');
  });
});
