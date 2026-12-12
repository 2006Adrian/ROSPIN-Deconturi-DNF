import type { NextResponse } from 'next/server';
import { requireCsrf } from '@/modules/auth/csrf';
import { requireAuth } from '@/modules/auth/session';
import { duplicateReviewService } from '@/modules/duplicates/duplicate-review.service';
import { jsonError, jsonOk, readJsonBody } from '@/modules/expenses/http';
import { assertFeatureEnabled } from '@/shared/contracts/feature-flags';

type RouteContext = {
  params: Promise<{ id: string }>;
};

/**
 * POST /api/duplicate-reviews/:id/resolve
 * Records a staff decision on a pair (`DUPLICATE_REVIEW_ENABLED`). Never changes the expense status.
 */
export async function POST(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    requireCsrf(request);
    assertFeatureEnabled('DUPLICATE_REVIEW_ENABLED');
    const { id } = await context.params;
    const rawBody = await readJsonBody(request);
    return jsonOk({ review: await duplicateReviewService.resolve(viewer, id, rawBody) });
  } catch (err) {
    return jsonError(err);
  }
}
