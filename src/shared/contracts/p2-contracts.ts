/**
 * Frozen P2 Financial Operations contracts (#95 / P2-02, ADR-0005).
 *
 * Authority classification: `[TEAM_DEFAULT]` for synthetic-data MVP & demo profiles.
 * Does NOT constitute official ROSPIN accounting policy or statutory certification (`#93`).
 */

import { DEFAULT_BUDGET_WARNING_THRESHOLDS } from './feature-flags';

/**
 * Canonical PostgreSQL row-locking order (`SELECT ... FOR UPDATE`) across all P2 transactions.
 * Every service and workflow hook acquiring multiple financial locks MUST follow this exact order
 * to prevent circular deadlocks (`ADR-0005` §5.2).
 */
export const P2_CANONICAL_LOCK_ORDER = ['Project', 'ProjectBudget', 'Advance', 'Expense'] as const;

export type P2LockEntity = (typeof P2_CANONICAL_LOCK_ORDER)[number];

/** Overspend enforcement mode in synthetic MVP (`[CONFIRMED_MENTOR]` + `[TEAM_DEFAULT]` ADR-0005). */
export const P2_BUDGET_POLICY_MODE = 'WARN_ONLY' as const;

/** Explicit representation when no configured budget period covers (project, branch, date). */
export const P2_NOT_CONFIGURED_STATUS = 'NOT_CONFIGURED' as const;

export const P2_BUDGET_HEALTH_STATUSES = ['OK', 'WARNING', 'EXCEEDED'] as const;
export type P2BudgetHealthStatus = (typeof P2_BUDGET_HEALTH_STATUSES)[number];

export const P2_BUDGET_LOOKUP_STATUSES = ['CONFIGURED', 'NOT_CONFIGURED'] as const;
export type P2BudgetLookupStatus = (typeof P2_BUDGET_LOOKUP_STATUSES)[number];

export const P2_SETTLEMENT_SCENARIOS = [
  'REIMBURSE_VOLUNTEER',
  'ZERO_DIFFERENCE',
  'RETURN_SURPLUS',
  'FULL_RETURN_WITHOUT_EXPENSE',
] as const;
export type P2SettlementScenario = (typeof P2_SETTLEMENT_SCENARIOS)[number];

/** Safe INT4 upper bound for budget allocations and advances in bani (20,000,000.00 RON). */
export const P2_MAX_BUDGET_LIMIT_MINOR = 2_000_000_000;
export const P2_MAX_ADVANCE_AMOUNT_MINOR = 2_000_000_000;

/** Advance operational PDF registry numbering (`ADV-YYYY-NNNNNN` from PostgreSQL sequence). */
export const P2_ADVANCE_DOCUMENT_PREFIX = 'ADV' as const;
export const P2_ADVANCE_DOCUMENT_SEQUENCE = 'advance_document_number_seq' as const;

/** Canonical metadata keys forwarded through `WorkflowHookContext.metadata`. */
export const P2_WORKFLOW_METADATA_KEYS = {
  overspendJustification: 'overspendJustification',
  settlementConfirmation: 'settlementConfirmation',
} as const;

/** Mandatory non-certification notice included on operational P2 PDFs and exports (ADR-0005 §6). */
export const P2_OPERATIONAL_DOCUMENT_DISCLAIMER_RO =
  'Document operațional intern ROSPIN (date sintetice MVP) — NU reprezintă document financiar-contabil certificat statutar conform OMFP 2634/2015 sau auditat extern.';

export const P2_OPERATIONAL_DOCUMENT_DISCLAIMER_EN =
  'Internal ROSPIN operational record (synthetic MVP data) — NOT a legally certified statutory accounting document under OMFP 2634/2015 or externally audited statement.';

/**
 * Formats an Advance document number from PostgreSQL sequence value (`ADV-YYYY-NNNNNN`).
 */
export function formatAdvanceDocumentNumber(year: number, sequenceValue: number | bigint): string {
  const numericSeq = typeof sequenceValue === 'bigint' ? sequenceValue : BigInt(sequenceValue);
  if (!Number.isInteger(year) || year < 2000 || year > 2999) {
    throw new RangeError(`Invalid document year: ${year}`);
  }
  if (numericSeq < 1n) {
    throw new RangeError(`Sequence value must be positive: ${numericSeq.toString()}`);
  }
  const padded = numericSeq.toString().padStart(6, '0');
  return `${P2_ADVANCE_DOCUMENT_PREFIX}-${year}-${padded}`;
}

/**
 * Pure UTC calendar-day addition on `YYYY-MM-DD` strings (used for `Advance.settlementDueDate`).
 * Avoids local timezone DST drift.
 */
export function addCalendarDaysIso(isoDate: string, days: number): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
    throw new RangeError(`Invalid ISO calendar date: ${isoDate}`);
  }
  if (!Number.isInteger(days)) {
    throw new RangeError(`Calendar day offset must be an integer: ${days}`);
  }
  const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

/**
 * Exact calendar day difference `laterIso - earlierIso` in whole days (positive if later > earlier).
 */
export function diffCalendarDaysIso(laterIso: string, earlierIso: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(laterIso) || !/^\d{4}-\d{2}-\d{2}$/.test(earlierIso)) {
    throw new RangeError(`Invalid ISO calendar date(s): ${laterIso}, ${earlierIso}`);
  }
  const [ly, lm, ld] = laterIso.split('-').map(Number) as [number, number, number];
  const [ey, em, ed] = earlierIso.split('-').map(Number) as [number, number, number];
  const laterMs = Date.UTC(ly, lm - 1, ld);
  const earlierMs = Date.UTC(ey, em - 1, ed);
  return Math.round((laterMs - earlierMs) / 86_400_000);
}

/**
 * Evaluates integer budget utilization and crossed `WARN_ONLY` thresholds without floating-point math.
 * `utilizationPercent` is floor-rounded whole percentage (`null` when `limitMinor === 0`).
 * `crossedThresholds` compares exact `BigInt`: `committed * 100n >= limit * BigInt(threshold)`.
 */
export function evaluateBudgetThresholds(
  limitMinor: number,
  committedTotalMinor: number,
  thresholds: readonly number[] = DEFAULT_BUDGET_WARNING_THRESHOLDS
): {
  readonly utilizationPercent: number | null;
  readonly crossedThresholds: readonly number[];
  readonly healthStatus: P2BudgetHealthStatus;
} {
  const limit = BigInt(limitMinor);
  const committed = BigInt(committedTotalMinor);
  const available = limit - committed;

  if (limit === 0n) {
    const exceeded = committed > 0n;
    return {
      utilizationPercent: null,
      crossedThresholds: exceeded ? [...thresholds] : [],
      healthStatus: exceeded ? 'EXCEEDED' : 'OK',
    };
  }

  const utilizationPercent = Number((committed * 100n) / limit);
  const crossedThresholds = thresholds.filter(
    (threshold) => committed * 100n >= limit * BigInt(threshold)
  );

  let healthStatus: P2BudgetHealthStatus = 'OK';
  if (available < 0n) {
    healthStatus = 'EXCEEDED';
  } else if (crossedThresholds.length > 0) {
    healthStatus = 'WARNING';
  }

  return {
    utilizationPercent,
    crossedThresholds,
    healthStatus,
  };
}
