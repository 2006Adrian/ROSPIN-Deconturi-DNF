import type { NextResponse } from 'next/server';
import { requireCsrf } from '@/modules/auth/csrf';
import { requireAuth } from '@/modules/auth/session';
import { expenseService } from '@/modules/expenses/expense.service';
import { jsonError, jsonOk, readJsonBody } from '@/modules/expenses/http';

type RouteContext = {
  params: Promise<{ id: string }>;
};

/**
 * POST /api/expenses/:id/lines
 * Adds a line to an editable DRAFT/REJECTED expense and recalculates `totalMinor` server-side.
 */
export async function POST(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    requireCsrf(request);
    const { viewer } = await requireAuth(request);
    const { id } = await context.params;
    const rawBody = await readJsonBody(request);
    const expense = await expenseService.addLine(viewer, id, rawBody);
    return jsonOk({ expense }, 201);
  } catch (err) {
    return jsonError(err);
  }
}
