import { NextResponse } from 'next/server';
import { attachmentService } from '@/modules/attachments/attachment.service';
import { buildAttachmentDownloadHeaders } from '@/modules/attachments/file-validation';
import {
  parseDeleteAttachmentVersion,
  parseGetAttachmentQuery,
} from '@/modules/attachments/schemas';
import { requireCsrf } from '@/modules/auth/csrf';
import { requireAuth } from '@/modules/auth/session';
import { jsonError, jsonOk } from '@/modules/expenses/http';

type RouteContext = {
  params: Promise<{ id: string }>;
};

/**
 * GET /api/attachments/:id[?variant=original|redacted]
 * Serves attachment bytes strictly after session, RBAC, E15 branch scope, and E01 checks.
 */
export async function GET(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    const { id } = await context.params;
    const { variant } = parseGetAttachmentQuery(new URL(request.url).searchParams);
    const result = await attachmentService.download(viewer, id, variant);
    const headers = buildAttachmentDownloadHeaders({
      mimeType: result.mimeType,
      originalName: result.originalName,
      sizeBytes: result.bytes.length,
      isRedacted: result.isRedacted,
    });
    return new NextResponse(new Uint8Array(result.bytes), { status: 200, headers });
  } catch (err) {
    return jsonError(err);
  }
}

/**
 * DELETE /api/attachments/:id
 * Deletes an attachment from an author's editable DRAFT/REJECTED expense.
 */
export async function DELETE(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    requireCsrf(request);
    const { viewer } = await requireAuth(request);
    const { id } = await context.params;
    const expectedVersion = await parseDeleteAttachmentVersion(request);
    const result = await attachmentService.remove(viewer, id, expectedVersion);
    return jsonOk(result, 200);
  } catch (err) {
    return jsonError(err);
  }
}
