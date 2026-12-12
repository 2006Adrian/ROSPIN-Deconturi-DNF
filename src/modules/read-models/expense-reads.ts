import {
  AttachmentAutoRedactionStatus,
  AttachmentSensitivityStatus,
  ExpenseStatus,
  ReceiptExtractionStatus,
  Role,
  type Prisma,
} from '@prisma/client';
import type { z } from 'zod';
import { prisma } from '@/infrastructure/db/prisma';
import { canAccessBranchForRole } from '@/modules/auth/branch-scope';
import { assertCanViewExpense, getVisibleExpenseBranches } from '@/modules/auth/rbac';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import {
  EXPENSE_DETAIL_INCLUDE,
  type ExpenseWithDetails,
} from '@/modules/expenses/expense.service';
import { convertForeignMinorToRonMinor } from '@/modules/expenses/money';
import { ExpenseRevisionSnapshotWithCurrencySchema } from '@/modules/expenses/schemas';
import { getBucharestMonthBounds } from '@/modules/reporting/export/bucharest-time';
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

export async function expenseSummary(
  viewer: AuthenticatedViewer,
  query: z.output<typeof ReportSummaryQuerySchema>
) {
  const period = query.month ? getBucharestMonthBounds(query.month) : null;
  const bounds = period ? { gte: period.startUtc, lt: period.endExclusiveUtc } : null;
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
      let netReimbursedMinor = grossPaidMinor;
      if (getFeatureFlags().ADVANCES_ENABLED) {
        const adjustments = await tx.advanceSettlement.aggregate({
          where: {
            unlinkedAt: null,
            settledAt: { not: null },
            expense: { AND: [where, { status: ExpenseStatus.PAID }] },
          },
          _sum: { justifiedMinor: true, dueToVolunteerMinor: true },
        });
        netReimbursedMinor +=
          (adjustments._sum.dueToVolunteerMinor ?? 0) - (adjustments._sum.justifiedMinor ?? 0);
      }
      return {
        statuses: groups.map((group) => ({
          status: group.status,
          count: group._count._all,
          totalMinor: group._sum.totalMinor ?? 0,
        })),
        grossPaidMinor,
        netReimbursedMinor,
      };
    },
    { isolationLevel: 'RepeatableRead' }
  );
}
