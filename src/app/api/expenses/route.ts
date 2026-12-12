import type { NextResponse } from 'next/server';
import { requireCsrf } from '@/modules/auth/csrf';
import { requireAuth } from '@/modules/auth/session';
import { expenseService } from '@/modules/expenses/expense.service';
import { jsonError, jsonOk, readJsonBody } from '@/modules/expenses/http';
import { parseListExpensesQuery } from '@/modules/expenses/schemas';

/**
 * GET /api/expenses
 * Lists expenses visible within the authenticated viewer's role & branch scope (E15, E07).
 */
export async function GET(request: Request): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    const query = parseListExpensesQuery(new URL(request.url).searchParams);
    const expenses = await expenseService.list(viewer, query);
    return jsonOk({ expenses }, 200);
  } catch (err) {
    return jsonError(err);
  }
}

/**
 * POST /api/expenses
 * Creates a new DRAFT expense (`VOLUNTAR` role required, E08 CSRF first, E09 partial draft, E15 branch).
 */
export async function POST(request: Request): Promise<NextResponse> {
  try {
    requireCsrf(request);
    const { viewer } = await requireAuth(request);
    const rawBody = await readJsonBody(request);
    const expense = await expenseService.create(viewer, rawBody);
    return jsonOk({ expense }, 201);
  } catch (err) {
    return jsonError(err);
  }
}
