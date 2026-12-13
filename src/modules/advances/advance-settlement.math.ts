/**
 * Pure integer-only settlement arithmetic & confirmation validation for P2 Advance Reconciliation
 * & Full Return (#97 / P2-06, ADR-0005 §§4.3–4.4).
 *
 * Financial precision & accounting invariants:
 * - Strictly integer minor units (bani) guarded by `BigInt` — ZERO floating-point arithmetic.
 * - `Expense.totalMinor` ALWAYS stays the gross justified expenditure (`E`), never overwritten by
 *   net reimbursement (`max(E - A, 0)`).
 * - Scenario 1 (`E > A`): `REIMBURSE_VOLUNTEER`, `ADVANCE_ADDITIONAL_REIMBURSEMENT` for `E - A`.
 * - Scenario 2 (`E == A`): `ZERO_DIFFERENCE`, `requiresFinancialMovement = false` (ZERO rows in `FinancialMovement`).
 * - Scenario 3 (`E < A`): `RETURN_SURPLUS`, `ADVANCE_SURPLUS_RETURN` for `A - E`.
 * - Scenario 4 (`FULL_RETURN_WITHOUT_EXPENSE`): `justifiedMinor = 0`, `dueToOrganizationMinor = A`,
 *   `ADVANCE_FULL_RETURN` for `A`, `expenseId = null`, ZERO fictitious `Expense`.
 */

import { FinancialMovementType } from '@prisma/client';
import { AppError, ERROR_CODES, G1_ERROR_CODES } from '@/shared/contracts/errors';
import {
  P2_MAX_ADVANCE_AMOUNT_MINOR,
  type P2SettlementScenario,
} from '@/shared/contracts/p2-contracts';
import { assertNoForbiddenIbanInFreeText } from '@/shared/privacy/iban-detector';
import {
  SettlementConfirmationInputSchema,
  type SettlementConfirmationInput,
} from '@/shared/validation/p2-advance-schemas';

export type ExpenseReconciliationScenario = Exclude<
  P2SettlementScenario,
  'FULL_RETURN_WITHOUT_EXPENSE'
>;

export interface ExpenseReconciliationCalculation {
  readonly scenario: ExpenseReconciliationScenario;
  readonly issuedMinor: number;
  readonly justifiedMinor: number;
  readonly dueToVolunteerMinor: number;
  readonly dueToOrganizationMinor: number;
  readonly requiresFinancialMovement: boolean;
  readonly movementType:
    | typeof FinancialMovementType.ADVANCE_ADDITIONAL_REIMBURSEMENT
    | typeof FinancialMovementType.ADVANCE_SURPLUS_RETURN
    | null;
  readonly movementAmountMinor: number;
}

export interface FullReturnCalculation {
  readonly scenario: 'FULL_RETURN_WITHOUT_EXPENSE';
  readonly issuedMinor: number;
  readonly justifiedMinor: 0;
  readonly dueToVolunteerMinor: 0;
  readonly dueToOrganizationMinor: number;
  readonly requiresFinancialMovement: true;
  readonly movementType: typeof FinancialMovementType.ADVANCE_FULL_RETURN;
  readonly movementAmountMinor: number;
}

export interface ValidatedSettlementConfirmation {
  readonly transactionDate: Date | null;
  readonly transactionDateIso: string | null;
  readonly reference: string | null;
  readonly note: string | null;
  readonly confirmZeroDifference: boolean;
}

function assertPositiveMinorAmount(value: number, fieldName: string): bigint {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > P2_MAX_ADVANCE_AMOUNT_MINOR
  ) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      `Suma ${fieldName} trebuie să fie un număr întreg pozitiv între 1 și ${P2_MAX_ADVANCE_AMOUNT_MINOR} bani.`,
      { field: fieldName }
    );
  }
  return BigInt(value);
}

/**
 * Parses a strict `YYYY-MM-DD` calendar date into a UTC midnight `Date` without timezone drift.
 */
