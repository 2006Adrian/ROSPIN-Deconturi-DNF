/**
 * P2-12 (#102) — Idempotent Historical Budget Backfill & Ledger Drift Verifier.
 *
 * Implements ADR-0005 §§3.2, 3.3, 5.1, 5.2:
 * - Reconciles pre-existing G0/historical `Expense` rows (`APPROVED`, `VERIFIED`, `PAID`)
 *   with `budgetId IS NULL` against configured `ProjectBudget` inclusive periods.
 * - Never touches `DRAFT`, `SUBMITTED`, or `REJECTED` expenses.
 * - Never mutates `Expense.status`, `Expense.totalMinor`, or historical `AuditLog` rows.
 * - Never fabricates dummy budgets for unconfigured periods (`NOT_CONFIGURED`).
 * - Executes each backfill write inside ONE `prisma.$transaction` acquiring canonical lock order
 *   (`Project -> ProjectBudget -> [Advance] -> Expense`), inserting idempotent `BudgetEntry`
 *   rows (`skipDuplicates: true`), and writing atomic E06-safe `AuditLog` entries.
 * - Recomputes expected `R`, `S`, `A` buckets from live `Expense` (including active linked
 *   `AdvanceSettlement` net reservation `max(E - A, 0)`) and `Advance` (`APPROVED` -> R,
 *   `ISSUED` -> A) states and compares against `SUM(BudgetEntry)` using exact `BigInt` math.
 */

import {
  AdvanceStatus,
  Branch,
  BudgetEntryKind,
  BudgetEntrySourceType,
  ExpenseStatus,
  Prisma,
  type PrismaClient,
} from '@prisma/client';
import {
  auditService as defaultAuditService,
  type AuditService,
} from '@/modules/audit/audit.service';
import { getCurrentBucharestIsoDate } from '@/shared/dto/advance-dto';

export const BACKFILL_AUDIT_ACTION = 'p2.backfill_reconciled' as const;

export const BACKFILL_ELIGIBLE_EXPENSE_STATUSES: readonly ExpenseStatus[] = [
  ExpenseStatus.APPROVED,
  ExpenseStatus.VERIFIED,
  ExpenseStatus.PAID,
];

export type BackfillMode = 'dry-run' | 'apply';

export interface HistoricalBudgetBackfillOptions {
  readonly mode: BackfillMode;
  readonly actorId: string;
  readonly audit?: AuditService;
  /** Optional filter restricting backfill to specific expense IDs. */
  readonly expenseIds?: readonly string[];
}

export type BackfillExpenseOutcome =
  | 'WOULD_RECONCILE'
  | 'RECONCILED'
  | 'NOT_CONFIGURED'
  | 'SKIPPED_ALREADY_BOUND';

export interface BackfillExpenseItem {
  readonly expenseId: string;
  readonly project: string | null;
  readonly branch: Branch;
  readonly status: ExpenseStatus;
  readonly totalMinor: number;
  readonly effectiveDate: string;
  readonly matchedBudgetId: string | null;
  readonly outcome: BackfillExpenseOutcome;
  readonly entryKind: BudgetEntryKind | null;
  readonly reservedDeltaMinor: number;
  readonly spentDeltaMinor: number;
  readonly idempotencyKey: string | null;
  readonly budgetEntryCreated: boolean;
}

export interface HistoricalBudgetBackfillReport {
  readonly mode: BackfillMode;
  readonly actorId: string;
  readonly scannedCount: number;
  readonly matchedCount: number;
  readonly reconciledCount: number;
  readonly wouldReconcileCount: number;
  readonly notConfiguredCount: number;
  readonly skippedCount: number;
  readonly budgetEntriesCreated: number;
  readonly items: readonly BackfillExpenseItem[];
}

export interface EffectiveDateExpenseInput {
  readonly lines: ReadonlyArray<{ readonly date: Date | null }>;
  readonly submittedAt: Date | null;
  readonly approvedAt: Date | null;
  readonly createdAt: Date;
}

