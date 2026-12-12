import { describe, expect, it } from 'vitest';
import {
  ALL_OFFICIAL_ROSPIN_ROLES,
  CLIENT_MAX_EXPENSE_TOTAL_MINOR,
  CLIENT_MAX_LINE_AMOUNT_MINOR,
  DEMO_SEED_USERS,
  VOLUNTEER_MESSAGES,
  formatMinorToRon,
  minorToInputString,
  parseRonToMinor,
  sumLineAmountsMinor,
  translateApiErrorCode,
} from '@/lib/client';
import { ERROR_CODES } from '@/shared/contracts/errors';

function collectObjectKeys(obj: Record<string, unknown>, prefix = ''): string[] {
  const keys: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      keys.push(...collectObjectKeys(v as Record<string, unknown>, full));
    } else {
      keys.push(full);
    }
  }
  return keys.sort();
}

describe('G0-08 Money Parsing & Formatting (AC-1, V1 §3.3 & §13.2)', () => {
  it('parses AC-1 amounts (45.50 + 104.50 = 150.00 RON) using exact integer minor units', () => {
    const r1 = parseRonToMinor('45.50');
    const r2 = parseRonToMinor('104,50');
    const r3 = parseRonToMinor('0.01');

    expect(r1).toEqual({ ok: true, amountMinor: 4550 });
    expect(r2).toEqual({ ok: true, amountMinor: 10450 });
    expect(r3).toEqual({ ok: true, amountMinor: 1 });

    if (r1.ok && r2.ok) {
      const sum = sumLineAmountsMinor([r1.amountMinor, r2.amountMinor]);
      expect(sum).toEqual({ totalMinor: 15000, overflow: false });
      expect(formatMinorToRon(sum.totalMinor, 'ro')).toBe('150,00 RON');
      expect(formatMinorToRon(sum.totalMinor, 'en')).toBe('150.00 RON');
      expect(minorToInputString(r1.amountMinor)).toBe('45.50');
    }
  });

  it('rejects empty, invalid formats, >2 decimals, zero/negative, and single-line or aggregate INT4 overflow', () => {
    expect(parseRonToMinor('')).toEqual({ ok: false, reason: 'EMPTY' });
    expect(parseRonToMinor('0')).toEqual({ ok: false, reason: 'NOT_POSITIVE' });
    expect(parseRonToMinor('0.00')).toEqual({ ok: false, reason: 'NOT_POSITIVE' });
    expect(parseRonToMinor('-10.00')).toEqual({ ok: false, reason: 'NOT_POSITIVE' });
    expect(parseRonToMinor('12.345')).toEqual({ ok: false, reason: 'TOO_MANY_DECIMALS' });
    expect(parseRonToMinor('12,345')).toEqual({ ok: false, reason: 'TOO_MANY_DECIMALS' });
    expect(parseRonToMinor('1.234,50')).toEqual({ ok: false, reason: 'INVALID_FORMAT' });
    expect(parseRonToMinor('abc')).toEqual({ ok: false, reason: 'INVALID_FORMAT' });
    expect(parseRonToMinor('10000000.01')).toEqual({ ok: false, reason: 'OVERFLOW' });

    expect(CLIENT_MAX_LINE_AMOUNT_MINOR).toBeLessThan(2_147_483_647);
    expect(CLIENT_MAX_EXPENSE_TOTAL_MINOR).toBeLessThan(2_147_483_647);
    expect(sumLineAmountsMinor([800_000_000, 800_000_000, 800_000_000]).overflow).toBe(true);
  });
});

describe('G0-08 RO/EN Message Parity, Error Mapping & Demo Seed User Catalog', () => {
  it('maintains 100% key parity between ro and en dictionaries with non-empty strings', () => {
    const roKeys = collectObjectKeys(VOLUNTEER_MESSAGES.ro as unknown as Record<string, unknown>);
    const enKeys = collectObjectKeys(VOLUNTEER_MESSAGES.en as unknown as Record<string, unknown>);
    expect(roKeys).toEqual(enKeys);

    for (const code of Object.values(ERROR_CODES)) {
      expect(translateApiErrorCode(code, 'ro').trim().length).toBeGreaterThan(0);
      expect(translateApiErrorCode(code, 'en').trim().length).toBeGreaterThan(0);
    }
  });

  it('includes all 9 official ROSPIN roles, fictional @example.com emails, and E04 15yo/17yo minor fixtures', () => {
    const representedRoles = new Set(DEMO_SEED_USERS.flatMap((u) => u.roles.map((r) => r.role)));
    for (const role of ALL_OFFICIAL_ROSPIN_ROLES) {
      expect(representedRoles.has(role)).toBe(true);
    }

    for (const user of DEMO_SEED_USERS) {
      expect(user.email.endsWith('@example.com')).toBe(true);
    }

    const minor15 = DEMO_SEED_USERS.find((u) => u.minorAge === 15);
    const minor17 = DEMO_SEED_USERS.find((u) => u.minorAge === 17);
    expect(minor15?.syntheticParentalConsentRecorded).toBe(true);
    expect(minor15?.badgeKey).toBe('minor15Consent');
    expect(minor17?.badgeKey).toBe('minor17');
  });
});
