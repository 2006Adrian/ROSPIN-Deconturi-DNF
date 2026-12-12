/**
 * P2 Budget Consolidation Service (#19 / P2-03, ADR-0005).
 *
 * Aggregates live `B / R / S / A` integer balances exclusively across authorized branch
 * `ProjectBudget` allocations in the viewer's E15 scope.
 *
 * Invariants:
 * - NEVER invents or allocates against a synthetic "shared national funding pool".
 * - Uses integer `BigInt` arithmetic exclusively (NEVER floating-point math).
 * - Missing budgets are represented explicitly as `status: 'NOT_CONFIGURED'` with `balance: null`
 *   (NEVER misrepresented as `0 RON` available).
 * - Preserves honest negative `availableMinor` (never clamped to `0`).
 */

import type { Branch } from '@prisma/client';
import { ALL_BRANCHES } from '@/modules/auth/branch-scope';
import { assertCanListBudgets } from '@/modules/auth/rbac';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import { getP2FinancialConfig } from '@/shared/contracts/feature-flags';
import { P2_NOT_CONFIGURED_STATUS } from '@/shared/contracts/p2-contracts';
import {
  computeBudgetBalance,
  type BudgetDto,
  type BudgetSummaryDto,
} from '@/shared/dto/budget-dto';

export interface ProjectSummaryMetadata {
  readonly id?: string;
  readonly code: string;
  readonly name?: string;
}

export interface ConsolidateProjectBudgetsInput {
  readonly projectCode: string;
  readonly budgets: readonly BudgetDto[];
  readonly allowedBranches: readonly Branch[];
  readonly requestedBranch?: Branch | null;
  readonly projectMeta?: ProjectSummaryMetadata | null;
  readonly thresholds?: readonly number[];
  readonly includeBudgets?: boolean;
}

export interface ConsolidateBudgetsForViewerOptions {
  readonly requestedBranch?: Branch | null;
  readonly projectCode?: string;
  readonly projectMeta?: ProjectSummaryMetadata | null;
  readonly thresholds?: readonly number[];
  readonly includeBudgets?: boolean;
}

function toSafeBudgetInteger(value: bigint, label: string): number {
  if (value < BigInt(Number.MIN_SAFE_INTEGER) || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError(`Consolidated budget overflow in ${label}`);
  }
  return Number(value);
}

/**
 * Builds an explicit `NOT_CONFIGURED` summary with `balance: null` (never `0 RON`).
 */
export function buildNotConfiguredBudgetSummary(params: {
  readonly projectCode: string;
  readonly projectId?: string;
  readonly projectName?: string;
  readonly requestedBranch?: Branch | null;
  readonly includeBudgets?: boolean;
}): BudgetSummaryDto {
  return {
    status: P2_NOT_CONFIGURED_STATUS,
    ...(params.projectId ? { projectId: params.projectId } : {}),
    projectCode: params.projectCode,
    ...(params.projectName ? { projectName: params.projectName } : {}),
    branch: params.requestedBranch ?? null,
    isConsolidated: params.requestedBranch == null,
    includedBranches: [],
    budgetCount: 0,
    balance: null,
    ...(params.includeBudgets === false ? {} : { budgets: [] }),
  };
}

/**
 * Consolidates a single project's budgets strictly across `allowedBranches` (and `requestedBranch`
 * if specified). Never includes unauthorized branches and never fabricates a national pool.
 */