export interface BudgetPeriodRecord {
  readonly id: string;
  readonly projectCode: string;
  readonly branch: Branch;
  readonly periodStart: string;
  readonly periodEnd: string;
}

export interface BudgetBucketTotals {
  readonly reservedMinor: bigint;
  readonly spentMinor: bigint;
  readonly advanceMinor: bigint;
}

export interface DriftExpenseState {
  readonly status: ExpenseStatus;
  readonly totalMinor: number;
  readonly activeLinkedAdvanceIssuedMinor?: number | null;
}

export interface DriftAdvanceState {
  readonly status: AdvanceStatus;
  readonly requestedMinor: number;
  readonly issuedMinor: number | null;
}

export interface BudgetDriftMetadata {
  readonly budgetId: string;
  readonly projectId: string;
  readonly projectCode: string;
  readonly branch: Branch;
  readonly periodStart: string;
  readonly periodEnd: string;
}

export interface BudgetDriftMismatch extends BudgetDriftMetadata {
  readonly expected: {
    readonly reservedMinor: number;
    readonly spentMinor: number;
    readonly advanceMinor: number;
  };
  readonly actual: {
    readonly reservedMinor: number;
    readonly spentMinor: number;
    readonly advanceMinor: number;
  };
  readonly delta: {
    readonly reservedMinor: number;
    readonly spentMinor: number;
    readonly advanceMinor: number;
  };
}

export interface BudgetLedgerDriftReport {
  readonly ok: boolean;
  readonly checkedBudgets: number;
  readonly mismatches: readonly BudgetDriftMismatch[];
}

export interface VerifyBudgetLedgerDriftOptions {
  /** Optional filter restricting drift verification to specific budget IDs. */
  readonly budgetIds?: readonly string[];
}

function toUtcIsoDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function toSafeNumber(value: bigint, label: string): number {
  if (value < BigInt(Number.MIN_SAFE_INTEGER) || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError(`Integer overflow while converting ${label}: ${value.toString()}`);
  }
  return Number(value);
}

/**
 * Deterministic idempotency key for historical expense backfill `BudgetEntry` rows.
 */
export function buildBackfillIdempotencyKey(expenseId: string, status: ExpenseStatus): string {
  return `backfill:expense:${expenseId}:${status}`;
}

/**
 * Resolves the authoritative effective date (`YYYY-MM-DD`) for an expense per ADR-0005 §3.2:
 * earliest valid `ExpenseLine.date` (PostgreSQL `DATE`), falling back to
 * `submittedAt` -> `approvedAt` -> `createdAt` formatted in `Europe/Bucharest`.
 */
export function resolveExpenseEffectiveDate(expense: EffectiveDateExpenseInput): string {
  const validLineDates: string[] = [];
  for (const line of expense.lines) {
    if (line.date instanceof Date && !Number.isNaN(line.date.getTime())) {
      validLineDates.push(toUtcIsoDateOnly(line.date));
    }
  }
  if (validLineDates.length > 0) {
    validLineDates.sort();
    return validLineDates[0]!;
  }

  const fallbackTimestamp = expense.submittedAt ?? expense.approvedAt ?? expense.createdAt;
  return getCurrentBucharestIsoDate(fallbackTimestamp);
}

/**
 * Matches `(projectCode, branch, effectiveDate)` against inclusive `ProjectBudget` periods
 * (`periodStart <= effectiveDate <= periodEnd`).
 */
export function findMatchingBudgetId(
  budgets: readonly BudgetPeriodRecord[],
  projectCode: string | null,
  branch: Branch,
  effectiveDateIso: string
): string | null {
  if (!projectCode) {
    return null;
  }
  for (const budget of budgets) {
    if (
      budget.projectCode === projectCode &&
      budget.branch === branch &&
      budget.periodStart <= effectiveDateIso &&
      effectiveDateIso <= budget.periodEnd
    ) {
      return budget.id;
    }
  }
  return null;
}

