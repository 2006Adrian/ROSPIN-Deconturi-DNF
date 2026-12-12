import type { NextResponse } from 'next/server';
import { advanceService } from '@/modules/advances/advance.service';
import { requireCsrf } from '@/modules/auth/csrf';
import { requireAuth } from '@/modules/auth/session';
import { jsonError, jsonOk, readJsonBody } from '@/modules/expenses/http';
import { ensureP2WorkflowRuntime } from '@/modules/expenses/workflow-runtime';
import { parseReadParams } from '@/modules/read-models/query';
import { assertFeatureEnabled } from '@/shared/contracts/feature-flags';
import { AdvanceIdParamsSchema } from '@/shared/validation/p2-advance-schemas';

type RouteContext = {
  params: Promise<{ id: string }>;
};

/**
 * POST /api/advances/:id/issue
 * Issues an APPROVED advance (`FINANCIAR` in branch scope, AC-3 anti-self-approval),
 * recording an append-only `ADVANCE_ISSUED` FinancialMovement and settlement due date.
 */
export async function POST(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    requireCsrf(request);
    assertFeatureEnabled('ADVANCES_ENABLED');
    const { id } = parseReadParams(await context.params, AdvanceIdParamsSchema);
    const rawBody = await readJsonBody(request);
    ensureP2WorkflowRuntime();
    const advance = await advanceService.issueAdvance(viewer, id, rawBody);
    return jsonOk({ advance }, 200);
  } catch (err) {
    return jsonError(err);
  }
}
