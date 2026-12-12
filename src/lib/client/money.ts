/**
 * Pure string/BigInt-based currency <-> integer minor units (`bani`) and BNR exchange-rate
 * conversion helpers for Volunteer & Detail UI.
 *
 * Enforces [PDF] p. 7 & [V1] §3.3:
 * - NEVER uses `parseFloat(x) * 100` or floating-point arithmetic.
 * - Rejects > 2 decimal digits for amounts, > 6 decimal digits for rates, zero/negative values,
 *   and PostgreSQL INT4 overflow bounds.
 */

import type { SupportedLocale } from './types';

/** Mirrors frozen server contract bounds (strictly below PostgreSQL INT4 max 2,147,483,647). */
export const CLIENT_MAX_LINE_AMOUNT_MINOR = 1_000_000_000;
export const CLIENT_MAX_EXPENSE_TOTAL_MINOR = 2_000_000_000;
export const CLIENT_MAX_EXCHANGE_RATE_MICROS = 1_000_000_000;

export type DecimalParseFailureReason =
  | 'EMPTY'
  | 'INVALID_FORMAT'
  | 'TOO_MANY_DECIMALS'
  | 'NOT_POSITIVE'
  | 'OVERFLOW';

export type MoneyParseResult =
  | { readonly ok: true; readonly amountMinor: number }
  | { readonly ok: false; readonly reason: DecimalParseFailureReason };

export type ExchangeRateParseResult =
  | { readonly ok: true; readonly exchangeRateMicros: number }
  | { readonly ok: false; readonly reason: DecimalParseFailureReason };

function parsePositiveScaledDecimal(
  raw: string,
  maxDecimals: number,
  maxScaledValue: number
):
  | { readonly ok: true; readonly scaled: number }
  | { readonly ok: false; readonly reason: DecimalParseFailureReason } {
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
    if (rawFrac.length > maxDecimals) {
      return { ok: false, reason: 'TOO_MANY_DECIMALS' };
    }
  }

  const paddedFrac = (rawFrac ?? '').padEnd(maxDecimals, '0');
  const wholeDigits = rawWhole.replace(/^0+/, '') || '0';
  const scale = 10n ** BigInt(maxDecimals);
  const scaledBigInt = BigInt(wholeDigits) * scale + BigInt(paddedFrac || '0');

  if (scaledBigInt <= 0n) {
    return { ok: false, reason: 'NOT_POSITIVE' };
  }
  if (scaledBigInt > BigInt(maxScaledValue)) {
    return { ok: false, reason: 'OVERFLOW' };
  }

  return { ok: true, scaled: Number(scaledBigInt) };
}

/**
 * Parses a decimal monetary string (e.g. "45.50", "104,50", "150", "0.01") into integer minor units.
 * Never uses floating-point multiplication.
 */
export function parseDecimalToMinor(raw: string): MoneyParseResult {
  const res = parsePositiveScaledDecimal(raw, 2, CLIENT_MAX_LINE_AMOUNT_MINOR);
  return res.ok ? { ok: true, amountMinor: res.scaled } : res;
}

/**
 * Parses a decimal RON string (e.g. "45.50", "104,50", "150", "0.01") into integer minor units (bani).
 * Never uses floating-point multiplication.
 */
export function parseRonToMinor(raw: string): MoneyParseResult {
  return parseDecimalToMinor(raw);
}

/**
 * Parses a decimal BNR exchange rate string (e.g. "4.9750", "4,9765") into integer micros (× 1,000,000).
 * Never uses floating-point multiplication.
 */
export function parseExchangeRateToMicros(raw: string): ExchangeRateParseResult {
  const res = parsePositiveScaledDecimal(raw, 6, CLIENT_MAX_EXCHANGE_RATE_MICROS);
  return res.ok ? { ok: true, exchangeRateMicros: res.scaled } : res;
}

