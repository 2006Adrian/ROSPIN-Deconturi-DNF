import type { NextResponse } from 'next/server';
import { requireCsrf } from '@/modules/auth/csrf';
import { requireAuth } from '@/modules/auth/session';
import { expenseService } from '@/modules/expenses/expense.service';
import { jsonError, jsonOk, readJsonBody } from '@/modules/expenses/http';

type RouteContext = {
  params: Promise<{ id: string; lineId: string }>;
};

/**
 * POST /api/expenses/:id/lines/:lineId/verify-currency
 * Verifies a foreign-currency line conversion (`FINANCIAR` in branch scope, AC-3 no self-verification).
 */
export async function POST(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    requireCsrf(request);
    const { id, lineId } = await context.params;
    const rawBody = await readJsonBody(request);
    const expense = await expenseService.verifyLineCurrency(viewer, id, lineId, rawBody);
    return jsonOk({ expense }, 200);
  } catch (err) {
    return jsonError(err);
  }
}
