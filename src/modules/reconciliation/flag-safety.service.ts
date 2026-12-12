/**
 * P2-12 (#102) — Operational Feature-Flag Transition Safety Diagnostics.
 *
 * Implements ADR-0005 §§5.2 & 7:
 * - Evaluates transitions between any of the 4 P2 flag combinations
 *   (`PROJECT_BUDGETS_ENABLED`, `ADVANCES_ENABLED`) on a populated database.
 * - Strictly read-only: NEVER deletes, mutates, or silently abandons open obligations.
 * - Fail-closed blockers when disabling `ADVANCES_ENABLED` with open `ISSUED`/`APPROVED`
 *   advances or active unsettled `AdvanceSettlement` links, or when disabling
 *   `PROJECT_BUDGETS_ENABLED` with active budget commitments (`R > 0` or `A > 0`).
 * - Actionable backfill warning when enabling `PROJECT_BUDGETS_ENABLED` with unbackfilled
 *   historical `APPROVED`/`VERIFIED`/`PAID` expenses matching configured budget periods.
 */

import { AdvanceStatus, type PrismaClient } from '@prisma/client';
import {
  BACKFILL_ELIGIBLE_EXPENSE_STATUSES,
  findMatchingBudgetId,
  resolveExpenseEffectiveDate,
  type BudgetPeriodRecord,
} from './p2-backfill.service';

export interface P2FlagState {
  readonly PROJECT_BUDGETS_ENABLED: boolean;
  readonly ADVANCES_ENABLED: boolean;
}

export type FlagTransitionSafetyStatus = 'SAFE' | 'WARN' | 'BLOCKED';

export type FlagSafetyFindingSeverity = 'BLOCKER' | 'WARNING' | 'INFO';

export type FlagSafetyFindingCode =
  | 'OPEN_ISSUED_ADVANCES'
  | 'OPEN_APPROVED_ADVANCES'
  | 'ACTIVE_UNSETTLED_SETTLEMENTS'
  | 'ACTIVE_BUDGET_RESERVATIONS'
  | 'ACTIVE_BUDGET_ADVANCES'
  | 'UNBACKFILLED_HISTORICAL_EXPENSES'
  | 'UNCONFIGURED_HISTORICAL_EXPENSES'
  | 'ADVANCES_ENABLED_WITHOUT_BUDGETS';

export interface FlagSafetyFinding {
  readonly code: FlagSafetyFindingCode;
  readonly severity: FlagSafetyFindingSeverity;
  readonly flag: 'PROJECT_BUDGETS_ENABLED' | 'ADVANCES_ENABLED' | 'COMBINED';
  readonly transition: string;
  readonly count: number;
  readonly totalMinor?: number;
  readonly message: string;
  readonly remediation: string;
  readonly sampleEntityIds: readonly string[];
}

export interface P2PopulationSnapshot {
  readonly issuedAdvancesCount: number;
  readonly issuedAdvancesTotalMinor: number;
  readonly issuedAdvanceIds: readonly string[];
  readonly approvedAdvancesCount: number;
  readonly approvedAdvancesTotalMinor: number;
  readonly approvedAdvanceIds: readonly string[];
  readonly activeUnsettledSettlementsCount: number;
  readonly activeUnsettledSettlementIds: readonly string[];
  readonly budgetsWithActiveReservedCount: number;
  readonly activeReservedTotalMinor: number;
  readonly budgetsWithActiveReservedIds: readonly string[];
  readonly budgetsWithActiveAdvancesCount: number;
  readonly activeAdvanceBalanceTotalMinor: number;
  readonly budgetsWithActiveAdvancesIds: readonly string[];
  readonly unbackfilledMatchingExpensesCount: number;
  readonly unbackfilledMatchingExpensesTotalMinor: number;
  readonly unbackfilledMatchingExpenseIds: readonly string[];
  readonly unbackfilledUnconfiguredExpensesCount: number;
}

