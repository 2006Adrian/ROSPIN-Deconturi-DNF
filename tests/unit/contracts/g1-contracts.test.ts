import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { mapG1ConstraintError } from '@/infrastructure/db/constraint-errors';
import {
  AppError,
  G1_ERROR_CODES,
  assertFeatureEnabled,
  toErrorResponse,
  type FeatureFlags,
  type ReceiptExtractionV2,
} from '@/shared/contracts';
import {
  DuplicateSignalsSchema,
  PageHashesSchema,
  ResolveDuplicateReviewInputSchema,
  toStoredReceiptSuggestions,
} from '@/shared/validation';

const G1_FLAGS: Array<keyof FeatureFlags> = [
  'OCR_ENABLED',
  'PDF_EXTRACTION_ENABLED',
  'DUPLICATE_REVIEW_ENABLED',
  'PROJECT_BUDGETS_ENABLED',
  'ADVANCES_ENABLED',
];

describe('assertFeatureEnabled (#18)', () => {
  it.each(G1_FLAGS)('refuses %s by default and passes only for an explicit true', (flag) => {
    let error: unknown;
    try {
      assertFeatureEnabled(flag, {});
    } catch (err) {
      error = err;
    }
    expect(toErrorResponse(error)).toMatchObject({
      status: 403,
      body: { error: { code: 'FEATURE_DISABLED' } },
    });
    expect(() => assertFeatureEnabled(flag, { [flag]: '1' })).toThrow(AppError);
    expect(() => assertFeatureEnabled(flag, { [flag]: 'true' })).not.toThrow();
  });

  it('requires every listed flag and refuses an empty list', () => {
    const both = ['OCR_ENABLED', 'PDF_EXTRACTION_ENABLED'] as const;
    expect(() => assertFeatureEnabled(both, { OCR_ENABLED: 'true' })).toThrow(AppError);
    expect(() =>
      assertFeatureEnabled(both, { OCR_ENABLED: 'true', PDF_EXTRACTION_ENABLED: 'true' })
    ).not.toThrow();
    expect(() => assertFeatureEnabled([], {})).toThrow(AppError);
  });
});

describe('G1 error contract (#18)', () => {
  it('serializes G1-only codes through the shared envelope', () => {
    expect(toErrorResponse(new AppError(504, G1_ERROR_CODES.OCR_TIMEOUT, 'timeout'))).toEqual({
      status: 504,
      body: { error: { code: 'OCR_TIMEOUT', message: 'timeout' } },
    });
  });

  it('leaves unrelated errors untouched when mapping constraint violations', () => {
    const plain = new Error('AdvanceSettlement_one_active_per_advance');
    expect(mapG1ConstraintError(plain)).toBe(plain);
    const otherUnique = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
      code: 'P2002',
      clientVersion: 'test',
      meta: { modelName: 'User', target: ['email'] },
    });
    expect(mapG1ConstraintError(otherUnique)).toBe(otherUnique);

    const settlementPk = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
      code: 'P2002',
      clientVersion: 'test',
      meta: { modelName: 'AdvanceSettlement', target: ['id'] },
    });
    expect(mapG1ConstraintError(settlementPk)).toBe(settlementPk);

    const settlementPartial = new Prisma.PrismaClientKnownRequestError(
      'Unique constraint failed on the (not available)',
      {
        code: 'P2002',
        clientVersion: 'test',
        meta: { modelName: 'AdvanceSettlement' },
      }
    );
    expect(mapG1ConstraintError(settlementPartial)).toMatchObject({
      status: 409,
      code: 'ADVANCE_ALREADY_LINKED',
    });
  });
});

