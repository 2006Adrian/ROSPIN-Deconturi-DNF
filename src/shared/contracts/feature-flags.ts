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

/**
 * Configurable P2 Financial Operations defaults (`[TEAM_DEFAULT]`, ADR-0005, #95).
 * NOT statutory Romanian rules — reversible operational parameters for synthetic MVP & demos.
 */
export interface P2FinancialConfig {
  /** Ascending unique percentage thresholds triggering WARN_ONLY budget alerts (default `[80, 90, 100]`). */
  readonly BUDGET_WARNING_THRESHOLDS: readonly number[];
  /** Calendar days after `issuedTransactionDate` to persist `Advance.settlementDueDate` (default `30`). */
  readonly ADVANCE_DEFAULT_SETTLEMENT_DAYS: number;
  /** Descending unique day offsets before `settlementDueDate` for upcoming reminders (default `[7, 3]`). */
  readonly ADVANCE_REMINDER_DAYS_BEFORE: readonly number[];
}

export const DEFAULT_BUDGET_WARNING_THRESHOLDS: readonly number[] = [80, 90, 100];
export const DEFAULT_ADVANCE_SETTLEMENT_DAYS = 30;
export const DEFAULT_ADVANCE_REMINDER_DAYS_BEFORE: readonly number[] = [7, 3];

function parsePositiveIntList(
  raw: string | undefined,
  min: number,
  max: number,
  order: 'asc' | 'desc',
  fallback: readonly number[]
): readonly number[] {
  if (!raw || raw.trim().length === 0) {
    return [...fallback];
  }
  const parts = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (parts.length === 0) {
    return [...fallback];
  }
  const unique = new Set<number>();
  for (const part of parts) {
    if (!/^\d+$/.test(part)) {
      return [...fallback];
    }
    const parsed = Number.parseInt(part, 10);
    if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
      return [...fallback];
    }
    unique.add(parsed);
  }
  const sorted = Array.from(unique).sort((a, b) => (order === 'asc' ? a - b : b - a));
  return sorted.length > 0 ? sorted : [...fallback];
}

function parsePositiveInt(
  raw: string | undefined,
  min: number,
  max: number,
  fallback: number
): number {
  if (!raw || !/^\d+$/.test(raw.trim())) {
    return fallback;
  }
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    return fallback;
  }
  return parsed;
}

export function getP2FinancialConfig(
  env: Record<string, string | undefined> = process.env
): P2FinancialConfig {
  return {
    BUDGET_WARNING_THRESHOLDS: parsePositiveIntList(
      env.BUDGET_WARNING_THRESHOLDS,
      1,
      1000,
      'asc',
      DEFAULT_BUDGET_WARNING_THRESHOLDS
    ),
    ADVANCE_DEFAULT_SETTLEMENT_DAYS: parsePositiveInt(
      env.ADVANCE_DEFAULT_SETTLEMENT_DAYS,
      1,
      365,
      DEFAULT_ADVANCE_SETTLEMENT_DAYS
    ),
    ADVANCE_REMINDER_DAYS_BEFORE: parsePositiveIntList(
      env.ADVANCE_REMINDER_DAYS_BEFORE,
      1,
      365,
      'desc',
      DEFAULT_ADVANCE_REMINDER_DAYS_BEFORE
    ),
  };
}
