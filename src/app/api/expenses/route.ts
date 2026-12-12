import type { NextResponse } from 'next/server';
import { requireCsrf } from '@/modules/auth/csrf';
import { requireAuth } from '@/modules/auth/session';
import { expenseService } from '@/modules/expenses/expense.service';
import { jsonError, jsonOk, readJsonBody } from '@/modules/expenses/http';
import { parseListExpensesQuery } from '@/modules/expenses/schemas';
import { listExpenseQueue } from '@/modules/read-models/expense-reads';
import { parseReadQuery } from '@/modules/read-models/query';
import { ExpenseQueueQuerySchema } from '@/shared/validation/g2-schemas';

/**
 * GET /api/expenses
 * Lists expenses visible within the authenticated viewer's role & branch scope (E15, E07).
 */
export async function GET(request: Request): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    const search = new URL(request.url).searchParams;
    if (['page', 'pageSize', 'branch', 'q', 'sort', 'direction'].some((key) => search.has(key))) {
      return jsonOk(
        await listExpenseQueue(viewer, parseReadQuery(request, ExpenseQueueQuerySchema))
      );
    }
    const query = parseListExpensesQuery(search);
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
