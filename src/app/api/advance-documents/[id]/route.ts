import { NextResponse } from 'next/server';
import { requireAuth } from '@/modules/auth/session';
import { jsonError } from '@/modules/expenses/http';
import {
  advancePdfDocumentService,
  parseDownloadAdvanceDocumentQuery,
} from '@/modules/reporting/pdf/advance-pdf-document.service';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import { assertFeatureEnabled } from '@/shared/contracts/feature-flags';
import { noStoreHeaders } from '@/shared/privacy/iban-mask';
import { AdvanceIdParamsSchema } from '@/shared/validation/p2-advance-schemas';

type RouteContext = {
  params: Promise<{ id: string }>;
};

function parseDocumentId(raw: { id: string }): string {
  const parsed = AdvanceIdParamsSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(400, ERROR_CODES.INVALID_QUERY, 'ID document de avans invalid.', {
      issues: parsed.error.issues,
    });
  }
  return parsed.data.id;
}

/**
 * GET /api/advance-documents/:id?variant=full|redacted&revision=N
 * Streams archived byte-exact Advance PDF bytes from PostgreSQL `bytea`.
 * Auth -> Feature Flag (`ADVANCES_ENABLED`) -> RBAC (`assertCanViewAdvance`, `variant=full` FINANCIAR-only).
 */
export async function GET(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    assertFeatureEnabled('ADVANCES_ENABLED');
    const id = parseDocumentId(await context.params);
    const query = parseDownloadAdvanceDocumentQuery(new URL(request.url).searchParams);
    const result = await advancePdfDocumentService.downloadById(viewer, id, query);

    return new NextResponse(Buffer.from(result.bytes), {
      status: 200,
      headers: noStoreHeaders({
        'Content-Type': result.contentType,
        'Content-Disposition': `attachment; filename="${result.filename}"`,
        'Content-Length': String(result.bytes.byteLength),
        'X-Content-Type-Options': 'nosniff',
        'X-Document-Number': result.documentNumber,
        'X-Document-Revision': String(result.revision),
        'X-Document-Kind': result.kind,
        'X-Document-Lifecycle': result.lifecycleStatus,
      }),
    });
  } catch (err) {
    return jsonError(err);
  }
}
