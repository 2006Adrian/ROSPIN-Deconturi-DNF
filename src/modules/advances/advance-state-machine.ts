/**
 * Pure Advance Lifecycle State Machine & domain invariant guards (Issue #20 / P2-05, ADR-0005 §4.1–§4.2).
 *
 * Preserves the exact 6 frozen `AdvanceStatus` enum states:
 *   DRAFT -> SUBMITTED -> APPROVED -> ISSUED -> SETTLED
 *   SUBMITTED | APPROVED -> REJECTED -> SUBMITTED
 *
 * `OVERDUE` is NEVER an enum state — it is dynamically derived from
 * `status === 'ISSUED' && todayBucharest > settlementDueDate`.
 * `SETTLED` is strictly terminal.
 */

import { AdvanceStatus } from '@prisma/client';
import type { AdvanceTransitionAction } from '@/modules/auth/rbac';
import { AppError, ERROR_CODES, P2_ERROR_CODES } from '@/shared/contracts/errors';
import { DEFAULT_ADVANCE_SETTLEMENT_DAYS } from '@/shared/contracts/feature-flags';
import { addCalendarDaysIso, diffCalendarDaysIso } from '@/shared/contracts/p2-contracts';

export type AdvanceStatusTransitionAction = Exclude<AdvanceTransitionAction, 'extend_deadline'>;

export const ADVANCE_ALLOWED_STATUS_TRANSITIONS: Readonly<
  Record<AdvanceStatus, readonly AdvanceStatus[]>
> = {
  [AdvanceStatus.DRAFT]: [AdvanceStatus.SUBMITTED],
  [AdvanceStatus.SUBMITTED]: [AdvanceStatus.APPROVED, AdvanceStatus.REJECTED],
  [AdvanceStatus.APPROVED]: [AdvanceStatus.ISSUED, AdvanceStatus.REJECTED],
  [AdvanceStatus.REJECTED]: [AdvanceStatus.SUBMITTED],
  [AdvanceStatus.ISSUED]: [AdvanceStatus.SETTLED],
  [AdvanceStatus.SETTLED]: [],
};

const ADVANCE_ACTION_TARGET_MAP: Readonly<
  Record<AdvanceStatusTransitionAction, Readonly<Partial<Record<AdvanceStatus, AdvanceStatus>>>>
> = {
  submit: {
    [AdvanceStatus.DRAFT]: AdvanceStatus.SUBMITTED,
    [AdvanceStatus.REJECTED]: AdvanceStatus.SUBMITTED,
  },
  approve: {
    [AdvanceStatus.SUBMITTED]: AdvanceStatus.APPROVED,
  },
  reject: {
    [AdvanceStatus.SUBMITTED]: AdvanceStatus.REJECTED,
    [AdvanceStatus.APPROVED]: AdvanceStatus.REJECTED,
  },
  issue: {
    [AdvanceStatus.APPROVED]: AdvanceStatus.ISSUED,
  },
  settle: {
    [AdvanceStatus.ISSUED]: AdvanceStatus.SETTLED,
  },
  full_return: {
    [AdvanceStatus.ISSUED]: AdvanceStatus.SETTLED,
  },
};

export function isValidAdvanceTransition(from: AdvanceStatus, to: AdvanceStatus): boolean {
  return ADVANCE_ALLOWED_STATUS_TRANSITIONS[from].includes(to);
}

/**
 * Asserts that transitioning directly from `from` to `to` is legal in the Advance state machine.
 */
export function assertValidAdvanceTransition(from: AdvanceStatus, to: AdvanceStatus): void {
  if (from === AdvanceStatus.SETTLED) {
    throw new AppError(
      409,
      P2_ERROR_CODES.ADVANCE_ALREADY_SETTLED,
      'Avansul a fost deja decontat definitiv și nu mai poate schimba starea.'
    );
  }
  if (!isValidAdvanceTransition(from, to)) {
    throw new AppError(
      409,
      P2_ERROR_CODES.ADVANCE_INVALID_STATUS,
      `Tranziția avansului din starea '${from}' în '${to}' nu este permisă.`,
      { fromStatus: from, toStatus: to }
    );
  }
}

/**
 * Resolves the next `AdvanceStatus` for a lifecycle action and asserts the transition is legal.
 */
export function resolveAdvanceTargetStatus(
  action: AdvanceStatusTransitionAction,
  from: AdvanceStatus
): AdvanceStatus {
  if (from === AdvanceStatus.SETTLED) {
    throw new AppError(
      409,
      P2_ERROR_CODES.ADVANCE_ALREADY_SETTLED,
      'Avansul a fost deja decontat definitiv.'
    );
  }
  const target = ADVANCE_ACTION_TARGET_MAP[action][from];
  if (!target) {
    throw new AppError(
      409,
      P2_ERROR_CODES.ADVANCE_INVALID_STATUS,
      `Acțiunea '${action}' nu este permisă pentru avansul aflat în starea '${from}'.`,
      { action, fromStatus: from }
    );
  }
  assertValidAdvanceTransition(from, target);
  return target;
}

/**
 * Parses a strict `YYYY-MM-DD` calendar date string into a UTC midnight `Date` suitable for `@db.Date`.
 */
export function parseIsoCalendarDateToUtcDate(isoDate: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      `Dată calendaristică invalidă: ${isoDate}`
    );
  }
  const parsed = new Date(`${isoDate}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== isoDate) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      `Dată calendaristică invalidă: ${isoDate}`
    );
  }
  return parsed;
}

/**
 * Computes the persisted `Advance.settlementDueDate` (`YYYY-MM-DD`) by adding calendar days
 * to `issuedTransactionDateIso` without local timezone DST drift.
 */
export function computeSettlementDueDate(
  issuedTransactionDateIso: string,
  defaultDays: number = DEFAULT_ADVANCE_SETTLEMENT_DAYS
): string {
  // Validate exact calendar date first (rejects e.g. 2026-02-31)
  parseIsoCalendarDateToUtcDate(issuedTransactionDateIso);
  if (!Number.isInteger(defaultDays) || defaultDays < 1 || defaultDays > 365) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Numărul implicit de zile pentru termenul de decontare este invalid.'
    );
  }
  return addCalendarDaysIso(issuedTransactionDateIso, defaultDays);
}

/**
 * Enforces the ADR-0005 invariant `issuedMinor === requestedMinor` on advance issuance.
 * When `issuedMinor` is omitted by the client, defaults to `requestedMinor`.
 */
export function validateIssuedAmountMatchesRequested(
  requestedMinor: number,
  issuedMinor?: number
): number {
  if (issuedMinor !== undefined && issuedMinor !== requestedMinor) {
    throw new AppError(
      409,
      P2_ERROR_CODES.ADVANCE_ISSUED_AMOUNT_MISMATCH,
      'Suma emisă pentru avans trebuie să fie egală cu suma solicitată și aprobată.',
      { requestedMinor, issuedMinor }
    );
  }
  return requestedMinor;
}

/**
 * Ensures an extended settlement due date is strictly later than the current due date.
 */
export function assertNewDueDateAfterCurrent(
  currentDueDateIso: string,
  newDueDateIso: string
): void {
  parseIsoCalendarDateToUtcDate(currentDueDateIso);
  parseIsoCalendarDateToUtcDate(newDueDateIso);
  if (diffCalendarDaysIso(newDueDateIso, currentDueDateIso) <= 0) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Noul termen de decontare trebuie să fie strict ulterior termenului curent.',
      { currentDueDate: currentDueDateIso, newDueDate: newDueDateIso }
    );
  }
}
