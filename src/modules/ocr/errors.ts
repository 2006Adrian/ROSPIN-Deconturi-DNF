/**
 * Failures of the OCR engine. All of them leave manual entry available, and none carries document
 * text or library messages.
 *
 * These codes are internal to the module: the API error contract (`src/shared/contracts/errors.ts`)
 * is frozen and has no OCR codes yet. `httpStatus` is the status the issue (#21) asks the route for.
 */

const OCR_ERROR_STATUS = {
  /** The feature flag for this kind of document is off. */
  OCR_DISABLED: 403,
  UNSUPPORTED_FILE_TYPE: 415,
  FILE_TOO_LARGE: 413,
  IMAGE_TOO_LARGE: 422,
  TOO_MANY_PAGES: 422,
  DOCUMENT_TOO_COMPLEX: 422,
  ENCRYPTED_PDF: 422,
  CORRUPT_FILE: 422,
  OCR_FAILED: 422,
  OCR_BUSY: 503,
  ENGINE_UNAVAILABLE: 503,
  OCR_TIMEOUT: 504,
} as const;

export type OcrErrorCode = keyof typeof OCR_ERROR_STATUS;

export class OcrError extends Error {
  public readonly code: OcrErrorCode;
  public readonly httpStatus: number;

  constructor(code: OcrErrorCode) {
    super(`Receipt extraction failed: ${code}`);
    this.name = 'OcrError';
    this.code = code;
    this.httpStatus = OCR_ERROR_STATUS[code];
  }
}

export function isOcrErrorCode(value: unknown): value is OcrErrorCode {
  return typeof value === 'string' && Object.hasOwn(OCR_ERROR_STATUS, value);
}
