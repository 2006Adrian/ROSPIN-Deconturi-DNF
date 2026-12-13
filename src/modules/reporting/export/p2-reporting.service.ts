/**
 * P2 Financial Operations Reporting & XLSX Three-Perspective Workbook Builders (#100 / P2-10, ADR-0005 §6).
 *
 * Enforces:
 * - G0/G2 parity: when PROJECT_BUDGETS_ENABLED=false AND ADVANCES_ENABLED=false, outputs ONLY
 *   `Expenses`, `ExpenseLines`, and `Definitions` with identical columns and definitions.
 * - Perspective 1 (`Expenses`, `ExpenseLines`): Gross justified expenditure (`PAID` by `paidAt`
 *   in `Europe/Bucharest`). `Expense.totalMinor` (`grossRon`) is NEVER replaced by net.
 * - Perspective 2 (`Advances`, `Settlements`, `FinancialMovements` when `ADVANCES_ENABLED=true`):
 *   Transaction-date (`transactionDate`) external cash transfers. Scenario 2 (`E == A`) appears in
 *   `Settlements` as `ZERO_DIFFERENCE` without fabricating a `FinancialMovements` row.
 * - Perspective 3 (`Budgets`, `BudgetLedger` when `PROJECT_BUDGETS_ENABLED=true`):
 *   Scoped `ProjectBudget` balances (`B - R - S - A`, honest negatives) and append-only `BudgetEntry` rows.
 * - Security: formula-injection neutralization via `workbookText`, zero IBAN columns/leaks, E15 scope.
 */

import {
  FinancialMovementType,
  type AdvanceSettlementMode,
  type AdvanceStatus,
  type Branch,
  type BudgetEntryKind,
  type BudgetEntrySourceType,
  type DocumentType,
  type ExpenseStatus,
  type Prisma,
} from '@prisma/client';
import { P2_OPERATIONAL_DOCUMENT_DISCLAIMER_RO } from '@/shared/contracts/p2-contracts';
import { deriveSettlementScenario } from '@/shared/dto/advance-dto';
import {
  REPORTING_TIMEZONE,
  formatDateTimeInBucharest,
  getBucharestMonthBounds,
} from './bucharest-time';
import { paidExpensesForExport } from './csv-export.service';
import type { CsvExportQuery } from './schemas';
import {
  workbookExchangeRate,
  workbookRon,
  workbookText,
  type ExportCell,
  type WorkbookSheet,
} from './xlsx';

export interface P2ReportingFlags {
  readonly ADVANCES_ENABLED: boolean;
  readonly PROJECT_BUDGETS_ENABLED: boolean;
}

export interface ReportingExpenseLineRow {
  readonly date: Date | null;
  readonly supplier: string | null;
  readonly supplierCui: string | null;
  readonly description: string | null;
  readonly documentType: DocumentType | null;
  readonly documentNumber: string | null;
  readonly amountMinor: number | null;
  readonly originalCurrency: string | null;
  readonly originalAmountMinor: number | null;
  readonly exchangeRateMicros: number | null;
  readonly exchangeRateDate: Date | null;
}

export interface ReportingExpenseRow {
  readonly id: string;
  readonly project: string | null;
  readonly branch: Branch;
  readonly status: ExpenseStatus;
  readonly totalMinor: number;
  readonly paidAt: Date | null;
  readonly author: { readonly name: string };
  readonly lines: readonly ReportingExpenseLineRow[];
  readonly advanceSettlements?: ReadonlyArray<{
    readonly issuedMinor: number | null;
    readonly justifiedMinor: number | null;
    readonly dueToVolunteerMinor: number | null;
    readonly dueToOrganizationMinor: number | null;
  }>;
}

