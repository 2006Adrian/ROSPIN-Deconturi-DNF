import { describe, expect, it } from 'vitest';
import { findAmounts, findDates, isValidCui } from '@/modules/ocr/parser/values';

const amounts = (text: string) => findAmounts(text).map((a) => a.minor);
const dates = (text: string) => findDates(text).map((d) => d.iso ?? d.problem);

describe('findAmounts', () => {
  it.each([
    ['45,50', 4550],
    ['45.50', 4550],
    ['0,05', 5],
    ['1.234,56', 123456],
    ['1,234.56', 123456],
    ['1 234,56', 123456],
    ['1.234.567,89', 123456789],
    ['-12,30', -1230],
    ['150 LEI', 15000],
    ['150 LEI SI 25 BANI', 15025],
  ])('reads %s as %d bani', (text, minor) => {
    expect(amounts(text)).toEqual([minor]);
  });

  // 1.15 * 100 and 4.35 * 100 are not whole numbers in floating point.
  it('never loses a ban to floating point', () => {
    expect(amounts('1,15')).toEqual([115]);
    expect(amounts('4,35')).toEqual([435]);
    expect(amounts('9999999,99')).toEqual([999999999]);
  });

  it.each(['1.234', '45,5', '45, 50', '12.345', '05.11.2026', '21,00%', '1 150 LEI', '45 50 LEI'])(
    'does not read %s as an amount',
    (text) => {
      expect(amounts(text)).toEqual([]);
    }
  );
});

describe('findDates', () => {
  it.each([
    ['05.11.2026', '2026-11-05'],
    ['5/11/2026', '2026-11-05'],
    ['05-11-2026 14:30', '2026-11-05'],
    ['2026-11-05', '2026-11-05'],
    ['5 NOIEMBRIE 2026', '2026-11-05'],
    ['NR. 123/05.11.2026', '2026-11-05'],
    ['05.11.26', 'TWO_DIGIT_YEAR'],
    ['31.02.2026', 'INVALID'],
    ['11/25/2026', 'INVALID'],
  ])('reads %s as %s', (text, expected) => {
    expect(dates(text)).toEqual([expected]);
  });

  it('ignores numbers that only resemble dates', () => {
    expect(dates('TEL 0700.000.000 1.234,56')).toEqual([]);
  });
});

describe('isValidCui', () => {
  it('accepts a correct control digit and refuses a changed one', () => {
    expect(isValidCui('9999901017')).toBe(true);
    expect(isValidCui('9999901018')).toBe(false);
    expect(isValidCui('9999910017')).toBe(false);
    expect(isValidCui('0')).toBe(false);
  });
});
