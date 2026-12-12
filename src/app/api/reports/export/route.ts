import { NextResponse } from 'next/server';
import { requireAuth } from '@/modules/auth/session';
import { csvExportService } from '@/modules/reporting/export';
import { AppError, toErrorResponse } from '@/shared/contracts/errors';
import { noStoreHeaders } from '@/shared/privacy/iban-mask';

/**
 * GET /api/reports/export?project=...&month=YYYY-MM
 *
 * Streams RFC 4180 formula-safe CSV of `PAID` expenses filtered by month (`Europe/Bucharest` `paidAt`),
 * optional G0 project code, and optional branch intersected with `FINANCIAR` E15 branch scope.
 * Never includes IBAN columns (AC-4 / E07) and records `decont.exported` in `AuditLog` atomically.
 */
export async function GET(request: Request): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    const result = await csvExportService.exportCsv(viewer, new URL(request.url).searchParams);

    return new NextResponse(result.csv, {
      status: 200,
      headers: noStoreHeaders({
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${result.filename}"`,
        'X-Content-Type-Options': 'nosniff',
      }),
    });
  } catch (err) {
    if (!(err instanceof AppError)) {
      const errorName = err instanceof Error ? err.name : 'UnknownError';
      console.error(`[reports-export-api] Unexpected error: ${errorName}`);
    }
    const { status, body } = toErrorResponse(err);
    return NextResponse.json(body, { status, headers: noStoreHeaders() });
  }
}
