import type { NextResponse } from 'next/server';
import { requireAuth } from '@/modules/auth/session';
import { calculateBudgetImpact } from '@/modules/budgets/budget-impact.service';
import { jsonError, jsonOk } from '@/modules/expenses/http';
import { parseReadQuery } from '@/modules/read-models/query';
import { assertFeatureEnabled } from '@/shared/contracts/feature-flags';
import { BudgetImpactQuerySchema } from '@/shared/validation/p2-budget-schemas';

/**
 * GET /api/budgets/impact (#96 / P2-04, ADR-0005)
 * Pre-approval `WARN_ONLY` budget impact preview (`PROJECT_BUDGETS_ENABLED`).
 * Returns `NOT_CONFIGURED` when no active budget covers the project/branch/date (never 0 RON).
 * Always returns `Cache-Control: private, no-store`.
 */
export async function GET(request: Request): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    assertFeatureEnabled('PROJECT_BUDGETS_ENABLED');
    const query = parseReadQuery(request, BudgetImpactQuerySchema);
    return jsonOk(await calculateBudgetImpact(viewer, query));
  } catch (error) {
    return jsonError(error);
  }
}
