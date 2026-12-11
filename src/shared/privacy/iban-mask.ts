/**
 * IBAN masking, placeholder detection, and anti-cache headers (Technical Errata E07, AC-4).
 */

export const SYNTHETIC_DEMO_IBANS: readonly string[] = [
  'RO00TEST0000000000001234',
  'RO00TEST0000000000005678',
  'RO49TEST0000000000001234',
  'RO99TEST0000000000009999',
];

export function normalizeIban(value: string): string {
  return value.replace(/[\s-]+/g, '').toUpperCase();
}

/**
 * Masks an IBAN for non-FINANCIAR display (e.g. `RO49 **** 1234`).
 * Never returns the middle BBAN characters.
 */
export function maskIban(iban: string | null | undefined): string | null {
  if (!iban) return null;
  const compact = normalizeIban(iban);
  if (compact.length < 8) {
    return '****';
  }
  const prefix = compact.slice(0, 4);
  const suffix = compact.slice(-4);
  return `${prefix} **** ${suffix}`;
}

/**
 * Detects whether a client-submitted IBAN value is a masked placeholder (E07 §8.2).
 * Examples: "RO49 **** 1234", "RO00****1234", "****1234", "RO49 •••• 1234".
 */
export function isMaskedIbanPlaceholder(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  return /\*{2,}|•{2,}|X{4,}/i.test(trimmed);
}

/**
 * Validates strictly synthetic demo IBAN format for persistence ([V1] §4.3).
 *
 * Security / Privacy invariant:
 * - Rejects real-looking IBANs so genuine bank accounts CANNOT be accepted or persisted in demo mode.
 * - Requires the explicit `TEST` synthetic bank marker immediately after country + 2 check digits
 *   (e.g. `RO00TEST0000000000001234`, `RO49TEST0000000000001234`).
 * - Total normalized length: 15–34 alphanumeric characters (`RO` must be exactly 24 characters).
 */
export function isValidDemoIbanFormat(value: string): boolean {
  const compact = normalizeIban(value);
  if (compact.length < 15 || compact.length > 34) return false;
  if (!/^[A-Z]{2}\d{2}TEST[A-Z0-9]{7,26}$/.test(compact)) return false;
  if (compact.startsWith('RO') && compact.length !== 24) return false;
  return true;
}

/**
 * Mandatory anti-cache headers for all sensitive expense/auth/attachment/document responses (E07 §8.3).
 */
export function noStoreHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    'Cache-Control': 'private, no-store',
    Pragma: 'no-cache',
    Vary: 'Cookie',
    ...extra,
  };
}
