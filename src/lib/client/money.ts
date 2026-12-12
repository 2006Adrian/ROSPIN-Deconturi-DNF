/**
 * Pure string-based RON <-> integer minor units (`bani`) conversion for Volunteer UI.
 *
 * Enforces [PDF] p. 7 & [V1] §3.3:
 * - NEVER uses `parseFloat(x) * 100` (avoids binary floating-point rounding drift).
 * - Rejects > 2 decimal digits, zero/negative values, and PostgreSQL INT4 overflow bounds.
 */

import type { SupportedLocale } from './types';

/** Mirrors frozen server contract bounds (strictly below PostgreSQL INT4 max 2,147,483,647). */
export const CLIENT_MAX_LINE_AMOUNT_MINOR = 1_000_000_000;
export const CLIENT_MAX_EXPENSE_TOTAL_MINOR = 2_000_000_000;

export type MoneyParseResult =
  | { readonly ok: true; readonly amountMinor: number }
  | {
      readonly ok: false;
      readonly reason:
        | 'EMPTY'
        | 'INVALID_FORMAT'
        | 'TOO_MANY_DECIMALS'
        | 'NOT_POSITIVE'
        | 'OVERFLOW';
    };

/**
 * Parses a decimal RON string (e.g. "45.50", "104,50", "150", "0.01") into integer minor units (bani).
 * Never uses floating-point multiplication.
 */
export function parseRonToMinor(raw: string): MoneyParseResult {
  const trimmed = raw.trim().replace(/\s+/g, '');
  if (!trimmed) {
    return { ok: false, reason: 'EMPTY' };
  }

  if (trimmed.startsWith('-')) {
    return { ok: false, reason: 'NOT_POSITIVE' };
  }

  // Allow optional leading '+' and either '.' or ',' as decimal separator (never both)
  const normalized = trimmed.startsWith('+') ? trimmed.slice(1) : trimmed;
  const dotCount = (normalized.match(/\./g) ?? []).length;
  const commaCount = (normalized.match(/,/g) ?? []).length;
  if (dotCount + commaCount > 1) {
    return { ok: false, reason: 'INVALID_FORMAT' };
  }

  const separator = dotCount === 1 ? '.' : commaCount === 1 ? ',' : null;
  const [rawWhole = '', rawFrac] = separator
    ? normalized.split(separator)
    : [normalized, undefined];

  if (!/^\d+$/.test(rawWhole)) {
    return { ok: false, reason: 'INVALID_FORMAT' };
  }

  if (rawFrac !== undefined) {
    if (!/^\d+$/.test(rawFrac)) {
      return { ok: false, reason: 'INVALID_FORMAT' };
    }
    if (rawFrac.length > 2) {
      return { ok: false, reason: 'TOO_MANY_DECIMALS' };
    }
  }

  const paddedFrac = (rawFrac ?? '').padEnd(2, '0');
  const wholeDigits = rawWhole.replace(/^0+/, '') || '0';

  // Guard before BigInt -> Number conversion
  const minorBigInt = BigInt(wholeDigits) * 100n + BigInt(paddedFrac);
  if (minorBigInt <= 0n) {
    return { ok: false, reason: 'NOT_POSITIVE' };
  }
  if (minorBigInt > BigInt(CLIENT_MAX_LINE_AMOUNT_MINOR)) {
    return { ok: false, reason: 'OVERFLOW' };
  }

  return { ok: true, amountMinor: Number(minorBigInt) };
}

/**
 * Sums integer line amounts safely and checks the aggregate PostgreSQL INT4-safe limit.
 */
export function sumLineAmountsMinor(amounts: readonly (number | null | undefined)[]): {
  readonly totalMinor: number;
  readonly overflow: boolean;
} {
  let total = 0;
  for (const value of amounts) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
      continue;
    }
    total += value;
    if (total > CLIENT_MAX_EXPENSE_TOTAL_MINOR) {
      return { totalMinor: total, overflow: true };
    }
  }
  return { totalMinor: total, overflow: false };
}

/**
 * Formats integer minor units (bani) as a fixed 2-decimal RON string without float division.
 * Example: `15000` -> `"150,00 RON"` (`ro`) or `"150.00 RON"` (`en`).
 */
export function formatMinorToRon(amountMinor: number, locale: SupportedLocale = 'ro'): string {
  const safe = Number.isInteger(amountMinor) ? amountMinor : 0;
  const sign = safe < 0 ? '-' : '';
  const abs = Math.abs(safe);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');

  const groupSep = locale === 'ro' ? '.' : ',';
  const decimalSep = locale === 'ro' ? ',' : '.';
  const groupedWhole = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, groupSep);

  return `${sign}${groupedWhole}${decimalSep}${frac} RON`;
}

/**
 * Converts integer minor units into an editable plain decimal string for form inputs (e.g. `4550 -> "45.50"`).
 */
export function minorToInputString(amountMinor: number | null | undefined): string {
  if (typeof amountMinor !== 'number' || !Number.isInteger(amountMinor) || amountMinor <= 0) {
    return '';
  }
  const whole = Math.floor(amountMinor / 100);
  const frac = String(amountMinor % 100).padStart(2, '0');
  return `${whole}.${frac}`;
}
