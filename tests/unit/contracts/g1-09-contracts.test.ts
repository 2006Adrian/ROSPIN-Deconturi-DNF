import { describe, expect, it } from 'vitest';
import {
  AppError,
  ERROR_CODES,
  G0_DEMO_PROJECTS,
  assertFeatureEnabled,
  getFeatureFlags,
  isValidG0ProjectCode,
  type ReceiptExtractionV2,
} from '@/shared/contracts';
import {
  AutoRedactionDetectedKindsSchema,
  DEFAULT_MAX_UPLOAD_SIZE_BYTES,
  parseDraftExpenseInput,
  parseDraftExpenseLineInput,
  toStoredReceiptSuggestions,
} from '@/shared/validation';

describe('G1-09 Official ROSPIN project catalog & feature flags (#69, ADR-0004)', () => {
  const OFFICIAL_FORM_PROJECT_CODES = [
    'ROSPIN_SAT_1',
    'FAST_EXPO',
    'ROSDC',
    'ADMIN_HQ',
    'RIVER_ROVER',
    'ROSPIN_SCHOOL',
    'FILIALA_CLUJ_NAPOCA',
    'OTHER',
  ] as const;

  const RETAINED_G0_CODES = ['ROSDC', 'MASTERCLASS', 'ROSPIN_ACADEMY'] as const;

  it('exposes all 8 official ROSPIN Google Form projects while retaining G0 demo codes', () => {
    const codes = new Set(G0_DEMO_PROJECTS.map((p) => p.code));
    for (const code of OFFICIAL_FORM_PROJECT_CODES) {
      expect(codes.has(code), `Missing official project ${code}`).toBe(true);
      expect(isValidG0ProjectCode(code)).toBe(true);
    }
    for (const code of RETAINED_G0_CODES) {
      expect(codes.has(code), `Missing retained G0 project ${code}`).toBe(true);
      expect(isValidG0ProjectCode(code)).toBe(true);
    }
  });

  it('defaults AUTO_REDACTION_ENABLED to false and keeps 10 MiB upload limit', () => {
    const flags = getFeatureFlags({});
    expect(flags.AUTO_REDACTION_ENABLED).toBe(false);
    expect(flags.PROJECT_BUDGETS_ENABLED).toBe(false);
    expect(flags.ADVANCES_ENABLED).toBe(false);
    expect(() => assertFeatureEnabled('AUTO_REDACTION_ENABLED', {})).toThrow(AppError);
    expect(() =>
      assertFeatureEnabled('AUTO_REDACTION_ENABLED', { AUTO_REDACTION_ENABLED: 'true' })
    ).not.toThrow();
    expect(DEFAULT_MAX_UPLOAD_SIZE_BYTES).toBe(10 * 1024 * 1024);
  });
});

