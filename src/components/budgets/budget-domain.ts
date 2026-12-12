import {
  CLIENT_MAX_EXPENSE_TOTAL_MINOR,
  formatMinorToRon,
  type BranchCode,
  type RoleCode,
  type SupportedLocale,
  type ViewerSessionDto,
} from '@/lib/client';
import type { BudgetBalanceDto, BudgetImpactDto } from '@/shared/dto/budget-dto';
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

/** Highest warning threshold reached (the server configures them, by default 80/90/100%). */
export function highestThreshold(balance: BudgetBalanceDto): number | null {
  return balance.crossedThresholds.length ? Math.max(...balance.crossedThresholds) : null;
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

export function formatPeriod(
  budget: { readonly periodStart: string; readonly periodEnd: string },
  locale: SupportedLocale
): string {
  return `${formatDay(budget.periodStart, locale)} – ${formatDay(budget.periodEnd, locale)}`;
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

/** Same minimums as `p2-budget-schemas.ts`, which cannot be bundled because it loads Prisma enums. */
export const MIN_REASON_LENGTH = 3;
export const MIN_JUSTIFICATION_LENGTH = 5;

/**
 * Error code for the justification field, or null when the approval may be sent.
 * A missing impact or budget never blocks: the server re-checks on approval (WARN_ONLY).
 */
export function overspendJustificationError(
  impact: BudgetImpactDto | null,
  justification: string
): 'OVERSPEND_JUSTIFICATION_REQUIRED' | 'SENSITIVE_DATA_FORBIDDEN_IN_TEXT' | null {
  if (containsIban(justification)) return 'SENSITIVE_DATA_FORBIDDEN_IN_TEXT';
  return impact?.requiresOverspendJustification &&
    justification.trim().length < MIN_JUSTIFICATION_LENGTH
    ? 'OVERSPEND_JUSTIFICATION_REQUIRED'
    : null;
}