/**
 * Pure BigInt computation of expected `R`, `S`, and `A` buckets for a single `ProjectBudget`
 * from live `Expense` and `Advance` states (ADR-0005 §§3.3, 3.4, 5.1).
 */
export function computeExpectedBudgetBuckets(
  expenses: readonly DriftExpenseState[],
  advances: readonly DriftAdvanceState[]
): BudgetBucketTotals {
  let reservedMinor = 0n;
  let spentMinor = 0n;
  let advanceMinor = 0n;

  for (const expense of expenses) {
    if (expense.status === ExpenseStatus.PAID) {
      spentMinor += BigInt(expense.totalMinor);
    } else if (
      expense.status === ExpenseStatus.APPROVED ||
      expense.status === ExpenseStatus.VERIFIED
    ) {
      const gross = BigInt(expense.totalMinor);
      if (
        expense.activeLinkedAdvanceIssuedMinor !== undefined &&
        expense.activeLinkedAdvanceIssuedMinor !== null
      ) {
        const netAdditional = gross - BigInt(expense.activeLinkedAdvanceIssuedMinor);
        reservedMinor += netAdditional > 0n ? netAdditional : 0n;
      } else {
        reservedMinor += gross;
      }
    }
  }

  for (const advance of advances) {
    if (advance.status === AdvanceStatus.APPROVED) {
      reservedMinor += BigInt(advance.requestedMinor);
    } else if (advance.status === AdvanceStatus.ISSUED) {
      advanceMinor += BigInt(advance.issuedMinor ?? advance.requestedMinor);
    }
  }

  return { reservedMinor, spentMinor, advanceMinor };
}

/**
 * Pure BigInt comparison between expected and actual `BudgetEntry` buckets.
 * Returns `null` when all three buckets match exactly, or a structured `BudgetDriftMismatch`.
 */
export function compareBudgetLedgerBuckets(
  meta: BudgetDriftMetadata,
  expected: BudgetBucketTotals,
  actual: BudgetBucketTotals
): BudgetDriftMismatch | null {
  const deltaR = actual.reservedMinor - expected.reservedMinor;
  const deltaS = actual.spentMinor - expected.spentMinor;
  const deltaA = actual.advanceMinor - expected.advanceMinor;

  if (deltaR === 0n && deltaS === 0n && deltaA === 0n) {
    return null;
  }

  return {
    ...meta,
    expected: {
      reservedMinor: toSafeNumber(expected.reservedMinor, 'expected.reservedMinor'),
      spentMinor: toSafeNumber(expected.spentMinor, 'expected.spentMinor'),
      advanceMinor: toSafeNumber(expected.advanceMinor, 'expected.advanceMinor'),
    },
    actual: {
      reservedMinor: toSafeNumber(actual.reservedMinor, 'actual.reservedMinor'),
      spentMinor: toSafeNumber(actual.spentMinor, 'actual.spentMinor'),
      advanceMinor: toSafeNumber(actual.advanceMinor, 'actual.advanceMinor'),
    },
    delta: {
      reservedMinor: toSafeNumber(deltaR, 'delta.reservedMinor'),
      spentMinor: toSafeNumber(deltaS, 'delta.spentMinor'),
      advanceMinor: toSafeNumber(deltaA, 'delta.advanceMinor'),
    },
  };
}

function computeBackfillEntryValues(
  status: ExpenseStatus,
  totalMinor: number,
  activeLinkedAdvanceIssuedMinor: number | null
): {
  readonly kind: BudgetEntryKind;
  readonly reservedDeltaMinor: number;
  readonly spentDeltaMinor: number;
} {
  if (status === ExpenseStatus.PAID) {
    return {
      kind: BudgetEntryKind.SPEND,
      reservedDeltaMinor: 0,
      spentDeltaMinor: totalMinor,
    };
  }

  const netReserved =
    activeLinkedAdvanceIssuedMinor !== null
      ? Math.max(totalMinor - activeLinkedAdvanceIssuedMinor, 0)
      : totalMinor;

  return {
    kind: BudgetEntryKind.RESERVE,
    reservedDeltaMinor: netReserved,
    spentDeltaMinor: 0,
  };
}

