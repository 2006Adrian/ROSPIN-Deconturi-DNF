/**
 * Pre-Approval Budget Overspend Impact Calculator (#96 / P2-04, ADR-0005 §§3.5, 5).
 *
 * Enforces:
 * - `WARN_ONLY` policy: NEVER emits `409 BUDGET_EXCEEDED` or auto-rejects overspending.
 * - Explicit `NOT_CONFIGURED` status when no active budget period covers `(projectCode, branch, date)`
 *   (NEVER treats missing budget as 0 RON).
 * - Linked-advance net delta `max(amountMinor - issuedMinor, 0)` so linked expenses NEVER double-count `A`.
 * - Honest negative `projected.availableMinor` (never clamped to 0) with configurable
 *   `BUDGET_WARNING_THRESHOLDS` (default `[80, 90, 100]`).
 */

import { AdvanceStatus, type PrismaClient } from '@prisma/client';
import { prisma } from '@/infrastructure/db/prisma';
import { assertCanListBudgets, assertCanViewBudget, canViewAdvance } from '@/modules/auth/rbac';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import { formatDateTimeInBucharest } from '@/modules/reporting/export/bucharest-time';
import { AppError, ERROR_CODES, G1_ERROR_CODES, P2_ERROR_CODES } from '@/shared/contracts/errors';
import {
  assertFeatureEnabled,
  DEFAULT_BUDGET_WARNING_THRESHOLDS,
  getP2FinancialConfig,
} from '@/shared/contracts/feature-flags';
import { P2_BUDGET_POLICY_MODE, P2_NOT_CONFIGURED_STATUS } from '@/shared/contracts/p2-contracts';
import {
  computeBudgetBalance,
  type BudgetBalanceDto,
  type BudgetImpactDto,
} from '@/shared/dto/budget-dto';
import type { BudgetImpactQuery } from '@/shared/validation/p2-budget-schemas';
import {
  assertValidNonNegativeMinorAmount,
  computeLinkedExpenseNetDeltaMinor,
  findActiveBudgetForDate,
  getBudgetBalanceInTx,
  parseBigIntSumToSafeMinor,
} from './budget-ledger.service';

export interface CalculateBudgetImpactOptions {
  readonly db?: PrismaClient;
  readonly now?: Date;
}

export interface BudgetImpactProjection {
  readonly projected: BudgetBalanceDto;
  readonly crossedThresholds: readonly number[];
  readonly wouldOverspend: boolean;
  readonly requiresOverspendJustification: boolean;
}

/**
 * Returns today's calendar date (`YYYY-MM-DD`) in `Europe/Bucharest`.
 */
export function getTodayBucharestIso(now: Date = new Date()): string {
  return formatDateTimeInBucharest(now).slice(0, 10);
}

/**
 * Pure integer/`BigInt` projection of adding `requestedDeltaMinor` to `R` on a current `B-R-S-A` balance.
 * Never clamps negative availability to 0 and never throws `409 BUDGET_EXCEEDED`.
 */
export function computeBudgetImpactProjection(
  current: BudgetBalanceDto,
  requestedDeltaMinor: number,
  thresholds: readonly number[] = DEFAULT_BUDGET_WARNING_THRESHOLDS
): BudgetImpactProjection {
  assertValidNonNegativeMinorAmount(requestedDeltaMinor, 'requestedDeltaMinor');
  const nextReservedMinor = parseBigIntSumToSafeMinor(
    BigInt(current.reservedMinor) + BigInt(requestedDeltaMinor),
    'projectedReservedMinor'
  );

  const projected = computeBudgetBalance(
    {
      limitMinor: current.limitMinor,
      reservedMinor: nextReservedMinor,
      spentMinor: current.spentMinor,
      advanceMinor: current.advanceMinor,
    },
    thresholds
  );

  const wouldOverspend = projected.availableMinor < 0;
  const requiresOverspendJustification = wouldOverspend && requestedDeltaMinor > 0;

  return {
    projected,
    crossedThresholds: projected.crossedThresholds,
    wouldOverspend,
    requiresOverspendJustification,
  };
}

/**
 * Computes the pre-approval `WARN_ONLY` budget impact preview for `GET /api/budgets/impact`
 * and Wave 3 coordinator approval checks.
 */
