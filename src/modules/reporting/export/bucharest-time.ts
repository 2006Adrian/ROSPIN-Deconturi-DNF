/**
 * DST-safe `Europe/Bucharest` month boundary and timestamp formatting via `Intl.DateTimeFormat`.
 *
 * Used by monthly accounting CSV exports (#12 / G0-07, [V1] §8).
 */

export const REPORTING_TIMEZONE = 'Europe/Bucharest';

interface ZonedDateParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

const BUCHAREST_PARTS_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: REPORTING_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function getBucharestParts(date: Date): ZonedDateParts {
  const parts = BUCHAREST_PARTS_FORMATTER.formatToParts(date);
  const map: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      map[part.type] = part.value;
    }
  }
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour),
    minute: Number(map.minute),
    second: Number(map.second),
  };
}

/**
 * Returns the timezone offset in whole minutes (e.g. +120 for EET, +180 for EEST)
 * at the given UTC instant `utcMs`.
 */
function getBucharestOffsetMinutesAt(utcMs: number): number {
  const parts = getBucharestParts(new Date(utcMs));
  const localAsUtcMs = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second
  );
  // Truncate input instant to whole seconds so millisecond remainders do not skew offset.
  const truncatedUtcMs = Math.floor(utcMs / 1000) * 1000;
  return Math.round((localAsUtcMs - truncatedUtcMs) / 60_000);
}

/**
 * Resolves a local wall-clock instant in `Europe/Bucharest` to its exact UTC `Date`.
 * Uses two-pass fixed-point offset resolution so DST transitions near midnight never skew.
 */
function bucharestWallClockToUtc(year: number, month: number, day: number): Date {
  const wallAsUtcMs = Date.UTC(year, month - 1, day, 0, 0, 0, 0);
  const firstOffsetMin = getBucharestOffsetMinutesAt(wallAsUtcMs);
  const firstGuessMs = wallAsUtcMs - firstOffsetMin * 60_000;
  const secondOffsetMin = getBucharestOffsetMinutesAt(firstGuessMs);
  return new Date(wallAsUtcMs - secondOffsetMin * 60_000);
}

export interface MonthUtcBounds {
  readonly startUtc: Date;
  readonly endExclusiveUtc: Date;
}

/**
 * Converts a `YYYY-MM` calendar month in `Europe/Bucharest` to `[startUtc, endExclusiveUtc)`
 * for PostgreSQL `paidAt` range filtering.
 */
export function getBucharestMonthBounds(yearMonth: string): MonthUtcBounds {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(yearMonth);
  if (!match) {
    throw new Error(`Invalid YYYY-MM month string: ${yearMonth}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);

  const startUtc = bucharestWallClockToUtc(year, month, 1);
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const endExclusiveUtc = bucharestWallClockToUtc(nextYear, nextMonth, 1);

  return { startUtc, endExclusiveUtc };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * Formats a `Date` as an ISO-8601 timestamp in `Europe/Bucharest` (e.g. `2027-01-01T00:30:00+02:00`).
 */
export function formatDateTimeInBucharest(date: Date): string {
  const parts = getBucharestParts(date);
  const offsetMin = getBucharestOffsetMinutesAt(date.getTime());
  const sign = offsetMin >= 0 ? '+' : '-';
  const absMin = Math.abs(offsetMin);
  const offsetHours = Math.trunc(absMin / 60);
  const offsetRemMin = absMin % 60;

  return (
    `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}` +
    `T${pad2(parts.hour)}:${pad2(parts.minute)}:${pad2(parts.second)}` +
    `${sign}${pad2(offsetHours)}:${pad2(offsetRemMin)}`
  );
}
