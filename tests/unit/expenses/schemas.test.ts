import { Branch, DocumentType } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import {
  ExpenseRevisionSnapshotWithCurrencySchema,
  parseAddLineInput,
  parsePatchLineInput,
  parseVerifyLineCurrencyInput,
} from '@/modules/expenses/schemas';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';

const TEST_IBAN = 'RO00TEST0000000000001234';

describe('G1-12 Expense Line & Revision Snapshot Schemas', () => {
  it('validates addLine with additive ROSPIN fields and coherent foreign currency', () => {
    const parsed = parseAddLineInput({
      version: 1,
      date: '2026-12-10',
      supplier: 'ESA Store GmbH',
      supplierCui: 'DE123456789',
      description: 'Materiale satelit ROSPIN-SAT-1',
      documentType: DocumentType.INVOICE,
      documentNumber: 'INV-42',
      originalCurrency: 'eur',
      originalAmountMinor: 10_000,
      exchangeRateMicros: 4_975_000,
      exchangeRateDate: '2026-12-10',
      exchangeRateSource: 'BNR_MANUAL',
    });

    expect(parsed.originalCurrency).toBe('EUR');
    expect(parsed.supplierCui).toBe('DE123456789');
  });

  it('rejects E06 IBAN in description, supplierCui, and exchangeRateSource on addLine/patchLine', () => {
    for (const field of ['description', 'supplierCui', 'exchangeRateSource'] as const) {
      const addPayload = {
        version: 1,
        [field]: `Note ${TEST_IBAN}`,
      };
      try {
        parseAddLineInput(addPayload);
        expect.unreachable(`Expected addLine E06 failure on ${field}`);
      } catch (err) {
        expect(err).toBeInstanceOf(AppError);
        expect((err as AppError).status).toBe(400);
        expect((err as AppError).code).toBe(ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT);
        expect(JSON.stringify((err as AppError).details ?? {})).not.toContain(TEST_IBAN);
      }

      try {
        parsePatchLineInput(addPayload);
        expect.unreachable(`Expected patchLine E06 failure on ${field}`);
      } catch (err) {
        expect(err).toBeInstanceOf(AppError);
        expect((err as AppError).status).toBe(400);
        expect((err as AppError).code).toBe(ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT);
      }
    }
  });

  it('rejects incomplete foreign-currency metadata on addLine and RON+foreign mix on patchLine', () => {
    expect(() =>
      parseAddLineInput({
        version: 1,
        originalCurrency: 'EUR',
        originalAmountMinor: 10_000,
      })
    ).toThrow(AppError);

    expect(() =>
      parsePatchLineInput({
        version: 1,
        originalCurrency: 'RON',
        exchangeRateMicros: 4_975_000,
      })
    ).toThrow(AppError);
  });

  it('validates verify-currency payload strictly ({ version })', () => {
    expect(parseVerifyLineCurrencyInput({ version: 3 })).toEqual({ version: 3 });
    expect(() => parseVerifyLineCurrencyInput({ version: 3, exchangeRateMicros: 1 })).toThrow(
      AppError
    );
  });

  it('preserves strict allowlist on ExpenseRevisionSnapshotWithCurrencySchema while accepting G0 & G1-12 lines', () => {
    const g0Snapshot = {
      project: 'ROSDC',
      branch: Branch.CLUJ_NAPOCA,
      totalMinor: 4550,
      lines: [
        {
          date: '2026-12-10',
          supplier: 'Papetărie Demo',
          documentType: DocumentType.FISCAL_RECEIPT,
          documentNumber: 'BF-1',
          amountMinor: 4550,
          attachmentCount: 1,
        },
      ],
    };
    expect(ExpenseRevisionSnapshotWithCurrencySchema.parse(g0Snapshot)).toEqual(g0Snapshot);

    const g12Snapshot = {
      project: 'ROSPIN_SAT_1',
      branch: Branch.CLUJ_NAPOCA,
      totalMinor: 49750,
      lines: [
        {
          date: '2026-12-10',
          supplier: 'ESA Store GmbH',
          supplierCui: 'DE123456789',
          description: 'Kit ROSPIN-SAT-1',
          documentType: DocumentType.INVOICE,
          documentNumber: 'INV-1',
          amountMinor: 49750,
          originalCurrency: 'EUR',
          originalAmountMinor: 10_000,
          exchangeRateMicros: 4_975_000,
          exchangeRateDate: '2026-12-10',
          exchangeRateSource: 'BNR_MANUAL',
          attachmentCount: 1,
        },
      ],
    };
    expect(ExpenseRevisionSnapshotWithCurrencySchema.parse(g12Snapshot)).toEqual(g12Snapshot);

    expect(
      ExpenseRevisionSnapshotWithCurrencySchema.safeParse({
        ...g12Snapshot,
        iban: TEST_IBAN,
      }).success
    ).toBe(false);

    expect(
      ExpenseRevisionSnapshotWithCurrencySchema.safeParse({
        ...g12Snapshot,
        lines: [{ ...g12Snapshot.lines[0]!, description: `Cont ${TEST_IBAN}` }],
      }).success
    ).toBe(false);
  });
});
