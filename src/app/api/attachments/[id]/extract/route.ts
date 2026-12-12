import type { NextResponse } from 'next/server';
import { requireCsrf } from '@/modules/auth/csrf';
import { requireAuth } from '@/modules/auth/session';
import { jsonError, jsonOk } from '@/modules/expenses/http';
import { receiptExtractionService } from '@/modules/ocr/extraction.service';
import { assertFeatureEnabled } from '@/shared/contracts/feature-flags';

type RouteContext = {
  params: Promise<{ id: string }>;
};

/**
 * POST /api/attachments/:id/extract
 * Returns advisory suggestions (`ReceiptExtractionV2`) read locally from an attachment the viewer may
 * open. It never changes the expense; on any error the form is filled in by hand.
 */
export async function POST(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    requireCsrf(request);
    assertFeatureEnabled('OCR_ENABLED');
    const { id } = await context.params;
    return jsonOk(await receiptExtractionService.extract(viewer, id));
  } catch (err) {
    return jsonError(err);
  }
}
