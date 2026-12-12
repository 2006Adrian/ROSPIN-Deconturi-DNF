import {
  AdvanceSettlementMode,
  AttachmentAutoRedactionStatus,
  AttachmentSensitivityStatus,
  ExpenseStatus,
  FinancialMovementType,
  ReceiptExtractionStatus,
  Role,
  type Prisma,
} from '@prisma/client';
import type { z } from 'zod';
import { prisma } from '@/infrastructure/db/prisma';
import { canAccessBranchForRole } from '@/modules/auth/branch-scope';
import {
  assertCanViewExpense,
  getVisibleAdvanceBranches,
  getVisibleExpenseBranches,
} from '@/modules/auth/rbac';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import {
  EXPENSE_DETAIL_INCLUDE,
  type ExpenseWithDetails,
} from '@/modules/expenses/expense.service';
import { convertForeignMinorToRonMinor } from '@/modules/expenses/money';
import { ExpenseRevisionSnapshotWithCurrencySchema } from '@/modules/expenses/schemas';
import { getBucharestMonthBounds } from '@/modules/reporting/export/bucharest-time';
import { getMonthCalendarBounds } from '@/modules/reporting/export/p2-reporting.service';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import { getFeatureFlags } from '@/shared/contracts/feature-flags';
import { toExpenseDto } from '@/shared/dto/expense-dto';
import {
  hasVerifiedRedactedCopy,
  isAttachmentReadyForCoordinatorReview,
} from '@/shared/privacy/attachment-e01';
import { ReceiptExtractionSuggestionsSchema } from '@/shared/validation/g1-schemas';
import {
  type ExpenseQueueQuerySchema,
  type ExpenseRevisionQuerySchema,
  type ReportSummaryQuerySchema,
} from '@/shared/validation/g2-schemas';

const ROSPIN_OFFICIAL_CUI = '45667935';

function normalizeRomanianCui(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/^RO[\s.-]*/, '')
    .replace(/\s+/g, '');
}

function isLineChecklistComplete(line: ExpenseWithDetails['lines'][number]): boolean {
  if (
    !line.date ||
    !line.supplier ||
    !line.documentNumber ||
    !line.documentType ||
    (line.amountMinor ?? 0) <= 0
  ) {
    return false;
  }

  const isForeign =
    typeof line.originalCurrency === 'string' &&
    line.originalCurrency.trim().toUpperCase() !== 'RON';
  if (!isForeign) {
    return (
      line.originalAmountMinor === null &&
      line.exchangeRateMicros === null &&
      line.exchangeRateDate === null &&
      line.exchangeRateSource === null
    );
  }

  if (
    line.originalAmountMinor === null ||
    line.exchangeRateMicros === null ||
    line.exchangeRateDate === null ||
    !line.exchangeRateSource ||
    line.exchangeRateSource.trim().length === 0
  ) {
    return false;
  }

  try {
    return (
      convertForeignMinorToRonMinor(line.originalAmountMinor, line.exchangeRateMicros) ===
      line.amountMinor
    );
  } catch {
    return false;
  }
}

function scope(viewer: AuthenticatedViewer): Prisma.ExpenseWhereInput {
  const { ownOnly, scopedBranches } = getVisibleExpenseBranches(viewer);
  return ownOnly
    ? { authorId: viewer.id }
    : {
        OR: [{ authorId: viewer.id }, { branch: { in: [...scopedBranches] } }],
      };
}

