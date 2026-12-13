import type { NextResponse } from 'next/server';
import { advanceService } from '@/modules/advances/advance.service';
import { requireCsrf } from '@/modules/auth/csrf';
import { requireAuth } from '@/modules/auth/session';
import { jsonError, jsonOk, readJsonBody } from '@/modules/expenses/http';
import { parseReadQuery } from '@/modules/read-models/query';
import { assertFeatureEnabled } from '@/shared/contracts/feature-flags';
import { AdvanceListQuerySchema } from '@/shared/validation/p2-advance-schemas';

/**
 * GET /api/advances
 * Lists advances visible within the authenticated viewer's E15 role & branch scope.
 */
export async function GET(request: Request): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    assertFeatureEnabled('ADVANCES_ENABLED');
    const query = parseReadQuery(request, AdvanceListQuerySchema);
    const result = await advanceService.listAdvances(viewer, query);
    return jsonOk(result, 200);
  } catch (err) {
    return jsonError(err);
  }
}

/**
 * POST /api/advances
 * Creates a new DRAFT advance (`VOLUNTAR` in E15 scope) and returns `{ advance, overdueWarning }`.
 */
export async function POST(request: Request): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    requireCsrf(request);
    assertFeatureEnabled('ADVANCES_ENABLED');
    const rawBody = await readJsonBody(request);
    const result = await advanceService.createAdvance(viewer, rawBody);
    return jsonOk(result, 201);
  } catch (err) {
    return jsonError(err);
  }
}
