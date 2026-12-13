/**
 * Transactional Advance Workflow Hook (`order: 100`) & Advance Lifecycle Hook Wiring
 * (#98 / P2-07, ADR-0005 §§4–5, Technical Errata E03, E11, E14).
 *
 * Guarantees:
 * - Executes strictly inside the caller's single `Prisma.TransactionClient` (zero external I/O).
 * - Enforces `P2_CANONICAL_LOCK_ORDER` (`Project -> ProjectBudget -> Advance -> Expense`) before
 *   mutations so concurrent approvals, issuances, payments, and Scenario 4 full returns serialize
 *   without circular deadlocks.
 * - Fails closed with `409 ADVANCE_SETTLEMENT_ACTIVE_WHILE_FLAG_DISABLED` if `ADVANCES_ENABLED`
 *   is disabled while an expense still carries an active unsettled `AdvanceSettlement`.
 * - Wires `AdvanceService` (`beforeAdvanceLock`, `onSubmit`, `onApprove`, `onReject`, `onIssue`)
 *   and `AdvanceSettlementService` (`onFullReturnSettled`) to the append-only budget ledger and
 *   idempotent P2 notification engine.
 */

import { AdvanceSettlementMode, AdvanceStatus, ExpenseStatus, type Prisma } from '@prisma/client';
import type {
  AdvanceLifecycleHooks,
  AdvancePreLockSnapshot,
} from '@/modules/advances/advance.service';
import {
  advanceSettlementService,
  type AdvanceSettlementService,
  type FullReturnSettledHook,
} from '@/modules/advances/advance-settlement.service';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import {
  computeBudgetImpactProjection,
  getTodayBucharestIso,
} from '@/modules/budgets/budget-impact.service';
import {
  findActiveBudgetForDate,
  fullReturnAdvanceBudget,
  getBudgetBalanceInTx,
  issueAdvanceBudget,
  releaseAdvanceReservation,
  reserveAdvanceBudget,
} from '@/modules/budgets/budget-ledger.service';
import { acquireCanonicalP2Locks, lockProjectBudgetRow } from '@/modules/budgets/budget-locks';
import {
  recordAdvanceTransitionNotifications,
  recordBudgetThresholdNotifications,
} from '@/modules/notifications/p2-notification-hook';
import { AppError, ERROR_CODES, P2_ERROR_CODES } from '@/shared/contracts/errors';
import { getFeatureFlags, getP2FinancialConfig } from '@/shared/contracts/feature-flags';
import {
  P2_WORKFLOW_HOOK_ORDER,
  type WorkflowHook,
  type WorkflowHookContext,
} from '@/shared/contracts/workflow';
import {
  SettlementConfirmationInputSchema,
  type SettlementConfirmationInput,
} from '@/shared/validation/p2-advance-schemas';

export interface AdvanceWorkflowHookOptions {
  readonly settlementService?: AdvanceSettlementService;
  readonly env?: Record<string, string | undefined>;
}

function getRuntimeEnv(
  env?: Record<string, string | undefined>
): Record<string, string | undefined> {
  return env ?? process.env;
}

function isAuthenticatedViewer(value: unknown): value is AuthenticatedViewer {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.email === 'string' &&
    typeof candidate.name === 'string' &&
    Array.isArray(candidate.roles)
  );
}

async function resolveActorViewer(ctx: WorkflowHookContext): Promise<AuthenticatedViewer> {
  const fromMeta = ctx.metadata?.actorViewer;
  if (isAuthenticatedViewer(fromMeta) && fromMeta.id === ctx.actorId) {
    return fromMeta;
  }

  const user = await ctx.tx.user.findUnique({
    where: { id: ctx.actorId },
    select: {
      id: true,
      email: true,
      name: true,
      birthDate: true,
      branch: true,
      syntheticParentalConsentRecorded: true,
      roles: {
        select: {
          role: true,
          branch: true,
        },
      },
    },
  });

  if (!user) {
    throw new AppError(401, ERROR_CODES.UNAUTHENTICATED, 'Actorul autentificat nu a fost găsit.');
  }

  return {
    id: user.id,
    email: user.email,
    name: user.name,
    birthDate: user.birthDate,
    branch: user.branch,
    syntheticParentalConsentRecorded: user.syntheticParentalConsentRecorded,
    roles: user.roles.map((r) => ({ role: r.role, branch: r.branch })),
  };
}