export interface P2FlagTransitionSafetyReport {
  readonly status: FlagTransitionSafetyStatus;
  readonly safeToProceed: boolean;
  readonly currentFlags: P2FlagState;
  readonly targetFlags: P2FlagState;
  readonly blockers: readonly FlagSafetyFinding[];
  readonly warnings: readonly FlagSafetyFinding[];
  readonly info: readonly FlagSafetyFinding[];
  readonly snapshot: P2PopulationSnapshot;
}

export interface CheckFlagSafetyOptions {
  /** Maximum number of sample entity IDs returned per finding (default: 20). */
  readonly sampleLimit?: number;
}

const DEFAULT_SAMPLE_LIMIT = 20;

function toUtcIsoDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function toSafeNumber(value: bigint, label: string): number {
  if (value < BigInt(Number.MIN_SAFE_INTEGER) || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError(`Integer overflow while converting ${label}: ${value.toString()}`);
  }
  return Number(value);
}

export function createEmptyP2PopulationSnapshot(): P2PopulationSnapshot {
  return {
    issuedAdvancesCount: 0,
    issuedAdvancesTotalMinor: 0,
    issuedAdvanceIds: [],
    approvedAdvancesCount: 0,
    approvedAdvancesTotalMinor: 0,
    approvedAdvanceIds: [],
    activeUnsettledSettlementsCount: 0,
    activeUnsettledSettlementIds: [],
    budgetsWithActiveReservedCount: 0,
    activeReservedTotalMinor: 0,
    budgetsWithActiveReservedIds: [],
    budgetsWithActiveAdvancesCount: 0,
    activeAdvanceBalanceTotalMinor: 0,
    budgetsWithActiveAdvancesIds: [],
    unbackfilledMatchingExpensesCount: 0,
    unbackfilledMatchingExpensesTotalMinor: 0,
    unbackfilledMatchingExpenseIds: [],
    unbackfilledUnconfiguredExpensesCount: 0,
  };
}

/**
 * Pure diagnostic evaluator for any transition between the 4 P2 feature-flag combinations
 * (`PROJECT_BUDGETS_ENABLED`, `ADVANCES_ENABLED`) given a `P2PopulationSnapshot`.
 */
