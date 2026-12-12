import type { NextResponse } from 'next/server';
import { attachmentService } from '@/modules/attachments/attachment.service';
import { readMultipartFormData } from '@/modules/attachments/schemas';
import { requireCsrf } from '@/modules/auth/csrf';
import { requireAuth } from '@/modules/auth/session';
import { jsonError, jsonOk } from '@/modules/expenses/http';

type RouteContext = {
  params: Promise<{ id: string }>;
};

/**
 * POST /api/attachments/:id/redacted
 * Allows scoped FINANCIAR to upload and verify (`verifyRedaction=true`) a redacted copy
 * for non-finance viewers (E01).
 */
export async function POST(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    requireCsrf(request);
    const { viewer } = await requireAuth(request);
    const { id } = await context.params;
    const formData = await readMultipartFormData(request);
    const result = await attachmentService.uploadRedacted(viewer, id, formData);
    return jsonOk(result, 200);
  } catch (err) {
    return jsonError(err);
  }
}
