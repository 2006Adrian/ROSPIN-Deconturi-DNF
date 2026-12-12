import type { NextResponse } from 'next/server';
import { requireAuth } from '@/modules/auth/session';
import { duplicateReviewService } from '@/modules/duplicates/duplicate-review.service';
import { jsonError, jsonOk } from '@/modules/expenses/http';
import { assertFeatureEnabled } from '@/shared/contracts/feature-flags';

type RouteContext = {
  params: Promise<{ id: string }>;
};

/**
 * GET /api/expenses/:id/duplicate-reviews
 * Duplicate warnings within the viewer's scope (`DUPLICATE_REVIEW_ENABLED`). Evaluates on read and stores
 * the derived result; repeating the request changes nothing.
 */
export async function GET(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    assertFeatureEnabled('DUPLICATE_REVIEW_ENABLED');
    const { id } = await context.params;
    return jsonOk(await duplicateReviewService.listForExpense(viewer, id));
  } catch (err) {
    return jsonError(err);
  }
}
