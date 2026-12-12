import type { NextResponse } from 'next/server';
import { requireCsrf } from '@/modules/auth/csrf';
import { assertCanListBudgets } from '@/modules/auth/rbac';
import { requireAuth } from '@/modules/auth/session';
import { assertHasBudgetManageRole, budgetService } from '@/modules/budgets/budget.service';
import { jsonError, jsonOk, readJsonBody } from '@/modules/expenses/http';
import { parseReadQuery } from '@/modules/read-models/query';
import { assertFeatureEnabled } from '@/shared/contracts/feature-flags';
import { BudgetListQuerySchema } from '@/shared/validation/p2-budget-schemas';

/**
 * GET /api/budgets
 * Lists scoped `ProjectBudget` allocations with live integer `B/R/S/A` balances,
 * explicit `NOT_CONFIGURED` status when absent, and optional authorized-branch consolidated rollups.
 */
export async function GET(request: Request): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    assertFeatureEnabled('PROJECT_BUDGETS_ENABLED');
    assertCanListBudgets(viewer);
    const query = parseReadQuery(request, BudgetListQuerySchema);
    const result = await budgetService.list(viewer, query);
    return jsonOk(result, 200);
  } catch (err) {
    return jsonError(err);
  }
}

/**
 * POST /api/budgets
 * Creates a new `ProjectBudget` allocation (scoped `FINANCIAR` ONLY, E02 Project lock,
 * mandatory `reason`, `BudgetAllocationEvent`, atomic `AuditLog`).
 */
export async function POST(request: Request): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    requireCsrf(request);
    assertFeatureEnabled('PROJECT_BUDGETS_ENABLED');
    assertHasBudgetManageRole(viewer);
    const rawBody = await readJsonBody(request);
    const budget = await budgetService.create(viewer, rawBody);
    return jsonOk({ budget }, 201);
  } catch (err) {
    return jsonError(err);
  }
}
