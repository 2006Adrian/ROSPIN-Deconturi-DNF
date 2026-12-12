import {
  AttachmentAutoRedactionStatus,
  AttachmentClassificationSource,
  AttachmentSensitivityStatus,
  Branch,
  DocumentType,
  ExpenseStatus,
  Role,
} from '@prisma/client';
import { describe, expect, it } from 'vitest';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import {
  AppError,
  ERROR_CODES,
  G0_DEMO_PROJECTS,
  assertFeatureEnabled,
  getFeatureFlags,
  isValidG0ProjectCode,
  type ReceiptExtractionV2,
} from '@/shared/contracts';
import { toExpenseDto, type ExpenseSource } from '@/shared/dto/expense-dto';
import {
  AutoRedactionDetectedKindsSchema,
  DEFAULT_MAX_UPLOAD_SIZE_BYTES,
  DraftExpenseLineInputSchema,
  ExpenseRevisionSnapshotSchema,
  MAX_EXCHANGE_RATE_MICROS,
  MAX_LINE_AMOUNT_MINOR,
  assertLineFreeTextSafe,
  convertForeignAmountToRonMinor,
  isAttachmentDtoReadyForCoordinatorReview,
  isAttachmentReadyForCoordinatorReview,
  parseDraftExpenseInput,
  parseDraftExpenseLineInput,
  toStoredReceiptSuggestions,
  validatePersistedExpenseForSubmit,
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

    // Rejects foreignAmountMinor without non-RON detectedCurrency
    expect(() =>
      toStoredReceiptSuggestions({
        ...result,
        detectedCurrency: 'RON',
        foreignAmountMinor: 2500,
      })
    ).toThrow();
    expect(() =>
      toStoredReceiptSuggestions({
        ...result,
        detectedCurrency: null,
        foreignAmountMinor: 2500,
      })
    ).toThrow();
  });
});

