import { describe, expect, it } from 'vitest';
import { formatMinorToRon, parseMoneyToMinor, previewTotalMinor } from '@/modules/expenses/money';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import {
  MAX_EXPENSE_TOTAL_MINOR,
  MAX_LINE_AMOUNT_MINOR,
} from '@/shared/validation/expense-schemas';

describe('G0-03 Exact Integer Money Parsing & Formatting (AC-1, V1 §3.3)', () => {
  it('parses decimal strings with dot or comma without floating-point errors', () => {
    const a = parseMoneyToMinor('45.50');
    const b = parseMoneyToMinor('104.50');
    expect(a).toBe(4550);
    expect(b).toBe(10450);
    expect(parseMoneyToMinor('45,50')).toBe(4550);
    expect(parseMoneyToMinor('0.01')).toBe(1);
    expect(parseMoneyToMinor('0,1')).toBe(10);
    expect(parseMoneyToMinor('150')).toBe(15000);
    expect(parseMoneyToMinor(' 19.99 ')).toBe(1999);
    expect(previewTotalMinor([a, b])).toBe(15000);
    expect(formatMinorToRon(15000)).toBe('150.00');
    expect(formatMinorToRon(1)).toBe('0.01');
    expect(formatMinorToRon(0)).toBe('0.00');
  });

  it('accepts valid positive integer minor units directly', () => {
    expect(parseMoneyToMinor(4550)).toBe(4550);
    expect(parseMoneyToMinor(1)).toBe(1);
    expect(parseMoneyToMinor(MAX_LINE_AMOUNT_MINOR)).toBe(MAX_LINE_AMOUNT_MINOR);
  });

  it('rejects >2 decimals, zero, negative, NaN, empty strings, floats, and overflow', () => {
    const invalidInputs: Array<string | number> = [
      '10.123',
      '10,999',
      '-5',
      '-5.00',
      '0',
      '0.00',
      '',
      '   ',
      'abc',
      '12.3.4',
      0,
      -100,
      12.34,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      MAX_LINE_AMOUNT_MINOR + 1,
      '10000000.01',
    ];

    for (const bad of invalidInputs) {
      try {
        parseMoneyToMinor(bad);
        expect.unreachable(`Expected parseMoneyToMinor(${String(bad)}) to throw`);
      } catch (err) {
        expect(err).toBeInstanceOf(AppError);
        expect((err as AppError).status).toBe(400);
        expect((err as AppError).code).toBe(ERROR_CODES.VALIDATION_ERROR);
      }
    }
  });

  it('computes partial draft preview total treating null/undefined lines as 0 and enforces total overflow', () => {
    expect(previewTotalMinor([])).toBe(0);
    expect(previewTotalMinor([null, undefined])).toBe(0);
    expect(previewTotalMinor([4550, null, 10450])).toBe(15000);
    expect(() => previewTotalMinor([MAX_LINE_AMOUNT_MINOR, MAX_LINE_AMOUNT_MINOR, 1])).toThrow(
      AppError
    );
    expect(MAX_EXPENSE_TOTAL_MINOR).toBe(2_000_000_000);
  });
});