/**
 * Executes an idempotent historical budget backfill (`dry-run` or `apply`) over pre-existing
 * `APPROVED`, `VERIFIED`, and `PAID` expenses whose `budgetId` is currently `NULL`.
 */
export async function runHistoricalBudgetBackfill(
  prisma: PrismaClient,
  options: HistoricalBudgetBackfillOptions
): Promise<HistoricalBudgetBackfillReport> {
  const actorId = options.actorId.trim();
  if (!actorId) {
    throw new Error('Historical budget backfill requires a non-empty actorId.');
  }

  const audit = options.audit ?? defaultAuditService;

  if (options.mode === 'apply') {
    const actor = await prisma.user.findUnique({
      where: { id: actorId },
      select: { id: true },
    });
    if (!actor) {
      throw new Error(`Backfill actorId "${actorId}" does not exist.`);
    }
  }

  const candidates = await prisma.expense.findMany({
    where: {
      status: { in: [...BACKFILL_ELIGIBLE_EXPENSE_STATUSES] },
      budgetId: null,
      ...(options.expenseIds ? { id: { in: [...options.expenseIds] } } : {}),
    },
    select: {
      id: true,
      project: true,
      branch: true,
      status: true,
      totalMinor: true,
      expenseContentVersion: true,
      submittedAt: true,
      approvedAt: true,
      createdAt: true,
      lines: {
        select: { date: true },
      },
      advanceSettlements: {
        where: { unlinkedAt: null, settledAt: null },
        select: {
          advanceId: true,
          advance: {
            select: {
              id: true,
              status: true,
              issuedMinor: true,
              budgetId: true,
            },
          },
        },
        take: 1,
      },
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });

  const items: BackfillExpenseItem[] = [];
  let matchedCount = 0;
  let reconciledCount = 0;
  let wouldReconcileCount = 0;
  let notConfiguredCount = 0;
  let skippedCount = 0;
  let budgetEntriesCreated = 0;

  if (options.mode === 'dry-run') {
    const rawBudgets = await prisma.projectBudget.findMany({
      select: {
        id: true,
        branch: true,
        periodStart: true,
        periodEnd: true,
        project: { select: { code: true } },
      },
    });
    const budgetPeriods: BudgetPeriodRecord[] = rawBudgets.map((b) => ({
      id: b.id,
      projectCode: b.project.code,
      branch: b.branch,
      periodStart: toUtcIsoDateOnly(b.periodStart),
      periodEnd: toUtcIsoDateOnly(b.periodEnd),
    }));
    const budgetIdSet = new Set(budgetPeriods.map((b) => b.id));

    for (const expense of candidates) {
      const effectiveDate = resolveExpenseEffectiveDate(expense);
      const activeSettlement = expense.advanceSettlements[0];
      const linkedAdvance =
        activeSettlement?.advance.status === AdvanceStatus.ISSUED ? activeSettlement.advance : null;

      let matchedBudgetId: string | null = null;
      if (linkedAdvance?.budgetId && budgetIdSet.has(linkedAdvance.budgetId)) {
        matchedBudgetId = linkedAdvance.budgetId;
      } else {
        matchedBudgetId = findMatchingBudgetId(
          budgetPeriods,
          expense.project,
          expense.branch,
          effectiveDate
        );
      }

      if (!matchedBudgetId) {
        notConfiguredCount += 1;
        items.push({
          expenseId: expense.id,
          project: expense.project,
          branch: expense.branch,
          status: expense.status,
          totalMinor: expense.totalMinor,
          effectiveDate,
          matchedBudgetId: null,
          outcome: 'NOT_CONFIGURED',
          entryKind: null,
          reservedDeltaMinor: 0,
          spentDeltaMinor: 0,
          idempotencyKey: null,
          budgetEntryCreated: false,
        });
        continue;
      }

      const sameBudgetLinkedAdvanceMinor =
        linkedAdvance && linkedAdvance.budgetId === matchedBudgetId
          ? linkedAdvance.issuedMinor
          : null;
      const entryValues = computeBackfillEntryValues(
        expense.status,
        expense.totalMinor,
        sameBudgetLinkedAdvanceMinor
      );
      const idempotencyKey = buildBackfillIdempotencyKey(expense.id, expense.status);

      matchedCount += 1;
      wouldReconcileCount += 1;
      items.push({
        expenseId: expense.id,
        project: expense.project,
        branch: expense.branch,
        status: expense.status,
        totalMinor: expense.totalMinor,
        effectiveDate,
        matchedBudgetId,
        outcome: 'WOULD_RECONCILE',
        entryKind: entryValues.kind,
        reservedDeltaMinor: entryValues.reservedDeltaMinor,
        spentDeltaMinor: entryValues.spentDeltaMinor,
        idempotencyKey,
        budgetEntryCreated: false,
      });
    }

    return {
      mode: options.mode,
      actorId,
      scannedCount: candidates.length,
      matchedCount,
      reconciledCount,
      wouldReconcileCount,
      notConfiguredCount,
      skippedCount,
      budgetEntriesCreated,
      items,
    };
  }

  // `apply` mode: execute ONE atomic transaction per expense obeying canonical lock order
  // (`Project -> ProjectBudget -> [Advance] -> Expense`).
  for (const expense of candidates) {
    const effectiveDate = resolveExpenseEffectiveDate(expense);

    if (!expense.project) {
      notConfiguredCount += 1;
      items.push({
        expenseId: expense.id,
        project: expense.project,
        branch: expense.branch,
        status: expense.status,
        totalMinor: expense.totalMinor,
        effectiveDate,
        matchedBudgetId: null,
        outcome: 'NOT_CONFIGURED',
        entryKind: null,
        reservedDeltaMinor: 0,
        spentDeltaMinor: 0,
        idempotencyKey: null,
        budgetEntryCreated: false,
      });
      continue;
    }

    const projectCode = expense.project;
    const item = await prisma.$transaction(async (tx): Promise<BackfillExpenseItem> => {
      // 1. Canonical lock step 1: Project
      const lockedProjects = await tx.$queryRaw<Array<{ id: string; code: string }>>`
        SELECT "id", "code"
        FROM "Project"
        WHERE "code" = ${projectCode}
        FOR UPDATE
      `;
      const projectRow = lockedProjects[0];
      if (!projectRow) {
        return {
          expenseId: expense.id,
          project: expense.project,
          branch: expense.branch,
          status: expense.status,
          totalMinor: expense.totalMinor,
          effectiveDate,
          matchedBudgetId: null,
          outcome: 'NOT_CONFIGURED',
          entryKind: null,
          reservedDeltaMinor: 0,
          spentDeltaMinor: 0,
          idempotencyKey: null,
          budgetEntryCreated: false,
        };
      }

      // Inspect active unsettled advance link (non-locking) to determine target budget & lock set
      const activeSettlementLink = await tx.advanceSettlement.findFirst({
        where: { expenseId: expense.id, unlinkedAt: null, settledAt: null },
        select: {
          advanceId: true,
          advance: {
            select: { budgetId: true, status: true },
          },
        },
      });

      // 2. Canonical lock step 2: ProjectBudget
      const effectiveDateUtc = new Date(`${effectiveDate}T00:00:00.000Z`);
      const preferredBudgetId =
        activeSettlementLink?.advance.status === AdvanceStatus.ISSUED
          ? activeSettlementLink.advance.budgetId
          : null;

      const lockedBudgets = preferredBudgetId
        ? await tx.$queryRaw<Array<{ id: string }>>`
            SELECT "id"
            FROM "ProjectBudget"
            WHERE "id" = ${preferredBudgetId}
            FOR UPDATE
          `
        : await tx.$queryRaw<Array<{ id: string }>>`
            SELECT "id"
            FROM "ProjectBudget"
            WHERE "projectId" = ${projectRow.id}
              AND "branch" = ${expense.branch}::"Branch"
              AND "periodStart" <= ${effectiveDateUtc}::date
              AND "periodEnd" >= ${effectiveDateUtc}::date
            FOR UPDATE
          `;

      const budgetRow = lockedBudgets[0];
      if (!budgetRow) {
        return {
          expenseId: expense.id,
          project: expense.project,
          branch: expense.branch,
          status: expense.status,
          totalMinor: expense.totalMinor,
          effectiveDate,
          matchedBudgetId: null,
          outcome: 'NOT_CONFIGURED',
          entryKind: null,
          reservedDeltaMinor: 0,
          spentDeltaMinor: 0,
          idempotencyKey: null,
          budgetEntryCreated: false,
        };
      }

      // 3. Canonical lock step 3: Advance (only when an active unsettled settlement link exists)
      let lockedLinkedAdvanceIssuedMinor: number | null = null;
      if (activeSettlementLink) {
        const lockedAdvances = await tx.$queryRaw<
          Array<{
            id: string;
            status: AdvanceStatus;
            issuedMinor: number | null;
            budgetId: string | null;
          }>
        >`
          SELECT "id", "status", "issuedMinor", "budgetId"
          FROM "Advance"
          WHERE "id" = ${activeSettlementLink.advanceId}
          FOR UPDATE
        `;
        const adv = lockedAdvances[0];
        // Only deduct A when the advance actually holds +A in this same budget (#98 edge case).
        if (
          adv &&
          adv.status === AdvanceStatus.ISSUED &&
          adv.issuedMinor !== null &&
          adv.budgetId === budgetRow.id
        ) {
          lockedLinkedAdvanceIssuedMinor = adv.issuedMinor;
        }
      }

      // 4. Canonical lock step 4: Expense
      const lockedExpenses = await tx.$queryRaw<
        Array<{
          id: string;
          project: string | null;
          branch: Branch;
          status: ExpenseStatus;
          totalMinor: number;
          budgetId: string | null;
          expenseContentVersion: number;
        }>
      >`
        SELECT "id", "project", "branch", "status", "totalMinor", "budgetId", "expenseContentVersion"
        FROM "Expense"
        WHERE "id" = ${expense.id}
        FOR UPDATE
      `;

      const lockedExpense = lockedExpenses[0];
      if (
        !lockedExpense ||
        lockedExpense.budgetId !== null ||
        !BACKFILL_ELIGIBLE_EXPENSE_STATUSES.includes(lockedExpense.status)
      ) {
        return {
          expenseId: expense.id,
          project: lockedExpense?.project ?? expense.project,
          branch: lockedExpense?.branch ?? expense.branch,
          status: lockedExpense?.status ?? expense.status,
          totalMinor: lockedExpense?.totalMinor ?? expense.totalMinor,
          effectiveDate,
          matchedBudgetId: lockedExpense?.budgetId ?? null,
          outcome: 'SKIPPED_ALREADY_BOUND',
          entryKind: null,
          reservedDeltaMinor: 0,
          spentDeltaMinor: 0,
          idempotencyKey: null,
          budgetEntryCreated: false,
        };
      }

      const entryValues = computeBackfillEntryValues(
        lockedExpense.status,
        lockedExpense.totalMinor,
        lockedLinkedAdvanceIssuedMinor
      );
      const idempotencyKey = buildBackfillIdempotencyKey(lockedExpense.id, lockedExpense.status);

      // Update ONLY `Expense.budgetId` (NEVER mutate status, totalMinor, or historical audit rows)
      await tx.expense.update({
        where: { id: lockedExpense.id },
        data: { budgetId: budgetRow.id },
      });

      const entryInsert = await tx.budgetEntry.createMany({
        data: [
          {
            budgetId: budgetRow.id,
            sourceType: BudgetEntrySourceType.EXPENSE,
            sourceId: lockedExpense.id,
            sourceVersion: Math.max(1, lockedExpense.expenseContentVersion),
            kind: entryValues.kind,
            reservedDeltaMinor: entryValues.reservedDeltaMinor,
            spentDeltaMinor: entryValues.spentDeltaMinor,
            advanceDeltaMinor: 0,
            idempotencyKey,
            actorId,
          },
        ],
        skipDuplicates: true,
      });

      // Atomic E06-checked AuditLog — failure rolls back Expense.budgetId + BudgetEntry completely
      await audit.log(tx, {
        actorId,
        action: BACKFILL_AUDIT_ACTION,
        entity: 'Expense',
        entityId: lockedExpense.id,
        details: {
          mode: 'apply',
          budgetId: budgetRow.id,
          project: lockedExpense.project,
          branch: lockedExpense.branch,
          expenseStatus: lockedExpense.status,
          effectiveDate,
          idempotencyKey,
          kind: entryValues.kind,
          reservedDeltaMinor: entryValues.reservedDeltaMinor,
          spentDeltaMinor: entryValues.spentDeltaMinor,
          advanceDeltaMinor: 0,
          budgetEntryCreated: entryInsert.count > 0,
        },
      });

      return {
        expenseId: lockedExpense.id,
        project: lockedExpense.project,
        branch: lockedExpense.branch,
        status: lockedExpense.status,
        totalMinor: lockedExpense.totalMinor,
        effectiveDate,
        matchedBudgetId: budgetRow.id,
        outcome: 'RECONCILED',
        entryKind: entryValues.kind,
        reservedDeltaMinor: entryValues.reservedDeltaMinor,
        spentDeltaMinor: entryValues.spentDeltaMinor,
        idempotencyKey,
        budgetEntryCreated: entryInsert.count > 0,
      };
    });

    items.push(item);
    if (item.outcome === 'RECONCILED') {
      matchedCount += 1;
      reconciledCount += 1;
      if (item.budgetEntryCreated) {
        budgetEntriesCreated += 1;
      }
    } else if (item.outcome === 'NOT_CONFIGURED') {
      notConfiguredCount += 1;
    } else if (item.outcome === 'SKIPPED_ALREADY_BOUND') {
      skippedCount += 1;
    }
  }

  return {
    mode: options.mode,
    actorId,
    scannedCount: candidates.length,
    matchedCount,
    reconciledCount,
    wouldReconcileCount,
    notConfiguredCount,
    skippedCount,
    budgetEntriesCreated,
    items,
  };
}

/**
 * Recomputes expected `R`, `S`, and `A` for every `ProjectBudget` from live `Expense`
 * (including active linked `AdvanceSettlement` net reservation `max(E - A, 0)`) and `Advance`
 * (`APPROVED` -> `R`, `ISSUED` -> `A`) states, comparing against `SUM(BudgetEntry)` buckets
 * using exact `BigInt` integer arithmetic.
 */
export async function verifyBudgetLedgerDrift(
  prisma: PrismaClient,
  options: VerifyBudgetLedgerDriftOptions = {}
): Promise<BudgetLedgerDriftReport> {
  return prisma.$transaction(
    async (tx) => {
      const budgets = await tx.projectBudget.findMany({
        where: options.budgetIds ? { id: { in: [...options.budgetIds] } } : undefined,
        select: {
          id: true,
          projectId: true,
          branch: true,
          periodStart: true,
          periodEnd: true,
          project: { select: { code: true } },
        },
        orderBy: { id: 'asc' },
      });

      if (budgets.length === 0) {
        return { ok: true, checkedBudgets: 0, mismatches: [] };
      }

      const budgetIds = budgets.map((b) => b.id);

      // Actual SUM(BudgetEntry) buckets computed in PostgreSQL with exact BIGINT aggregation
      const actualRows = await tx.$queryRaw<
        Array<{
          budgetId: string;
          reservedMinor: bigint;
          spentMinor: bigint;
          advanceMinor: bigint;
        }>
      >`
        SELECT
          "budgetId",
          COALESCE(SUM("reservedDeltaMinor"), 0)::bigint AS "reservedMinor",
          COALESCE(SUM("spentDeltaMinor"), 0)::bigint AS "spentMinor",
          COALESCE(SUM("advanceDeltaMinor"), 0)::bigint AS "advanceMinor"
        FROM "BudgetEntry"
        WHERE "budgetId" IN (${Prisma.join(budgetIds)})
        GROUP BY "budgetId"
      `;

      const actualByBudgetId = new Map<string, BudgetBucketTotals>();
      for (const row of actualRows) {
        actualByBudgetId.set(row.budgetId, {
          reservedMinor: BigInt(row.reservedMinor),
          spentMinor: BigInt(row.spentMinor),
          advanceMinor: BigInt(row.advanceMinor),
        });
      }

      // Live Expense states bound to target budgets
      const expenses = await tx.expense.findMany({
        where: {
          budgetId: { in: budgetIds },
          status: { in: [ExpenseStatus.APPROVED, ExpenseStatus.VERIFIED, ExpenseStatus.PAID] },
        },
        select: {
          budgetId: true,
          status: true,
          totalMinor: true,
          advanceSettlements: {
            where: { unlinkedAt: null, settledAt: null },
            select: {
              advance: {
                select: {
                  status: true,
                  issuedMinor: true,
                  budgetId: true,
                },
              },
            },
            take: 1,
          },
        },
      });

      const expensesByBudgetId = new Map<string, DriftExpenseState[]>();
      for (const expense of expenses) {
        if (!expense.budgetId) continue;
        const activeSettlement = expense.advanceSettlements[0];
        // Deduct A only when the linked ISSUED advance actually holds +A in this same budget (#98).
        const activeLinkedAdvanceIssuedMinor =
          activeSettlement?.advance.status === AdvanceStatus.ISSUED &&
          activeSettlement.advance.budgetId === expense.budgetId
            ? activeSettlement.advance.issuedMinor
            : null;

        const list = expensesByBudgetId.get(expense.budgetId) ?? [];
        list.push({
          status: expense.status,
          totalMinor: expense.totalMinor,
          activeLinkedAdvanceIssuedMinor,
        });
        expensesByBudgetId.set(expense.budgetId, list);
      }

      // Live Advance states bound to target budgets
      const advances = await tx.advance.findMany({
        where: {
          budgetId: { in: budgetIds },
          status: { in: [AdvanceStatus.APPROVED, AdvanceStatus.ISSUED] },
        },
        select: {
          budgetId: true,
          status: true,
          requestedMinor: true,
          issuedMinor: true,
        },
      });

      const advancesByBudgetId = new Map<string, DriftAdvanceState[]>();
      for (const advance of advances) {
        if (!advance.budgetId) continue;
        const list = advancesByBudgetId.get(advance.budgetId) ?? [];
        list.push({
          status: advance.status,
          requestedMinor: advance.requestedMinor,
          issuedMinor: advance.issuedMinor,
        });
        advancesByBudgetId.set(advance.budgetId, list);
      }

      const zeroTotals: BudgetBucketTotals = {
        reservedMinor: 0n,
        spentMinor: 0n,
        advanceMinor: 0n,
      };

      const mismatches: BudgetDriftMismatch[] = [];
      for (const budget of budgets) {
        const expected = computeExpectedBudgetBuckets(
          expensesByBudgetId.get(budget.id) ?? [],
          advancesByBudgetId.get(budget.id) ?? []
        );
        const actual = actualByBudgetId.get(budget.id) ?? zeroTotals;

        const mismatch = compareBudgetLedgerBuckets(
          {
            budgetId: budget.id,
            projectId: budget.projectId,
            projectCode: budget.project.code,
            branch: budget.branch,
            periodStart: toUtcIsoDateOnly(budget.periodStart),
            periodEnd: toUtcIsoDateOnly(budget.periodEnd),
          },
          expected,
          actual
        );
        if (mismatch) {
          mismatches.push(mismatch);
        }
      }

      return {
        ok: mismatches.length === 0,
        checkedBudgets: budgets.length,
        mismatches,
      };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
  );
}
