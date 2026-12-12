import { describe, expect, it } from 'vitest';
import {
  convertForeignMinorToRonMinor,
  formatMinorToRon,
  parseMoneyToMinor,
  previewTotalMinor,
} from '@/modules/expenses/money';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import {
  MAX_EXCHANGE_RATE_MICROS,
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

describe('G1-12 Deterministic BigInt Foreign-Currency Conversion', () => {
  it('converts EUR/foreign minor units to exact RON minor units with half-up rounding and zero floats', () => {
    // 100.00 EUR * 4.975000 = 497.50 RON -> 49750 bani
    expect(convertForeignMinorToRonMinor(10_000, 4_975_000)).toBe(49_750);

    // Exact 0.5 ban tie rounds UP (half-up)
    expect(convertForeignMinorToRonMinor(1, 500_000)).toBe(1);
    expect(convertForeignMinorToRonMinor(1, 1_500_000)).toBe(2);
    expect(convertForeignMinorToRonMinor(100, 1_005_000)).toBe(101);
    expect(convertForeignMinorToRonMinor(300, 1_005_000)).toBe(302);

    // Below 0.5 ban rounds DOWN
    expect(convertForeignMinorToRonMinor(100, 4_974_999)).toBe(497);
    // Above 0.5 ban rounds UP
    expect(convertForeignMinorToRonMinor(100, 4_975_001)).toBe(498);

    // Classic IEEE-754 decimal float hazard (19.99 EUR * 4.970000 = 99.3503 -> 9935)
    expect(convertForeignMinorToRonMinor(1_999, 4_970_000)).toBe(9_935);

    // Sub-1-RON currency (e.g. 1000.00 HUF @ 0.012640 RON = 12.64 RON)
    expect(convertForeignMinorToRonMinor(100_000, 12_640)).toBe(1_264);
  });

  it('rejects non-integers, zero/negative values, underflow to 0 bani, and MAX_LINE_AMOUNT_MINOR overflow', () => {
    const invalidCases: Array<[number, number]> = [
      [0, 4_975_000],
      [-100, 4_975_000],
      [100.5, 4_975_000],
      [100, 0],
      [100, -1],
      [100, 4.975],
      [Number.NaN, 4_975_000],
      [100, Number.POSITIVE_INFINITY],
      // Underflow to 0 bani (< 0.5 ban)
      [1, 499_999],
      // Input bounds exceeded
      [MAX_LINE_AMOUNT_MINOR + 1, 1_000_000],
      [100, MAX_EXCHANGE_RATE_MICROS + 1],
      // Converted RON overflow (> MAX_LINE_AMOUNT_MINOR)
      [MAX_LINE_AMOUNT_MINOR, 2_000_000],
      [250_000_000, 4_975_000],
    ];

    for (const [amount, rate] of invalidCases) {
      try {
        convertForeignMinorToRonMinor(amount, rate);
        expect.unreachable(`Expected convertForeignMinorToRonMinor(${amount}, ${rate}) to throw`);
      } catch (err) {
        expect(err).toBeInstanceOf(AppError);
        expect((err as AppError).status).toBe(400);
        expect((err as AppError).code).toBe(ERROR_CODES.VALIDATION_ERROR);
      }
    }
  });
});
