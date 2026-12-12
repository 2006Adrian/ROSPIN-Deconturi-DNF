import type { NextResponse } from 'next/server';
import { attachmentService } from '@/modules/attachments/attachment.service';
import { requireCsrf } from '@/modules/auth/csrf';
import { requireAuth } from '@/modules/auth/session';
import { jsonError, jsonOk, readJsonBody } from '@/modules/expenses/http';

type RouteContext = {
  params: Promise<{ id: string }>;
};

/**
 * PATCH /api/attachments/:id/classification
 * Allows scoped FINANCIAR to escalate to RESTRICTED_SENSITIVE (no auto-downgrade),
 * or author in DRAFT/REJECTED to re-attest UNCLASSIFIED -> STANDARD via explicit confirmation.
 */
export async function PATCH(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    requireCsrf(request);
    const { viewer } = await requireAuth(request);
    const { id } = await context.params;
    const rawBody = await readJsonBody(request);
    const result = await attachmentService.updateClassification(viewer, id, rawBody);
    return jsonOk(result, 200);
  } catch (err) {
    return jsonError(err);
  }
}
