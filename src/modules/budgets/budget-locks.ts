/**
 * Canonical PostgreSQL row-locking helpers for P2 Financial Operations (#96 / P2-04, ADR-0005).
 *
 * Strictly enforces `P2_CANONICAL_LOCK_ORDER` (`Project -> ProjectBudget -> Advance -> Expense`)
 * across all multi-entity financial transactions so concurrent approvals, issuances, and
 * settlements serialize cleanly without circular deadlocks.
 */

import type { Prisma } from '@prisma/client';
import { P2_CANONICAL_LOCK_ORDER } from '@/shared/contracts/p2-contracts';

export { P2_CANONICAL_LOCK_ORDER };

/**
 * Acquires a `FOR UPDATE` row lock on `"Project"` by `id` or `code` (Lock Order Step 1).
 * Returns the locked project's `id`, or `null` if no matching row exists.
 */
export async function lockProjectRow(
  tx: Prisma.TransactionClient,
  projectIdOrCode: string
): Promise<string | null> {
  if (!projectIdOrCode || projectIdOrCode.trim().length === 0) {
    return null;
  }
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id"
    FROM "Project"
    WHERE "id" = ${projectIdOrCode} OR "code" = ${projectIdOrCode}
    ORDER BY "id" ASC
    FOR UPDATE
  `;
  return rows[0]?.id ?? null;
}

/**
 * Acquires a `FOR UPDATE` row lock on `"ProjectBudget"` by `id` (Lock Order Step 2).
 * Returns the locked budget's `id`, or `null` if no matching row exists.
 */
export async function lockProjectBudgetRow(
  tx: Prisma.TransactionClient,
  budgetId: string
): Promise<string | null> {
  if (!budgetId || budgetId.trim().length === 0) {
    return null;
  }
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id"
    FROM "ProjectBudget"
    WHERE "id" = ${budgetId}
    FOR UPDATE
  `;
  return rows[0]?.id ?? null;
}

/**
 * Acquires a `FOR UPDATE` row lock on `"Advance"` by `id` (Lock Order Step 3).
 * Returns the locked advance's `id`, or `null` if no matching row exists.
 */
export async function lockAdvanceRow(
  tx: Prisma.TransactionClient,
  advanceId: string
): Promise<string | null> {
  if (!advanceId || advanceId.trim().length === 0) {
    return null;
  }
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id"
    FROM "Advance"
    WHERE "id" = ${advanceId}
    FOR UPDATE
  `;
  return rows[0]?.id ?? null;
}

/**
 * Acquires a `FOR UPDATE` row lock on `"Expense"` by `id` (Lock Order Step 4).
 * Returns the locked expense's `id`, or `null` if no matching row exists.
 */
export async function lockExpenseRow(
  tx: Prisma.TransactionClient,
  expenseId: string
): Promise<string | null> {
  if (!expenseId || expenseId.trim().length === 0) {
    return null;
  }
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id"
    FROM "Expense"
    WHERE "id" = ${expenseId}
    FOR UPDATE
  `;
  return rows[0]?.id ?? null;
}

export interface CanonicalLockTargets {
  readonly projectIdOrCode?: string | null;
  readonly budgetId?: string | null;
  readonly advanceId?: string | null;
  readonly expenseId?: string | null;
}

export interface AcquiredCanonicalLocks {
  readonly projectId: string | null;
  readonly budgetId: string | null;
  readonly advanceId: string | null;
  readonly expenseId: string | null;
}

/**
 * Acquires any subset of financial row locks strictly in `P2_CANONICAL_LOCK_ORDER`:
 * `Project -> ProjectBudget -> Advance -> Expense`.
 */
export async function acquireCanonicalP2Locks(
  tx: Prisma.TransactionClient,
  targets: CanonicalLockTargets
): Promise<AcquiredCanonicalLocks> {
  const projectId = targets.projectIdOrCode
    ? await lockProjectRow(tx, targets.projectIdOrCode)
    : null;
  const budgetId = targets.budgetId ? await lockProjectBudgetRow(tx, targets.budgetId) : null;
  const advanceId = targets.advanceId ? await lockAdvanceRow(tx, targets.advanceId) : null;
  const expenseId = targets.expenseId ? await lockExpenseRow(tx, targets.expenseId) : null;

  return {
    projectId,
    budgetId,
    advanceId,
    expenseId,
  };
}
