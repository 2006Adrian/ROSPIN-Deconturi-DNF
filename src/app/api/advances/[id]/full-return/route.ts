import type { NextResponse } from 'next/server';
import { advanceSettlementService } from '@/modules/advances/advance-settlement.service';
import { requireCsrf } from '@/modules/auth/csrf';
import { requireAuth } from '@/modules/auth/session';
import { jsonError, jsonOk, readJsonBody } from '@/modules/expenses/http';
import { ensureP2WorkflowRuntime } from '@/modules/expenses/workflow-runtime';
import { assertFeatureEnabled } from '@/shared/contracts/feature-flags';

type RouteContext = {
  params: Promise<{ id: string }>;
};

/**
 * POST /api/advances/:id/full-return
 * Scenario 4 (`FULL_RETURN_WITHOUT_EXPENSE`): settles an ISSUED advance via full return without
 * creating any fictitious Expense (`FINANCIAR` in branch scope, AC-3 no self-settlement).
 */
export async function POST(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    requireCsrf(request);
    assertFeatureEnabled('ADVANCES_ENABLED');
    const { id } = await context.params;
    const rawBody = await readJsonBody(request);
    ensureP2WorkflowRuntime();
    const result = await advanceSettlementService.recordFullReturnWithoutExpense(
      viewer,
      id,
      rawBody
    );
    return jsonOk(result, 200);
  } catch (err) {
    return jsonError(err);
  }
}
