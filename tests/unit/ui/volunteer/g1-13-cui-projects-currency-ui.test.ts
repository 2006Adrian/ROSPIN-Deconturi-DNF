import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { NextIntlClientProvider } from 'next-intl';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import enCatalog from '../../../../messages/en.json';
import roCatalog from '../../../../messages/ro.json';
import { ExpenseDetailView } from '@/components/expense-detail/ExpenseDetailView';
import { PdfRegistryPanel } from '@/components/finance/PdfRegistryPanel';
import { RospinCuiReminder } from '@/components/shared/RospinCuiReminder';
import { ExpenseFormView } from '@/components/volunteer/ExpenseFormView';
import {
  convertForeignMinorToRonMinor,
  evaluateSubmitReadiness,
  formatExchangeRateMicros,
  formatMinorWithCurrency,
  getVolunteerMessages,
  isLineDraftDirty,
  parseExchangeRateToMicros,
  rateMicrosToInputString,
  resolveLineDraftRonMinor,
  validateAndBuildLinePayload,
  type EditableLineDraft,
  type ViewerSessionDto,
  type VolunteerExpenseDto,
} from '@/lib/client';
import { G0_DEMO_PROJECTS } from '@/shared/contracts/projects';
import type {
  ExpenseDto,
  ViewerSessionDto as SharedViewerSessionDto,
} from '@/shared/dto/expense-dto';
import { parseDraftExpenseLineInput } from '@/shared/validation/expense-schemas';

// Vitest uses classic JSX transform when tsconfig.json sets jsx: "preserve" for Next.js
(globalThis as unknown as { React: typeof React }).React = React;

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

const VOLUNTEER_VIEWER: ViewerSessionDto = {
  id: 'vol-1',
  email: 'voluntar@example.com',
  name: 'Demo Voluntar',
  branch: 'CLUJ_NAPOCA',
  roles: [{ role: 'VOLUNTAR', branch: 'CLUJ_NAPOCA' }],
  roleNames: ['VOLUNTAR'],
  volunteerBranches: {
    allowedBranches: ['CLUJ_NAPOCA'],
    autoAssignedBranch: 'CLUJ_NAPOCA',
    requiresSelection: false,
  },
};

const FINANCE_VIEWER: SharedViewerSessionDto = {
  id: 'fin-1',
  email: 'financiar@example.com',
  name: 'Demo Financiar',
  branch: 'CLUJ_NAPOCA',
  roles: [{ role: 'FINANCIAR', branch: 'CLUJ_NAPOCA' }],
  roleNames: ['FINANCIAR'],
  volunteerBranches: {
    allowedBranches: [],
    autoAssignedBranch: null,
    requiresSelection: false,
  },
};

const COORD_VIEWER: SharedViewerSessionDto = {
  id: 'coord-1',
  email: 'coord@example.com',
  name: 'Demo Coordonator',
  branch: 'CLUJ_NAPOCA',
  roles: [{ role: 'COORDONATOR_FILIALA', branch: 'CLUJ_NAPOCA' }],
  roleNames: ['COORDONATOR_FILIALA'],
  volunteerBranches: {
    allowedBranches: [],
    autoAssignedBranch: null,
    requiresSelection: false,
  },
};

function makeForeignExpense(overrides: Partial<ExpenseDto> = {}): ExpenseDto {
  return {
    id: 'exp-fx-73',
    authorId: 'vol-1',
    authorName: 'Demo Voluntar',
    project: 'FILIALA_CLUJ_NAPOCA',
    branch: 'CLUJ_NAPOCA',
    status: 'APPROVED',
    ibanMasked: 'RO00 **** 1234',
    hasIban: true,
    totalMinor: 49750,
    version: 3,
    expenseContentVersion: 2,
    rejectionReason: null,
    submittedAt: '2026-12-10T10:00:00.000Z',
    approvedAt: '2026-12-11T10:00:00.000Z',
    verifiedAt: null,
    paidAt: null,
    createdAt: '2026-12-10T09:00:00.000Z',
    updatedAt: '2026-12-11T10:00:00.000Z',
    lines: [
      {
        id: 'line-eur-1',
        expenseId: 'exp-fx-73',
        date: '2026-12-10',
        supplier: 'Cloud Demo SRL',
        supplierCui: 'RO12345678',
        description: 'Licență software ROSPIN-SAT-1',
        documentType: 'INVOICE',
        documentNumber: 'INV-2026-10',
        amountMinor: 49750,
        originalCurrency: 'EUR',
        originalAmountMinor: 10000,
        exchangeRateMicros: 4975000,
        exchangeRateDate: '2026-12-10',
        exchangeRateSource: 'BNR_MANUAL',
        exchangeRateVerifiedById: null,
        exchangeRateVerifiedAt: null,
        createdAt: '2026-12-10T09:00:00.000Z',
        updatedAt: '2026-12-10T09:00:00.000Z',
        attachments: [],
      },
    ],
    ...overrides,
  };
}

