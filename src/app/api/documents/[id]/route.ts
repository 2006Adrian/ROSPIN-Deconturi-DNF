import { NextResponse } from 'next/server';
import { requireAuth } from '@/modules/auth/session';
import { jsonError } from '@/modules/expenses/http';
import { parseDownloadDocumentQuery, pdfDocumentService } from '@/modules/reporting/pdf';
import { noStoreHeaders } from '@/shared/privacy/iban-mask';

type RouteContext = {
  params: Promise<{ id: string }>;
};

/**
 * GET /api/documents/:id?variant=full|redacted&revision=N&current=true
 * Serves archived PDF bytes from PostgreSQL `bytea` (`E05`, `E07`, `E10`, `AC-4`).
 * - `full` variant: strictly scoped FINANCIAR only.
 * - `redacted` variant: masked IBAN; accessible to authorized non-finance viewers when E01 allows.
 * - `VOIDED` documents: FINANCIAR only, with visible VOIDED watermark, never presented as current.
 */
export async function GET(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    const { id } = await context.params;
    const query = parseDownloadDocumentQuery(new URL(request.url).searchParams);
    const result = await pdfDocumentService.downloadById(viewer, id, query);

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
