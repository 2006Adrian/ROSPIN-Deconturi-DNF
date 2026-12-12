/**
 * Frozen shared error codes and HTTP status mappings (Technical Errata E01, E05, E06, E07, E08, E09).
 * Owner: DEV1 (#6 / G0-01). Changes require CONTRACT_CHANGE / ADR approval.
 */

export const ERROR_CODES = {
  // 400 Bad Request
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  INVALID_QUERY: 'INVALID_QUERY',
  IBAN_EMPTY: 'IBAN_EMPTY',
  IBAN_MASKED_PLACEHOLDER_NOT_ACCEPTED: 'IBAN_MASKED_PLACEHOLDER_NOT_ACCEPTED',
  SENSITIVE_DATA_FORBIDDEN_IN_TEXT: 'SENSITIVE_DATA_FORBIDDEN_IN_TEXT',

  // 401 Unauthorized
  UNAUTHENTICATED: 'UNAUTHENTICATED',

  // 403 Forbidden (distinct CSRF vs domain codes per E08)
  CSRF_INVALID: 'CSRF_INVALID',
  CSRF_ORIGIN_INVALID: 'CSRF_ORIGIN_INVALID',
  SELF_APPROVAL_FORBIDDEN: 'SELF_APPROVAL_FORBIDDEN',
  FORBIDDEN: 'FORBIDDEN',
  BRANCH_NOT_ALLOWED: 'BRANCH_NOT_ALLOWED',
  FEATURE_DISABLED: 'FEATURE_DISABLED',

  // 404 Not Found (also used for out-of-scope resource masking per V1 §4.2 / E08)
  RESOURCE_NOT_FOUND: 'RESOURCE_NOT_FOUND',

  // 409 Conflict
  CONFLICT: 'CONFLICT',
  ATTACHMENT_REVIEW_REQUIRED: 'ATTACHMENT_REVIEW_REQUIRED',
  FINAL_DOCUMENT_NOT_GENERATED: 'FINAL_DOCUMENT_NOT_GENERATED',
  ADVANCE_ALREADY_LINKED: 'ADVANCE_ALREADY_LINKED',
  BUDGET_PERIOD_OVERLAP: 'BUDGET_PERIOD_OVERLAP',

  // 413 / 415 Media validation
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',

  // 422 Unprocessable Entity
  EXPENSE_INCOMPLETE: 'EXPENSE_INCOMPLETE',

  // 500 Internal Server Error
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

/**
 * Additional codes used only by G1 extension endpoints (#18, ADR-0001).
 * Kept apart from `ERROR_CODES` so the exhaustive G0 UI dictionaries stay valid; a UI without a
 * translation falls back to the server message. The G1 codes already frozen in G0
 * (`FEATURE_DISABLED`, `BUDGET_PERIOD_OVERLAP`, `ADVANCE_ALREADY_LINKED`) remain in `ERROR_CODES`.
 */
export const G1_ERROR_CODES = {
  // 409 Conflict
  BUDGET_EXCEEDED: 'BUDGET_EXCEEDED',
  SETTLEMENT_CONFIRMATION_REQUIRED: 'SETTLEMENT_CONFIRMATION_REQUIRED',
  SCOPE_MISMATCH: 'SCOPE_MISMATCH',

  // 504 Gateway Timeout (bounded local OCR; the manual form stays usable)
  OCR_TIMEOUT: 'OCR_TIMEOUT',
} as const;

export type G1ErrorCode = (typeof G1_ERROR_CODES)[keyof typeof G1_ERROR_CODES];

/**
 * Additional codes used by P2 Financial Operations (G4: Budgets & Advances, #95 / ADR-0005).
 * Kept strictly apart from `ERROR_CODES` so exhaustive G0 UI dictionaries (`messages-parity.test.ts`)
 * remain 100% valid; P2 UI dictionaries (`messages/p2-{budgets,advances}.{ro,en}.json`) translate them.
 */
export const P2_ERROR_CODES = {
  // 409 Conflict
  OVERSPEND_JUSTIFICATION_REQUIRED: 'OVERSPEND_JUSTIFICATION_REQUIRED',
  ALLOCATION_REDUCTION_REASON_REQUIRED: 'ALLOCATION_REDUCTION_REASON_REQUIRED',
  ADVANCE_ALREADY_SETTLED: 'ADVANCE_ALREADY_SETTLED',
  ADVANCE_NOT_ISSUED: 'ADVANCE_NOT_ISSUED',
  ADVANCE_INVALID_STATUS: 'ADVANCE_INVALID_STATUS',
  ADVANCE_ISSUED_AMOUNT_MISMATCH: 'ADVANCE_ISSUED_AMOUNT_MISMATCH',
  ADVANCE_FULL_RETURN_BLOCKED_BY_LINKED_EXPENSE: 'ADVANCE_FULL_RETURN_BLOCKED_BY_LINKED_EXPENSE',
  EXPENSE_HAS_ADVANCE_HISTORY: 'EXPENSE_HAS_ADVANCE_HISTORY',
  ADVANCE_SETTLEMENT_ACTIVE_WHILE_FLAG_DISABLED: 'ADVANCE_SETTLEMENT_ACTIVE_WHILE_FLAG_DISABLED',
  BUDGET_NOT_CONFIGURED: 'BUDGET_NOT_CONFIGURED',
} as const;

export type P2ErrorCode = (typeof P2_ERROR_CODES)[keyof typeof P2_ERROR_CODES];

export type ApiErrorCode = ErrorCode | G1ErrorCode | P2ErrorCode;

export interface ErrorResponseBody {
  error: {
    code: ApiErrorCode;
    message: string;
    details?: Record<string, unknown>;
  };
}

export class AppError extends Error {
  public readonly status: number;
  public readonly code: ApiErrorCode;
  public readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    code: ApiErrorCode,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }

  toResponseBody(): ErrorResponseBody {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.details ? { details: this.details } : {}),
      },
    };
  }
}

export function toErrorResponse(err: unknown): { status: number; body: ErrorResponseBody } {
  if (err instanceof AppError) {
    return { status: err.status, body: err.toResponseBody() };
  }
  return {
    status: 500,
    body: {
      error: {
        code: ERROR_CODES.INTERNAL_ERROR,
        message: 'An unexpected server error occurred.',
      },
    },
  };
}
