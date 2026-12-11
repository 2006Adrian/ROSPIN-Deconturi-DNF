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

export interface ErrorResponseBody {
  error: {
    code: ErrorCode;
    message: string;
    details?: Record<string, unknown>;
  };
}

export class AppError extends Error {
  public readonly status: number;
  public readonly code: ErrorCode;
  public readonly details?: Record<string, unknown>;

  constructor(status: number, code: ErrorCode, message: string, details?: Record<string, unknown>) {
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