/**
 * Deterministic half-up BigInt foreign-currency-to-RON minor-unit conversion (`#69` / `#72`):
 * `(BigInt(originalAmountMinor) * BigInt(exchangeRateMicros) + 500_000n) / 1_000_000n`.
 */
export function convertForeignMinorToRonMinor(
  originalAmountMinor: number,
  exchangeRateMicros: number
): MoneyParseResult {
  if (!Number.isInteger(originalAmountMinor) || originalAmountMinor <= 0) {
    return { ok: false, reason: 'NOT_POSITIVE' };
  }
  if (originalAmountMinor > CLIENT_MAX_LINE_AMOUNT_MINOR) {
    return { ok: false, reason: 'OVERFLOW' };
  }
  if (!Number.isInteger(exchangeRateMicros) || exchangeRateMicros <= 0) {
    return { ok: false, reason: 'NOT_POSITIVE' };
  }
  if (exchangeRateMicros > CLIENT_MAX_EXCHANGE_RATE_MICROS) {
    return { ok: false, reason: 'OVERFLOW' };
  }

  const ronMinorBigInt =
    (BigInt(originalAmountMinor) * BigInt(exchangeRateMicros) + 500_000n) / 1_000_000n;
  if (ronMinorBigInt <= 0n) {
    return { ok: false, reason: 'NOT_POSITIVE' };
  }
  if (ronMinorBigInt > BigInt(CLIENT_MAX_LINE_AMOUNT_MINOR)) {
    return { ok: false, reason: 'OVERFLOW' };
  }

  return { ok: true, amountMinor: Number(ronMinorBigInt) };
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
 * Formats integer minor units as a fixed 2-decimal currency string without float division.
 */
export function formatMinorWithCurrency(
  amountMinor: number | null | undefined,
  currency: string,
  locale: SupportedLocale = 'ro'
): string {
  const safe = typeof amountMinor === 'number' && Number.isInteger(amountMinor) ? amountMinor : 0;
  const sign = safe < 0 ? '-' : '';
  const abs = Math.abs(safe);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');

  const groupSep = locale === 'ro' ? '.' : ',';
  const decimalSep = locale === 'ro' ? ',' : '.';
  const groupedWhole = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, groupSep);

  return `${sign}${groupedWhole}${decimalSep}${frac} ${currency}`;
}

/**
 * Formats integer minor units (bani) as a fixed 2-decimal RON string without float division.
 * Example: `15000` -> `"150,00 RON"` (`ro`) or `"150.00 RON"` (`en`).
 */
export function formatMinorToRon(amountMinor: number, locale: SupportedLocale = 'ro'): string {
  return formatMinorWithCurrency(amountMinor, 'RON', locale);
}

/**
 * Formats integer exchange-rate micros (× 1,000,000) without floating-point arithmetic.
 */
export function formatExchangeRateMicros(micros: number, locale: SupportedLocale = 'ro'): string {
  if (!Number.isInteger(micros) || micros <= 0) {
    return locale === 'ro' ? '0,0000' : '0.0000';
  }
  const whole = Math.floor(micros / 1_000_000);
  const fracFull = String(micros % 1_000_000).padStart(6, '0');
  const trimmed = fracFull.replace(/0+$/, '');
  const frac = trimmed.length <= 4 ? fracFull.slice(0, 4) : trimmed;
  const decimalSep = locale === 'ro' ? ',' : '.';
  return `${whole}${decimalSep}${frac}`;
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

/**
 * Converts integer scaled exchange-rate micros into an editable decimal string (e.g. `4975000 -> "4.9750"`).
 */
export function rateMicrosToInputString(micros: number | null | undefined): string {
  if (typeof micros !== 'number' || !Number.isInteger(micros) || micros <= 0) {
    return '';
  }
  const whole = Math.floor(micros / 1_000_000);
  const fracFull = String(micros % 1_000_000).padStart(6, '0');
  const trimmed = fracFull.replace(/0+$/, '');
  const frac = trimmed.length <= 4 ? fracFull.slice(0, 4) : trimmed;
  return `${whole}.${frac}`;
}