export function parseIsoCalendarDateUtc(isoDate: string, fieldName = 'transactionDate'): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      `Dată calendaristică invalidă pentru ${fieldName}.`,
      { field: fieldName }
    );
  }
  const parsed = new Date(`${isoDate}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== isoDate) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      `Dată calendaristică invalidă pentru ${fieldName}.`,
      { field: fieldName }
    );
  }
  return parsed;
}

/**
 * Pure integer-only calculator for expense-backed advance reconciliation (Scenarios 1, 2, 3).
 * Never mutates `Expense.totalMinor`; `justifiedMinor` always equals the gross expense total `E`.
 */
export function calculateExpenseReconciliation(
  issuedMinor: number,
  grossExpenseMinor: number
): ExpenseReconciliationCalculation {
  const issued = assertPositiveMinorAmount(issuedMinor, 'issuedMinor');
  const justified = assertPositiveMinorAmount(grossExpenseMinor, 'grossExpenseMinor');

  if (justified > issued) {
    const delta = Number(justified - issued);
    return {
      scenario: 'REIMBURSE_VOLUNTEER',
      issuedMinor: Number(issued),
      justifiedMinor: Number(justified),
      dueToVolunteerMinor: delta,
      dueToOrganizationMinor: 0,
      requiresFinancialMovement: true,
      movementType: FinancialMovementType.ADVANCE_ADDITIONAL_REIMBURSEMENT,
      movementAmountMinor: delta,
    };
  }

  if (justified < issued) {
    const delta = Number(issued - justified);
    return {
      scenario: 'RETURN_SURPLUS',
      issuedMinor: Number(issued),
      justifiedMinor: Number(justified),
      dueToVolunteerMinor: 0,
      dueToOrganizationMinor: delta,
      requiresFinancialMovement: true,
      movementType: FinancialMovementType.ADVANCE_SURPLUS_RETURN,
      movementAmountMinor: delta,
    };
  }

  return {
    scenario: 'ZERO_DIFFERENCE',
    issuedMinor: Number(issued),
    justifiedMinor: Number(justified),
    dueToVolunteerMinor: 0,
    dueToOrganizationMinor: 0,
    requiresFinancialMovement: false,
    movementType: null,
    movementAmountMinor: 0,
  };
}

/**
 * Pure integer-only calculator for Scenario 4 (`FULL_RETURN_WITHOUT_EXPENSE`).
 */
export function calculateFullReturnWithoutExpense(issuedMinor: number): FullReturnCalculation {
  const issued = assertPositiveMinorAmount(issuedMinor, 'issuedMinor');
  const issuedNumber = Number(issued);

  return {
    scenario: 'FULL_RETURN_WITHOUT_EXPENSE',
    issuedMinor: issuedNumber,
    justifiedMinor: 0,
    dueToVolunteerMinor: 0,
    dueToOrganizationMinor: issuedNumber,
    requiresFinancialMovement: true,
    movementType: FinancialMovementType.ADVANCE_FULL_RETURN,
    movementAmountMinor: issuedNumber,
  };
}

/**
 * Validates finance reconciliation confirmation payload against the computed reconciliation scenario:
 * - Missing confirmation -> `409 SETTLEMENT_CONFIRMATION_REQUIRED`.
 * - Scenarios 1 & 3 (non-zero external transfer) -> requires `transactionDate` and `reference`,
 *   otherwise `409 SETTLEMENT_CONFIRMATION_REQUIRED`.
 * - Scenario 2 (zero difference) -> requires confirmation object with `confirmZeroDifference !== false`,
 *   otherwise `409 SETTLEMENT_CONFIRMATION_REQUIRED`; creates ZERO `FinancialMovement`.
 * - Always enforces Zod schema + E06 free-text IBAN rejection (`400 SENSITIVE_DATA_FORBIDDEN_IN_TEXT`).
 */
export function validateSettlementConfirmationForExpense(
  calc: ExpenseReconciliationCalculation,
  confirmation?: SettlementConfirmationInput | null
): ValidatedSettlementConfirmation {
  if (confirmation === undefined || confirmation === null) {
    throw new AppError(
      409,
      G1_ERROR_CODES.SETTLEMENT_CONFIRMATION_REQUIRED,
      'Reconcilierea avansului necesită confirmarea explicită a echipei financiare.',
      {
        scenario: calc.scenario,
        requiresFinancialMovement: calc.requiresFinancialMovement,
      }
    );
  }

  const parsed = SettlementConfirmationInputSchema.safeParse(confirmation);
  if (!parsed.success) {
    const ibanIssue = parsed.error.issues.find(
      (issue) => issue.message === ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT
    );
    if (ibanIssue) {
      const lastSegment = ibanIssue.path[ibanIssue.path.length - 1];
      throw new AppError(
        400,
        ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT,
        'Câmpul conține date bancare care nu sunt permise în câmpuri text liber.',
        { field: typeof lastSegment === 'string' ? lastSegment : 'reference' }
      );
    }
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Date invalide pentru confirmarea reconcilierii avansului.',
      { issues: parsed.error.issues }
    );
  }

  const data = parsed.data;
  if (data.reference) {
    assertNoForbiddenIbanInFreeText(data.reference, 'reconciliationReference');
  }
  if (data.note) {
    assertNoForbiddenIbanInFreeText(data.note, 'reconciliationNote');
  }

  if (calc.requiresFinancialMovement) {
    const missingFields: string[] = [];
    if (!data.transactionDate) {
      missingFields.push('transactionDate');
    }
    if (!data.reference) {
      missingFields.push('reference');
    }
    if (missingFields.length > 0) {
      throw new AppError(
        409,
        G1_ERROR_CODES.SETTLEMENT_CONFIRMATION_REQUIRED,
        'Reconcilierea cu transfer extern necesită data tranzacției și referința operațiunii.',
        {
          scenario: calc.scenario,
          missingFields,
        }
      );
    }

    return {
      transactionDate: parseIsoCalendarDateUtc(data.transactionDate!, 'transactionDate'),
      transactionDateIso: data.transactionDate!,
      reference: data.reference!,
      note: data.note ?? null,
      confirmZeroDifference: false,
    };
  }

  if (data.confirmZeroDifference === false) {
    throw new AppError(
      409,
      G1_ERROR_CODES.SETTLEMENT_CONFIRMATION_REQUIRED,
      'Reconcilierea cu diferență zero necesită confirmare explicită.',
      { scenario: calc.scenario }
    );
  }

  return {
    transactionDate: data.transactionDate
      ? parseIsoCalendarDateUtc(data.transactionDate, 'transactionDate')
      : null,
    transactionDateIso: data.transactionDate ?? null,
    reference: data.reference ?? null,
    note: data.note ?? null,
    confirmZeroDifference: true,
  };
}
