import type { NextResponse } from 'next/server';
import { advanceService } from '@/modules/advances/advance.service';
import { requireCsrf } from '@/modules/auth/csrf';
import { requireAuth } from '@/modules/auth/session';
import { jsonError, jsonOk, readJsonBody } from '@/modules/expenses/http';
import { parseReadParams } from '@/modules/read-models/query';
import { assertFeatureEnabled } from '@/shared/contracts/feature-flags';
import { AdvanceIdParamsSchema } from '@/shared/validation/p2-advance-schemas';

type RouteContext = {
  params: Promise<{ id: string }>;
};

/**
 * GET /api/advances/:id
 * Returns a single authorized AdvanceDto (`404 RESOURCE_NOT_FOUND` if missing or out-of-scope).
 */
export async function GET(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    assertFeatureEnabled('ADVANCES_ENABLED');
    const { id } = parseReadParams(await context.params, AdvanceIdParamsSchema);
    const advance = await advanceService.getAdvance(viewer, id);
    return jsonOk({ advance }, 200);
  } catch (err) {
    return jsonError(err);
  }
}

/**
 * PATCH /api/advances/:id
 * Updates editable DRAFT/REJECTED advance fields by its author with optimistic locking.
 */
export async function PATCH(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    requireCsrf(request);
    assertFeatureEnabled('ADVANCES_ENABLED');
    const { id } = parseReadParams(await context.params, AdvanceIdParamsSchema);
    const rawBody = await readJsonBody(request);
    const advance = await advanceService.updateAdvance(viewer, id, rawBody);
    return jsonOk({ advance }, 200);
  } catch (err) {
    return jsonError(err);
  }
}
