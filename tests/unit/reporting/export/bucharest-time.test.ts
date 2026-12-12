import { describe, expect, it } from 'vitest';
import {
  formatDateTimeInBucharest,
  getBucharestMonthBounds,
} from '@/modules/reporting/export/bucharest-time';

describe('G0-07 Europe/Bucharest Month Boundaries & DST Handling', () => {
  it('places 2026-12-31T22:30:00Z in 2027-01 and excludes it from 2026-12 (EET UTC+2)', () => {
    const decBounds = getBucharestMonthBounds('2026-12');
    const janBounds = getBucharestMonthBounds('2027-01');

    expect(decBounds.startUtc.toISOString()).toBe('2026-11-30T22:00:00.000Z');
    expect(decBounds.endExclusiveUtc.toISOString()).toBe('2026-12-31T22:00:00.000Z');
    expect(janBounds.startUtc.toISOString()).toBe('2026-12-31T22:00:00.000Z');
    expect(janBounds.endExclusiveUtc.toISOString()).toBe('2027-01-31T22:00:00.000Z');

    const beforeMidnightBucharest = new Date('2026-12-31T21:59:59.999Z');
    const exactMidnightBucharest = new Date('2026-12-31T22:00:00.000Z');
    const halfHourAfterMidnightBucharest = new Date('2026-12-31T22:30:00.000Z');

    expect(
      beforeMidnightBucharest >= decBounds.startUtc &&
        beforeMidnightBucharest < decBounds.endExclusiveUtc
    ).toBe(true);
    expect(
      beforeMidnightBucharest >= janBounds.startUtc &&
        beforeMidnightBucharest < janBounds.endExclusiveUtc
    ).toBe(false);

    expect(
      exactMidnightBucharest >= decBounds.startUtc &&
        exactMidnightBucharest < decBounds.endExclusiveUtc
    ).toBe(false);
    expect(
      exactMidnightBucharest >= janBounds.startUtc &&
        exactMidnightBucharest < janBounds.endExclusiveUtc
    ).toBe(true);

    expect(
      halfHourAfterMidnightBucharest >= decBounds.startUtc &&
        halfHourAfterMidnightBucharest < decBounds.endExclusiveUtc
    ).toBe(false);
    expect(
      halfHourAfterMidnightBucharest >= janBounds.startUtc &&
        halfHourAfterMidnightBucharest < janBounds.endExclusiveUtc
    ).toBe(true);

    expect(formatDateTimeInBucharest(halfHourAfterMidnightBucharest)).toBe(
      '2027-01-01T00:30:00+02:00'
    );
  });

  it('handles spring DST forward transition in March (743-hour month)', () => {
    const march = getBucharestMonthBounds('2026-03');
    expect(march.startUtc.toISOString()).toBe('2026-02-28T22:00:00.000Z');
    expect(march.endExclusiveUtc.toISOString()).toBe('2026-03-31T21:00:00.000Z');

    const durationHours =
      (march.endExclusiveUtc.getTime() - march.startUtc.getTime()) / (60 * 60 * 1000);
    expect(durationHours).toBe(31 * 24 - 1);

    const summerTime = new Date('2026-03-31T21:00:00.000Z');
    expect(formatDateTimeInBucharest(summerTime)).toBe('2026-04-01T00:00:00+03:00');
  });

  it('handles autumn DST fallback transition in October (745-hour month)', () => {
    const october = getBucharestMonthBounds('2026-10');
    expect(october.startUtc.toISOString()).toBe('2026-09-30T21:00:00.000Z');
    expect(october.endExclusiveUtc.toISOString()).toBe('2026-10-31T22:00:00.000Z');

    const durationHours =
      (october.endExclusiveUtc.getTime() - october.startUtc.getTime()) / (60 * 60 * 1000);
    expect(durationHours).toBe(31 * 24 + 1);
  });

  it('handles leap-year and non-leap-year February accurately', () => {
    const feb2024 = getBucharestMonthBounds('2024-02');
    expect(
      (feb2024.endExclusiveUtc.getTime() - feb2024.startUtc.getTime()) / (24 * 60 * 60 * 1000)
    ).toBe(29);

    const feb2026 = getBucharestMonthBounds('2026-02');
    expect(
      (feb2026.endExclusiveUtc.getTime() - feb2026.startUtc.getTime()) / (24 * 60 * 60 * 1000)
    ).toBe(28);
  });
});
