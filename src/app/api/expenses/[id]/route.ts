import type { NextResponse } from 'next/server';
import { requireCsrf } from '@/modules/auth/csrf';
import { requireAuth } from '@/modules/auth/session';
import { expenseService } from '@/modules/expenses/expense.service';
import { jsonError, jsonOk, readJsonBody } from '@/modules/expenses/http';
import { parseVersionQuery } from '@/modules/expenses/schemas';

type RouteContext = {
  params: Promise<{ id: string }>;
};

/**
 * GET /api/expenses/:id
 * Returns a single authorized ExpenseDto (`404 RESOURCE_NOT_FOUND` if missing or out-of-scope).
 */
export async function GET(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    const { id } = await context.params;
    const expense = await expenseService.get(viewer, id);
    return jsonOk({ expense }, 200);
  } catch (err) {
    return jsonError(err);
  }
}

/**
 * PATCH /api/expenses/:id
 * Updates editable DRAFT/REJECTED header fields (`project`, `iban` per E07) with optimistic locking.
 */
export async function PATCH(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    requireCsrf(request);
    const { viewer } = await requireAuth(request);
    const { id } = await context.params;
    const rawBody = await readJsonBody(request);
    const expense = await expenseService.update(viewer, id, rawBody);
    return jsonOk({ expense }, 200);
  } catch (err) {
    return jsonError(err);
  }
}

/**
 * DELETE /api/expenses/:id?version=N
 * Deletes the author's own DRAFT expense with optimistic locking and atomic audit.
 */
export async function DELETE(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    requireCsrf(request);
    const { viewer } = await requireAuth(request);
    const { id } = await context.params;
    const version = parseVersionQuery(new URL(request.url).searchParams);
    await expenseService.remove(viewer, id, version);
    return jsonOk({ deleted: true }, 200);
  } catch (err) {
    return jsonError(err);
  }
}