function extractSettlementConfirmation(
  metadata: Readonly<Record<string, unknown>> | undefined
): SettlementConfirmationInput | null | undefined {
  if (!metadata || !Object.prototype.hasOwnProperty.call(metadata, 'settlementConfirmation')) {
    return undefined;
  }
  const raw = metadata.settlementConfirmation;
  if (raw === undefined || raw === null) {
    return null;
  }
  const parsed = SettlementConfirmationInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Date invalide pentru confirmarea decontării avansului.',
      { issues: parsed.error.issues }
    );
  }
  return parsed.data;
}

async function lockDistinctBudgetsInDeterministicOrder(
  tx: Prisma.TransactionClient,
  budgetIds: ReadonlyArray<string | null | undefined>
): Promise<void> {
  const uniqueSorted = [...new Set(budgetIds.filter((id): id is string => Boolean(id)))].sort();
  for (const budgetId of uniqueSorted) {
    await lockProjectBudgetRow(tx, budgetId);
  }
}

/**
 * Creates the `WorkflowHook` (`order: 100`) registered in `workflow-runtime.ts`.
 *
 * Always checks active unsettled `AdvanceSettlement` links on `VERIFIED -> PAID` so that disabling
 * `ADVANCES_ENABLED` on a populated DB fails closed (`409 ADVANCE_SETTLEMENT_ACTIVE_WHILE_FLAG_DISABLED`).
 */
export function createAdvanceWorkflowHook(options: AdvanceWorkflowHookOptions = {}): WorkflowHook {
  const settlementService = options.settlementService ?? advanceSettlementService;

  return {
    name: 'p2-advance-settlement',
    order: P2_WORKFLOW_HOOK_ORDER.advanceSettlement,

    async beforeTransition(ctx: WorkflowHookContext): Promise<void> {
      if (ctx.toStatus !== ExpenseStatus.PAID || !ctx.tx.advanceSettlement) {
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
          settledAt: true,
          advance: {
            select: {
              budgetId: true,
            },
          },
        },
      });

      if (!activeSettlement) {
        return;
      }

      if (activeSettlement.settledAt !== null) {
        throw new AppError(
          409,
          P2_ERROR_CODES.ADVANCE_ALREADY_SETTLED,
          'Avansul asociat a fost deja decontat definitiv.'
        );
      }

      const env = getRuntimeEnv(options.env);
      if (!getFeatureFlags(env).ADVANCES_ENABLED) {
        throw new AppError(
          409,
          P2_ERROR_CODES.ADVANCE_SETTLEMENT_ACTIVE_WHILE_FLAG_DISABLED,
          'Decontul are un avans asociat activ și nedecontat. Reactivați funcționalitatea de avansuri înainte de finalizarea plății.'
        );
      }

      const expense = await ctx.tx.expense.findUnique({
        where: { id: ctx.expenseId },
        select: { budgetId: true },
      });

      // Canonical lock order (P2_CANONICAL_LOCK_ORDER): ProjectBudget -> Advance -> Expense
      await lockDistinctBudgetsInDeterministicOrder(ctx.tx, [
        activeSettlement.advance.budgetId,
        expense?.budgetId,
      ]);
      await acquireCanonicalP2Locks(ctx.tx, {
        advanceId: activeSettlement.advanceId,
        expenseId: ctx.expenseId,
      });
    },

    async afterTransition(ctx: WorkflowHookContext): Promise<void> {
      if (ctx.toStatus !== ExpenseStatus.PAID || !ctx.tx.advanceSettlement) {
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
          settledAt: true,
        },
      });

      if (!activeSettlement) {
        return;
      }

      const env = getRuntimeEnv(options.env);
      if (!getFeatureFlags(env).ADVANCES_ENABLED) {
        throw new AppError(
          409,
          P2_ERROR_CODES.ADVANCE_SETTLEMENT_ACTIVE_WHILE_FLAG_DISABLED,
          'Decontul are un avans asociat activ și nedecontat. Reactivați funcționalitatea de avansuri înainte de finalizarea plății.'
        );
      }

      const expense = await ctx.tx.expense.findUniqueOrThrow({
        where: { id: ctx.expenseId },
        select: {
          id: true,
          authorId: true,
          branch: true,
          project: true,
          totalMinor: true,
          version: true,
        },
      });

      const actor = await resolveActorViewer(ctx);
      const settlementConfirmation = extractSettlementConfirmation(ctx.metadata);

      const reconciled = await settlementService.reconcileLinkedAdvanceInTransaction(ctx.tx, {
        actor,
        expense: {
          id: expense.id,
          authorId: expense.authorId,
          branch: expense.branch,
          project: expense.project,
          totalMinor: expense.totalMinor,
          version: ctx.expenseVersion,
        },
        settlementConfirmation,
      });

      if (reconciled) {
        await recordAdvanceTransitionNotifications(ctx.tx, {
          advanceId: reconciled.advance.id,
          branch: reconciled.advance.branch,
          authorId: reconciled.advance.authorId,
          version: reconciled.advance.version,
          toStatus: AdvanceStatus.SETTLED,
          actorId: ctx.actorId,
          env,
        });
      }
    },
  };
}

