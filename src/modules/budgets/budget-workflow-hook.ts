/**
 * Transactional Budget Accounting Workflow Hook (`order: 110`)
 * (#98 / P2-07, ADR-0005 §§3, 5, Technical Errata E11, E14).
 *
 * Guarantees:
 * - Executes strictly inside the caller's single `Prisma.TransactionClient` (zero external I/O).
 * - Enforces `P2_CANONICAL_LOCK_ORDER` (`Project -> ProjectBudget -> Advance -> Expense`) BEFORE
 *   `WorkflowService` mutates `Expense`.
 * - Implements `WARN_ONLY` overspend policy (`409 OVERSPEND_JUSTIFICATION_REQUIRED` when projected
 *   `availableMinor < 0` and `requestedDeltaMinor > 0` without justification; NEVER auto-rejects).
 * - Prevents double counting on advance-linked expenses (`+max(E - A, 0)` on `APPROVED`, `-max(E - A, 0)`
 *   on `REJECTED` keeping `A` intact, `-A`, `-R`, `+E` on `PAID`).
 * - Handles the `Advance.budgetId === null` edge case cleanly (#98 review note): when an advance was
 *   approved with no configured budget (`Advance.budgetId = NULL`) and the linked expense later binds
 *   to its own configured budget, that budget never held `+A`, so the expense is accounted as ordinary
 *   for the ledger (`+E` reserve, `-E` release, `-E` / `+E` spend with `advanceDeltaMinor = 0`) while
 *   keeping the advance settlement itself unchanged.
 * - Leaves ordinary expenses completely unblocked when no budget period is configured (`NOT_CONFIGURED`).
 */

import { AdvanceSettlementMode, ExpenseStatus } from '@prisma/client';
import {
  computeBudgetImpactProjection,
  getTodayBucharestIso,
} from '@/modules/budgets/budget-impact.service';
import {
  computeLinkedExpenseNetDeltaMinor,
  finalizeExpenseSpend,
  findActiveBudgetForDate,
  getBudgetBalanceInTx,
  releaseExpenseReservation,
  reserveExpenseBudget,
} from '@/modules/budgets/budget-ledger.service';
import { acquireCanonicalP2Locks } from '@/modules/budgets/budget-locks';
import { recordBudgetThresholdNotifications } from '@/modules/notifications/p2-notification-hook';
import { formatDateTimeInBucharest } from '@/modules/reporting/export/bucharest-time';
import { AppError, ERROR_CODES, P2_ERROR_CODES } from '@/shared/contracts/errors';
import { getFeatureFlags, getP2FinancialConfig } from '@/shared/contracts/feature-flags';
import {
  P2_WORKFLOW_HOOK_ORDER,
  type WorkflowHook,
  type WorkflowHookContext,
} from '@/shared/contracts/workflow';
import { isValidIsoCalendarDate } from '@/shared/validation/expense-schemas';

export interface BudgetWorkflowHookOptions {
  readonly env?: Record<string, string | undefined>;
}

function getRuntimeEnv(
  env?: Record<string, string | undefined>
): Record<string, string | undefined> {
  return env ?? process.env;
}

/**
 * Resolves the authoritative inclusive budget lookup date (`YYYY-MM-DD`, `Europe/Bucharest`) for
 * an expense: earliest valid `ExpenseLine.date` -> `submittedAt` -> today in `Europe/Bucharest`.
 */
export function resolveExpenseBudgetReferenceDateIso(
  expense: {
    readonly submittedAt: Date | null;
    readonly lines?: ReadonlyArray<{ readonly date: Date | string | null }>;
  },
  now: Date = new Date()
): string {
  const validLineDates = (expense.lines ?? [])
    .map((line) => {
      if (line.date instanceof Date) {
        return Number.isNaN(line.date.getTime()) ? '' : line.date.toISOString().slice(0, 10);
      }
      return typeof line.date === 'string' ? line.date.trim() : '';
    })
    .filter((date) => isValidIsoCalendarDate(date))
    .sort();

  if (validLineDates.length > 0) {
    return validLineDates[0]!;
  }

  if (expense.submittedAt) {
    return formatDateTimeInBucharest(expense.submittedAt).slice(0, 10);
  }

  return getTodayBucharestIso(now);
}