describe('G1-09 Additive ExpenseLine form & foreign-currency validation (#69)', () => {
  it('accepts G0 RON-only lines and additive Google Form + coherent EUR conversion lines', () => {
    const ronLine = parseDraftExpenseLineInput({
      date: '2026-12-10',
      supplier: 'Papetărie Demo SRL',
      supplierCui: 'RO12345678',
      description: 'Consumabile workshop ROSPIN School',
      documentType: 'INVOICE',
      documentNumber: 'FAC-100',
      amountMinor: 15000,
    });
    expect(ronLine.supplierCui).toBe('RO12345678');
    expect(ronLine.description).toBe('Consumabile workshop ROSPIN School');

    const eurLine = parseDraftExpenseLineInput({
      date: '2026-12-10',
      supplier: 'ESA Store GmbH',
      supplierCui: 'DE123456789',
      description: 'Componente ROSPIN-SAT-1',
      documentType: 'INVOICE',
      documentNumber: 'INV-2026-42',
      amountMinor: 49750,
      originalCurrency: 'eur',
      originalAmountMinor: 10000,
      exchangeRateMicros: 4_975_000,
      exchangeRateDate: '2026-12-10',
      exchangeRateSource: 'BNR 2026-12-10',
    });
    expect(eurLine.originalCurrency).toBe('EUR');
    expect(eurLine.exchangeRateMicros).toBe(4_975_000);
  });

  it('rejects partial/inconsistent foreign-currency metadata, floats, and client-supplied verifier fields', () => {
    const badLines = [
      // Non-RON missing required conversion metadata
      { originalCurrency: 'EUR', originalAmountMinor: 10000 },
      // RON with foreign metadata attached
      {
        originalCurrency: 'RON',
        originalAmountMinor: 10000,
        exchangeRateMicros: 1_000_000,
        exchangeRateDate: '2026-12-10',
        exchangeRateSource: 'BNR',
      },
      // Float exchangeRateMicros
      {
        originalCurrency: 'EUR',
        originalAmountMinor: 10000,
        exchangeRateMicros: 4.975,
        exchangeRateDate: '2026-12-10',
        exchangeRateSource: 'BNR',
      },
      // Non-positive originalAmountMinor
      {
        originalCurrency: 'EUR',
        originalAmountMinor: 0,
        exchangeRateMicros: 4_975_000,
        exchangeRateDate: '2026-12-10',
        exchangeRateSource: 'BNR',
      },
      // Client trying to spoof Finance verification fields
      {
        originalCurrency: 'EUR',
        originalAmountMinor: 10000,
        exchangeRateMicros: 4_975_000,
        exchangeRateDate: '2026-12-10',
        exchangeRateSource: 'BNR',
        exchangeRateVerifiedById: 'seed-user-financiar-global',
      },
    ];

    for (const bad of badLines) {
      expect(() => parseDraftExpenseLineInput(bad)).toThrow(AppError);
    }
  });

  it('rejects IBAN strings in ExpenseLine.description with 400 SENSITIVE_DATA_FORBIDDEN_IN_TEXT (E06)', () => {
    let caught: unknown;
    try {
      parseDraftExpenseInput({
        project: 'ROSPIN_SAT_1',
        lines: [
          {
            description: 'Plata catre RO00TEST0000000000001234',
            amountMinor: 5000,
          },
        ],
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(AppError);
    expect((caught as AppError).status).toBe(400);
    expect((caught as AppError).code).toBe(ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT);
  });
});

describe('G1-09 Auto-redaction kinds & OCR hint schemas (#69 / #70)', () => {
  it('accepts only deduplicated IBAN/CNP category codes in AutoRedactionDetectedKindsSchema', () => {
    expect(AutoRedactionDetectedKindsSchema.safeParse([]).success).toBe(true);
    expect(AutoRedactionDetectedKindsSchema.safeParse(['IBAN', 'CNP']).success).toBe(true);
    expect(AutoRedactionDetectedKindsSchema.safeParse(['IBAN', 'IBAN']).success).toBe(false);
    expect(AutoRedactionDetectedKindsSchema.safeParse(['RO00TEST0000000000001234']).success).toBe(
      false
    );
    expect(AutoRedactionDetectedKindsSchema.safeParse(['1900101123456']).success).toBe(false);
  });

  it('accepts optional supplierCui, detectedCurrency, and foreignAmountMinor in ReceiptExtractionSuggestions', () => {
    const result: ReceiptExtractionV2 = {
      supplier: 'Furnizor European GmbH',
      supplierCui: 'DE123456789',
      documentDate: '2026-12-10',
      documentType: 'INVOICE',
      documentNumber: 'INV-99',
      amountMinor: null,
      beneficiaryCui: '45667935',
      detectedCurrency: 'eur',
      foreignAmountMinor: 2500,
      warnings: ['FOREIGN_CURRENCY_DETECTED'],
      evidence: {
        supplierCui: [{ page: 1, snippet: 'VAT DE123456789', ruleId: 'cui', confidence: 'HIGH' }],
        detectedCurrency: [
          { page: 1, snippet: 'TOTAL 25.00 EUR', ruleId: 'cur', confidence: 'HIGH' },
        ],
      },
      engineVersion: 'tesseract-7',
      parserVersion: 'parser-2',
    };

    const stored = toStoredReceiptSuggestions(result);
    expect(stored.supplierCui).toBe('DE123456789');
    expect(stored.detectedCurrency).toBe('EUR');
    expect(stored.foreignAmountMinor).toBe(2500);

    expect(() =>
      toStoredReceiptSuggestions({
        ...result,
        supplierCui: 'RO00TEST0000000000001234',
      })
    ).toThrow();
  });
});
