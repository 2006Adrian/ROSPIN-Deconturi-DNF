/**
 * Monthly CSV accounting export service (Issue #12 / G0-07).
 *
 * Enforces:
 * - [PDF] pp. 7–8 (`AC-2` paid expense in monthly export, `AC-4` no IBAN leak)
 * - [V1] §§8, 9, 10 (`status = PAID`, `paidAt` in `Europe/Bucharest`, atomic `AuditLog`)
 * - [DECISION] E07, E14, E15 (`assertCanExportReports` FINANCIAR-only + branch scope, IBAN omitted)
 */

import { ExpenseStatus, type Branch, type Prisma, type PrismaClient } from '@prisma/client';
import { prisma } from '@/infrastructure/db/prisma';
import { auditService, type AuditService } from '@/modules/audit/audit.service';
import { assertCanExportReports } from '@/modules/auth/rbac';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import { formatMinorToRon } from '@/modules/expenses/money';
import {
  REPORTING_TIMEZONE,
  formatDateTimeInBucharest,
  getBucharestMonthBounds,
} from './bucharest-time';
import { serializeCsv } from './csv';
import { parseCsvExportQuery, parseCsvExportSearchParams, type CsvExportQuery } from './schemas';

export const CSV_EXPORT_HEADERS = [
  'expenseId',
  'project',
  'branch',
  'authorName',
  'paidAt',
  'totalRon',
  'status',
] as const;

export interface CsvExportResult {
  readonly csv: string;
  readonly rowCount: number;
  readonly month: string;
  readonly project: string | null;
  readonly scopedBranches: readonly Branch[];
  readonly filename: string;
}

export interface CsvExportServiceDeps {
  readonly db?: PrismaClient;
  readonly audit?: AuditService;
}

export function paidExpensesForExport(
  query: CsvExportQuery,
  scopedBranches: readonly Branch[]
): Prisma.ExpenseWhereInput {
  const { startUtc, endExclusiveUtc } = getBucharestMonthBounds(query.month);
  return {
    status: ExpenseStatus.PAID,
    branch: { in: [...scopedBranches] },
    paidAt: { gte: startUtc, lt: endExclusiveUtc },
    ...(query.project !== undefined ? { project: query.project } : {}),
  };
}

function buildReportAuditEntityId(query: CsvExportQuery): string {
  const projectKey = query.project ?? 'ALL';
  return query.branch
    ? `csv:${projectKey}:${query.month}:${query.branch}`
    : `csv:${projectKey}:${query.month}`;
}

function buildCsvFilename(query: CsvExportQuery): string {
  const projectSegment = query.project ?? 'all';
  return `deconturi-${projectSegment}-${query.month}.csv`;
}

export class CsvExportService {
  private readonly db: PrismaClient;
  private readonly audit: AuditService;

  constructor(deps: CsvExportServiceDeps = {}) {
    this.db = deps.db ?? prisma;
    this.audit = deps.audit ?? auditService;
  }

  /**
   * Authorizes FINANCIAR + branch scope, validates query filters, queries `PAID` expenses
   * by `paidAt` in `Europe/Bucharest`, writes `decont.exported` AuditLog atomically in the same
   * transaction, and serializes RFC 4180 formula-safe CSV without any IBAN column.
   */
  async exportCsv(
    viewer: AuthenticatedViewer,
    rawQuery: URLSearchParams | unknown
  ): Promise<CsvExportResult> {
    // Verify FINANCIAR role before exposing query validation details to unauthorized callers
    assertCanExportReports(viewer);

    const query =
      rawQuery instanceof URLSearchParams
        ? parseCsvExportSearchParams(rawQuery)
        : parseCsvExportQuery(rawQuery);

    const scopedBranches = assertCanExportReports(viewer, query.branch);
    const where = paidExpensesForExport(query, scopedBranches);

    const expenses = await this.db.$transaction(async (tx) => {
      // Never select `iban` so full IBAN cannot enter export memory or audit paths (AC-4 / E07)
      const rows = await tx.expense.findMany({
        where,
        select: {
          id: true,
          project: true,
          branch: true,
          status: true,
          totalMinor: true,
          paidAt: true,
          author: {
            select: {
              name: true,
            },
          },
        },
        orderBy: [{ paidAt: 'asc' }, { id: 'asc' }],
      });

      await this.audit.log(tx, {
        actorId: viewer.id,
        action: 'decont.exported',
        entity: 'Report',
        entityId: buildReportAuditEntityId(query),
        details: {
          format: 'csv',
          month: query.month,
          project: query.project ?? null,
          scopedBranches: [...scopedBranches],
          rowCount: rows.length,
          timezone: REPORTING_TIMEZONE,
        },
      });

      return rows;
    });

    const csvRows = expenses.map((row) => [
      row.id,
      row.project ?? '',
      row.branch,
      row.author.name,
      row.paidAt ? formatDateTimeInBucharest(row.paidAt) : '',
      formatMinorToRon(row.totalMinor),
      row.status,
    ]);

    return {
      csv: serializeCsv(CSV_EXPORT_HEADERS, csvRows),
      rowCount: expenses.length,
      month: query.month,
      project: query.project ?? null,
      scopedBranches,
      filename: buildCsvFilename(query),
    };
  }
}

export const csvExportService = new CsvExportService();