export interface ReportingAdvanceRow {
  readonly id: string;
  readonly project: string;
  readonly branch: Branch;
  readonly status: AdvanceStatus;
  readonly purpose: string;
  readonly issuedMinor: number | null;
  readonly issuedAt: Date | null;
  readonly issuedTransactionDate: Date | null;
  readonly settlementDueDate: Date | null;
  readonly issuedReference: string | null;
  readonly settledAt: Date | null;
  readonly author: { readonly name: string };
  readonly settlements: ReadonlyArray<{
    readonly expenseId: string | null;
    readonly mode: AdvanceSettlementMode;
    readonly justifiedMinor: number | null;
    readonly dueToOrganizationMinor: number | null;
    readonly returnRecordedAt: Date | null;
    readonly reconciliationTransactionDate: Date | null;
  }>;
  readonly financialMovements: ReadonlyArray<{
    readonly movementType: FinancialMovementType;
    readonly amountMinor: number;
    readonly transactionDate: Date;
  }>;
}

export interface ReportingSettlementRow {
  readonly id: string;
  readonly advanceId: string;
  readonly expenseId: string | null;
  readonly mode: AdvanceSettlementMode;
  readonly issuedMinor: number | null;
  readonly justifiedMinor: number | null;
  readonly dueToVolunteerMinor: number | null;
  readonly dueToOrganizationMinor: number | null;
  readonly settledAt: Date | null;
  readonly reconciliationTransactionDate: Date | null;
  readonly reconciliationReference: string | null;
  readonly reconciliationNote: string | null;
  readonly advance: {
    readonly project: string;
    readonly branch: Branch;
  };
  readonly reconciliationConfirmedBy: { readonly name: string } | null;
}

export interface ReportingFinancialMovementRow {
  readonly id: string;
  readonly movementType: FinancialMovementType;
  readonly advanceId: string;
  readonly expenseId: string | null;
  readonly settlementId: string | null;
  readonly branch: Branch;
  readonly project: string;
  readonly amountMinor: number;
  readonly transactionDate: Date;
  readonly recordedAt: Date;
  readonly reference: string;
  readonly confirmedBy: { readonly name: string };
}

export interface ReportingBudgetRow {
  readonly id: string;
  readonly branch: Branch;
  readonly periodStart: Date;
  readonly periodEnd: Date;
  readonly limitMinor: number;
  readonly authorizationRef: string | null;
  readonly project: { readonly code: string };
  readonly entries: ReadonlyArray<{
    readonly reservedDeltaMinor: number;
    readonly spentDeltaMinor: number;
    readonly advanceDeltaMinor: number;
  }>;
}

export interface ReportingBudgetLedgerRow {
  readonly id: string;
  readonly budgetId: string;
  readonly sourceType: BudgetEntrySourceType;
  readonly sourceId: string;
  readonly sourceVersion: number;
  readonly kind: BudgetEntryKind;
  readonly reservedDeltaMinor: number;
  readonly spentDeltaMinor: number;
  readonly advanceDeltaMinor: number;
  readonly idempotencyKey: string;
  readonly createdAt: Date;
  readonly actor: { readonly name: string };
  readonly budget: {
    readonly branch: Branch;
    readonly project: { readonly code: string };
  };
}

export interface P2ReportingSnapshot {
  readonly month: string;
  readonly snapshot: Date;
  readonly expenses: readonly ReportingExpenseRow[];
  readonly advances: readonly ReportingAdvanceRow[];
  readonly settlements: readonly ReportingSettlementRow[];
  readonly financialMovements: readonly ReportingFinancialMovementRow[];
  readonly budgets: readonly ReportingBudgetRow[];
  readonly budgetLedger: readonly ReportingBudgetLedgerRow[];
}

