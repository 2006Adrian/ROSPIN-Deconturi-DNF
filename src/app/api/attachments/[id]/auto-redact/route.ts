import type { NextResponse } from 'next/server';
import { attachmentService } from '@/modules/attachments/attachment.service';
import { requireCsrf } from '@/modules/auth/csrf';
import { requireAuth } from '@/modules/auth/session';
import { jsonError, jsonOk } from '@/modules/expenses/http';
import { assertFeatureEnabled } from '@/shared/contracts/feature-flags';

type RouteContext = {
  params: Promise<{ id: string }>;
};

/**
 * POST /api/attachments/:id/auto-redact
 * Runs local OCR/PDFium sensitive-data detection & irreversible redaction on an existing
 * attachment, gated by `AUTO_REDACTION_ENABLED`.
 */
export async function POST(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    requireCsrf(request);
    assertFeatureEnabled('AUTO_REDACTION_ENABLED');
    const { id } = await context.params;
    const result = await attachmentService.autoRedact(viewer, id);
    return jsonOk(result, 200);
  } catch (err) {
    return jsonError(err);
  }
}
