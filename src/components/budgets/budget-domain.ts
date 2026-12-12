import {
  CLIENT_MAX_EXPENSE_TOTAL_MINOR,
  formatMinorToRon,
  type BranchCode,
  type RoleCode,
  type SupportedLocale,
  type ViewerSessionDto,
} from '@/lib/client';
import type { BudgetImpact, BudgetTotals } from '@/lib/client/budgets-api';
import { detectForbiddenIbanInText } from '@/shared/privacy/iban-detector';

export const ALL_BRANCHES: readonly BranchCode[] = [
  'BUCURESTI',
  'CLUJ_NAPOCA',
  'TIMISOARA',
  'PITESTI',
  'BUZAU',
];

/** Branches covered by the given roles; a grant without a branch covers all of them (E15). */
export function branchesForRoles(
  viewer: ViewerSessionDto,
  roles: readonly RoleCode[]
): readonly BranchCode[] {
  const grants = viewer.roles.filter((grant) => roles.includes(grant.role));
  if (grants.some((grant) => grant.branch === null)) return ALL_BRANCHES;
  return ALL_BRANCHES.filter((branch) => grants.some((grant) => grant.branch === branch));
}

export const viewableBudgetBranches = (viewer: ViewerSessionDto) =>
  branchesForRoles(viewer, ['ADMIN', 'COORDONATOR_FILIALA', 'FINANCIAR']);

/** Only FINANCIAR manages allocations: ADMIN and COORDONATOR_FILIALA stay read-only (ADR-0005). */
export const manageableBudgetBranches = (viewer: ViewerSessionDto) =>
  branchesForRoles(viewer, ['FINANCIAR']);

export function committedMinor(totals: BudgetTotals): number {
  return totals.reservedMinor + totals.spentMinor + totals.advanceMinor;
}

export type BudgetLevel = 'NORMAL' | 'WARN_80' | 'WARN_90' | 'WARN_100' | 'EXCEEDED';

export function budgetLevel(totals: BudgetTotals): BudgetLevel {
  if (totals.availableMinor < 0) return 'EXCEEDED';
  if (totals.limitMinor === 0) return 'NORMAL';
  const used = committedMinor(totals) * 100;
  for (const threshold of [100, 90, 80] as const) {
    if (used >= totals.limitMinor * threshold) return `WARN_${threshold}`;
  }
  return 'NORMAL';
}

/** Utilization in tenths of a percent, rounded down; null when nothing is allocated. */
export function utilizationPermille(totals: BudgetTotals): number | null {
  if (totals.limitMinor === 0) return null;
  return Math.floor((committedMinor(totals) * 1000) / totals.limitMinor);
}

export function formatPermille(permille: number, locale: SupportedLocale): string {
  const whole = Math.trunc(permille / 10);
  return `${whole}${locale === 'ro' ? ',' : '.'}${permille % 10}%`;
}

export function formatDeltaMinor(amountMinor: number, locale: SupportedLocale): string {
  return `${amountMinor > 0 ? '+' : ''}${formatMinorToRon(amountMinor, locale)}`;
}

export function formatDay(day: string, locale: SupportedLocale): string {
  return new Date(`${day.slice(0, 10)}T00:00:00Z`).toLocaleDateString(
    locale === 'ro' ? 'ro-RO' : 'en-GB',
    { timeZone: 'UTC' }
  );
}

/** Integer-only parsing; unlike an expense line, an allocation may be 0 and go up to 20M RON. */
export function parseAllocationToMinor(raw: string): number | null {
  const match = /^(\d{1,8})(?:[.,](\d{1,2}))?$/.exec(raw.trim());
  if (!match) return null;
  const minor = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return minor <= CLIENT_MAX_EXPENSE_TOTAL_MINOR ? minor : null;
}

export function allocationToInput(minor: number): string {
  return `${Math.trunc(minor / 100)}.${String(minor % 100).padStart(2, '0')}`;
}

export const containsIban = (text: string) => detectForbiddenIbanInText(text, 'text').detected;

/**
 * Error code for the justification field, or null when the approval may be sent.
 * A missing impact or budget never blocks: the server re-checks on approval (WARN_ONLY).
 */
export function overspendJustificationError(
  impact: BudgetImpact | null,
  justification: string
): 'OVERSPEND_JUSTIFICATION_REQUIRED' | 'SENSITIVE_DATA_FORBIDDEN_IN_TEXT' | null {
  if (containsIban(justification)) return 'SENSITIVE_DATA_FORBIDDEN_IN_TEXT';
  return impact?.status === 'CONFIGURED' &&
    impact.requiresOverspendJustification &&
    !justification.trim()
    ? 'OVERSPEND_JUSTIFICATION_REQUIRED'
    : null;
}