export function evaluateP2FlagTransitionSafety(
  currentFlags: P2FlagState,
  targetFlags: P2FlagState,
  snapshot: P2PopulationSnapshot
): P2FlagTransitionSafetyReport {
  const normalizedCurrent: P2FlagState = {
    PROJECT_BUDGETS_ENABLED: Boolean(currentFlags.PROJECT_BUDGETS_ENABLED),
    ADVANCES_ENABLED: Boolean(currentFlags.ADVANCES_ENABLED),
  };
  const normalizedTarget: P2FlagState = {
    PROJECT_BUDGETS_ENABLED: Boolean(targetFlags.PROJECT_BUDGETS_ENABLED),
    ADVANCES_ENABLED: Boolean(targetFlags.ADVANCES_ENABLED),
  };

  const blockers: FlagSafetyFinding[] = [];
  const warnings: FlagSafetyFinding[] = [];
  const info: FlagSafetyFinding[] = [];

  const disablingAdvances =
    normalizedCurrent.ADVANCES_ENABLED && !normalizedTarget.ADVANCES_ENABLED;
  const enablingAdvances = !normalizedCurrent.ADVANCES_ENABLED && normalizedTarget.ADVANCES_ENABLED;
  const disablingBudgets =
    normalizedCurrent.PROJECT_BUDGETS_ENABLED && !normalizedTarget.PROJECT_BUDGETS_ENABLED;
  const enablingBudgets =
    !normalizedCurrent.PROJECT_BUDGETS_ENABLED && normalizedTarget.PROJECT_BUDGETS_ENABLED;

  // 1. Turning ADVANCES_ENABLED from true -> false (fail-closed on open obligations)
  if (disablingAdvances) {
    if (snapshot.issuedAdvancesCount > 0) {
      blockers.push({
        code: 'OPEN_ISSUED_ADVANCES',
        severity: 'BLOCKER',
        flag: 'ADVANCES_ENABLED',
        transition: 'true -> false',
        count: snapshot.issuedAdvancesCount,
        totalMinor: snapshot.issuedAdvancesTotalMinor,
        message: `Cannot disable ADVANCES_ENABLED while ${snapshot.issuedAdvancesCount} ISSUED advance(s) remain unsettled (${snapshot.issuedAdvancesTotalMinor} bani outstanding).`,
        remediation:
          'Settle every ISSUED advance through a linked expense payment (POST /api/expenses/:id/pay with settlementConfirmation) or Scenario 4 full return (POST /api/advances/:id/full-return) before disabling ADVANCES_ENABLED.',
        sampleEntityIds: [...snapshot.issuedAdvanceIds],
      });
    }

    if (snapshot.approvedAdvancesCount > 0) {
      blockers.push({
        code: 'OPEN_APPROVED_ADVANCES',
        severity: 'BLOCKER',
        flag: 'ADVANCES_ENABLED',
        transition: 'true -> false',
        count: snapshot.approvedAdvancesCount,
        totalMinor: snapshot.approvedAdvancesTotalMinor,
        message: `Cannot disable ADVANCES_ENABLED while ${snapshot.approvedAdvancesCount} APPROVED advance(s) await issuance or rejection (${snapshot.approvedAdvancesTotalMinor} bani committed).`,
        remediation:
          'Either reject pending APPROVED advances (POST /api/advances/:id/reject) to release commitments, or issue and settle them before disabling ADVANCES_ENABLED.',
        sampleEntityIds: [...snapshot.approvedAdvanceIds],
      });
    }

    if (snapshot.activeUnsettledSettlementsCount > 0) {
      blockers.push({
        code: 'ACTIVE_UNSETTLED_SETTLEMENTS',
        severity: 'BLOCKER',
        flag: 'ADVANCES_ENABLED',
        transition: 'true -> false',
        count: snapshot.activeUnsettledSettlementsCount,
        message: `Cannot disable ADVANCES_ENABLED while ${snapshot.activeUnsettledSettlementsCount} active unsettled AdvanceSettlement link(s) exist; linked expenses would be blocked from reaching PAID (409 ADVANCE_SETTLEMENT_ACTIVE_WHILE_FLAG_DISABLED).`,
        remediation:
          'Complete settlement on linked expenses or logically unlink DRAFT/REJECTED expenses (DELETE /api/expenses/:id/advance) before disabling ADVANCES_ENABLED.',
        sampleEntityIds: [...snapshot.activeUnsettledSettlementIds],
      });
    }
  }

  // 2. Turning PROJECT_BUDGETS_ENABLED from true -> false (fail-closed on active R > 0 or A > 0)
  if (disablingBudgets) {
    if (snapshot.budgetsWithActiveReservedCount > 0) {
      blockers.push({
        code: 'ACTIVE_BUDGET_RESERVATIONS',
        severity: 'BLOCKER',
        flag: 'PROJECT_BUDGETS_ENABLED',
        transition: 'true -> false',
        count: snapshot.budgetsWithActiveReservedCount,
        totalMinor: snapshot.activeReservedTotalMinor,
        message: `Cannot safely disable PROJECT_BUDGETS_ENABLED while ${snapshot.budgetsWithActiveReservedCount} ProjectBudget(s) hold active reservations R > 0 (${snapshot.activeReservedTotalMinor} bani reserved).`,
        remediation:
          'Finalize (PAID) or reject open APPROVED/VERIFIED expenses and pending APPROVED advances so active budget reservations (R) return to 0 before disabling PROJECT_BUDGETS_ENABLED.',
        sampleEntityIds: [...snapshot.budgetsWithActiveReservedIds],
      });
    }

    if (snapshot.budgetsWithActiveAdvancesCount > 0) {
      blockers.push({
        code: 'ACTIVE_BUDGET_ADVANCES',
        severity: 'BLOCKER',
        flag: 'PROJECT_BUDGETS_ENABLED',
        transition: 'true -> false',
        count: snapshot.budgetsWithActiveAdvancesCount,
        totalMinor: snapshot.activeAdvanceBalanceTotalMinor,
        message: `Cannot safely disable PROJECT_BUDGETS_ENABLED while ${snapshot.budgetsWithActiveAdvancesCount} ProjectBudget(s) hold unsettled advance balances A > 0 (${snapshot.activeAdvanceBalanceTotalMinor} bani in advances).`,
        remediation:
          'Settle or record full returns for all ISSUED advances tied to ProjectBudgets so bucket A returns to 0 before disabling PROJECT_BUDGETS_ENABLED.',
        sampleEntityIds: [...snapshot.budgetsWithActiveAdvancesIds],
      });
    }
  }

  // 3. Turning PROJECT_BUDGETS_ENABLED from false -> true (check unbackfilled historical expenses)
  if (enablingBudgets) {
    if (snapshot.unbackfilledMatchingExpensesCount > 0) {
      warnings.push({
        code: 'UNBACKFILLED_HISTORICAL_EXPENSES',
        severity: 'WARNING',
        flag: 'PROJECT_BUDGETS_ENABLED',
        transition: 'false -> true',
        count: snapshot.unbackfilledMatchingExpensesCount,
        totalMinor: snapshot.unbackfilledMatchingExpensesTotalMinor,
        message: `${snapshot.unbackfilledMatchingExpensesCount} historical APPROVED/VERIFIED/PAID expense(s) (${snapshot.unbackfilledMatchingExpensesTotalMinor} bani) match configured ProjectBudget periods but have budgetId = NULL.`,
        remediation:
          'Run `npx tsx scripts/p2-backfill-reconcile.ts --dry-run`, then `npx tsx scripts/p2-backfill-reconcile.ts --apply --actor-id <FINANCIAR_USER_ID>`, and confirm 0 drift with `--verify-drift`.',
        sampleEntityIds: [...snapshot.unbackfilledMatchingExpenseIds],
      });
    }

    if (snapshot.unbackfilledUnconfiguredExpensesCount > 0) {
      info.push({
        code: 'UNCONFIGURED_HISTORICAL_EXPENSES',
        severity: 'INFO',
        flag: 'PROJECT_BUDGETS_ENABLED',
        transition: 'false -> true',
        count: snapshot.unbackfilledUnconfiguredExpensesCount,
        message: `${snapshot.unbackfilledUnconfiguredExpensesCount} historical APPROVED/VERIFIED/PAID expense(s) do not match any configured ProjectBudget period and will remain NOT_CONFIGURED (budgetId = NULL).`,
        remediation:
          'No action required unless you intend to configure ProjectBudget periods covering those historical (project, branch, date) ranges before running backfill.',
        sampleEntityIds: [],
      });
    }
  }

  // 4. Standalone Advances profile note (Combination 3: Budgets OFF, Advances ON)
  if (
    (enablingAdvances || disablingBudgets) &&
    normalizedTarget.ADVANCES_ENABLED &&
    !normalizedTarget.PROJECT_BUDGETS_ENABLED
  ) {
    info.push({
      code: 'ADVANCES_ENABLED_WITHOUT_BUDGETS',
      severity: 'INFO',
      flag: 'COMBINED',
      transition: `budgets:${String(normalizedCurrent.PROJECT_BUDGETS_ENABLED)}->${String(normalizedTarget.PROJECT_BUDGETS_ENABLED)}, advances:${String(normalizedCurrent.ADVANCES_ENABLED)}->${String(normalizedTarget.ADVANCES_ENABLED)}`,
      count: 0,
      message:
        'Target profile enables ADVANCES_ENABLED with PROJECT_BUDGETS_ENABLED=false (ADR-0005 §7 Combination 3); new advances will operate with budgetId = NULL (NOT_CONFIGURED) until budgets are enabled.',
      remediation:
        'Enable PROJECT_BUDGETS_ENABLED=true as well if you want budget R/S/A tracking for advances and linked expenses.',
      sampleEntityIds: [],
    });
  }

  const status: FlagTransitionSafetyStatus =
    blockers.length > 0 ? 'BLOCKED' : warnings.length > 0 ? 'WARN' : 'SAFE';

  return {
    status,
    safeToProceed: blockers.length === 0,
    currentFlags: normalizedCurrent,
    targetFlags: normalizedTarget,
    blockers,
    warnings,
    info,
    snapshot,
  };
}

