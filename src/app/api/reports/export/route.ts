import { NextResponse } from 'next/server';
import { requireAuth } from '@/modules/auth/session';
import { assertCanExportReports } from '@/modules/auth/rbac';
import { csvExportService } from '@/modules/reporting/export';
import { exportAccountingWorkbook } from '@/modules/reporting/export/xlsx-export.service';
import { AppError, ERROR_CODES, toErrorResponse } from '@/shared/contracts/errors';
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
    assertCanExportReports(viewer);
    const search = new URL(request.url).searchParams;
    const formats = search.getAll('format');
    const format = formats[0] ?? 'csv';
    if (formats.length > 1 || (format !== 'csv' && format !== 'xlsx')) {
      throw new AppError(400, ERROR_CODES.INVALID_QUERY, 'Format de export invalid.');
    }
    search.delete('format');
    if (format === 'xlsx') {
      const { workbook, filename } = await exportAccountingWorkbook(viewer, search);
      return new NextResponse(workbook, {
        headers: noStoreHeaders({
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="${filename}"`,
          'X-Content-Type-Options': 'nosniff',
        }),
      });
    }
    const result = await csvExportService.exportCsv(viewer, search);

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
