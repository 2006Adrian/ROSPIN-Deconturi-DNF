import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { translateStaffError } from '@/components/expense-detail/staff-i18n';
import { translateApiErrorCode } from '@/lib/client/volunteer-i18n';
import { ERROR_CODES } from '@/shared/contracts/errors';

function collectLeafEntries(
  obj: Record<string, unknown>,
  prefix = ''
): Array<{ key: string; value: unknown }> {
  const entries: Array<{ key: string; value: unknown }> = [];
  for (const [k, v] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      entries.push(...collectLeafEntries(v as Record<string, unknown>, path));
    } else {
      entries.push({ key: path, value: v });
    }
  }
  return entries.sort((a, b) => a.key.localeCompare(b.key));
}

export function assertMessageParity(
  ro: Record<string, unknown>,
  en: Record<string, unknown>
): void {
  const roEntries = collectLeafEntries(ro);
  const enEntries = collectLeafEntries(en);

  const roKeys = new Set(roEntries.map((e) => e.key));
  const enKeys = new Set(enEntries.map((e) => e.key));

  const missingInEn = [...roKeys].filter((k) => !enKeys.has(k));
  const missingInRo = [...enKeys].filter((k) => !roKeys.has(k));

  if (missingInEn.length > 0 || missingInRo.length > 0) {
    throw new Error(
      `Translation key mismatch! Missing in en.json: [${missingInEn.join(', ')}]; Missing in ro.json: [${missingInRo.join(', ')}]`
    );
  }

  for (const { key, value } of [...roEntries, ...enEntries]) {
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new Error(`Translation key "${key}" must be a non-empty string.`);
    }
  }
}

describe('G0-10 External RO/EN Translation Files Parity & API Error Coverage', () => {
  const roPath = resolve(process.cwd(), 'messages/ro.json');
  const enPath = resolve(process.cwd(), 'messages/en.json');

  const roJson = JSON.parse(readFileSync(roPath, 'utf8')) as Record<string, unknown>;
  const enJson = JSON.parse(readFileSync(enPath, 'utf8')) as Record<string, unknown>;

  it('maintains 100% recursive key parity and non-empty strings between messages/ro.json and messages/en.json', () => {
    expect(() => assertMessageParity(roJson, enJson)).not.toThrow();

    const roLeaves = collectLeafEntries(roJson);
    const enLeaves = collectLeafEntries(enJson);
    expect(roLeaves.length).toBeGreaterThan(200);
    expect(enLeaves.length).toBe(roLeaves.length);
  });

  it('maps every frozen backend ERROR_CODE from docs/api-contract.md in both ro.json and en.json', () => {
    for (const code of Object.values(ERROR_CODES)) {
      expect(translateApiErrorCode(code, 'ro').trim().length).toBeGreaterThan(5);
      expect(translateApiErrorCode(code, 'en').trim().length).toBeGreaterThan(5);
      expect(translateStaffError('ro', code).trim().length).toBeGreaterThan(5);
      expect(translateStaffError('en', code).trim().length).toBeGreaterThan(5);
    }
  });

  it('negative test: parity checker catches missing translation keys and empty strings', () => {
    expect(() =>
      assertMessageParity({ a: { b: 'Salut', c: 'Test' } }, { a: { b: 'Hello' } })
    ).toThrow(/Missing in en\.json: \[a\.c\]/);

    expect(() => assertMessageParity({ a: '   ' }, { a: 'Hello' })).toThrow(
      /must be a non-empty string/
    );
  });

  it('contains no stale scaffolding placeholders or raw branch enums in user-facing copy', () => {
    const roCopy = readFileSync(roPath, 'utf8');
    const enCopy = readFileSync(enPath, 'utf8');
    for (const copy of [roCopy, enCopy]) {
      expect(copy).not.toMatch(/#8\/#9\/#10/);
      expect(copy).not.toContain('integrare paralel');
      expect(copy).not.toContain('parallel integration');
    }
    for (const leaf of collectLeafEntries(roJson)) {
      expect(String(leaf.value)).not.toMatch(/^(CLUJ_NAPOCA|BUCURESTI|TIMISOARA|PITESTI|BUZAU)$/);
    }
  });
});