export const advanceWorkflowHook: WorkflowHook = createAdvanceWorkflowHook();

/**
 * Creates the transactional `AdvanceLifecycleHooks` plugged into `advanceService` by
 * `workflow-runtime.ts`:
 * - `beforeAdvanceLock`: pre-locks active `ProjectBudget` BEFORE `Advance` on first approval
 *   (`P2_CANONICAL_LOCK_ORDER`).
 * - `onSubmit`: emits idempotent `ADVANCE_SUBMITTED` / `ADVANCE_RESUBMITTED` notifications.
 * - `onApprove`: enforces `WARN_ONLY` overspend justification (`409 OVERSPEND_JUSTIFICATION_REQUIRED`,
 *   never auto-rejects), reserves `+requestedMinor` in `R`, binds immutable `Advance.budgetId`, and
 *   emits `ADVANCE_APPROVED` + budget threshold notifications.
 * - `onReject`: releases `-requestedMinor` from `R` on `APPROVED -> REJECTED` and emits `ADVANCE_REJECTED`.
 * - `onIssue`: moves `-issuedMinor` from `R` to `+issuedMinor` in `A` and emits `ADVANCE_ISSUED`.
 */
export function createAdvanceLifecycleHooks(
  env?: Record<string, string | undefined>
): AdvanceLifecycleHooks {
  return {
    async beforeAdvanceLock(
      tx: Prisma.TransactionClient,
      preAdvance: AdvancePreLockSnapshot
    ): Promise<void> {
      const runtimeEnv = getRuntimeEnv(env);
      if (
        !getFeatureFlags(runtimeEnv).PROJECT_BUDGETS_ENABLED ||
        preAdvance.budgetId !== null ||
        preAdvance.status !== AdvanceStatus.SUBMITTED
      ) {
        return;
      }

      const activeBudget = await findActiveBudgetForDate(
        tx,
        preAdvance.project,
        preAdvance.branch,
        getTodayBucharestIso()
      );
      if (activeBudget) {
        await lockProjectBudgetRow(tx, activeBudget.id);
      }
    },

    async onSubmit(tx, advance, ctx): Promise<void> {
      const runtimeEnv = getRuntimeEnv(env);
      await recordAdvanceTransitionNotifications(tx, {
        advanceId: advance.id,
        branch: advance.branch,
        authorId: advance.authorId,
        version: ctx.nextVersion,
        toStatus: AdvanceStatus.SUBMITTED,
        isResubmit: ctx.fromStatus === AdvanceStatus.REJECTED,
        actorId: ctx.viewer.id,
        env: runtimeEnv,
      });
    },

    async onApprove(tx, advance, ctx): Promise<void> {
      const runtimeEnv = getRuntimeEnv(env);
      const flags = getFeatureFlags(runtimeEnv);

      if (flags.PROJECT_BUDGETS_ENABLED) {
        const referenceDateIso = getTodayBucharestIso(ctx.now);
        const targetBudgetId =
          advance.budgetId ??
          (await findActiveBudgetForDate(tx, advance.project, advance.branch, referenceDateIso))
            ?.id ??
          null;

        if (targetBudgetId) {
          await lockProjectBudgetRow(tx, targetBudgetId);
          const currentBalance = await getBudgetBalanceInTx(tx, targetBudgetId, runtimeEnv);
          const { BUDGET_WARNING_THRESHOLDS } = getP2FinancialConfig(runtimeEnv);
          const projection = computeBudgetImpactProjection(
            currentBalance,
            advance.requestedMinor,
            BUDGET_WARNING_THRESHOLDS
          );

          const trimmedJustification = ctx.overspendJustification?.trim() ?? '';
          if (projection.requiresOverspendJustification && trimmedJustification.length === 0) {
            throw new AppError(
              409,
              P2_ERROR_CODES.OVERSPEND_JUSTIFICATION_REQUIRED,
              'Aprobarea acestui avans depășește bugetul disponibil al proiectului și necesită o justificare explicită.'
            );
          }

          const reserved = await reserveAdvanceBudget(tx, {
            advanceId: advance.id,
            advanceVersion: ctx.nextVersion,
            projectCode: advance.project,
            branch: advance.branch,
            requestedMinor: advance.requestedMinor,
            referenceDateIso,
            actorId: ctx.viewer.id,
            existingBudgetId: targetBudgetId,
            env: runtimeEnv,
          });

          if (
            reserved.status === 'CONFIGURED' &&
            reserved.budgetId &&
            reserved.entry &&
            reserved.balance
          ) {
            await recordBudgetThresholdNotifications(tx, {
              budgetId: reserved.budgetId,
              branch: advance.branch,
              entryId: reserved.entry.id,
              crossedThresholds: reserved.balance.crossedThresholds,
              availableMinor: reserved.balance.availableMinor,
              env: runtimeEnv,
            });
          }
        }
      }

      await recordAdvanceTransitionNotifications(tx, {
        advanceId: advance.id,
        branch: advance.branch,
        authorId: advance.authorId,
        version: ctx.nextVersion,
        toStatus: AdvanceStatus.APPROVED,
        actorId: ctx.viewer.id,
        env: runtimeEnv,
      });
    },

    async onReject(tx, advance, ctx): Promise<void> {
      const runtimeEnv = getRuntimeEnv(env);
      if (
        getFeatureFlags(runtimeEnv).PROJECT_BUDGETS_ENABLED &&
        ctx.fromStatus === AdvanceStatus.APPROVED
      ) {
        await releaseAdvanceReservation(tx, {
          advanceId: advance.id,
          advanceVersion: ctx.nextVersion,
          actorId: ctx.viewer.id,
          budgetId: advance.budgetId,
          env: runtimeEnv,
        });
      }

      await recordAdvanceTransitionNotifications(tx, {
        advanceId: advance.id,
        branch: advance.branch,
        authorId: advance.authorId,
        version: ctx.nextVersion,
        toStatus: AdvanceStatus.REJECTED,
        actorId: ctx.viewer.id,
        env: runtimeEnv,
      });
    },

    async onIssue(tx, advance, ctx): Promise<void> {
      const runtimeEnv = getRuntimeEnv(env);
      if (getFeatureFlags(runtimeEnv).PROJECT_BUDGETS_ENABLED && advance.issuedMinor !== null) {
        await issueAdvanceBudget(tx, {
          advanceId: advance.id,
          advanceVersion: ctx.nextVersion,
          issuedMinor: advance.issuedMinor,
          actorId: ctx.viewer.id,
          budgetId: advance.budgetId,
          env: runtimeEnv,
        });
      }

      await recordAdvanceTransitionNotifications(tx, {
        advanceId: advance.id,
        branch: advance.branch,
        authorId: advance.authorId,
        version: ctx.nextVersion,
        toStatus: AdvanceStatus.ISSUED,
        actorId: ctx.viewer.id,
        env: runtimeEnv,
      });
    },
  };
}

