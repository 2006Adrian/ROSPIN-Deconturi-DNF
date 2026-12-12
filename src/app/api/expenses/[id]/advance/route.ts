import type { NextResponse } from 'next/server';
import { advanceSettlementService } from '@/modules/advances/advance-settlement.service';
import { requireCsrf } from '@/modules/auth/csrf';
import { requireAuth } from '@/modules/auth/session';
import { jsonError, jsonOk, readJsonBody } from '@/modules/expenses/http';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import { assertFeatureEnabled } from '@/shared/contracts/feature-flags';

type RouteContext = {
  params: Promise<{ id: string }>;
};

async function readOptionalJsonBody(request: Request): Promise<unknown> {
  const rawText = await request.text();
  if (rawText.trim().length === 0) {
    return undefined;
  }
  try {
    return JSON.parse(rawText) as unknown;
  } catch {
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Corp JSON invalid.');
  }
}

/**
 * POST /api/expenses/:id/advance
 * Associates an ISSUED advance with an editable DRAFT/REJECTED expense by its author (`E03`).
 */
export async function POST(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    requireCsrf(request);
    assertFeatureEnabled('ADVANCES_ENABLED');
    const { id } = await context.params;
    const rawBody = await readJsonBody(request);
    const result = await advanceSettlementService.linkAdvanceToExpense(viewer, id, rawBody);
    return jsonOk(result, 201);
  } catch (err) {
    return jsonError(err);
  }
}

/**
 * DELETE /api/expenses/:id/advance
 * Logically unlinks (`unlinkedAt = now`) an unsettled active advance from an editable DRAFT/REJECTED expense.
 */
export async function DELETE(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    requireCsrf(request);
    assertFeatureEnabled('ADVANCES_ENABLED');
    const { id } = await context.params;
    const rawBody = await readOptionalJsonBody(request);
    const result = await advanceSettlementService.unlinkAdvanceFromExpense(viewer, id, rawBody);
    return jsonOk(result, 200);
  } catch (err) {
    return jsonError(err);
  }
}
