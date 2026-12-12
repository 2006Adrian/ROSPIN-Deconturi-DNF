/**
 * Maps violations of the manual G1 PostgreSQL constraints (E02, E03) to stable API errors (#18).
 *
 * The messages never mention the conflicting row, so another branch's budget or another user's
 * expense is not revealed (E03 §4.3).
 */

import { Prisma } from '@prisma/client';
import { AppError, ERROR_CODES, P2_ERROR_CODES } from '@/shared/contracts/errors';

const BUDGET_OVERLAP_CONSTRAINT = 'ProjectBudget_no_overlapping_periods';
const ACTIVE_LINK_INDEXES = [
  'AdvanceSettlement_one_active_per_advance',
  'AdvanceSettlement_one_active_per_expense',
];
const EXPENSE_ADVANCE_HISTORY_FK = 'AdvanceSettlement_expenseId_fkey';
const ADVANCE_ISSUED_AMOUNT_CHECK = 'Advance_issuedMinor_matches_requested';
const ADVANCE_SELF_APPROVAL_CHECKS = [
  'Advance_issuedBy_not_author',
  'Advance_approvedBy_not_author',
];

/**
 * Returns the matching `AppError` (`409 BUDGET_PERIOD_OVERLAP` / `409 ADVANCE_ALREADY_LINKED` /
 * `409 EXPENSE_HAS_ADVANCE_HISTORY` / `409 ADVANCE_ISSUED_AMOUNT_MISMATCH` /
 * `403 SELF_APPROVAL_FORBIDDEN`), or the original error unchanged.
 * Usage: `catch (err) { throw mapG1ConstraintError(err); }`.
 */
export function mapG1ConstraintError(err: unknown): unknown {
  if (
    !(err instanceof Prisma.PrismaClientKnownRequestError) &&
    !(err instanceof Prisma.PrismaClientUnknownRequestError)
  ) {
    return err;
  }

  // Prisma has no dedicated code for exclusion violations (SQLSTATE 23P01): the name is in the message.
  if (err.message.includes(BUDGET_OVERLAP_CONSTRAINT)) {
    return new AppError(
      409,
      ERROR_CODES.BUDGET_PERIOD_OVERLAP,
      'Perioada se suprapune cu un buget existent pentru același proiect și aceeași filială.'
    );
  }

  const target = err instanceof Prisma.PrismaClientKnownRequestError ? err.meta?.target : undefined;
  const isPrimaryKeyTarget =
    (Array.isArray(target) && target.length === 1 && target[0] === 'id') ||
    target === 'AdvanceSettlement_pkey';

  const isActiveLinkConflict =
    ACTIVE_LINK_INDEXES.some((name) => err.message.includes(name)) ||
    (err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === 'P2002' &&
      err.meta?.modelName === 'AdvanceSettlement' &&
      !isPrimaryKeyTarget);
  if (isActiveLinkConflict) {
    return new AppError(
      409,
      ERROR_CODES.ADVANCE_ALREADY_LINKED,
      'Avansul sau decontul are deja o asociere activă.'
    );
  }

  // [ADR-0005 / #95] Deleting a DRAFT expense with historical AdvanceSettlement rows hits RESTRICT FK.
  const fieldName =
    err instanceof Prisma.PrismaClientKnownRequestError ? String(err.meta?.field_name ?? '') : '';
  if (
    err.message.includes(EXPENSE_ADVANCE_HISTORY_FK) ||
    fieldName.includes(EXPENSE_ADVANCE_HISTORY_FK) ||
    (err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === 'P2003' &&
      err.meta?.modelName === 'Expense' &&
      fieldName.includes('AdvanceSettlement'))
  ) {
    return new AppError(
      409,
      P2_ERROR_CODES.EXPENSE_HAS_ADVANCE_HISTORY,
      'Decontul nu poate fi șters deoarece are istoric de asociere cu un avans.'
    );
  }

  if (err.message.includes(ADVANCE_ISSUED_AMOUNT_CHECK)) {
    return new AppError(
      409,
      P2_ERROR_CODES.ADVANCE_ISSUED_AMOUNT_MISMATCH,
      'Suma emisă pentru avans trebuie să fie egală cu suma solicitată și aprobată.'
    );
  }

  if (ADVANCE_SELF_APPROVAL_CHECKS.some((name) => err.message.includes(name))) {
    return new AppError(
      403,
      ERROR_CODES.SELF_APPROVAL_FORBIDDEN,
      'Nu poți aproba sau emite propriul tău avans.'
    );
  }

  return err;
}

/** Alias for P2 consumers emphasizing G1+P2 constraint coverage. */
export const mapP2ConstraintError = mapG1ConstraintError;
