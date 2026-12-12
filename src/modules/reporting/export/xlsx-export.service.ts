import { Prisma, type PrismaClient } from '@prisma/client';
import { prisma } from '@/infrastructure/db/prisma';
import { auditService, type AuditService } from '@/modules/audit/audit.service';
import { assertCanExportReports } from '@/modules/auth/rbac';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import { assertFeatureEnabled, getFeatureFlags } from '@/shared/contracts/feature-flags';
import { REPORTING_TIMEZONE } from './bucharest-time';
import {
  buildAccountingWorkbookSheets,
  loadP2ReportingSnapshot,
  type P2ReportingFlags,
} from './p2-reporting.service';
import { parseCsvExportSearchParams } from './schemas';
import { writeAccountingWorkbook } from './xlsx';

export interface XlsxExportDeps {
  readonly db?: PrismaClient;
  readonly audit?: AuditService;
}

export async function exportAccountingWorkbook(
  viewer: AuthenticatedViewer,
  search: URLSearchParams,
  deps: XlsxExportDeps = {}
) {
  assertCanExportReports(viewer);
  assertFeatureEnabled('XLSX_EXPORT_ENABLED');
  const query = parseCsvExportSearchParams(search);
  const scopedBranches = assertCanExportReports(viewer, query.branch);
  const { ADVANCES_ENABLED, PROJECT_BUDGETS_ENABLED } = getFeatureFlags();
  const flags: P2ReportingFlags = { ADVANCES_ENABLED, PROJECT_BUDGETS_ENABLED };
  const db = deps.db ?? prisma;
  const audit = deps.audit ?? auditService;

  const snapshotData = await db.$transaction(
    async (tx) => loadP2ReportingSnapshot(tx, query, scopedBranches, flags),
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
  );

  const sheets = buildAccountingWorkbookSheets(snapshotData, flags);
  const workbook = writeAccountingWorkbook(sheets);

  await db.$transaction((tx) =>
    audit.log(tx, {
      actorId: viewer.id,
      action: 'decont.exported',
      entity: 'Report',
      entityId: `xlsx:${query.project ?? 'ALL'}:${query.month}${query.branch ? `:${query.branch}` : ''}`,
      details: {
        format: 'xlsx',
        month: query.month,
        project: query.project ?? null,
        scopedBranches: [...scopedBranches],
        rowCount: snapshotData.expenses.length,
        timezone: REPORTING_TIMEZONE,
        ...(ADVANCES_ENABLED
          ? {
              advancesCount: snapshotData.advances.length,
              settlementsCount: snapshotData.settlements.length,
              financialMovementsCount: snapshotData.financialMovements.length,
            }
          : {}),
        ...(PROJECT_BUDGETS_ENABLED
          ? {
              budgetsCount: snapshotData.budgets.length,
              budgetLedgerCount: snapshotData.budgetLedger.length,
            }
          : {}),
      },
    })
  );

  return { workbook, filename: `deconturi-${query.project ?? 'all'}-${query.month}.xlsx` };
}
