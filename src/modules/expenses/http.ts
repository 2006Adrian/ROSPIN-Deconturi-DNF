/**
 * Shared HTTP helpers for Expense and Workflow Route Handlers (Issues #8 & #9).
 *
 * Always attaches `Cache-Control: private, no-store` (`noStoreHeaders()` per E07 §8.3)
 * and never logs request bodies, IBANs, or stack traces.
 */

import { NextResponse } from 'next/server';
import { AppError, ERROR_CODES, toErrorResponse } from '@/shared/contracts/errors';
import { noStoreHeaders } from '@/shared/privacy/iban-mask';

export async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Corp JSON invalid.');
  }
}

export function jsonOk<T>(data: T, status: number = 200): NextResponse {
  return NextResponse.json(data, { status, headers: noStoreHeaders() });
}

export function jsonError(err: unknown): NextResponse {
  if (!(err instanceof AppError)) {
    const errorName = err instanceof Error ? err.name : 'UnknownError';
    console.error(`[expenses-api] Unexpected error: ${errorName}`);
  }
  const { status, body } = toErrorResponse(err);
  return NextResponse.json(body, { status, headers: noStoreHeaders() });
}