export function consolidateProjectBudgets(input: ConsolidateProjectBudgetsInput): BudgetSummaryDto {
  const allowedSet = new Set<Branch>(input.allowedBranches);
  const thresholds = input.thresholds ?? getP2FinancialConfig().BUDGET_WARNING_THRESHOLDS;
  const includeBudgets = input.includeBudgets !== false;

  const scopedBudgets = input.budgets.filter((budget) => {
    if (budget.projectCode !== input.projectCode) {
      return false;
    }
    if (!allowedSet.has(budget.branch)) {
      return false;
    }
    if (input.requestedBranch && budget.branch !== input.requestedBranch) {
      return false;
    }
    return true;
  });

  if (scopedBudgets.length === 0) {
    return buildNotConfiguredBudgetSummary({
      projectCode: input.projectCode,
      projectId: input.projectMeta?.id,
      projectName: input.projectMeta?.name,
      requestedBranch: input.requestedBranch,
      includeBudgets,
    });
  }

  let limitSum = 0n;
  let reservedSum = 0n;
  let spentSum = 0n;
  let advanceSum = 0n;
  const branchSet = new Set<Branch>();

  for (const budget of scopedBudgets) {
    limitSum += BigInt(budget.balance.limitMinor);
    reservedSum += BigInt(budget.balance.reservedMinor);
    spentSum += BigInt(budget.balance.spentMinor);
    advanceSum += BigInt(budget.balance.advanceMinor);
    branchSet.add(budget.branch);
  }

  const balance = computeBudgetBalance(
    {
      limitMinor: toSafeBudgetInteger(limitSum, 'limitMinor'),
      reservedMinor: toSafeBudgetInteger(reservedSum, 'reservedMinor'),
      spentMinor: toSafeBudgetInteger(spentSum, 'spentMinor'),
      advanceMinor: toSafeBudgetInteger(advanceSum, 'advanceMinor'),
    },
    thresholds
  );

  const first = scopedBudgets[0]!;
  const projectId = input.projectMeta?.id ?? first.projectId;
  const projectName = input.projectMeta?.name ?? first.projectName;
  const includedBranches = ALL_BRANCHES.filter((b) => branchSet.has(b));

  return {
    status: 'CONFIGURED',
    ...(projectId ? { projectId } : {}),
    projectCode: input.projectCode,
    ...(projectName ? { projectName } : {}),
    branch: input.requestedBranch ?? null,
    isConsolidated: input.requestedBranch == null,
    includedBranches,
    budgetCount: scopedBudgets.length,
    balance,
    ...(includeBudgets ? { budgets: scopedBudgets } : {}),
  };
}

/**
 * Computes RBAC-enforced consolidated rollups across authorized branches for a viewer.
 *
 * - Enforces `assertCanListBudgets(viewer, requestedBranch)` (`403 FORBIDDEN` for `VOLUNTAR`,
 *   `403 BRANCH_NOT_ALLOWED` for out-of-scope branch).
 * - If `projectCode` is supplied, always returns a 1-element array (explicit `NOT_CONFIGURED` if absent).
 * - Otherwise groups all authorized in-scope budgets by `projectCode` ascending.
 */
export function consolidateBudgetsForViewer(
  viewer: AuthenticatedViewer,
  budgets: readonly BudgetDto[],
  options: ConsolidateBudgetsForViewerOptions = {}
): readonly BudgetSummaryDto[] {
  const allowedBranches = assertCanListBudgets(viewer, options.requestedBranch);
  const thresholds = options.thresholds ?? getP2FinancialConfig().BUDGET_WARNING_THRESHOLDS;

  if (options.projectCode) {
    return [
      consolidateProjectBudgets({
        projectCode: options.projectCode,
        budgets,
        allowedBranches,
        requestedBranch: options.requestedBranch,
        projectMeta: options.projectMeta,
        thresholds,
        includeBudgets: options.includeBudgets,
      }),
    ];
  }

  const allowedSet = new Set<Branch>(allowedBranches);
  const byProject = new Map<string, BudgetDto[]>();
  for (const budget of budgets) {
    if (!allowedSet.has(budget.branch)) {
      continue;
    }
    const existing = byProject.get(budget.projectCode);
    if (existing) {
      existing.push(budget);
    } else {
      byProject.set(budget.projectCode, [budget]);
    }
  }

  const projectCodes = [...byProject.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return projectCodes.map((projectCode) =>
    consolidateProjectBudgets({
      projectCode,
      budgets: byProject.get(projectCode) ?? [],
      allowedBranches,
      requestedBranch: options.requestedBranch,
      thresholds,
      includeBudgets: options.includeBudgets,
    })
  );
}