export async function calculateBudgetImpact(
  viewer: AuthenticatedViewer,
  query: BudgetImpactQuery,
  env: Record<string, string | undefined> = process.env,
  options: CalculateBudgetImpactOptions = {}
): Promise<BudgetImpactDto> {
  const db = options.db ?? prisma;

  assertFeatureEnabled('PROJECT_BUDGETS_ENABLED', env);
  assertCanListBudgets(viewer, query.branch);
  assertValidNonNegativeMinorAmount(query.amountMinor, 'amountMinor');

  return db.$transaction(
    async (tx) => {
      let requestedDeltaMinor = query.amountMinor;
      let linkedAdvanceBudgetId: string | null = null;

      if (query.linkedAdvanceId) {
        const advance = await tx.advance.findUnique({
          where: { id: query.linkedAdvanceId },
          select: {
            id: true,
            authorId: true,
            project: true,
            branch: true,
            budgetId: true,
            status: true,
            issuedMinor: true,
          },
        });
        if (!advance || !canViewAdvance(viewer, advance)) {
          throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
        }
        if (advance.branch !== query.branch || advance.project !== query.projectCode) {
          throw new AppError(
            409,
            G1_ERROR_CODES.SCOPE_MISMATCH,
            'Avansul asociat nu corespunde proiectului sau filialei solicitate.'
          );
        }
        if (advance.status === AdvanceStatus.SETTLED) {
          throw new AppError(
            409,
            P2_ERROR_CODES.ADVANCE_ALREADY_SETTLED,
            'Avansul asociat a fost deja decontat.'
          );
        }
        if (advance.status !== AdvanceStatus.ISSUED || advance.issuedMinor === null) {
          throw new AppError(
            409,
            P2_ERROR_CODES.ADVANCE_NOT_ISSUED,
            'Doar avansurile aflate în starea ISSUED pot fi luate în calcul pentru impactul bugetar.'
          );
        }

        requestedDeltaMinor = computeLinkedExpenseNetDeltaMinor(
          query.amountMinor,
          advance.issuedMinor
        );
        linkedAdvanceBudgetId = advance.budgetId;
      }

      if (query.budgetId && linkedAdvanceBudgetId && query.budgetId !== linkedAdvanceBudgetId) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Bugetul solicitat diferă de bugetul de care este legat avansul asociat.'
        );
      }

      let targetBudget: {
        readonly id: string;
        readonly branch: typeof query.branch;
        readonly periodStart: Date;
        readonly periodEnd: Date;
        readonly project: { readonly code: string };
      } | null = null;

      if (query.budgetId) {
        const explicit = await tx.projectBudget.findUnique({
          where: { id: query.budgetId },
          select: {
            id: true,
            branch: true,
            periodStart: true,
            periodEnd: true,
            project: { select: { code: true } },
          },
        });
        if (!explicit) {
          throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
        }
        assertCanViewBudget(viewer, explicit.branch);
        if (explicit.branch !== query.branch || explicit.project.code !== query.projectCode) {
          throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
        }
        targetBudget = explicit;
      } else if (linkedAdvanceBudgetId) {
        const bound = await tx.projectBudget.findUnique({
          where: { id: linkedAdvanceBudgetId },
          select: {
            id: true,
            branch: true,
            periodStart: true,
            periodEnd: true,
            project: { select: { code: true } },
          },
        });
        if (bound) {
          assertCanViewBudget(viewer, bound.branch);
          targetBudget = bound;
        }
      } else {
        const referenceDateIso = query.referenceDate ?? getTodayBucharestIso(options.now);
        targetBudget = await findActiveBudgetForDate(
          tx,
          query.projectCode,
          query.branch,
          referenceDateIso
        );
      }

      if (!targetBudget) {
        return {
          status: P2_NOT_CONFIGURED_STATUS,
          policyMode: P2_BUDGET_POLICY_MODE,
          budgetId: null,
          projectCode: query.projectCode,
          branch: query.branch,
          periodStart: null,
          periodEnd: null,
          requestedDeltaMinor,
          current: null,
          projected: null,
          crossedThresholds: [],
          wouldOverspend: false,
          requiresOverspendJustification: false,
        };
      }

      const current = await getBudgetBalanceInTx(tx, targetBudget.id, env);
      const { BUDGET_WARNING_THRESHOLDS } = getP2FinancialConfig(env);
      const projection = computeBudgetImpactProjection(
        current,
        requestedDeltaMinor,
        BUDGET_WARNING_THRESHOLDS
      );

      return {
        status: 'CONFIGURED',
        policyMode: P2_BUDGET_POLICY_MODE,
        budgetId: targetBudget.id,
        projectCode: targetBudget.project.code,
        branch: targetBudget.branch,
        periodStart: targetBudget.periodStart.toISOString().slice(0, 10),
        periodEnd: targetBudget.periodEnd.toISOString().slice(0, 10),
        requestedDeltaMinor,
        current,
        projected: projection.projected,
        crossedThresholds: projection.crossedThresholds,
        wouldOverspend: projection.wouldOverspend,
        requiresOverspendJustification: projection.requiresOverspendJustification,
      };
    },
    { isolationLevel: 'RepeatableRead' }
  );
}