function extractOverspendJustification(
  metadata: Readonly<Record<string, unknown>> | undefined
): string | null {
  if (!metadata || !Object.prototype.hasOwnProperty.call(metadata, 'overspendJustification')) {
    return null;
  }
  const raw = metadata.overspendJustification;
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Creates the `WorkflowHook` (`order: 110`) registered in `workflow-runtime.ts`.
 */
export function createBudgetWorkflowHook(options: BudgetWorkflowHookOptions = {}): WorkflowHook {
  return {
    name: 'p2-budget-accounting',
    order: P2_WORKFLOW_HOOK_ORDER.budgetAccounting,

    async beforeTransition(ctx: WorkflowHookContext): Promise<void> {
      const env = getRuntimeEnv(options.env);
      if (!getFeatureFlags(env).PROJECT_BUDGETS_ENABLED) {
        return;
      }

      if (ctx.fromStatus === ExpenseStatus.SUBMITTED && ctx.toStatus === ExpenseStatus.APPROVED) {
        const expense = await ctx.tx.expense.findUnique({
          where: { id: ctx.expenseId },
          select: {
            id: true,
            branch: true,
            project: true,
            totalMinor: true,
            budgetId: true,
            submittedAt: true,
            lines: { select: { date: true } },
          },
        });

        if (!expense || !expense.project) {
          return;
        }

        const activeSettlement = await ctx.tx.advanceSettlement.findFirst({
          where: {
            expenseId: ctx.expenseId,
            unlinkedAt: null,
            mode: AdvanceSettlementMode.EXPENSE_RECONCILIATION,
          },
          select: {
            id: true,
            advanceId: true,
            advance: {
              select: {
                id: true,
                budgetId: true,
                issuedMinor: true,
              },
            },
          },
        });

        const hasBudgetedAdvance = Boolean(
          activeSettlement && activeSettlement.advance.budgetId !== null
        );

        if (
          hasBudgetedAdvance &&
          expense.budgetId !== null &&
          expense.budgetId !== activeSettlement!.advance.budgetId
        ) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Decontul și avansul asociat sunt legate de bugete diferite și nu pot împărți rezervarea.'
          );
        }

        let targetBudgetId: string | null;
        let requestedDeltaMinor: number;

        if (hasBudgetedAdvance) {
          targetBudgetId = activeSettlement!.advance.budgetId;
          requestedDeltaMinor = computeLinkedExpenseNetDeltaMinor(
            expense.totalMinor,
            activeSettlement!.advance.issuedMinor
          );
        } else {
          const referenceDateIso = resolveExpenseBudgetReferenceDateIso(expense);
          targetBudgetId =
            expense.budgetId ??
            (
              await findActiveBudgetForDate(
                ctx.tx,
                expense.project,
                expense.branch,
                referenceDateIso
              )
            )?.id ??
            null;
          requestedDeltaMinor = expense.totalMinor;
        }

        if (!targetBudgetId) {
          return;
        }

        // Canonical lock order (P2_CANONICAL_LOCK_ORDER): ProjectBudget -> Advance -> Expense
        await acquireCanonicalP2Locks(ctx.tx, {
          budgetId: targetBudgetId,
          advanceId: hasBudgetedAdvance ? activeSettlement!.advance.id : null,
          expenseId: ctx.expenseId,
        });

        const currentBalance = await getBudgetBalanceInTx(ctx.tx, targetBudgetId, env);
        const { BUDGET_WARNING_THRESHOLDS } = getP2FinancialConfig(env);
        const projection = computeBudgetImpactProjection(
          currentBalance,
          requestedDeltaMinor,
          BUDGET_WARNING_THRESHOLDS
        );

        const overspendJustification = extractOverspendJustification(ctx.metadata);
        if (projection.requiresOverspendJustification && !overspendJustification) {
          throw new AppError(
            409,
            P2_ERROR_CODES.OVERSPEND_JUSTIFICATION_REQUIRED,
            'Aprobarea acestui decont depășește bugetul disponibil al proiectului și necesită o justificare explicită.'
          );
        }
        return;
      }

      if (
        (ctx.fromStatus === ExpenseStatus.APPROVED || ctx.fromStatus === ExpenseStatus.VERIFIED) &&
        ctx.toStatus === ExpenseStatus.REJECTED
      ) {
        const expense = await ctx.tx.expense.findUnique({
          where: { id: ctx.expenseId },
          select: { budgetId: true },
        });
        if (expense?.budgetId) {
          await acquireCanonicalP2Locks(ctx.tx, {
            budgetId: expense.budgetId,
            expenseId: ctx.expenseId,
          });
        }
        return;
      }

      if (ctx.fromStatus === ExpenseStatus.VERIFIED && ctx.toStatus === ExpenseStatus.PAID) {
        const expense = await ctx.tx.expense.findUnique({
          where: { id: ctx.expenseId },
          select: { budgetId: true },
        });
        if (expense?.budgetId) {
          await acquireCanonicalP2Locks(ctx.tx, {
            budgetId: expense.budgetId,
            expenseId: ctx.expenseId,
          });
        }
      }
    },

    async afterTransition(ctx: WorkflowHookContext): Promise<void> {
      const env = getRuntimeEnv(options.env);
      if (!getFeatureFlags(env).PROJECT_BUDGETS_ENABLED) {
        return;
      }

      if (ctx.fromStatus === ExpenseStatus.SUBMITTED && ctx.toStatus === ExpenseStatus.APPROVED) {
        const expense = await ctx.tx.expense.findUniqueOrThrow({
          where: { id: ctx.expenseId },
          select: {
            id: true,
            branch: true,
            project: true,
            totalMinor: true,
            budgetId: true,
            expenseContentVersion: true,
            submittedAt: true,
            lines: { select: { date: true } },
          },
        });

        const overspendJustification = extractOverspendJustification(ctx.metadata);
        await ctx.tx.expense.update({
          where: { id: expense.id },
          data: { budgetOverspendJustification: overspendJustification },
        });

        if (!expense.project) {
          return;
        }

        const activeSettlement = await ctx.tx.advanceSettlement.findFirst({
          where: {
            expenseId: ctx.expenseId,
            unlinkedAt: null,
            mode: AdvanceSettlementMode.EXPENSE_RECONCILIATION,
          },
          select: {
            id: true,
            advanceId: true,
            advance: {
              select: {
                id: true,
                budgetId: true,
                issuedMinor: true,
              },
            },
          },
        });

        // #98 edge case: if Advance.budgetId is NULL, that budget never held +A; treat the expense
        // as ordinary for the ledger (reserve full E) while preserving AdvanceSettlement reconciliation.
        const hasBudgetedAdvance = Boolean(
          activeSettlement && activeSettlement.advance.budgetId !== null
        );
        const referenceDateIso = resolveExpenseBudgetReferenceDateIso(expense);

        const reserved = await reserveExpenseBudget(ctx.tx, {
          expenseId: expense.id,
          expenseContentVersion: expense.expenseContentVersion,
          projectCode: expense.project,
          branch: expense.branch,
          expenseTotalMinor: expense.totalMinor,
          referenceDateIso,
          actorId: ctx.actorId,
          existingBudgetId: expense.budgetId,
          ...(hasBudgetedAdvance
            ? {
                linkedAdvanceId: activeSettlement!.advance.id,
                linkedAdvanceBudgetId: activeSettlement!.advance.budgetId,
                linkedAdvanceIssuedMinor: activeSettlement!.advance.issuedMinor,
              }
            : {}),
          env,
        });

        if (
          reserved.status === 'CONFIGURED' &&
          reserved.budgetId &&
          reserved.entry &&
          reserved.balance
        ) {
          await recordBudgetThresholdNotifications(ctx.tx, {
            budgetId: reserved.budgetId,
            branch: expense.branch,
            entryId: reserved.entry.id,
            crossedThresholds: reserved.balance.crossedThresholds,
            availableMinor: reserved.balance.availableMinor,
            env,
          });
        }
        return;
      }

      if (
        (ctx.fromStatus === ExpenseStatus.APPROVED || ctx.fromStatus === ExpenseStatus.VERIFIED) &&
        ctx.toStatus === ExpenseStatus.REJECTED
      ) {
        const expense = await ctx.tx.expense.findUniqueOrThrow({
          where: { id: ctx.expenseId },
          select: {
            id: true,
            budgetId: true,
            expenseContentVersion: true,
          },
        });

        await releaseExpenseReservation(ctx.tx, {
          expenseId: expense.id,
          expenseContentVersion: expense.expenseContentVersion,
          actorId: ctx.actorId,
          budgetId: expense.budgetId,
          env,
        });
        return;
      }

      if (ctx.fromStatus === ExpenseStatus.VERIFIED && ctx.toStatus === ExpenseStatus.PAID) {
        const expense = await ctx.tx.expense.findUniqueOrThrow({
          where: { id: ctx.expenseId },
          select: {
            id: true,
            branch: true,
            totalMinor: true,
            budgetId: true,
            expenseContentVersion: true,
          },
        });

        const settlement = await ctx.tx.advanceSettlement.findFirst({
          where: {
            expenseId: ctx.expenseId,
            unlinkedAt: null,
            mode: AdvanceSettlementMode.EXPENSE_RECONCILIATION,
          },
          select: {
            id: true,
            advanceId: true,
            issuedMinor: true,
            advance: {
              select: {
                id: true,
                budgetId: true,
                issuedMinor: true,
              },
            },
          },
        });

        const hasBudgetedAdvance = Boolean(
          settlement &&
            settlement.advance.budgetId !== null &&
            (settlement.issuedMinor ?? settlement.advance.issuedMinor) !== null
        );

        const finalized = await finalizeExpenseSpend(ctx.tx, {
          expenseId: expense.id,
          expenseContentVersion: expense.expenseContentVersion,
          expenseTotalMinor: expense.totalMinor,
          actorId: ctx.actorId,
          budgetId: expense.budgetId,
          linkedAdvance: hasBudgetedAdvance
            ? {
                advanceId: settlement!.advanceId,
                settlementId: settlement!.id,
                issuedMinor: (settlement!.issuedMinor ?? settlement!.advance.issuedMinor)!,
                budgetId: settlement!.advance.budgetId,
              }
            : null,
          env,
        });

        if (
          finalized.status === 'CONFIGURED' &&
          finalized.budgetId &&
          finalized.entry &&
          finalized.balance
        ) {
          await recordBudgetThresholdNotifications(ctx.tx, {
            budgetId: finalized.budgetId,
            branch: expense.branch,
            entryId: finalized.entry.id,
            crossedThresholds: finalized.balance.crossedThresholds,
            availableMinor: finalized.balance.availableMinor,
            env,
          });
        }
      }
    },
  };
}

export const budgetWorkflowHook: WorkflowHook = createBudgetWorkflowHook();
