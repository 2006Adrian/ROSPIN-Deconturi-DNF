import type { NextResponse } from 'next/server';
import { requireCsrf } from '@/modules/auth/csrf';
import { requireAuth } from '@/modules/auth/session';
import { assertHasBudgetManageRole, budgetService } from '@/modules/budgets/budget.service';
import { jsonError, jsonOk, readJsonBody } from '@/modules/expenses/http';
import { assertFeatureEnabled } from '@/shared/contracts/feature-flags';

type RouteContext = {
  params: Promise<{ id: string }>;
};

/**
 * GET /api/budgets/:id
 * Returns a single scoped `BudgetDto` with live `B/R/S/A` balance and `allocationEvents`.
 */
export async function GET(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    assertFeatureEnabled('PROJECT_BUDGETS_ENABLED');
    const { id } = await context.params;
    const budget = await budgetService.get(viewer, id);
    return jsonOk({ budget }, 200);
  } catch (err) {
    return jsonError(err);
  }
}

/**
 * PATCH /api/budgets/:id
 * Updates a `ProjectBudget` allocation (scoped `FINANCIAR` ONLY, optimistic `version`,
 * downward-limit `confirmBelowCommitments` guard, `BudgetAllocationEvent`, atomic `AuditLog`).
 */
export async function PATCH(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    requireCsrf(request);
    assertFeatureEnabled('PROJECT_BUDGETS_ENABLED');
    assertHasBudgetManageRole(viewer);
    const { id } = await context.params;
    const rawBody = await readJsonBody(request);
    const budget = await budgetService.update(viewer, id, rawBody);
    return jsonOk({ budget }, 200);
  } catch (err) {
    return jsonError(err);
  }
}