describe('ReceiptExtraction stored suggestions (#18, #21)', () => {
  const suggestions = {
    supplier: 'Papetărie Demo SRL',
    documentDate: '2026-12-10',
    documentType: 'FISCAL_RECEIPT' as const,
    documentNumber: 'BF-DEMO-0001',
    amountMinor: 7500,
    beneficiaryCui: null,
    warnings: ['AMBIGUOUS_DATE'],
    evidence: {
      amountMinor: [
        { page: 1, snippet: 'TOTAL 75,00', ruleId: 'total', confidence: 'HIGH' as const },
      ],
    },
  };
  const result: ReceiptExtractionV2 = {
    ...suggestions,
    engineVersion: 'engine-1',
    parserVersion: 'parser-1',
  };

  it('drops the version fields that live in their own columns and keeps the rest', () => {
    expect(toStoredReceiptSuggestions(result)).toEqual(suggestions);
    expect(result.engineVersion).toBe('engine-1');
  });

  it('accepts all-null suggestions for an unreadable receipt', () => {
    const unreadable = {
      supplier: null,
      documentDate: null,
      documentType: null,
      documentNumber: null,
      amountMinor: null,
      evidence: {},
    };
    expect(toStoredReceiptSuggestions({ ...result, ...unreadable })).toMatchObject(unreadable);
  });

  it('rejects IBANs, raw text keys, long snippets, floats and impossible dates', () => {
    const snippet = (text: string) => ({
      evidence: {
        supplier: [{ page: 1, snippet: text, ruleId: 'r', confidence: 'LOW' as const }],
      },
    });
    for (const bad of [
      { supplier: 'Cont RO00TEST0000000000001234' },
      { warnings: ['DE89 3704 0044 0532 0130 00'] },
      snippet('IBAN RO00 TEST 0000 0000 0000 1234'),
      snippet('x'.repeat(161)),
      { rawText: 'tot textul' },
      { amountMinor: 75.5 },
      { documentDate: '2026-02-30' },
      { documentDate: '2026-13-01' },
    ]) {
      expect(() => toStoredReceiptSuggestions({ ...result, ...bad })).toThrow();
    }
  });
});

describe('DuplicateReview contracts (#18, #22)', () => {
  it('accepts explainable signals and rejects document values', () => {
    const accepts = (signals: unknown) => DuplicateSignalsSchema.safeParse(signals).success;
    expect(
      accepts([
        { type: 'EXACT_SHA256' },
        { type: 'METADATA_MATCH', matchedFields: ['supplier', 'date'] },
        {
          type: 'PERCEPTUAL_SIMILARITY',
          algorithm: 'dhash-64',
          page: 1,
          candidatePage: 1,
          distance: 3,
          threshold: 8,
        },
        { type: 'INSUFFICIENT_METADATA', missingFields: ['documentNumber'] },
      ])
    ).toBe(true);
    expect(accepts([])).toBe(false);
    expect(accepts([{ type: 'EXACT_SHA256', supplier: 'Demo SRL' }])).toBe(false);
    expect(accepts([{ type: 'METADATA_MATCH', matchedFields: ['supplier', 'supplier'] }])).toBe(
      false
    );
    expect(
      accepts([
        {
          type: 'PERCEPTUAL_SIMILARITY',
          algorithm: 'dhash-64',
          page: 1,
          candidatePage: 1,
          distance: Number.POSITIVE_INFINITY,
          threshold: 8,
        },
      ])
    ).toBe(false);
  });

  it('accepts page hashes or null per page and nothing else', () => {
    const accepts = (value: unknown) => PageHashesSchema.safeParse(value).success;
    const hash = `dct24-v1:${'0f'.repeat(72)}`;
    expect(hash).toHaveLength(153);
    for (const valid of [[], [null, null], [hash, null], Array(10).fill(hash)]) {
      expect(accepts(valid)).toBe(true);
    }
    for (const bad of [
      Array(11).fill(null),
      ['TOTAL 75,00'],
      [`${hash}\n`],
      [42],
      [[hash]],
      null,
    ]) {
      expect(accepts(bad)).toBe(false);
    }
  });

  it('requires a known resolution and a non-empty, IBAN-free reason', () => {
    const accepts = (body: unknown) => ResolveDuplicateReviewInputSchema.safeParse(body).success;
    expect(accepts({ resolution: 'DISMISSED', reason: 'Bonuri diferite' })).toBe(true);
    expect(accepts({ resolution: 'DISMISSED', reason: '   ' })).toBe(false);
    expect(accepts({ resolution: 'DISMISSED' })).toBe(false);
    expect(accepts({ resolution: 'AUTO_REJECTED', reason: 'x' })).toBe(false);
    expect(accepts({ resolution: 'DISMISSED', reason: 'RO00TEST0000000000001234' })).toBe(false);
  });
});