export function getMonthCalendarBounds(yearMonth: string): {
  readonly monthStartDate: Date;
  readonly nextMonthDate: Date;
} {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(yearMonth);
  if (!match) {
    throw new Error(`Invalid YYYY-MM month string: ${yearMonth}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  return {
    monthStartDate: new Date(Date.UTC(year, month - 1, 1)),
    nextMonthDate: new Date(Date.UTC(year, month, 1)),
  };
}

const formatBucharestDate = (value: Date | null | undefined): string =>
  value ? formatDateTimeInBucharest(value) : '';

const formatIsoCalendarDate = (value: Date | null | undefined): string =>
  value ? value.toISOString().slice(0, 10) : '';

const isDateInRange = (
  value: Date | null | undefined,
  startInclusive: Date,
  endExclusive: Date
): boolean => Boolean(value && value >= startInclusive && value < endExclusive);

function movementDirection(type: FinancialMovementType): 'OUTFLOW' | 'INFLOW' {
  switch (type) {
    case FinancialMovementType.ADVANCE_ISSUED:
    case FinancialMovementType.ADVANCE_ADDITIONAL_REIMBURSEMENT:
      return 'OUTFLOW';
    case FinancialMovementType.ADVANCE_SURPLUS_RETURN:
    case FinancialMovementType.ADVANCE_FULL_RETURN:
      return 'INFLOW';
  }
}

/**
 * Loads all scoped reporting rows inside a single repeatable-read transaction snapshot.
 * Never selects `Expense.iban` so full IBANs cannot enter reporting memory (AC-4 / E07).
 */
export async function loadP2ReportingSnapshot(
  tx: Prisma.TransactionClient,
  query: CsvExportQuery,
  scopedBranches: readonly Branch[],
  flags: P2ReportingFlags
): Promise<P2ReportingSnapshot> {
  const snapshot = new Date();
  const { startUtc, endExclusiveUtc } = getBucharestMonthBounds(query.month);
  const { monthStartDate, nextMonthDate } = getMonthCalendarBounds(query.month);
  const branchFilter = { in: [...scopedBranches] };
  const utcPeriod = { gte: startUtc, lt: endExclusiveUtc };
  const datePeriod = { gte: monthStartDate, lt: nextMonthDate };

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
      ...(flags.ADVANCES_ENABLED
        ? {
            advanceSettlements: {
              where: { unlinkedAt: null, settledAt: { not: null } },
              select: {
                issuedMinor: true,
                justifiedMinor: true,
                dueToVolunteerMinor: true,
                dueToOrganizationMinor: true,
              },
              take: 1,
            },
          }
        : {}),
    },
    orderBy: [{ paidAt: 'asc' }, { id: 'asc' }],
  });

  const settlementPeriodWhere: Prisma.AdvanceSettlementWhereInput = {
    OR: [
      { reconciliationTransactionDate: datePeriod },
      { reconciliationTransactionDate: null, settledAt: utcPeriod },
    ],
  };

  const advances: ReportingAdvanceRow[] = flags.ADVANCES_ENABLED
    ? await tx.advance.findMany({
        where: {
          branch: branchFilter,
          ...(query.project ? { project: query.project } : {}),
          OR: [
            { issuedTransactionDate: datePeriod },
            { issuedTransactionDate: null, issuedAt: utcPeriod },
            {
              settlements: {
                some: {
                  unlinkedAt: null,
                  settledAt: { not: null },
                  ...settlementPeriodWhere,
                },
              },
            },
            {
              financialMovements: {
                some: { transactionDate: datePeriod },
              },
            },
          ],
        },
        select: {
          id: true,
          project: true,
          branch: true,
          status: true,
          purpose: true,
          issuedMinor: true,
          issuedAt: true,
          issuedTransactionDate: true,
          settlementDueDate: true,
          issuedReference: true,
          settledAt: true,
          author: { select: { name: true } },
          settlements: {
            where: { unlinkedAt: null, settledAt: { not: null } },
            select: {
              expenseId: true,
              mode: true,
              justifiedMinor: true,
              dueToOrganizationMinor: true,
              returnRecordedAt: true,
              reconciliationTransactionDate: true,
            },
            take: 1,
          },
          financialMovements: {
            where: { transactionDate: datePeriod },
            select: {
              movementType: true,
              amountMinor: true,
              transactionDate: true,
            },
            orderBy: [{ transactionDate: 'asc' }, { recordedAt: 'asc' }, { id: 'asc' }],
          },
        },
        orderBy: [{ issuedTransactionDate: 'asc' }, { issuedAt: 'asc' }, { id: 'asc' }],
      })
    : [];

  const settlements: ReportingSettlementRow[] = flags.ADVANCES_ENABLED
    ? await tx.advanceSettlement.findMany({
        where: {
          unlinkedAt: null,
          settledAt: { not: null },
          advance: {
            branch: branchFilter,
            ...(query.project ? { project: query.project } : {}),
          },
          ...settlementPeriodWhere,
        },
        select: {
          id: true,
          advanceId: true,
          expenseId: true,
          mode: true,
          issuedMinor: true,
          justifiedMinor: true,
          dueToVolunteerMinor: true,
          dueToOrganizationMinor: true,
          settledAt: true,
          reconciliationTransactionDate: true,
          reconciliationReference: true,
          reconciliationNote: true,
          advance: { select: { project: true, branch: true } },
          reconciliationConfirmedBy: { select: { name: true } },
        },
        orderBy: [{ settledAt: 'asc' }, { id: 'asc' }],
      })
    : [];

  const financialMovements: ReportingFinancialMovementRow[] = flags.ADVANCES_ENABLED
    ? await tx.financialMovement.findMany({
        where: {
          branch: branchFilter,
          ...(query.project ? { project: query.project } : {}),
          transactionDate: datePeriod,
        },
        select: {
          id: true,
          movementType: true,
          advanceId: true,
          expenseId: true,
          settlementId: true,
          branch: true,
          project: true,
          amountMinor: true,
          transactionDate: true,
          recordedAt: true,
          reference: true,
          confirmedBy: { select: { name: true } },
        },
        orderBy: [{ transactionDate: 'asc' }, { recordedAt: 'asc' }, { id: 'asc' }],
      })
    : [];

  const budgetScopeWhere: Prisma.ProjectBudgetWhereInput = {
    branch: branchFilter,
    project: query.project ? { code: query.project } : undefined,
    periodStart: { lt: nextMonthDate },
    periodEnd: { gte: monthStartDate },
  };

  const budgets: ReportingBudgetRow[] = flags.PROJECT_BUDGETS_ENABLED
    ? await tx.projectBudget.findMany({
        where: budgetScopeWhere,
        select: {
          id: true,
          branch: true,
          periodStart: true,
          periodEnd: true,
          limitMinor: true,
          authorizationRef: true,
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

  const budgetLedger: ReportingBudgetLedgerRow[] = flags.PROJECT_BUDGETS_ENABLED
    ? await tx.budgetEntry.findMany({
        where: { budget: budgetScopeWhere },
        select: {
          id: true,
          budgetId: true,
          sourceType: true,
          sourceId: true,
          sourceVersion: true,
          kind: true,
          reservedDeltaMinor: true,
          spentDeltaMinor: true,
          advanceDeltaMinor: true,
          idempotencyKey: true,
          createdAt: true,
          actor: { select: { name: true } },
          budget: {
            select: {
              branch: true,
              project: { select: { code: true } },
            },
          },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      })
    : [];

  return {
    month: query.month,
    snapshot,
    expenses,
    advances,
    settlements,
    financialMovements,
    budgets,
    budgetLedger,
  };
}

/**
 * Pure sheet builder converting a reporting snapshot and feature flags into XLSX sheets.
 * Preserves 100% G0/G2 sheet structure & definitions when both P2 flags are `false`.
 */
export function buildAccountingWorkbookSheets(
  data: P2ReportingSnapshot,
  flags: P2ReportingFlags
): WorkbookSheet[] {
  const { startUtc, endExclusiveUtc } = getBucharestMonthBounds(data.month);
  const { monthStartDate, nextMonthDate } = getMonthCalendarBounds(data.month);
  const anyP2Enabled = flags.ADVANCES_ENABLED || flags.PROJECT_BUDGETS_ENABLED;

  const expenseHeader: ExportCell[] = [
    'expenseId',
    'project',
    'branch',
    'authorName',
    'paidAt',
    'grossRon',
    'status',
    ...(flags.ADVANCES_ENABLED
      ? ['advanceIssuedRon', 'paidToVolunteerRon', 'dueToOrganizationRon']
      : []),
  ];

  const expenseRows: ExportCell[][] = data.expenses.map((row) => {
    const settlement = row.advanceSettlements?.[0];
    const baseRow: ExportCell[] = [
      row.id,
      workbookText(row.project),
      row.branch,
      workbookText(row.author.name),
      formatBucharestDate(row.paidAt),
      workbookRon(row.totalMinor),
      row.status,
    ];
    if (!flags.ADVANCES_ENABLED) {
      return baseRow;
    }
    const advanceIssuedMinor = settlement?.issuedMinor ?? 0;
    const paidToVolunteerMinor = settlement
      ? (settlement.dueToVolunteerMinor ?? 0)
      : row.totalMinor;
    const dueToOrganizationMinor = settlement?.dueToOrganizationMinor ?? 0;
    return [
      ...baseRow,
      workbookRon(advanceIssuedMinor),
      workbookRon(paidToVolunteerMinor),
      workbookRon(dueToOrganizationMinor),
    ];
  });

  const expenseLineRows: ExportCell[][] = [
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
    ...data.expenses.flatMap((expense) =>
      expense.lines.map((line) => [
        expense.id,
        formatIsoCalendarDate(line.date),
        workbookText(line.supplier),
        line.documentType,
        workbookText(line.documentNumber),
        line.amountMinor === null ? null : workbookRon(line.amountMinor),
        workbookText(line.supplierCui),
        workbookText(line.description),
        workbookText(line.originalCurrency),
        line.originalAmountMinor === null ? null : workbookRon(line.originalAmountMinor),
        line.exchangeRateMicros === null ? null : workbookExchangeRate(line.exchangeRateMicros),
        formatIsoCalendarDate(line.exchangeRateDate),
      ])
    ),
  ];

  const definitionRows: ExportCell[][] = [
    ['Term', 'Definition'],
    ['Snapshot (UTC)', data.snapshot.toISOString()],
    ['Reference month', data.month],
    ['Timezone', REPORTING_TIMEZONE],
    ['Currency', 'RON'],
    ['Expenses', 'PAID expenses by paidAt; grossRon is an expense total, not a cash-flow total.'],
    [
      'Cash flow',
      'paidToVolunteerRon plus issuedInMonthRon minus returnedInMonthRon. Never add grossRon to these cash movements.',
    ],
    [
      'Budget balance',
      'Budget periods intersecting the month, as of snapshot: available = limit - reserved - spent - outstanding advances.',
    ],
  ];

  if (anyP2Enabled) {
    definitionRows.push(
      [
        'Reference dates',
        'Perspective 1 (Expenses, ExpenseLines) filters PAID expenses by paidAt in Europe/Bucharest; Perspective 2 (Advances, Settlements, FinancialMovements) filters recorded external transfers by transactionDate (YYYY-MM-DD); Perspective 3 (Budgets, BudgetLedger) covers ProjectBudget periods intersecting the reference month as of snapshot.',
      ],
      [
        'Non-double-counting rule',
        'NEVER sum advance issuance (FinancialMovements) with gross expenses (Expenses.grossRon) as combined expenditure. Expense.totalMinor always stays gross justified expenditure (E); advance issuance (A) and net settlement transfers are reported in separate perspectives.',
      ],
      [
        'Settlement formulas',
        'dueToVolunteerMinor = max(E - A, 0); dueToOrganizationMinor = max(A - E, 0). Scenario 2 (E == A) appears in Settlements as ZERO_DIFFERENCE (0.00 RON) without fabricating any FinancialMovements row. Scenario 4 (FULL_RETURN_WITHOUT_EXPENSE) has no Expense row and records ADVANCE_FULL_RETURN.',
      ],
      [
        'Budget formulas',
        'availableMinor = B - R - S - A (limitMinor - reservedMinor - spentMinor - unsettledAdvanceMinor), calculated in exact integer bani with honest negative balances (never clamped to 0).',
      ],
      ['Operational notice', P2_OPERATIONAL_DOCUMENT_DISCLAIMER_RO]
    );
  }

  const sheets: WorkbookSheet[] = [
    { name: 'Expenses', rows: [expenseHeader, ...expenseRows] },
    { name: 'ExpenseLines', rows: expenseLineRows },
    { name: 'Definitions', rows: definitionRows },
  ];

  if (flags.ADVANCES_ENABLED) {
    sheets.push(
      {
        name: 'Advances',
        rows: [
          [
            'advanceId',
            'project',
            'branch',
            'authorName',
            'status',
            'purpose',
            'issuedTransactionDate',
            'settlementDueDate',
            'issuedReference',
            'issuedRon',
            'settledAt',
            'expenseId',
            'settlementMode',
            'justifiedRon',
            'issuedInMonthRon',
            'returnedInMonthRon',
          ],
          ...data.advances.map((row) => {
            const settlement = row.settlements[0];
            const issuedInMonth = row.issuedTransactionDate
              ? isDateInRange(row.issuedTransactionDate, monthStartDate, nextMonthDate)
              : isDateInRange(row.issuedAt, startUtc, endExclusiveUtc);
            const issuedInMonthMinor = issuedInMonth ? (row.issuedMinor ?? 0) : 0;

            let returnedInMonthMinor = 0n;
            let hasMovementReturnRow = false;
            for (const mov of row.financialMovements) {
              if (
                (mov.movementType === FinancialMovementType.ADVANCE_SURPLUS_RETURN ||
                  mov.movementType === FinancialMovementType.ADVANCE_FULL_RETURN) &&
                isDateInRange(mov.transactionDate, monthStartDate, nextMonthDate)
              ) {
                returnedInMonthMinor += BigInt(mov.amountMinor);
                hasMovementReturnRow = true;
              }
            }
            if (
              !hasMovementReturnRow &&
              settlement &&
              (settlement.dueToOrganizationMinor ?? 0) > 0
            ) {
              const returnInMonth = settlement.reconciliationTransactionDate
                ? isDateInRange(
                    settlement.reconciliationTransactionDate,
                    monthStartDate,
                    nextMonthDate
                  )
                : isDateInRange(settlement.returnRecordedAt, startUtc, endExclusiveUtc);
              if (returnInMonth) {
                returnedInMonthMinor = BigInt(settlement.dueToOrganizationMinor ?? 0);
              }
            }

            return [
              row.id,
              workbookText(row.project),
              row.branch,
              workbookText(row.author.name),
              row.status,
              workbookText(row.purpose),
              formatIsoCalendarDate(row.issuedTransactionDate),
              formatIsoCalendarDate(row.settlementDueDate),
              workbookText(row.issuedReference),
              row.issuedMinor == null ? null : workbookRon(row.issuedMinor),
              formatBucharestDate(row.settledAt),
              settlement?.expenseId ?? '',
              settlement?.mode ?? '',
              settlement?.justifiedMinor == null ? null : workbookRon(settlement.justifiedMinor),
              workbookRon(issuedInMonthMinor),
              workbookRon(returnedInMonthMinor),
            ];
          }),
        ],
      },
      {
        name: 'Settlements',
        rows: [
          [
            'settlementId',
            'advanceId',
            'expenseId',
            'project',
            'branch',
            'mode',
            'scenario',
            'issuedRon',
            'justifiedRon',
            'dueToVolunteerRon',
            'dueToOrganizationRon',
            'reconciliationTransactionDate',
            'reconciliationReference',
            'reconciliationNote',
            'settledAt',
            'confirmedByName',
            'externalMovementRequired',
          ],
          ...data.settlements.map((row) => {
            const scenario = deriveSettlementScenario(row);
            return [
              row.id,
              row.advanceId,
              row.expenseId ?? '',
              workbookText(row.advance.project),
              row.advance.branch,
              row.mode,
              scenario ?? '',
              workbookRon(row.issuedMinor ?? 0),
              workbookRon(row.justifiedMinor ?? 0),
              workbookRon(row.dueToVolunteerMinor ?? 0),
              workbookRon(row.dueToOrganizationMinor ?? 0),
              formatIsoCalendarDate(row.reconciliationTransactionDate),
              workbookText(row.reconciliationReference),
              workbookText(row.reconciliationNote),
              formatBucharestDate(row.settledAt),
              workbookText(row.reconciliationConfirmedBy?.name),
              scenario === 'ZERO_DIFFERENCE' ? 'NO' : 'YES',
            ];
          }),
        ],
      },
      {
        name: 'FinancialMovements',
        rows: [
          [
            'movementId',
            'movementType',
            'direction',
            'transactionDate',
            'recordedAt',
            'branch',
            'project',
            'advanceId',
            'expenseId',
            'settlementId',
            'amountRon',
            'signedCashImpactRon',
            'reference',
            'confirmedByName',
          ],
          ...data.financialMovements.map((row) => {
            const direction = movementDirection(row.movementType);
            const signedImpact =
              direction === 'OUTFLOW' ? -BigInt(row.amountMinor) : BigInt(row.amountMinor);
            return [
              row.id,
              row.movementType,
              direction,
              formatIsoCalendarDate(row.transactionDate),
              formatBucharestDate(row.recordedAt),
              row.branch,
              workbookText(row.project),
              row.advanceId,
              row.expenseId ?? '',
              row.settlementId ?? '',
              workbookRon(row.amountMinor),
              workbookRon(signedImpact),
              workbookText(row.reference),
              workbookText(row.confirmedBy.name),
            ];
          }),
        ],
      }
    );
  }

  if (flags.PROJECT_BUDGETS_ENABLED) {
    sheets.push(
      {
        name: 'Budgets',
        rows: [
          [
            'budgetId',
            'project',
            'branch',
            'periodStart',
            'periodEnd',
            'limitRon',
            'reservedRon',
            'spentRon',
            'advanceRon',
            'availableRon',
            'authorizationRef',
          ],
          ...data.budgets.map((row) => {
            let reserved = 0n;
            let spent = 0n;
            let advance = 0n;
            for (const entry of row.entries) {
              reserved += BigInt(entry.reservedDeltaMinor);
              spent += BigInt(entry.spentDeltaMinor);
              advance += BigInt(entry.advanceDeltaMinor);
            }
            const limit = BigInt(row.limitMinor);
            const available = limit - reserved - spent - advance;
            return [
              row.id,
              workbookText(row.project.code),
              row.branch,
              formatIsoCalendarDate(row.periodStart),
              formatIsoCalendarDate(row.periodEnd),
              workbookRon(limit),
              workbookRon(reserved),
              workbookRon(spent),
              workbookRon(advance),
              workbookRon(available),
              workbookText(row.authorizationRef),
            ];
          }),
        ],
      },
      {
        name: 'BudgetLedger',
        rows: [
          [
            'entryId',
            'budgetId',
            'project',
            'branch',
            'createdAt',
            'sourceType',
            'sourceId',
            'sourceVersion',
            'kind',
            'reservedDeltaRon',
            'spentDeltaRon',
            'advanceDeltaRon',
            'actorName',
            'idempotencyKey',
          ],
          ...data.budgetLedger.map((entry) => [
            entry.id,
            entry.budgetId,
            workbookText(entry.budget.project.code),
            entry.budget.branch,
            formatBucharestDate(entry.createdAt),
            entry.sourceType,
            entry.sourceId,
            { t: 'n' as const, v: entry.sourceVersion, z: '0' },
            entry.kind,
            workbookRon(entry.reservedDeltaMinor),
            workbookRon(entry.spentDeltaMinor),
            workbookRon(entry.advanceDeltaMinor),
            workbookText(entry.actor.name),
            workbookText(entry.idempotencyKey),
          ]),
        ],
      }
    );
  }

  return sheets;
}
