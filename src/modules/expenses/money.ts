/**
 * Exact integer minor-unit money parsing and formatting ([PDF] p. 7 AC-1, [V1] §3.3, AGENTS.md §7).
 *
 * Security / financial precision invariants:
 * - NEVER uses `parseFloat(x) * 100` or floating-point arithmetic.
 * - Accepts positive integer minor units or decimal strings with at most 2 decimals (`45.50` or `45,50`).
 * - Enforces PostgreSQL INT4-safe limits (`MAX_LINE_AMOUNT_MINOR`, `MAX_EXPENSE_TOTAL_MINOR`).
 */

import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import {
  MAX_EXCHANGE_RATE_MICROS,
  MAX_LINE_AMOUNT_MINOR,
  sumExpenseLinesMinor,
} from '@/shared/validation/expense-schemas';

const DECIMAL_MONEY_RE = /^\d+(?:[.,]\d{1,2})?$/;
const MICROS_SCALE = 1_000_000n;
const HALF_UP_OFFSET = 500_000n;

/**
 * Converts an integer foreign-currency minor amount into integer RON minor units (bani)
 * using exact `BigInt` half-up rounding (`(amount * rateMicros + 500_000n) / 1_000_000n`).
 * Never uses floating-point arithmetic and enforces PostgreSQL INT4-safe line bounds.
 */
export function convertForeignMinorToRonMinor(
  originalAmountMinor: number,
  exchangeRateMicros: number
): number {
  if (
    !Number.isInteger(originalAmountMinor) ||
    !Number.isSafeInteger(originalAmountMinor) ||
    originalAmountMinor <= 0 ||
    originalAmountMinor > MAX_LINE_AMOUNT_MINOR
  ) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      `Suma în moneda originală trebuie să fie un întreg între 1 și ${MAX_LINE_AMOUNT_MINOR}.`
    );
  }

  if (
    !Number.isInteger(exchangeRateMicros) ||
    !Number.isSafeInteger(exchangeRateMicros) ||
    exchangeRateMicros <= 0 ||
    exchangeRateMicros > MAX_EXCHANGE_RATE_MICROS
  ) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      `Cursul de schimb (micros) trebuie să fie un întreg între 1 și ${MAX_EXCHANGE_RATE_MICROS}.`
    );
  }

  const converted =
    (BigInt(originalAmountMinor) * BigInt(exchangeRateMicros) + HALF_UP_OFFSET) / MICROS_SCALE;

  if (converted <= 0n || converted > BigInt(MAX_LINE_AMOUNT_MINOR)) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      `Suma convertită în RON trebuie să fie un întreg între 1 și ${MAX_LINE_AMOUNT_MINOR} bani.`
    );
  }

  return Number(converted);
}

/**
 * Parses a decimal string (`"45.50"`, `"45,50"`, `"150"`) or positive integer minor units
 * into exact integer bani without floating-point arithmetic.
 */
export function parseMoneyToMinor(input: string | number): number {
  if (typeof input === 'number') {
    if (!Number.isInteger(input) || input <= 0 || input > MAX_LINE_AMOUNT_MINOR) {
      throw new AppError(
        400,
        ERROR_CODES.VALIDATION_ERROR,
        `Suma trebuie să fie un întreg strict pozitiv între 1 și ${MAX_LINE_AMOUNT_MINOR} bani.`
      );
    }
    return input;
  }

  if (typeof input !== 'string') {
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Format invalid pentru sumă.');
  }

  const trimmed = input.trim();
  if (!DECIMAL_MONEY_RE.test(trimmed)) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Suma trebuie să fie un număr pozitiv cu cel mult două zecimale (ex. 45.50 sau 45,50).'
    );
  }

  const normalized = trimmed.replace(',', '.');
  const [wholePart = '0', fracPart = ''] = normalized.split('.');
  const fracPadded = fracPart.padEnd(2, '0');

  const minorBigInt = BigInt(wholePart) * 100n + BigInt(fracPadded);
  if (minorBigInt <= 0n || minorBigInt > BigInt(MAX_LINE_AMOUNT_MINOR)) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      `Suma trebuie să fie strict pozitivă și cel mult ${MAX_LINE_AMOUNT_MINOR} bani.`
    );
  }

  return Number(minorBigInt);
}

/**
 * Formats an integer minor-unit amount (bani) to exact decimal RON string (`15000` -> `"150.00"`).
 * Uses pure integer division/modulo without floating-point division.
 */
export function formatMinorToRon(minor: number): string {
  if (!Number.isInteger(minor) || !Number.isSafeInteger(minor)) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Valoarea în bani trebuie să fie un număr întreg valid.'
    );
  }

  const negative = minor < 0;
  const abs = Math.abs(minor);
  const whole = Math.trunc(abs / 100);
  const cents = abs % 100;
  return `${negative ? '-' : ''}${whole}.${String(cents).padStart(2, '0')}`;
}

/**
 * Computes the server-side preview/total in minor units from current expense lines.
 * In partial DRAFTs, lines with `amountMinor === null` contribute `0`.
 */
export function previewTotalMinor(amounts: readonly (number | null | undefined)[]): number {
  const present: number[] = [];
  for (const amount of amounts) {
    if (amount !== null && amount !== undefined) {
      present.push(amount);
    }
  }
  if (present.length === 0) {
    return 0;
  }
  return sumExpenseLinesMinor(present);
}