describe('G1-09 Hardened contracts: BigInt FX conversion, strict submit/revision schemas, E01 fail-closed & DTO masking', () => {
  it('converts foreign amounts deterministically with BigInt half-up rounding and rejects overflow/underflow', () => {
    expect(convertForeignAmountToRonMinor(10000, 4_975_000)).toBe(49750);
    // Exact half-up boundary: 1 * 1_499_999 -> 1 ban; 1 * 1_500_000 -> 2 bani
    expect(convertForeignAmountToRonMinor(1, 1_499_999)).toBe(1);
    expect(convertForeignAmountToRonMinor(1, 1_500_000)).toBe(2);
    // Underflow to 0 bani -> rejected
    expect(() => convertForeignAmountToRonMinor(1, 1)).toThrow(AppError);
    // Overflow past MAX_LINE_AMOUNT_MINOR (10^12 bani >> PG INT4 max) -> rejected
    expect(() =>
      convertForeignAmountToRonMinor(MAX_LINE_AMOUNT_MINOR, MAX_EXCHANGE_RATE_MICROS)
    ).toThrow(AppError);
    // Non-integer -> rejected
    expect(() => convertForeignAmountToRonMinor(100, 4.975)).toThrow(AppError);
  });

  it('rejects overflow, underflow, mismatched amountMinor, and aggregate FX overflow on draft inputs', () => {
    // Overflow product
    expect(() =>
      parseDraftExpenseLineInput({
        originalCurrency: 'EUR',
        originalAmountMinor: MAX_LINE_AMOUNT_MINOR,
        exchangeRateMicros: MAX_EXCHANGE_RATE_MICROS,
        exchangeRateDate: '2026-12-10',
        exchangeRateSource: 'BNR 2026-12-10',
      })
    ).toThrow(AppError);

    // Underflow to 0 bani
    expect(() =>
      parseDraftExpenseLineInput({
        originalCurrency: 'JPY',
        originalAmountMinor: 1,
        exchangeRateMicros: 1,
        exchangeRateDate: '2026-12-10',
        exchangeRateSource: 'BNR 2026-12-10',
      })
    ).toThrow(AppError);

    // Tampered amountMinor disagreeing with deterministic conversion
    expect(() =>
      parseDraftExpenseLineInput({
        amountMinor: 100,
        originalCurrency: 'EUR',
        originalAmountMinor: 10000,
        exchangeRateMicros: 4_975_000,
        exchangeRateDate: '2026-12-10',
        exchangeRateSource: 'BNR 2026-12-10',
      })
    ).toThrow(AppError);

    // Aggregate overflow across 3 FX lines omitting amountMinor (3 * 800,000,000 = 2.4B > 2B)
    expect(() =>
      parseDraftExpenseInput({
        lines: [1, 2, 3].map(() => ({
          originalCurrency: 'EUR',
          originalAmountMinor: 200_000_000,
          exchangeRateMicros: 4_000_000,
          exchangeRateDate: '2026-12-10',
          exchangeRateSource: 'BNR 2026-12-10',
        })),
      })
    ).toThrow(AppError);
  });

  it('blocks E06 IBANs directly on DraftExpenseLineInputSchema (.extend() callers) and via exported assertLineFreeTextSafe', () => {
    const extended = DraftExpenseLineInputSchema.extend({
      version: DraftExpenseLineInputSchema.shape.amountMinor,
    });
    expect(extended.safeParse({ description: 'Transfer RO00TEST0000000000001234' }).success).toBe(
      false
    );
    expect(
      DraftExpenseLineInputSchema.safeParse({ supplierCui: 'RO00TEST0000000000001234' }).success
    ).toBe(false);
    expect(
      DraftExpenseLineInputSchema.safeParse({ exchangeRateSource: 'BNR RO00TEST0000000000001234' })
        .success
    ).toBe(false);
    expect(() => assertLineFreeTextSafe({ description: 'Cont RO00TEST0000000000001234' })).toThrow(
      AppError
    );
  });

  it('validates additive form/currency fields and autoRedactionStatus=FAILED in PersistedSubmitExpenseSnapshotSchema & ExpenseRevisionSnapshotSchema', () => {
    const baseSubmit = {
      id: 'exp-fx-1',
      authorId: 'vol-1',
      project: 'ROSPIN_SAT_1',
      branch: Branch.CLUJ_NAPOCA,
      iban: 'RO00TEST0000000000001234',
      lines: [
        {
          id: 'line-fx-1',
          date: '2026-12-10',
          supplier: 'ESA Store GmbH',
          supplierCui: 'DE123456789',
          description: 'Componente satelit',
          documentType: DocumentType.INVOICE,
          documentNumber: 'INV-2026-42',
          amountMinor: 49750,
          originalCurrency: 'EUR',
          originalAmountMinor: 10000,
          exchangeRateMicros: 4_975_000,
          exchangeRateDate: '2026-12-10',
          exchangeRateSource: 'BNR 2026-12-10',
          attachments: [
            {
              id: 'att-1',
              mimeType: 'application/pdf' as const,
              sizeBytes: 1024,
              sensitivityStatus: AttachmentSensitivityStatus.STANDARD,
              autoRedactionStatus: AttachmentAutoRedactionStatus.NONE,
            },
          ],
        },
      ],
    };

    expect(validatePersistedExpenseForSubmit(baseSubmit).totalMinor).toBe(49750);

    // autoRedactionStatus=FAILED fails closed even on STANDARD when no verified redacted copy exists
    expect(
      isAttachmentReadyForCoordinatorReview({
        sensitivityStatus: AttachmentSensitivityStatus.STANDARD,
        autoRedactionStatus: AttachmentAutoRedactionStatus.FAILED,
        redactedStorageKey: null,
        redactionVerifiedAt: null,
      })
    ).toBe(false);
    expect(
      isAttachmentDtoReadyForCoordinatorReview({
        sensitivityStatus: AttachmentSensitivityStatus.STANDARD,
        autoRedactionStatus: AttachmentAutoRedactionStatus.FAILED,
        hasVerifiedRedaction: false,
      })
    ).toBe(false);
    expect(() =>
      validatePersistedExpenseForSubmit({
        ...baseSubmit,
        lines: [
          {
            ...baseSubmit.lines[0]!,
            attachments: [
              {
                ...baseSubmit.lines[0]!.attachments[0]!,
                autoRedactionStatus: AttachmentAutoRedactionStatus.FAILED,
              },
            ],
          },
        ],
      })
    ).toThrow(AppError);

    // ExpenseRevisionSnapshotSchema accepts additive form & FX fields and blocks IBANs
    const rev = ExpenseRevisionSnapshotSchema.parse({
      project: 'ROSPIN_SAT_1',
      branch: Branch.CLUJ_NAPOCA,
      totalMinor: 49750,
      lines: [
        {
          date: '2026-12-10',
          supplier: 'ESA Store GmbH',
          supplierCui: 'DE123456789',
          description: 'Componente satelit',
          documentType: DocumentType.INVOICE,
          documentNumber: 'INV-2026-42',
          amountMinor: 49750,
          originalCurrency: 'EUR',
          originalAmountMinor: 10000,
          exchangeRateMicros: 4_975_000,
          exchangeRateDate: '2026-12-10',
          exchangeRateSource: 'BNR 2026-12-10',
          attachmentCount: 1,
        },
      ],
    });
    expect(rev.lines[0]?.originalCurrency).toBe('EUR');
    expect(
      ExpenseRevisionSnapshotSchema.safeParse({
        ...rev,
        lines: [{ ...rev.lines[0]!, description: 'RO00TEST0000000000001234' }],
      }).success
    ).toBe(false);
  });

  it('serializes additive ExpenseLine & Attachment DTO fields, deduplicates detected kinds, and scrubs IBANs across all free-text fields', () => {
    const coordViewer: AuthenticatedViewer = {
      id: 'coord-cj',
      email: 'coord@example.com',
      name: 'Demo Coord',
      birthDate: null,
      branch: Branch.CLUJ_NAPOCA,
      syntheticParentalConsentRecorded: false,
      roles: [{ role: Role.COORDONATOR_FILIALA, branch: Branch.CLUJ_NAPOCA }],
    };

    const source: ExpenseSource = {
      id: 'exp-dto-fx',
      authorId: 'vol-cj',
      project: 'ROSPIN_SAT_1',
      branch: Branch.CLUJ_NAPOCA,
      status: ExpenseStatus.SUBMITTED,
      iban: 'RO00TEST0000000000001234',
      totalMinor: 49750,
      version: 2,
      expenseContentVersion: 1,
      rejectionReason: null,
      submittedAt: new Date(Date.UTC(2026, 11, 11, 12, 0, 0)),
      approvedAt: null,
      verifiedAt: null,
      paidAt: null,
      createdAt: new Date(Date.UTC(2026, 11, 11, 10, 0, 0)),
      updatedAt: new Date(Date.UTC(2026, 11, 11, 12, 0, 0)),
      lines: [
        {
          id: 'line-1',
          expenseId: 'exp-dto-fx',
          date: new Date(Date.UTC(2026, 11, 10)),
          supplier: 'ESA Store GmbH',
          supplierCui: 'RO00TEST0000000000009999',
          description: 'Plata catre RO00TEST0000000000008888',
          documentType: DocumentType.INVOICE,
          documentNumber: 'INV-42',
          amountMinor: 49750,
          originalCurrency: 'EUR',
          originalAmountMinor: 10000,
          exchangeRateMicros: 4_975_000,
          exchangeRateDate: new Date(Date.UTC(2026, 11, 10)),
          exchangeRateSource: 'BNR RO00TEST0000000000007777',
          exchangeRateVerifiedById: 'fin-global',
          exchangeRateVerifiedAt: new Date(Date.UTC(2026, 11, 11, 12, 30, 0)),
          createdAt: new Date(Date.UTC(2026, 11, 11, 10, 0, 0)),
          updatedAt: new Date(Date.UTC(2026, 11, 11, 12, 0, 0)),
          attachments: [
            {
              id: 'att-1',
              expenseLineId: 'line-1',
              originalName: 'receipt.pdf',
              mimeType: 'application/pdf',
              sizeBytes: 2048,
              sha256: 'a'.repeat(64),
              sensitivityStatus: AttachmentSensitivityStatus.RESTRICTED_SENSITIVE,
              classificationSource: AttachmentClassificationSource.AUTO_OCR_REDACTION,
              classifiedAt: new Date(Date.UTC(2026, 11, 11, 10, 5, 0)),
              redactedStorageKey: 'redacted/secret.pdf',
              redactionVerifiedAt: new Date(Date.UTC(2026, 11, 11, 10, 6, 0)),
              autoRedactionStatus: AttachmentAutoRedactionStatus.REDACTED,
              autoRedactionDetectedKinds: ['IBAN', 'IBAN', 'CNP', 'RO00TEST0000000000001234', 42],
              createdAt: new Date(Date.UTC(2026, 11, 11, 10, 5, 0)),
            },
          ],
        },
      ],
    };

    const dto = toExpenseDto(source, coordViewer);
    const lineDto = dto.lines![0]!;
    const attDto = lineDto.attachments![0]!;

    expect('iban' in dto).toBe(false);
    expect(lineDto.supplierCui).toBe('•••');
    expect(lineDto.description).toBe('•••');
    expect(lineDto.exchangeRateSource).toBe('•••');
    expect(lineDto.originalCurrency).toBe('EUR');
    expect(lineDto.originalAmountMinor).toBe(10000);
    expect(lineDto.exchangeRateMicros).toBe(4_975_000);
    expect(lineDto.exchangeRateDate).toBe('2026-12-10');
    expect(lineDto.exchangeRateVerifiedById).toBe('fin-global');
    expect(lineDto.exchangeRateVerifiedAt).toBe('2026-12-11T12:30:00.000Z');
    expect(attDto.autoRedactionStatus).toBe(AttachmentAutoRedactionStatus.REDACTED);
    expect(attDto.autoRedactionDetectedKinds).toEqual(['IBAN', 'CNP']);
    expect(attDto.hasVerifiedRedaction).toBe(true);
    const serialized = JSON.stringify(dto);
    expect(serialized).not.toContain('RO00TEST');
    expect(serialized).not.toContain('redacted/secret.pdf');
  });
});
