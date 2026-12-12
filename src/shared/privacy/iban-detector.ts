/**
 * Strict IBAN detector for free-text fields (Technical Errata E06).
 *
 * Rules (E06 §7.2):
 * 1. Extract delimited candidates from free text without blindly concatenating unrelated prose.
 * 2. Normalize candidate to uppercase and strip internal whitespace, hyphens and dots.
 * 3. Detect:
 *    - IBAN with known country code + exact country length AND valid ISO 7064 MOD-97 checksum;
 *    - Romanian 24-character BBAN structure (`RO` + 2 digits + 4 letters + 16 alphanumeric)
 *      EVEN IF checksum is invalid (catches typos);
 *    - Exact synthetic demo IBAN fixtures.
 * 4. NEVER reject solely on generic `[A-Z]{2}\d{2}[A-Z0-9]{11,30}` regex without country/length + checksum
 *    or Romanian BBAN / synthetic fixture match (avoids false positives on invoice/order codes).
 * 5. Return ONLY detection status and field/index — NEVER return or log the detected IBAN value.
 */

import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import { SYNTHETIC_DEMO_IBANS, normalizeIban } from './iban-mask';

/** Local versioned ISO 13616 IBAN country length table (no external runtime lookups). */
export const IBAN_COUNTRY_LENGTHS: Readonly<Record<string, number>> = {
  AD: 24,
  AE: 23,
  AL: 28,
  AT: 20,
  AZ: 28,
  BA: 20,
  BE: 16,
  BG: 22,
  BH: 22,
  BR: 29,
  BY: 28,
  CH: 21,
  CR: 22,
  CY: 28,
  CZ: 24,
  DE: 22,
  DK: 18,
  DO: 28,
  EE: 20,
  EG: 29,
  ES: 24,
  FI: 18,
  FO: 18,
  FR: 27,
  GB: 22,
  GE: 22,
  GI: 23,
  GL: 18,
  GR: 27,
  GT: 28,
  HR: 21,
  HU: 28,
  IE: 22,
  IL: 23,
  IQ: 23,
  IS: 26,
  IT: 27,
  JO: 30,
  KW: 30,
  KZ: 20,
  LB: 28,
  LC: 32,
  LI: 21,
  LT: 20,
  LU: 20,
  LV: 21,
  LY: 25,
  MC: 27,
  MD: 24,
  ME: 22,
  MK: 19,
  MR: 27,
  MT: 31,
  MU: 30,
  NL: 18,
  NO: 15,
  PK: 24,
  PL: 28,
  PS: 29,
  PT: 25,
  QA: 29,
  RO: 24,
  RS: 22,
  SA: 24,
  SC: 31,
  SD: 18,
  SE: 24,
  SI: 19,
  SK: 24,
  SM: 27,
  ST: 25,
  SV: 28,
  TL: 23,
  TN: 24,
  TR: 26,
  UA: 29,
  VA: 22,
  VG: 24,
  XK: 20,
};

const SYNTHETIC_SET = new Set(SYNTHETIC_DEMO_IBANS.map(normalizeIban));
const ROMANIAN_IBAN_STRUCTURE_RE = /^RO\d{2}[A-Z]{4}[A-Z0-9]{16}$/;
const TOKEN_START_RE = /^[A-Za-z]{2}\d{2}[A-Za-z0-9]*$/;
const COUNTRY_TOKEN_RE = /^[A-Za-z]{2}$/;
const ATTACHED_LABEL_RE = /^IBAN(?=[A-Za-z]{2}(?:\d{2}|$))/i;
const GROUP_SEPARATOR_RE = /^[\s.-]+$/;
const ALNUM_TOKEN_RE = /[A-Za-z0-9]+/g;

/**
 * ISO 7064 MOD-97-10 IBAN checksum verification using streaming digit arithmetic.
 */
export function hasValidIbanMod97(compactIban: string): boolean {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(compactIban)) return false;
  const rearranged = compactIban.slice(4) + compactIban.slice(0, 4);
  let remainder = 0;

  for (let i = 0; i < rearranged.length; i++) {
    const code = rearranged.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      remainder = (remainder * 10 + (code - 48)) % 97;
    } else if (code >= 65 && code <= 90) {
      const val = code - 55; // A=10 .. Z=35
      remainder = (remainder * 100 + val) % 97;
    } else {
      return false;
    }
  }

  return remainder === 1;
}

export interface IbanDetectionResult {
  readonly detected: boolean;
  readonly field?: string;
  readonly position?: number;
  readonly reason?: 'MOD97_VALID' | 'RO_STRUCTURE' | 'SYNTHETIC_FIXTURE';
}

function classifyCandidate(
  candidate: string
): 'MOD97_VALID' | 'RO_STRUCTURE' | 'SYNTHETIC_FIXTURE' | null {
  if (candidate.length < 15 || candidate.length > 34) return null;

  if (SYNTHETIC_SET.has(candidate)) {
    return 'SYNTHETIC_FIXTURE';
  }

  if (ROMANIAN_IBAN_STRUCTURE_RE.test(candidate)) {
    return 'RO_STRUCTURE';
  }

  const country = candidate.slice(0, 2);
  const expectedLength = IBAN_COUNTRY_LENGTHS[country];
  if (expectedLength !== undefined && candidate.length === expectedLength) {
    if (hasValidIbanMod97(candidate)) {
      return 'MOD97_VALID';
    }
  }

  return null;
}

export function detectForbiddenIbanInText(text: string, field?: string): IbanDetectionResult {
  if (!text) return { detected: false };

  const tokens: Array<{ value: string; start: number; end: number }> = [];
  ALNUM_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ALNUM_TOKEN_RE.exec(text)) !== null) {
    tokens.push({
      value: match[0],
      start: match.index,
      end: match.index + match[0].length,
    });
  }

  for (let i = 0; i < tokens.length; i++) {
    const first = tokens[i]!;
    const firstValue = first.value.replace(ATTACHED_LABEL_RE, '');
    const splitCountry = COUNTRY_TOKEN_RE.test(firstValue);
    if (!splitCountry && !TOKEN_START_RE.test(firstValue)) continue;

    // Accumulate delimited IBAN groups,
    // checking at each token boundary so trailing prose words are never absorbed.
    let combined = firstValue.toUpperCase();
    const directHit = classifyCandidate(combined);
    if (directHit) {
      return { detected: true, field, position: first.start, reason: directHit };
    }

    for (let j = i + 1; j < tokens.length && combined.length < 34; j++) {
      const prev = tokens[j - 1]!;
      const curr = tokens[j]!;
      const separator = text.slice(prev.end, curr.start);
      if (!GROUP_SEPARATOR_RE.test(separator)) break;
      if (splitCountry && j === i + 1 && !/^\d{2}/.test(curr.value)) break;

      combined += curr.value.toUpperCase();
      if (combined.length > 34) break;

      const hit = classifyCandidate(combined);
      if (hit) {
        return { detected: true, field, position: first.start, reason: hit };
      }
    }
  }

  return { detected: false };
}

export function assertNoForbiddenIbanInFreeText(text: string, field: string): void {
  const result = detectForbiddenIbanInText(text, field);
  if (result.detected) {
    throw new AppError(
      400,
      ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT,
      'Câmpul conține date bancare care trebuie introduse numai în câmpul dedicat.',
      { field }
    );
  }
}
