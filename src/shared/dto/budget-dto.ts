/**
 * Frozen serialization boundary for Project Budget DTOs (#95 / P2-02, ADR-0005).
 *
 * Enforces:
 * - Integer minor units (`B - R - S - A`) with BigInt overflow checks; NEVER float.
 * - Honest negative `availableMinor` (never clamped to 0).
 * - Explicit `NOT_CONFIGURED` status (never confused with `0 RON`).
 * - E06 defensive IBAN scrubbing on all free-text fields (`reason`, `authorizationRef`).
 * - Never exposes raw Prisma rows or IBANs.
 */

import type { Branch, BudgetEntryKind, BudgetEntrySourceType } from '@prisma/client';
import { DEFAULT_BUDGET_WARNING_THRESHOLDS } from '@/shared/contracts/feature-flags';
import {
  evaluateBudgetThresholds,
  type P2BudgetHealthStatus,
  type P2BudgetLookupStatus,
} from '@/shared/contracts/p2-contracts';
import { detectForbiddenIbanInText } from '@/shared/privacy/iban-detector';

export interface BudgetBalanceInput {
  readonly limitMinor: number;
  readonly reservedMinor: number;
  readonly spentMinor: number;
  readonly advanceMinor: number;
}

export interface BudgetBalanceDto {
  /** `B` — Allocated budget limit in integer minor units (bani). */
  readonly limitMinor: number;
  /** `R` — Active reservations / commitments (`SUM(reservedDeltaMinor)`). */
  readonly reservedMinor: number;
  /** `S` — Finalized justified expenditure (`SUM(spentDeltaMinor)`). */
  readonly spentMinor: number;
  /** `A` — Issued and unsettled advances (`SUM(advanceDeltaMinor)`). */
  readonly advanceMinor: number;
  /** `R + S + A` — Total committed + spent + unsettled advance obligations. */
  readonly committedTotalMinor: number;
  /** `B - R - S - A` — Honestly negative when overspent; NEVER clamped to 0. */
  readonly availableMinor: number;
  /** Floor-rounded whole percentage (`null` when `limitMinor === 0`). */
  readonly utilizationPercent: number | null;
  readonly crossedThresholds: readonly number[];
  readonly healthStatus: P2BudgetHealthStatus;
}

export interface BudgetAllocationEventSource {
  readonly id: string;
  readonly budgetId: string;
  readonly previousLimitMinor: number | null;
  readonly newLimitMinor: number;
  readonly reason: string;
  readonly authorizationRef: string | null;
  readonly actorId: string;
  readonly createdAt: Date;
  readonly actor?: { readonly id: string; readonly name: string };
}

export interface BudgetAllocationEventDto {
  readonly id: string;
  readonly budgetId: string;
  readonly previousLimitMinor: number | null;
  readonly newLimitMinor: number;
  readonly reason: string;
  readonly authorizationRef: string | null;
  readonly actorId: string;
  readonly actorName?: string;
  readonly createdAt: string;
}

export interface BudgetSource {
  readonly id: string;
  readonly projectId: string;
  readonly branch: Branch;
  readonly periodStart: Date;
  readonly periodEnd: Date;
  readonly limitMinor: number;
  readonly authorizationRef?: string | null;
  readonly createdById?: string | null;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly project?: {
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly active?: boolean;
  };
  readonly allocationEvents?: readonly BudgetAllocationEventSource[];
}

export interface BudgetDto {
  readonly id: string;
  readonly projectId: string;
  readonly projectCode: string;
  readonly projectName: string;
  readonly branch: Branch;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly limitMinor: number;
  readonly authorizationRef: string | null;
  readonly createdById: string | null;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly balance: BudgetBalanceDto;
  readonly allocationEvents?: readonly BudgetAllocationEventDto[];
}

export interface BudgetSummaryDto {
  readonly status: P2BudgetLookupStatus;
  readonly projectId?: string;
  readonly projectCode: string;
  readonly projectName?: string;
  /** `null` when representing a multi-branch consolidated rollup across authorized branches. */
  readonly branch: Branch | null;
  readonly isConsolidated: boolean;
  readonly includedBranches: readonly Branch[];
  readonly budgetCount: number;
  /** `null` when `status === 'NOT_CONFIGURED'` (NEVER represented as 0 RON). */
  readonly balance: BudgetBalanceDto | null;
  readonly budgets?: readonly BudgetDto[];
}

export interface BudgetEntrySource {
  readonly id: string;
  readonly budgetId: string;
  readonly sourceType: BudgetEntrySourceType;
  readonly sourceId: string;
  readonly sourceVersion: number;
  readonly kind: BudgetEntryKind;
  readonly reservedDeltaMinor: number;
  readonly spentDeltaMinor: number;
  readonly advanceDeltaMinor: number;
  readonly actorId: string;
  readonly createdAt: Date;
  readonly actor?: { readonly id: string; readonly name: string };
}

export interface BudgetEntryDto {
  readonly id: string;
  readonly budgetId: string;
  readonly sourceType: BudgetEntrySourceType;
  readonly sourceId: string;
  readonly sourceVersion: number;
  readonly kind: BudgetEntryKind;
  readonly reservedDeltaMinor: number;
  readonly spentDeltaMinor: number;
  readonly advanceDeltaMinor: number;
  readonly actorId: string;
  readonly actorName?: string;
  readonly createdAt: string;
}

