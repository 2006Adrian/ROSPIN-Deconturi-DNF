import type { NextResponse } from 'next/server';
import { attachmentService } from '@/modules/attachments/attachment.service';
import { readMultipartFormData } from '@/modules/attachments/schemas';
import { requireCsrf } from '@/modules/auth/csrf';
import { requireAuth } from '@/modules/auth/session';
import { jsonError, jsonOk } from '@/modules/expenses/http';

type RouteContext = {
  params: Promise<{ id: string; lineId: string }>;
};

/**
 * POST /api/expenses/:id/lines/:lineId/attachments
 * Uploads an attachment (JPEG/PNG/PDF) to an editable DRAFT/REJECTED expense line.
 * Enforces CSRF first, magic bytes + size limit, and server-side E01 sensitivity derivation.
 */
export async function POST(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    requireCsrf(request);
    const { viewer } = await requireAuth(request);
    const { id, lineId } = await context.params;
    const formData = await readMultipartFormData(request);
    const result = await attachmentService.upload(viewer, id, lineId, formData);
    return jsonOk(result, 201);
  } catch (err) {
    return jsonError(err);
  }
}
