import type { NextResponse } from 'next/server';
import { requireAuth } from '@/modules/auth/session';
import { listBudgetEntries } from '@/modules/budgets/budget-ledger.service';
import { jsonError, jsonOk } from '@/modules/expenses/http';
import { parseReadParams, parseReadQuery } from '@/modules/read-models/query';
import { assertFeatureEnabled } from '@/shared/contracts/feature-flags';
import {
  BudgetEntriesQuerySchema,
  BudgetIdParamsSchema,
} from '@/shared/validation/p2-budget-schemas';

type RouteContext = {
  params: Promise<{ id: string }>;
};

/**
 * GET /api/budgets/:id/entries (#96 / P2-04, ADR-0005)
 * Paginated append-only budget ledger entries (`PROJECT_BUDGETS_ENABLED`).
 * Denies VOLUNTAR with 403 and out-of-scope staff with 404; always returns `Cache-Control: private, no-store`.
 */
export async function GET(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    assertFeatureEnabled('PROJECT_BUDGETS_ENABLED');
    const { id } = parseReadParams(await context.params, BudgetIdParamsSchema);
    const query = parseReadQuery(request, BudgetEntriesQuerySchema);
    return jsonOk(await listBudgetEntries(viewer, id, query));
  } catch (error) {
    return jsonError(error);
  }
}