export async function listExpenseQueue(
  viewer: AuthenticatedViewer,
  query: z.output<typeof ExpenseQueueQuerySchema>
) {
  const where: Prisma.ExpenseWhereInput = {
    AND: [
      scope(viewer),
      { branch: query.branch, status: query.status },
      ...(query.q
        ? [
            {
              OR: [
                { id: { contains: query.q, mode: 'insensitive' as const } },
                { project: { contains: query.q, mode: 'insensitive' as const } },
                {
                  lines: {
                    some: { supplier: { contains: query.q, mode: 'insensitive' as const } },
                  },
                },
              ],
            },
          ]
        : []),
    ],
  };
  const [total, expenses] = await prisma.$transaction(
    [
      prisma.expense.count({ where }),
      prisma.expense.findMany({
        where,
        include: EXPENSE_DETAIL_INCLUDE,
        orderBy: [{ [query.sort]: query.direction }, { id: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
    ],
    { isolationLevel: 'RepeatableRead' }
  );
  return {
    expenses: expenses.map((item) => toExpenseDto(item, viewer)),
    total,
    page: query.page,
    pageSize: query.pageSize,
  };
}

export async function listExpenseRevisions(
  viewer: AuthenticatedViewer,
  id: string,
  query: z.output<typeof ExpenseRevisionQuerySchema>
) {
  const expense = await prisma.expense.findUnique({
    where: { id },
    include: EXPENSE_DETAIL_INCLUDE,
  });
  if (!expense)
    throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
  assertCanViewExpense(viewer, expense);
  const where = { expenseId: id };
  const lines = expense.lines;
  const attachments = lines.flatMap((line) => line.attachments);
  const attachmentIds = attachments.map((att) => att.id);

  const [total, revisions, extractions] = await prisma.$transaction(
    async (tx) => {
      const [revCount, revRows, ocrRows] = await Promise.all([
        tx.expenseRevision.count({ where }),
        tx.expenseRevision.findMany({
          where,
          orderBy: { expenseVersion: 'desc' },
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
          select: { id: true, expenseVersion: true, submittedAt: true, snapshot: true },
        }),
        attachmentIds.length > 0
          ? tx.receiptExtraction.findMany({
              where: {
                attachmentId: { in: attachmentIds },
                status: ReceiptExtractionStatus.SUCCEEDED,
              },
              orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
              select: {
                attachmentId: true,
                contentHash: true,
                suggestions: true,
              },
            })
          : Promise.resolve([]),
      ]);
      return [revCount, revRows, ocrRows] as const;
    },
    { isolationLevel: 'RepeatableRead' }
  );

  const hashes = attachments.flatMap((item) => (item.sha256 ? [item.sha256] : []));
  const complete = Boolean(expense.project && lines.length && lines.every(isLineChecklistComplete));
  const verified = attachments.every(isAttachmentReadyForCoordinatorReview);
  const attachmentsOk =
    verified && lines.length > 0 && lines.every((line) => line.attachments.length > 0);
  const totalMatches =
    lines.reduce((sum, line) => sum + (line.amountMinor ?? 0), 0) === expense.totalMinor;
  const uniqueHashes = new Set(hashes).size === hashes.length;

  const isScopedFinance = canAccessBranchForRole(viewer, Role.FINANCIAR, expense.branch);
  const extractedBeneficiaryCuis: string[] = [];
  if (extractions.length > 0) {
    const byAttachment = new Map<string, typeof extractions>();
    for (const row of extractions) {
      const group = byAttachment.get(row.attachmentId) ?? [];
      group.push(row);
      byAttachment.set(row.attachmentId, group);
    }
    for (const att of attachments) {
      const rows = byAttachment.get(att.id);
      if (!rows || rows.length === 0) continue;

      // E01 privacy gate: non-FINANCIAR viewers MUST NEVER derive checklist signals from
      // restricted/unclassified original OCR extractions — only from STANDARD or verified redacted copies.
      const allowedHashes = new Set<string>();
      const hasVerifiedRedaction = hasVerifiedRedactedCopy(att);
      const isSafeStandard =
        att.sensitivityStatus === AttachmentSensitivityStatus.STANDARD &&
        att.autoRedactionStatus !== AttachmentAutoRedactionStatus.FAILED;

      if (isScopedFinance) {
        if (att.sha256) allowedHashes.add(att.sha256);
        if (att.redactedSha256) allowedHashes.add(att.redactedSha256);
      } else if (isSafeStandard) {
        if (att.sha256) allowedHashes.add(att.sha256);
      } else if (hasVerifiedRedaction && att.redactedSha256) {
        allowedHashes.add(att.redactedSha256);
      } else {
        continue;
      }

      const matched =
        allowedHashes.size > 0
          ? rows.find((r) => allowedHashes.has(r.contentHash))
          : isScopedFinance || isSafeStandard
            ? rows[0]
            : undefined;
      if (!matched) continue;
      const parsed = ReceiptExtractionSuggestionsSchema.safeParse(matched.suggestions);
      if (parsed.success && parsed.data.beneficiaryCui) {
        extractedBeneficiaryCuis.push(parsed.data.beneficiaryCui);
      }
    }
  }

  const checklist: Array<{
    code: string;
    level: 'INFO' | 'WARNING' | 'BLOCKING';
    passed: boolean;
  }> = [
    { code: 'COMPLETE_LINES', level: complete ? 'INFO' : 'BLOCKING', passed: complete },
    {
      code: 'ATTACHMENTS',
      level: attachmentsOk ? 'INFO' : 'BLOCKING',
      passed: attachmentsOk,
    },
    {
      code: 'TOTAL',
      level: totalMatches ? 'INFO' : 'WARNING',
      passed: totalMatches,
    },
    {
      code: 'REPEATED_FILES',
      level: uniqueHashes ? 'INFO' : 'WARNING',
      passed: uniqueHashes,
    },
  ];

  if (extractedBeneficiaryCuis.length > 0) {
    const allMatchRospinCui = extractedBeneficiaryCuis.every(
      (cui) => normalizeRomanianCui(cui) === ROSPIN_OFFICIAL_CUI
    );
    checklist.push({
      code: 'BENEFICIARY_CUI',
      level: allMatchRospinCui ? 'INFO' : 'WARNING',
      passed: allMatchRospinCui,
    });
  }

  return {
    revisions: revisions.map((revision) => ({
      ...revision,
      snapshot: ExpenseRevisionSnapshotWithCurrencySchema.parse(revision.snapshot),
    })),
    total,
    page: query.page,
    pageSize: query.pageSize,
    checklist,
  };
}

function advanceScope(viewer: AuthenticatedViewer): Prisma.AdvanceWhereInput {
  const { ownOnly, scopedBranches } = getVisibleAdvanceBranches(viewer);
  return ownOnly
    ? { authorId: viewer.id }
    : {
        OR: [{ authorId: viewer.id }, { branch: { in: [...scopedBranches] } }],
      };
}

function toSafeMinor(value: bigint, label: string): number {
  if (value < BigInt(Number.MIN_SAFE_INTEGER) || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError(`Summary minor overflow in ${label}`);
  }
  return Number(value);
}

export interface ExpenseSummaryAdvanceMathInput {
  readonly grossPaidMinor: number;
  readonly expenseSettlements: ReadonlyArray<{
    readonly justifiedMinor: number | null;
    readonly dueToVolunteerMinor: number | null;
    readonly dueToOrganizationMinor: number | null;
  }>;
  readonly fullReturnSettlements: ReadonlyArray<{
    readonly issuedMinor: number | null;
    readonly dueToOrganizationMinor: number | null;
  }>;
  readonly movements: ReadonlyArray<{
    readonly movementType: FinancialMovementType;
    readonly amountMinor: number;
  }>;
}

export interface ExpenseSummaryAdvanceCashFlow {
  readonly ordinaryPaidMinor: number;
  readonly settledJustifiedMinor: number;
  readonly paidToVolunteerAtSettlementMinor: number;
  readonly returnedToOrganizationMinor: number;
  readonly advanceIssuedMinor: number;
  readonly additionalReimbursedMinor: number;
  readonly surplusReturnedMinor: number;
  readonly fullReturnedMinor: number;
  readonly zeroDifferenceSettlementCount: number;
  readonly fullReturnSettlementCount: number;
  readonly netCashOutflowMinor: number;
}

export interface ExpenseSummaryAdvanceMathResult {
  readonly grossPaidMinor: number;
  readonly netReimbursedMinor: number;
  readonly advanceCashFlow: ExpenseSummaryAdvanceCashFlow;
}

/**
 * Computes exact integer cash-flow & reconciliation summary across Scenarios 1–4 without
 * double counting advance issuance with gross justified expenditure (`ADR-0005` §4.4, §6).
 */
export function computeExpenseSummaryAdvanceMath(
  input: ExpenseSummaryAdvanceMathInput
): ExpenseSummaryAdvanceMathResult {
  const grossPaid = BigInt(input.grossPaidMinor);
  let settledJustified = 0n;
  let settledDueToVolunteer = 0n;
  let settledDueToOrganization = 0n;
  let zeroDifferenceSettlementCount = 0;

  for (const s of input.expenseSettlements) {
    const justified = BigInt(s.justifiedMinor ?? 0);
    const toVol = BigInt(s.dueToVolunteerMinor ?? 0);
    const toOrg = BigInt(s.dueToOrganizationMinor ?? 0);
    settledJustified += justified;
    settledDueToVolunteer += toVol;
    settledDueToOrganization += toOrg;
    if (toVol === 0n && toOrg === 0n) {
      zeroDifferenceSettlementCount += 1;
    }
  }

  let fullReturnSettlement = 0n;
  for (const s of input.fullReturnSettlements) {
    fullReturnSettlement += BigInt(s.dueToOrganizationMinor ?? s.issuedMinor ?? 0);
  }
  const fullReturnSettlementCount = input.fullReturnSettlements.length;

  const ordinaryPaid = grossPaid - settledJustified;
  const paidToVolunteerAtSettlement = ordinaryPaid + settledDueToVolunteer;
  const returnedToOrganization = settledDueToOrganization + fullReturnSettlement;
  const netReimbursed = paidToVolunteerAtSettlement - returnedToOrganization;

  let advanceIssued = 0n;
  let additionalReimbursed = 0n;
  let surplusReturned = 0n;
  let fullReturned = 0n;
  for (const m of input.movements) {
    const amount = BigInt(m.amountMinor);
    switch (m.movementType) {
      case FinancialMovementType.ADVANCE_ISSUED:
        advanceIssued += amount;
        break;
      case FinancialMovementType.ADVANCE_ADDITIONAL_REIMBURSEMENT:
        additionalReimbursed += amount;
        break;
      case FinancialMovementType.ADVANCE_SURPLUS_RETURN:
        surplusReturned += amount;
        break;
      case FinancialMovementType.ADVANCE_FULL_RETURN:
        fullReturned += amount;
        break;
    }
  }

  const netCashOutflow =
    ordinaryPaid + advanceIssued + additionalReimbursed - surplusReturned - fullReturned;

  return {
    grossPaidMinor: input.grossPaidMinor,
    netReimbursedMinor: toSafeMinor(netReimbursed, 'netReimbursedMinor'),
    advanceCashFlow: {
      ordinaryPaidMinor: toSafeMinor(ordinaryPaid, 'ordinaryPaidMinor'),
      settledJustifiedMinor: toSafeMinor(settledJustified, 'settledJustifiedMinor'),
      paidToVolunteerAtSettlementMinor: toSafeMinor(
        paidToVolunteerAtSettlement,
        'paidToVolunteerAtSettlementMinor'
      ),
      returnedToOrganizationMinor: toSafeMinor(
        returnedToOrganization,
        'returnedToOrganizationMinor'
      ),
      advanceIssuedMinor: toSafeMinor(advanceIssued, 'advanceIssuedMinor'),
      additionalReimbursedMinor: toSafeMinor(additionalReimbursed, 'additionalReimbursedMinor'),
      surplusReturnedMinor: toSafeMinor(surplusReturned, 'surplusReturnedMinor'),
      fullReturnedMinor: toSafeMinor(fullReturned, 'fullReturnedMinor'),
      zeroDifferenceSettlementCount,
      fullReturnSettlementCount,
      netCashOutflowMinor: toSafeMinor(netCashOutflow, 'netCashOutflowMinor'),
    },
  };
}

export async function expenseSummary(
  viewer: AuthenticatedViewer,
  query: z.output<typeof ReportSummaryQuerySchema>
) {
  const period = query.month ? getBucharestMonthBounds(query.month) : null;
  const bounds = period ? { gte: period.startUtc, lt: period.endExclusiveUtc } : null;
  const dateBounds = query.month ? getMonthCalendarBounds(query.month) : null;
  const datePeriod = dateBounds
    ? { gte: dateBounds.monthStartDate, lt: dateBounds.nextMonthDate }
    : null;
  const where: Prisma.ExpenseWhereInput = {
    AND: [
      scope(viewer),
      { branch: query.branch, project: query.project },
      ...(bounds
        ? [
            {
              OR: [
                { status: ExpenseStatus.PAID, paidAt: bounds },
                { status: { not: ExpenseStatus.PAID }, createdAt: bounds },
              ],
            },
          ]
        : []),
    ],
  };
  const advancesEnabled = getFeatureFlags().ADVANCES_ENABLED;

  return prisma.$transaction(
    async (tx) => {
      const groups = await tx.expense.groupBy({
        by: ['status'],
        where,
        _count: { _all: true },
        _sum: { totalMinor: true },
      });
      const grossPaidMinor =
        groups.find((group) => group.status === ExpenseStatus.PAID)?._sum.totalMinor ?? 0;

      if (!advancesEnabled) {
        return {
          statuses: groups.map((group) => ({
            status: group.status,
            count: group._count._all,
            totalMinor: group._sum.totalMinor ?? 0,
          })),
          grossPaidMinor,
          netReimbursedMinor: grossPaidMinor,
        };
      }

      const scopedAdvanceWhere: Prisma.AdvanceWhereInput = {
        AND: [advanceScope(viewer), { branch: query.branch, project: query.project }],
      };

      const [expenseSettlements, fullReturnSettlements, movements] = await Promise.all([
        tx.advanceSettlement.findMany({
          where: {
            unlinkedAt: null,
            settledAt: { not: null },
            mode: AdvanceSettlementMode.EXPENSE_RECONCILIATION,
            expense: { AND: [where, { status: ExpenseStatus.PAID }] },
          },
          select: {
            justifiedMinor: true,
            dueToVolunteerMinor: true,
            dueToOrganizationMinor: true,
          },
        }),
        tx.advanceSettlement.findMany({
          where: {
            unlinkedAt: null,
            settledAt: { not: null },
            mode: AdvanceSettlementMode.FULL_RETURN_WITHOUT_EXPENSE,
            advance: scopedAdvanceWhere,
            ...(datePeriod && bounds
              ? {
                  OR: [
                    { reconciliationTransactionDate: datePeriod },
                    { reconciliationTransactionDate: null, settledAt: bounds },
                  ],
                }
              : {}),
          },
          select: {
            issuedMinor: true,
            dueToOrganizationMinor: true,
          },
        }),
        tx.financialMovement.findMany({
          where: {
            advance: scopedAdvanceWhere,
            ...(datePeriod ? { transactionDate: datePeriod } : {}),
          },
          select: {
            movementType: true,
            amountMinor: true,
          },
        }),
      ]);

      const math = computeExpenseSummaryAdvanceMath({
        grossPaidMinor,
        expenseSettlements,
        fullReturnSettlements,
        movements,
      });

      return {
        statuses: groups.map((group) => ({
          status: group.status,
          count: group._count._all,
          totalMinor: group._sum.totalMinor ?? 0,
        })),
        grossPaidMinor: math.grossPaidMinor,
        netReimbursedMinor: math.netReimbursedMinor,
        advanceCashFlow: math.advanceCashFlow,
      };
    },
    { isolationLevel: 'RepeatableRead' }
  );
}
