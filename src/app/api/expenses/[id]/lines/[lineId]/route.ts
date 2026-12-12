import type { NextResponse } from 'next/server';
import { requireCsrf } from '@/modules/auth/csrf';
import { requireAuth } from '@/modules/auth/session';
import { expenseService } from '@/modules/expenses/expense.service';
import { jsonError, jsonOk, readJsonBody } from '@/modules/expenses/http';
import { parseVersionQuery } from '@/modules/expenses/schemas';

type RouteContext = {
  params: Promise<{ id: string; lineId: string }>;
};

/**
 * PATCH /api/expenses/:id/lines/:lineId
 * Updates a line in an editable DRAFT/REJECTED expense and recalculates `totalMinor` server-side.
 */
export async function PATCH(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    requireCsrf(request);
    const { viewer } = await requireAuth(request);
    const { id, lineId } = await context.params;
    const rawBody = await readJsonBody(request);
    const expense = await expenseService.updateLine(viewer, id, lineId, rawBody);
    return jsonOk({ expense }, 200);
  } catch (err) {
    return jsonError(err);
  }
}

/**
 * DELETE /api/expenses/:id/lines/:lineId?version=N
 * Removes a line (without attachments) from an editable DRAFT/REJECTED expense.
 */
export async function DELETE(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    requireCsrf(request);
    const { viewer } = await requireAuth(request);
    const { id, lineId } = await context.params;
    const version = parseVersionQuery(new URL(request.url).searchParams);
    const expense = await expenseService.deleteLine(viewer, id, lineId, version);
    return jsonOk({ expense }, 200);
  } catch (err) {
    return jsonError(err);
  }
}
