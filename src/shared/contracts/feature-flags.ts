/**
 * Server-side feature flags contract (V2 §2.1, Technical Errata §19).
 *
 * G0 minimal profile keeps ALL G1/G2 flags disabled (`false`) by default.
 * Feature flags NEVER weaken RBAC, branch scope, CSRF, or IBAN protections.
 */

import { AppError, ERROR_CODES } from './errors';

export interface FeatureFlags {
  readonly OCR_ENABLED: boolean;
  readonly PDF_EXTRACTION_ENABLED: boolean;
  readonly DUPLICATE_REVIEW_ENABLED: boolean;
  readonly AUTO_REDACTION_ENABLED: boolean;
  readonly PROJECT_BUDGETS_ENABLED: boolean;
  readonly ADVANCES_ENABLED: boolean;
  readonly XLSX_EXPORT_ENABLED: boolean;
  readonly NOTIFICATIONS_ENABLED: boolean;
}

function parseBooleanFlag(value: string | undefined): boolean {
  return value?.trim().toLowerCase() === 'true';
}

export function getFeatureFlags(
  env: Record<string, string | undefined> = process.env
): FeatureFlags {
  return {
    OCR_ENABLED: parseBooleanFlag(env.OCR_ENABLED),
    PDF_EXTRACTION_ENABLED: parseBooleanFlag(env.PDF_EXTRACTION_ENABLED),
    DUPLICATE_REVIEW_ENABLED: parseBooleanFlag(env.DUPLICATE_REVIEW_ENABLED),
    AUTO_REDACTION_ENABLED: parseBooleanFlag(env.AUTO_REDACTION_ENABLED),
    PROJECT_BUDGETS_ENABLED: parseBooleanFlag(env.PROJECT_BUDGETS_ENABLED),
    ADVANCES_ENABLED: parseBooleanFlag(env.ADVANCES_ENABLED),
    XLSX_EXPORT_ENABLED: parseBooleanFlag(env.XLSX_EXPORT_ENABLED),
    NOTIFICATIONS_ENABLED: parseBooleanFlag(env.NOTIFICATIONS_ENABLED),
  };
}

/**
 * Server-side guard for G1/G2 endpoints and services: `403 FEATURE_DISABLED` unless EVERY listed
 * flag is `true`.
 *
 * Call order in a Route Handler: `requireAuth` -> `requireCsrf` (mutations) -> this guard ->
 * role, branch scope and resource checks. The guard only ever refuses: an enabled flag grants
 * nothing and never replaces authentication, RBAC or audit.
 */
export function assertFeatureEnabled(
  flags: keyof FeatureFlags | readonly (keyof FeatureFlags)[],
  env: Record<string, string | undefined> = process.env
): void {
  const required = typeof flags === 'string' ? [flags] : flags;
  const current = getFeatureFlags(env);
  if (required.length === 0 || required.some((flag) => current[flag] !== true)) {
    throw new AppError(
      403,
      ERROR_CODES.FEATURE_DISABLED,
      'Această funcționalitate este dezactivată în profilul curent.'
    );
  }
}