describe('G1-13 Official ROSPIN CUI, BP-01 PDF labels, Expanded Projects & Currency UI (#73)', () => {
  it('renders confirmed legal name Asociația Romanian Space Initiative and CIF/CUI 45667935 in RO and EN without #38 placeholders', () => {
    for (const locale of ['ro', 'en'] as const) {
      const html = renderToStaticMarkup(React.createElement(RospinCuiReminder, { locale }));
      expect(html).toContain('Asociația Romanian Space Initiative');
      expect(html).toContain('CIF / CUI:');
      expect(html).toContain('45667935');
      expect(html).not.toContain('#38');
      expect(html).not.toContain('pending mentor');
      expect(html).not.toContain('în așteptarea confirmării');
    }
  });

  it('renders resolved ROSPIN PDF registry description in PdfRegistryPanel without obsolete pending BP-01 notice', () => {
    const baseExpense = makeForeignExpense({
      status: 'VERIFIED',
      iban: 'RO00TEST0000000000001234',
    });
    for (const locale of ['ro', 'en'] as const) {
      const html = renderToStaticMarkup(
        React.createElement(PdfRegistryPanel, {
          locale,
          expense: baseExpense,
          documents: [],
          isScopedFinance: true,
        })
      );
      expect(html).toContain('Asociația Romanian Space Initiative');
      expect(html).toContain('45667935');
      expect(html).not.toMatch(/BP-01|Layout provizoriu|Provisional layout|pending official/i);
    }
  });

  it('renders all 10 projects from G0_DEMO_PROJECTS in ExpenseFormView across RO and EN', () => {
    const roHtml = renderWithIntl(
      'ro',
      React.createElement(ExpenseFormView, {
        locale: 'ro',
        initialViewer: VOLUNTEER_VIEWER,
        initialExpense: null,
        skipInitialFetch: true,
      })
    );
    const enHtml = renderWithIntl(
      'en',
      React.createElement(ExpenseFormView, {
        locale: 'en',
        initialViewer: VOLUNTEER_VIEWER,
        initialExpense: null,
        skipInitialFetch: true,
      })
    );

    expect(G0_DEMO_PROJECTS).toHaveLength(10);
    for (const proj of G0_DEMO_PROJECTS) {
      expect(roHtml).toContain(`value="${proj.code}"`);
      expect(roHtml).toContain(proj.nameRo);
      expect(enHtml).toContain(`value="${proj.code}"`);
      expect(enHtml).toContain(proj.nameEn);
    }
    expect(roHtml).toContain('Filiala Cluj-Napoca');
    expect(enHtml).toContain('Cluj-Napoca Branch');
  });

  it('parses BNR exchange rates and converts foreign amounts deterministically with half-up BigInt math', () => {
    expect(parseExchangeRateToMicros('4.9750')).toEqual({
      ok: true,
      exchangeRateMicros: 4_975_000,
    });
    expect(parseExchangeRateToMicros('4,976543')).toEqual({
      ok: true,
      exchangeRateMicros: 4_976_543,
    });
    expect(parseExchangeRateToMicros('')).toEqual({ ok: false, reason: 'EMPTY' });
    expect(parseExchangeRateToMicros('0')).toEqual({ ok: false, reason: 'NOT_POSITIVE' });
    expect(parseExchangeRateToMicros('-4.97')).toEqual({ ok: false, reason: 'NOT_POSITIVE' });
    expect(parseExchangeRateToMicros('4.1234567')).toEqual({
      ok: false,
      reason: 'TOO_MANY_DECIMALS',
    });
    expect(parseExchangeRateToMicros('1000.000001')).toEqual({ ok: false, reason: 'OVERFLOW' });

    // Half-up rounding check: 1001 * 4_975_500 = 4_980_475_500 -> +500_000 / 1_000_000 = 4980
    // vs exact half tie: 100 * 4_955_000 = 495_500_000 -> +500_000 / 1_000_000 = 496 (half up)
    expect(convertForeignMinorToRonMinor(10_000, 4_975_000)).toEqual({
      ok: true,
      amountMinor: 49_750,
    });
    expect(convertForeignMinorToRonMinor(100, 4_955_000)).toEqual({
      ok: true,
      amountMinor: 496,
    });
    expect(convertForeignMinorToRonMinor(1_000_000_000, 10_000_000)).toEqual({
      ok: false,
      reason: 'OVERFLOW',
    });

    expect(formatMinorWithCurrency(10_000, 'EUR', 'ro')).toBe('100,00 EUR');
    expect(formatMinorWithCurrency(10_000, 'EUR', 'en')).toBe('100.00 EUR');
    expect(formatExchangeRateMicros(4_975_000, 'ro')).toBe('4,9750');
    expect(formatExchangeRateMicros(4_975_000, 'en')).toBe('4.9750');
    expect(rateMicrosToInputString(4_975_000)).toBe('4.9750');
  });

  it('validates optional supplierCui/description (E06 IBAN guard) and foreign-currency coherence without guessing dates', () => {
    const messages = getVolunteerMessages('ro');

    const missingRateDateDraft: EditableLineDraft = {
      localKey: 'fx-1',
      date: '2026-12-10',
      supplier: 'Cloud Demo SRL',
      supplierCui: 'RO12345678',
      description: 'Hosting lunar',
      documentType: 'INVOICE',
      documentNumber: 'INV-1',
      amountInput: '',
      currencyMode: 'EUR',
      originalAmountInput: '100.00',
      exchangeRateInput: '4.9750',
      exchangeRateDate: '',
      exchangeRateSource: 'BNR_MANUAL',
    };
    const missingDateRes = validateAndBuildLinePayload(missingRateDateDraft, undefined, messages);
    expect(missingDateRes.ok).toBe(false);
    if (!missingDateRes.ok) {
      expect(missingDateRes.fieldErrors.exchangeRateDate).toBe(
        messages.form.clientValidation.exchangeRateDateRequired
      );
    }

    const ibanInDescDraft: EditableLineDraft = {
      ...missingRateDateDraft,
      exchangeRateDate: '2026-12-10',
      description: 'Plata in contul RO00TEST0000000000001234',
    };
    const ibanDescRes = validateAndBuildLinePayload(ibanInDescDraft, undefined, messages);
    expect(ibanDescRes.ok).toBe(false);
    if (!ibanDescRes.ok) {
      expect(ibanDescRes.fieldErrors.description).toBe(
        messages.errors.SENSITIVE_DATA_FORBIDDEN_IN_TEXT
      );
    }

    const validOtherCurrencyDraft: EditableLineDraft = {
      ...missingRateDateDraft,
      currencyMode: 'OTHER',
      customCurrency: 'usd',
      exchangeRateDate: '2026-12-10',
      exchangeRateInput: '4.6000',
    };
    const validRes = validateAndBuildLinePayload(validOtherCurrencyDraft, undefined, messages);
    expect(validRes.ok).toBe(true);
    if (validRes.ok) {
      expect(validRes.payload).toEqual({
        date: '2026-12-10',
        supplier: 'Cloud Demo SRL',
        supplierCui: 'RO12345678',
        description: 'Hosting lunar',
        documentType: 'INVOICE',
        documentNumber: 'INV-1',
        amountMinor: 46000,
        originalCurrency: 'USD',
        originalAmountMinor: 10000,
        exchangeRateMicros: 4_600_000,
        exchangeRateDate: '2026-12-10',
        exchangeRateSource: 'BNR_MANUAL',
      });
      // Must pass frozen #69 backend Zod validator cleanly
      expect(() => parseDraftExpenseLineInput(validRes.payload)).not.toThrow();
    }

    // Switching a persisted foreign-currency line back to RON clears all foreign metadata cleanly
    const backToRonRes = validateAndBuildLinePayload(
      {
        localKey: 'fx-1',
        persistedId: 'line-eur-1',
        date: '2026-12-10',
        supplier: 'Cloud Demo SRL',
        documentType: 'INVOICE',
        documentNumber: 'INV-1',
        amountInput: '497.50',
        currencyMode: 'RON',
      },
      { originalCurrency: 'EUR' },
      messages
    );
    expect(backToRonRes.ok).toBe(true);
    if (backToRonRes.ok) {
      expect(backToRonRes.payload.originalCurrency).toBeNull();
      expect(backToRonRes.payload.originalAmountMinor).toBeNull();
      expect(backToRonRes.payload.exchangeRateMicros).toBeNull();
      expect(backToRonRes.payload.exchangeRateDate).toBeNull();
      expect(backToRonRes.payload.exchangeRateSource).toBeNull();
      expect(() => parseDraftExpenseLineInput(backToRonRes.payload)).not.toThrow();
    }

    // Submit readiness blocks foreign lines with missing rate/date/source
    const readinessIncomplete = evaluateSubmitReadiness(
      { project: 'ROSPIN_SAT_1', hasIban: true },
      [
        {
          id: 'l1',
          expenseId: 'e1',
          date: '2026-12-10',
          supplier: 'Cloud Demo',
          documentType: 'INVOICE',
          documentNumber: 'INV-1',
          amountMinor: 49750,
          originalCurrency: 'EUR',
          originalAmountMinor: 10000,
          exchangeRateMicros: null,
          exchangeRateDate: null,
          exchangeRateSource: null,
          createdAt: '2026-12-10T09:00:00.000Z',
          updatedAt: '2026-12-10T09:00:00.000Z',
          attachments: [
            {
              id: 'a1',
              expenseLineId: 'l1',
              originalName: 'inv.pdf',
              mimeType: 'application/pdf',
              sizeBytes: 1024,
              sensitivityStatus: 'STANDARD',
              classificationSource: 'UPLOADER_ATTESTATION',
              classifiedAt: '2026-12-10T09:05:00.000Z',
              hasVerifiedRedaction: false,
              createdAt: '2026-12-10T09:05:00.000Z',
              downloadUrl: '/api/attachments/a1',
            },
          ],
        },
      ]
    );
    expect(readinessIncomplete.allLinesComplete).toBe(false);
    expect(readinessIncomplete.canSubmit).toBe(false);
  });

  it('renders foreign-currency inputs & bound labels cleanly in ExpenseFormView and preserves dirty tracking', () => {
    const dto = makeForeignExpense({ status: 'DRAFT' });
    const volunteerDto = dto as unknown as VolunteerExpenseDto;

    for (const locale of ['ro', 'en'] as const) {
      const html = renderWithIntl(
        locale,
        React.createElement(ExpenseFormView, {
          locale,
          expenseId: volunteerDto.id,
          initialViewer: VOLUNTEER_VIEWER,
          initialExpense: volunteerDto,
          skipInitialFetch: true,
        })
      );

      expect(html).toContain('RO12345678');
      expect(html).toContain('Licență software ROSPIN-SAT-1');
      expect(html).toContain('BNR_MANUAL');
      expect(html).toContain(locale === 'ro' ? '497,50 RON' : '497.50 RON');
      expect(html).toContain('data-testid="line-ron-preview-line-eur-1"');

      // Every <input id> and <select id> must have a bound <label for="...">
      const controlIds = Array.from(html.matchAll(/<(?:input|select)[^>]*\sid="([^"]+)"/g)).map(
        (m) => m[1]
      );
      expect(controlIds.length).toBeGreaterThan(5);
      for (const id of controlIds) {
        expect(html, `Missing <label for="${id}">`).toContain(`for="${id}"`);
      }
    }

    const cleanDraft: EditableLineDraft = {
      localKey: 'line-eur-1',
      persistedId: 'line-eur-1',
      date: '2026-12-10',
      supplier: 'Cloud Demo SRL',
      supplierCui: 'RO12345678',
      description: 'Licență software ROSPIN-SAT-1',
      documentType: 'INVOICE',
      documentNumber: 'INV-2026-10',
      amountInput: '497.50',
      currencyMode: 'EUR',
      originalAmountInput: '100.00',
      exchangeRateInput: '4.9750',
      exchangeRateDate: '2026-12-10',
      exchangeRateSource: 'BNR_MANUAL',
    };
    const res = resolveLineDraftRonMinor(cleanDraft);
    expect(
      isLineDraftDirty(
        {
          ...cleanDraft,
          amountMinor: res.amountMinor,
          originalAmountMinor: res.originalAmountMinor,
          exchangeRateMicros: res.exchangeRateMicros,
        },
        dto.lines![0]
      )
    ).toBe(false);
  });

  it('renders supplierCui, description, foreign currency details, and role-gated Finance verification button in ExpenseDetailView', () => {
    const unverifiedExp = makeForeignExpense({
      status: 'APPROVED',
      iban: 'RO00TEST0000000000001234',
    });

    // 1. Scoped FINANCIAR sees Verify currency button + pending badge + full IBAN
    const finHtml = renderWithIntl(
      'ro',
      React.createElement(ExpenseDetailView, {
        locale: 'ro',
        expenseId: unverifiedExp.id,
        initialViewer: FINANCE_VIEWER,
        initialExpense: unverifiedExp,
        initialDocuments: [],
      })
    );
    expect(finHtml).toContain('Filiala Cluj-Napoca');
    expect(finHtml).toContain('RO12345678');
    expect(finHtml).toContain('Licență software ROSPIN-SAT-1');
    expect(finHtml).toContain('100,00 EUR');
    expect(finHtml).toContain('1 EUR = 4,9750 RON');
    expect(finHtml).toContain('BNR_MANUAL');
    expect(finHtml).toContain('data-testid="currency-pending-badge-line-eur-1"');
    expect(finHtml).toContain('Verifică cursul valutar');

    // 2. Self-author FINANCIAR has Verify currency button disabled (AC-3)
    const selfFinViewer: SharedViewerSessionDto = { ...FINANCE_VIEWER, id: 'vol-1' };
    const selfFinHtml = renderWithIntl(
      'en',
      React.createElement(ExpenseDetailView, {
        locale: 'en',
        expenseId: unverifiedExp.id,
        initialViewer: selfFinViewer,
        initialExpense: unverifiedExp,
        initialDocuments: [],
      })
    );
    expect(selfFinHtml).toContain('Cluj-Napoca Branch');
    expect(selfFinHtml).toMatch(/disabled=""[^>]*>Verify exchange rate<\/button>/);

    // 3. Coordinator does NOT see Finance verify button and NEVER sees full IBAN
    const coordHtml = renderWithIntl(
      'ro',
      React.createElement(ExpenseDetailView, {
        locale: 'ro',
        expenseId: unverifiedExp.id,
        initialViewer: COORD_VIEWER,
        initialExpense: unverifiedExp,
        initialDocuments: [],
      })
    );
    expect(coordHtml).not.toContain('Verifică cursul valutar');
    expect(coordHtml).not.toContain('RO00TEST0000000000001234');

    // 4. Verified foreign-currency line displays verified badge and hides verify button
    const verifiedExp = makeForeignExpense({
      lines: [
        {
          ...unverifiedExp.lines![0]!,
          exchangeRateVerifiedById: 'fin-1',
          exchangeRateVerifiedAt: '2026-12-11T14:00:00.000Z',
        },
      ],
    });
    const verifiedHtml = renderWithIntl(
      'en',
      React.createElement(ExpenseDetailView, {
        locale: 'en',
        expenseId: verifiedExp.id,
        initialViewer: FINANCE_VIEWER,
        initialExpense: verifiedExp,
        initialDocuments: [],
      })
    );
    expect(verifiedHtml).toContain('data-testid="currency-verified-badge-line-eur-1"');
    expect(verifiedHtml).toContain('Rate verified by Finance');
    expect(verifiedHtml).not.toContain('Verify exchange rate');
  });

  it('static guard: modified #73 UI/client files contain ZERO browser storage keywords or Prisma imports', () => {
    const filesToCheck = [
      'src/components/shared/RospinCuiReminder.tsx',
      'src/components/finance/PdfRegistryPanel.tsx',
      'src/components/volunteer/ExpenseFormView.tsx',
      'src/components/expense-detail/ExpenseDetailView.tsx',
      'src/components/expense-detail/staff-i18n.ts',
      'src/lib/client/money.ts',
      'src/lib/client/types.ts',
      'src/lib/client/iban-client.ts',
      'src/lib/client/volunteer-i18n.ts',
      'messages/ro.json',
      'messages/en.json',
    ];
    const forbiddenStorageRe = new RegExp(['local' + 'Storage', 'session' + 'Storage'].join('|'));
    for (const rel of filesToCheck) {
      const content = readFileSync(resolve(process.cwd(), rel), 'utf8');
      const stripped = content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(stripped, `Prisma import in ${rel}`).not.toMatch(
        /from\s+['"]@prisma\/client['"]|@\/infrastructure\/db\/prisma/
      );
      expect(content, `Browser storage keyword in ${rel}`).not.toMatch(forbiddenStorageRe);
    }
  });
});
