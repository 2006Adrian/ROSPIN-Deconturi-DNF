import type { NextResponse } from 'next/server';
import { requireCsrf } from '@/modules/auth/csrf';
import { requireAuth } from '@/modules/auth/session';
import { jsonError, jsonOk, readJsonBody } from '@/modules/expenses/http';
import { getWorkflowService } from '@/modules/expenses/workflow-runtime';
import { parseApproveExpenseInput } from '@/shared/validation/p2-budget-schemas';

type RouteContext = {
  params: Promise<{ id: string }>;
};

/**
 * POST /api/expenses/:id/approve
 * Approves a SUBMITTED expense (`COORDONATOR_FILIALA` in scope, AC-3 no self-approval, E01 attachment gate).
 * Backward-compatible `{ version }` or `{ version, overspendJustification }` when `PROJECT_BUDGETS_ENABLED=true`.
 */
export async function POST(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    requireCsrf(request);
    const { viewer } = await requireAuth(request);
    const { id } = await context.params;
    const rawBody = await readJsonBody(request);
    const parsed = parseApproveExpenseInput(rawBody);
    const expense = await getWorkflowService().approve(
      viewer,
      id,
      { version: parsed.version },
      {
        metadata:
          parsed.overspendJustification !== undefined
            ? { overspendJustification: parsed.overspendJustification }
            : undefined,
      }
    );
    return jsonOk({ expense }, 200);
  } catch (err) {
    return jsonError(err);
  }
}
