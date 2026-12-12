import { Prisma } from '@prisma/client';
import { prisma } from '@/infrastructure/db/prisma';
import { auditService } from '@/modules/audit/audit.service';
import { assertCanExportReports } from '@/modules/auth/rbac';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import { assertFeatureEnabled, getFeatureFlags } from '@/shared/contracts/feature-flags';
import {
  REPORTING_TIMEZONE,
  formatDateTimeInBucharest,
  getBucharestMonthBounds,
} from './bucharest-time';
import { paidExpensesForExport } from './csv-export.service';
import { parseCsvExportSearchParams } from './schemas';
import {
  workbookExchangeRate,
  workbookRon,
  workbookText,
  writeAccountingWorkbook,
  type WorkbookSheet,
} from './xlsx';

const date = (value: Date | null) => (value ? formatDateTimeInBucharest(value) : '');
const calendarDate = (value: Date | null) => value?.toISOString().slice(0, 10) ?? '';
const between = (value: Date | null, start: Date, end: Date) =>
  Boolean(value && value >= start && value < end);

export async function exportAccountingWorkbook(
  viewer: AuthenticatedViewer,
  search: URLSearchParams
) {
  assertCanExportReports(viewer);
  assertFeatureEnabled('XLSX_EXPORT_ENABLED');
  const query = parseCsvExportSearchParams(search);
  const scopedBranches = assertCanExportReports(viewer, query.branch);
  const { ADVANCES_ENABLED, PROJECT_BUDGETS_ENABLED } = getFeatureFlags();
  const { startUtc, endExclusiveUtc } = getBucharestMonthBounds(query.month);
  const { expenses, advances, budgets, snapshot } = await prisma.$transaction(
    async (tx) => {
      const snapshot = new Date();
      const expenses = await tx.expense.findMany({
        where: paidExpensesForExport(query, scopedBranches),
        select: {
          id: true,
          project: true,
          branch: true,
          status: true,
          totalMinor: true,
          paidAt: true,
          author: { select: { name: true } },
          lines: {
            select: {
              date: true,
              supplier: true,
              supplierCui: true,
              description: true,
              documentType: true,
              documentNumber: true,
              amountMinor: true,
              originalCurrency: true,
              originalAmountMinor: true,
              exchangeRateMicros: true,
              exchangeRateDate: true,
            },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          },
          ...(ADVANCES_ENABLED
            ? {
                advanceSettlements: {
                  where: { unlinkedAt: null, settledAt: { not: null } },
                  select: { dueToVolunteerMinor: true },
                  take: 1,
                },
              }
            : {}),
        },
        orderBy: [{ paidAt: 'asc' }, { id: 'asc' }],
      });
      const period = { gte: startUtc, lt: endExclusiveUtc };
      const advances = ADVANCES_ENABLED
        ? await tx.advance.findMany({
            where: {
              branch: { in: [...scopedBranches] },
              project: query.project,
              OR: [
                { issuedAt: period },
                { settledAt: period },
                {
                  settlements: {
                    some: { unlinkedAt: null, returnRecordedAt: period },
                  },
                },
              ],
            },
            select: {
              id: true,
              branch: true,
              project: true,
              issuedAt: true,
              issuedMinor: true,
              settledAt: true,
              settlements: {
                where: { unlinkedAt: null, settledAt: { not: null } },
                select: {
                  expenseId: true,
                  justifiedMinor: true,
                  dueToOrganizationMinor: true,
                  returnRecordedAt: true,
                },
                take: 1,
              },
            },
            orderBy: [{ issuedAt: 'asc' }, { id: 'asc' }],
          })
        : [];
      const monthStart = new Date(`${query.month}-01T00:00:00Z`);
      const nextMonth = new Date(monthStart);
      nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
      const budgets = PROJECT_BUDGETS_ENABLED
        ? await tx.projectBudget.findMany({
            where: {
              branch: { in: [...scopedBranches] },
              project: query.project ? { code: query.project } : undefined,
              periodStart: { lt: nextMonth },
              periodEnd: { gte: monthStart },
            },
            select: {
              branch: true,
              periodStart: true,
              periodEnd: true,
              limitMinor: true,
              project: { select: { code: true } },
              entries: {
                select: {
                  reservedDeltaMinor: true,
                  spentDeltaMinor: true,
                  advanceDeltaMinor: true,
                },
              },
            },
            orderBy: [{ branch: 'asc' }, { periodStart: 'asc' }, { id: 'asc' }],
          })
        : [];
      return { expenses, advances, budgets, snapshot };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
  );

  const sheets: WorkbookSheet[] = [
    {
      name: 'Expenses',
      rows: [
        [
          'expenseId',
          'project',
          'branch',
          'authorName',
          'paidAt',
          'grossRon',
          'status',
          ...(ADVANCES_ENABLED ? ['paidToVolunteerRon'] : []),
        ],
        ...expenses.map((row) => [
          row.id,
          workbookText(row.project),
          row.branch,
          workbookText(row.author.name),
          date(row.paidAt),
          workbookRon(row.totalMinor),
          row.status,
          ...(ADVANCES_ENABLED
            ? [workbookRon(row.advanceSettlements?.[0]?.dueToVolunteerMinor ?? row.totalMinor)]
            : []),
        ]),
      ],
    },
    {
      name: 'ExpenseLines',
      rows: [
        [
          'expenseId',
          'documentDate',
          'supplier',
          'documentType',
          'documentNumber',
          'amountRon',
          'supplierCui',
          'description',
          'originalCurrency',
          'originalAmount',
          'exchangeRate',
          'exchangeRateDate',
        ],
        ...expenses.flatMap((expense) =>
          expense.lines.map((line) => [
            expense.id,
            calendarDate(line.date),
            workbookText(line.supplier),
            line.documentType,
            workbookText(line.documentNumber),
            line.amountMinor === null ? null : workbookRon(line.amountMinor),
            workbookText(line.supplierCui),
            workbookText(line.description),
            workbookText(line.originalCurrency),
            line.originalAmountMinor === null ? null : workbookRon(line.originalAmountMinor),
            line.exchangeRateMicros === null ? null : workbookExchangeRate(line.exchangeRateMicros),
            calendarDate(line.exchangeRateDate),
          ])
        ),
      ],
    },
    {
      name: 'Definitions',
      rows: [
        ['Term', 'Definition'],
        ['Snapshot (UTC)', snapshot.toISOString()],
        ['Reference month', query.month],
        ['Timezone', REPORTING_TIMEZONE],
        ['Currency', 'RON'],
        [
          'Expenses',
          'PAID expenses by paidAt; grossRon is an expense total, not a cash-flow total.',
        ],
        [
          'Cash flow',
          'paidToVolunteerRon plus issuedInMonthRon minus returnedInMonthRon. Never add grossRon to these cash movements.',
        ],
        [
          'Budget balance',
          'Budget periods intersecting the month, as of snapshot: available = limit - reserved - spent - outstanding advances.',
        ],
      ],
    },
  ];
  if (ADVANCES_ENABLED)
    sheets.push({
      name: 'Advances',
      rows: [
        [
          'advanceId',
          'project',
          'branch',
          'issuedAt',
          'settledAt',
          'expenseId',
          'justifiedRon',
          'issuedInMonthRon',
          'returnedInMonthRon',
        ],
        ...advances.map((row) => {
          const settlement = row.settlements[0];
          return [
            row.id,
            workbookText(row.project),
            row.branch,
            date(row.issuedAt),
            date(row.settledAt),
            settlement?.expenseId ?? '',
            settlement?.justifiedMinor == null ? null : workbookRon(settlement.justifiedMinor),
            workbookRon(
              between(row.issuedAt, startUtc, endExclusiveUtc) ? (row.issuedMinor ?? 0) : 0
            ),
            workbookRon(
              between(settlement?.returnRecordedAt ?? null, startUtc, endExclusiveUtc)
                ? (settlement?.dueToOrganizationMinor ?? 0)
                : 0
            ),
          ];
        }),
      ],
    });
  if (PROJECT_BUDGETS_ENABLED)
    sheets.push({
      name: 'Budgets',
      rows: [
        [
          'project',
          'branch',
          'periodStart',
          'periodEnd',
          'limitRon',
          'reservedRon',
          'spentRon',
          'advanceRon',
          'availableRon',
        ],
        ...budgets.map((row) => {
          let reserved = 0n,
            spent = 0n,
            outstanding = 0n;
          for (const entry of row.entries) {
            reserved += BigInt(entry.reservedDeltaMinor);
            spent += BigInt(entry.spentDeltaMinor);
            outstanding += BigInt(entry.advanceDeltaMinor);
          }
          const limit = BigInt(row.limitMinor);
          return [
            workbookText(row.project.code),
            row.branch,
            calendarDate(row.periodStart),
            calendarDate(row.periodEnd),
            ...[limit, reserved, spent, outstanding, limit - reserved - spent - outstanding].map(
              workbookRon
            ),
          ];
        }),
      ],
    });
  const workbook = writeAccountingWorkbook(sheets);
  await prisma.$transaction((tx) =>
    auditService.log(tx, {
      actorId: viewer.id,
      action: 'decont.exported',
      entity: 'Report',
      entityId: `xlsx:${query.project ?? 'ALL'}:${query.month}${query.branch ? `:${query.branch}` : ''}`,
      details: {
        format: 'xlsx',
        month: query.month,
        project: query.project ?? null,
        scopedBranches: [...scopedBranches],
        rowCount: expenses.length,
        timezone: REPORTING_TIMEZONE,
      },
    })
  );
  return { workbook, filename: `deconturi-${query.project ?? 'all'}-${query.month}.xlsx` };
}