/**
 * Collects a strictly read-only, zero-PII diagnostic snapshot of open P2 obligations and
 * unbackfilled historical expenses from PostgreSQL.
 */
export async function collectP2PopulationSnapshot(
  prisma: PrismaClient,
  options: CheckFlagSafetyOptions = {}
): Promise<P2PopulationSnapshot> {
  const sampleLimit =
    options.sampleLimit !== undefined && options.sampleLimit > 0
      ? Math.floor(options.sampleLimit)
      : DEFAULT_SAMPLE_LIMIT;

  const [openAdvances, activeSettlements, budgetBuckets, unbackfilledExpenses, rawBudgets] =
    await Promise.all([
      prisma.advance.findMany({
        where: { status: { in: [AdvanceStatus.APPROVED, AdvanceStatus.ISSUED] } },
        select: {
          id: true,
          status: true,
          requestedMinor: true,
          issuedMinor: true,
        },
        orderBy: { id: 'asc' },
      }),
      prisma.advanceSettlement.findMany({
        where: { unlinkedAt: null, settledAt: null },
        select: { id: true },
        orderBy: { id: 'asc' },
      }),
      prisma.$queryRaw<
        Array<{
          budgetId: string;
          reservedMinor: bigint;
          advanceMinor: bigint;
        }>
      >`
        SELECT
          "budgetId",
          COALESCE(SUM("reservedDeltaMinor"), 0)::bigint AS "reservedMinor",
          COALESCE(SUM("advanceDeltaMinor"), 0)::bigint AS "advanceMinor"
        FROM "BudgetEntry"
        GROUP BY "budgetId"
        ORDER BY "budgetId" ASC
      `,
      prisma.expense.findMany({
        where: {
          status: { in: [...BACKFILL_ELIGIBLE_EXPENSE_STATUSES] },
          budgetId: null,
        },
        select: {
          id: true,
          project: true,
          branch: true,
          totalMinor: true,
          submittedAt: true,
          approvedAt: true,
          createdAt: true,
          lines: { select: { date: true } },
        },
        orderBy: { id: 'asc' },
      }),
      prisma.projectBudget.findMany({
        select: {
          id: true,
          branch: true,
          periodStart: true,
          periodEnd: true,
          project: { select: { code: true } },
        },
      }),
    ]);

  let issuedAdvancesCount = 0;
  let issuedAdvancesTotal = 0n;
  const issuedAdvanceIds: string[] = [];

  let approvedAdvancesCount = 0;
  let approvedAdvancesTotal = 0n;
  const approvedAdvanceIds: string[] = [];

  for (const adv of openAdvances) {
    if (adv.status === AdvanceStatus.ISSUED) {
      issuedAdvancesCount += 1;
      issuedAdvancesTotal += BigInt(adv.issuedMinor ?? adv.requestedMinor);
      if (issuedAdvanceIds.length < sampleLimit) {
        issuedAdvanceIds.push(adv.id);
      }
    } else if (adv.status === AdvanceStatus.APPROVED) {
      approvedAdvancesCount += 1;
      approvedAdvancesTotal += BigInt(adv.requestedMinor);
      if (approvedAdvanceIds.length < sampleLimit) {
        approvedAdvanceIds.push(adv.id);
      }
    }
  }

  let budgetsWithActiveReservedCount = 0;
  let activeReservedTotal = 0n;
  const budgetsWithActiveReservedIds: string[] = [];

  let budgetsWithActiveAdvancesCount = 0;
  let activeAdvanceBalanceTotal = 0n;
  const budgetsWithActiveAdvancesIds: string[] = [];

  for (const bucket of budgetBuckets) {
    const r = BigInt(bucket.reservedMinor);
    const a = BigInt(bucket.advanceMinor);
    if (r > 0n) {
      budgetsWithActiveReservedCount += 1;
      activeReservedTotal += r;
      if (budgetsWithActiveReservedIds.length < sampleLimit) {
        budgetsWithActiveReservedIds.push(bucket.budgetId);
      }
    }
    if (a > 0n) {
      budgetsWithActiveAdvancesCount += 1;
      activeAdvanceBalanceTotal += a;
      if (budgetsWithActiveAdvancesIds.length < sampleLimit) {
        budgetsWithActiveAdvancesIds.push(bucket.budgetId);
      }
    }
  }

  const budgetPeriods: BudgetPeriodRecord[] = rawBudgets.map((b) => ({
    id: b.id,
    projectCode: b.project.code,
    branch: b.branch,
    periodStart: toUtcIsoDateOnly(b.periodStart),
    periodEnd: toUtcIsoDateOnly(b.periodEnd),
  }));

  let unbackfilledMatchingExpensesCount = 0;
  let unbackfilledMatchingTotal = 0n;
  const unbackfilledMatchingExpenseIds: string[] = [];
  let unbackfilledUnconfiguredExpensesCount = 0;

  for (const expense of unbackfilledExpenses) {
    const effectiveDate = resolveExpenseEffectiveDate(expense);
    const matchedBudgetId = findMatchingBudgetId(
      budgetPeriods,
      expense.project,
      expense.branch,
      effectiveDate
    );
    if (matchedBudgetId) {
      unbackfilledMatchingExpensesCount += 1;
      unbackfilledMatchingTotal += BigInt(expense.totalMinor);
      if (unbackfilledMatchingExpenseIds.length < sampleLimit) {
        unbackfilledMatchingExpenseIds.push(expense.id);
      }
    } else {
      unbackfilledUnconfiguredExpensesCount += 1;
    }
  }

  return {
    issuedAdvancesCount,
    issuedAdvancesTotalMinor: toSafeNumber(issuedAdvancesTotal, 'issuedAdvancesTotalMinor'),
    issuedAdvanceIds,
    approvedAdvancesCount,
    approvedAdvancesTotalMinor: toSafeNumber(approvedAdvancesTotal, 'approvedAdvancesTotalMinor'),
    approvedAdvanceIds,
    activeUnsettledSettlementsCount: activeSettlements.length,
    activeUnsettledSettlementIds: activeSettlements.slice(0, sampleLimit).map((s) => s.id),
    budgetsWithActiveReservedCount,
    activeReservedTotalMinor: toSafeNumber(activeReservedTotal, 'activeReservedTotalMinor'),
    budgetsWithActiveReservedIds,
    budgetsWithActiveAdvancesCount,
    activeAdvanceBalanceTotalMinor: toSafeNumber(
      activeAdvanceBalanceTotal,
      'activeAdvanceBalanceTotalMinor'
    ),
    budgetsWithActiveAdvancesIds,
    unbackfilledMatchingExpensesCount,
    unbackfilledMatchingExpensesTotalMinor: toSafeNumber(
      unbackfilledMatchingTotal,
      'unbackfilledMatchingExpensesTotalMinor'
    ),
    unbackfilledMatchingExpenseIds,
    unbackfilledUnconfiguredExpensesCount,
  };
}

/**
 * Evaluates feature-flag transition safety against the live PostgreSQL database without mutating
 * any rows or silently abandoning open financial obligations.
 */
export async function checkP2FlagTransitionSafety(
  prisma: PrismaClient,
  currentFlags: P2FlagState,
  targetFlags: P2FlagState,
  options: CheckFlagSafetyOptions = {}
): Promise<P2FlagTransitionSafetyReport> {
  const snapshot = await collectP2PopulationSnapshot(prisma, options);
  return evaluateP2FlagTransitionSafety(currentFlags, targetFlags, snapshot);
}
