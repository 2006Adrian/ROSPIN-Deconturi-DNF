/**
 * Expense Workflow State Machine (Issue #9 / G0-04).
 *
 * [PDF] p. 7 — Exact 6 states preserved: DRAFT, SUBMITTED, APPROVED, VERIFIED, PAID, REJECTED.
 * NEVER adds new states (such as AI_APPROVED or PARTIALLY_PAID).
 * PAID is strictly terminal ([V1] §5).
 */

import { ExpenseStatus } from '@prisma/client';
import type { WorkflowTransitionAction } from '@/modules/auth/rbac';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';

const ALLOWED_TRANSITIONS: Readonly<
  Record<WorkflowTransitionAction, Readonly<Partial<Record<ExpenseStatus, ExpenseStatus>>>>
> = {
  submit: {
    [ExpenseStatus.DRAFT]: ExpenseStatus.SUBMITTED,
    [ExpenseStatus.REJECTED]: ExpenseStatus.SUBMITTED,
  },
  approve: {
    [ExpenseStatus.SUBMITTED]: ExpenseStatus.APPROVED,
  },
  verify: {
    [ExpenseStatus.APPROVED]: ExpenseStatus.VERIFIED,
  },
  pay: {
    [ExpenseStatus.VERIFIED]: ExpenseStatus.PAID,
  },
  reject: {
    [ExpenseStatus.SUBMITTED]: ExpenseStatus.REJECTED,
    [ExpenseStatus.APPROVED]: ExpenseStatus.REJECTED,
    [ExpenseStatus.VERIFIED]: ExpenseStatus.REJECTED,
  },
};

export function isValidTransition(action: WorkflowTransitionAction, from: ExpenseStatus): boolean {
  return ALLOWED_TRANSITIONS[action][from] !== undefined;
}

export function resolveTargetStatus(
  action: WorkflowTransitionAction,
  from: ExpenseStatus
): ExpenseStatus {
  const target = ALLOWED_TRANSITIONS[action][from];
  if (!target) {
    throw new AppError(
      409,
      ERROR_CODES.CONFLICT,
      `Tranziția '${action}' nu este permisă din starea '${from}'.`
    );
  }
  return target;
}