/**
 * Creates the transactional Scenario 4 (`FULL_RETURN_WITHOUT_EXPENSE`) hook plugged into
 * `advanceSettlementService` by `workflow-runtime.ts`:
 * - Releases `-issuedMinor` from `A` (`R` and `S` unchanged) when `PROJECT_BUDGETS_ENABLED=true`.
 * - Emits idempotent `ADVANCE_SETTLED` notification when `NOTIFICATIONS_ENABLED=true`.
 */
export function createFullReturnSettledHook(
  env?: Record<string, string | undefined>
): FullReturnSettledHook {
  return async (ctx) => {
    const runtimeEnv = getRuntimeEnv(env);
    if (getFeatureFlags(runtimeEnv).PROJECT_BUDGETS_ENABLED) {
      await fullReturnAdvanceBudget(ctx.tx, {
        advanceId: ctx.advanceId,
        advanceVersion: ctx.advanceVersion,
        issuedMinor: ctx.issuedMinor,
        actorId: ctx.actorId,
        settlementId: ctx.settlementId,
        budgetId: ctx.budgetId,
        env: runtimeEnv,
      });
    }

    const advance = await ctx.tx.advance.findUnique({
      where: { id: ctx.advanceId },
      select: { authorId: true },
    });
    if (advance) {
      await recordAdvanceTransitionNotifications(ctx.tx, {
        advanceId: ctx.advanceId,
        branch: ctx.branch,
        authorId: advance.authorId,
        version: ctx.advanceVersion,
        toStatus: AdvanceStatus.SETTLED,
        actorId: ctx.actorId,
        env: runtimeEnv,
      });
    }
  };
}