export interface BudgetImpactDto {
  readonly status: P2BudgetLookupStatus;
  readonly policyMode: 'WARN_ONLY';
  readonly budgetId: string | null;
  readonly projectCode: string;
  readonly branch: Branch;
  readonly periodStart: string | null;
  readonly periodEnd: string | null;
  readonly requestedDeltaMinor: number;
  readonly current: BudgetBalanceDto | null;
  readonly projected: BudgetBalanceDto | null;
  readonly crossedThresholds: readonly number[];
  readonly wouldOverspend: boolean;
  readonly requiresOverspendJustification: boolean;
}

function scrubFreeTextIban(value: string | null | undefined): string | null {
  if (value == null) return null;
  return detectForbiddenIbanInText(value).detected ? '•••' : value;
}

function toIsoDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function toSafeNumber(value: bigint, label: string): number {
  if (value < BigInt(Number.MIN_SAFE_INTEGER) || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError(`Budget balance overflow in ${label}`);
  }
  return Number(value);
}

/**
 * Pure integer/`BigInt` calculation of `availableMinor = B - R - S - A` and `WARN_ONLY` thresholds.
 * Never clamps negative availability to 0.
 */
export function computeBudgetBalance(
  input: BudgetBalanceInput,
  thresholds: readonly number[] = DEFAULT_BUDGET_WARNING_THRESHOLDS
): BudgetBalanceDto {
  const b = BigInt(input.limitMinor);
  const r = BigInt(input.reservedMinor);
  const s = BigInt(input.spentMinor);
  const a = BigInt(input.advanceMinor);
  const committed = r + s + a;
  const available = b - committed;

  const committedTotalMinor = toSafeNumber(committed, 'committedTotalMinor');
  const availableMinor = toSafeNumber(available, 'availableMinor');
  const { utilizationPercent, crossedThresholds, healthStatus } = evaluateBudgetThresholds(
    input.limitMinor,
    committedTotalMinor,
    thresholds
  );

  return {
    limitMinor: input.limitMinor,
    reservedMinor: input.reservedMinor,
    spentMinor: input.spentMinor,
    advanceMinor: input.advanceMinor,
    committedTotalMinor,
    availableMinor,
    utilizationPercent,
    crossedThresholds,
    healthStatus,
  };
}

export function toBudgetAllocationEventDto(
  event: BudgetAllocationEventSource
): BudgetAllocationEventDto {
  return {
    id: event.id,
    budgetId: event.budgetId,
    previousLimitMinor: event.previousLimitMinor,
    newLimitMinor: event.newLimitMinor,
    reason: scrubFreeTextIban(event.reason) ?? '•••',
    authorizationRef: scrubFreeTextIban(event.authorizationRef),
    actorId: event.actorId,
    ...(event.actor ? { actorName: event.actor.name } : {}),
    createdAt: event.createdAt.toISOString(),
  };
}

export function toBudgetDto(
  budget: BudgetSource,
  aggregates: {
    readonly reservedMinor: number;
    readonly spentMinor: number;
    readonly advanceMinor: number;
  },
  thresholds: readonly number[] = DEFAULT_BUDGET_WARNING_THRESHOLDS
): BudgetDto {
  const balance = computeBudgetBalance(
    {
      limitMinor: budget.limitMinor,
      reservedMinor: aggregates.reservedMinor,
      spentMinor: aggregates.spentMinor,
      advanceMinor: aggregates.advanceMinor,
    },
    thresholds
  );

  return {
    id: budget.id,
    projectId: budget.projectId,
    projectCode: budget.project?.code ?? '',
    projectName: budget.project?.name ?? '',
    branch: budget.branch,
    periodStart: toIsoDateOnly(budget.periodStart),
    periodEnd: toIsoDateOnly(budget.periodEnd),
    limitMinor: budget.limitMinor,
    authorizationRef: scrubFreeTextIban(budget.authorizationRef),
    createdById: budget.createdById ?? null,
    version: budget.version,
    createdAt: budget.createdAt.toISOString(),
    updatedAt: budget.updatedAt.toISOString(),
    balance,
    ...(budget.allocationEvents !== undefined
      ? { allocationEvents: budget.allocationEvents.map(toBudgetAllocationEventDto) }
      : {}),
  };
}

export function toBudgetEntryDto(entry: BudgetEntrySource): BudgetEntryDto {
  return {
    id: entry.id,
    budgetId: entry.budgetId,
    sourceType: entry.sourceType,
    sourceId: entry.sourceId,
    sourceVersion: entry.sourceVersion,
    kind: entry.kind,
    reservedDeltaMinor: entry.reservedDeltaMinor,
    spentDeltaMinor: entry.spentDeltaMinor,
    advanceDeltaMinor: entry.advanceDeltaMinor,
    actorId: entry.actorId,
    ...(entry.actor ? { actorName: entry.actor.name } : {}),
    createdAt: entry.createdAt.toISOString(),
  };
}
