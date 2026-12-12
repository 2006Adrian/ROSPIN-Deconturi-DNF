import { ExpenseStatus, type Prisma } from '@prisma/client';
import type { z } from 'zod';
import { prisma } from '@/infrastructure/db/prisma';
import { assertCanViewExpense, getVisibleExpenseBranches } from '@/modules/auth/rbac';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import { EXPENSE_DETAIL_INCLUDE } from '@/modules/expenses/expense.service';
import { getBucharestMonthBounds } from '@/modules/reporting/export/bucharest-time';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import { getFeatureFlags } from '@/shared/contracts/feature-flags';
import { toExpenseDto } from '@/shared/dto/expense-dto';
import { isAttachmentReadyForCoordinatorReview } from '@/shared/privacy/attachment-e01';
import {
  ExpenseRevisionSnapshotSchema,
  type ExpenseQueueQuerySchema,
  type ExpenseRevisionQuerySchema,
  type ReportSummaryQuerySchema,
} from '@/shared/validation/g2-schemas';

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
  const [total, revisions] = await prisma.$transaction(
    [
      prisma.expenseRevision.count({ where }),
      prisma.expenseRevision.findMany({
        where,
        orderBy: { expenseVersion: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        select: { id: true, expenseVersion: true, submittedAt: true, snapshot: true },
      }),
    ],
    { isolationLevel: 'RepeatableRead' }
  );

  const lines = expense.lines;
  const attachments = lines.flatMap((line) => line.attachments);
  const hashes = attachments.flatMap((item) => (item.sha256 ? [item.sha256] : []));
  const complete = Boolean(
    expense.project &&
      lines.length &&
      lines.every(
        (line) =>
          line.date &&
          line.supplier &&
          line.documentNumber &&
          line.documentType &&
          (line.amountMinor ?? 0) > 0
      )
  );
  const verified = attachments.every(isAttachmentReadyForCoordinatorReview);
  return {
    revisions: revisions.map((revision) => ({
      ...revision,
      snapshot: ExpenseRevisionSnapshotSchema.parse(revision.snapshot),
    })),
    total,
    page: query.page,
    pageSize: query.pageSize,
    checklist: [
      { code: 'COMPLETE_LINES', level: complete ? 'INFO' : 'BLOCKING', passed: complete },
      {
        code: 'ATTACHMENTS',
        level: verified && lines.every((line) => line.attachments.length > 0) ? 'INFO' : 'BLOCKING',
        passed: verified && lines.length > 0 && lines.every((line) => line.attachments.length > 0),
      },
      {
        code: 'TOTAL',
        level:
          lines.reduce((sum, line) => sum + (line.amountMinor ?? 0), 0) === expense.totalMinor
            ? 'INFO'
            : 'WARNING',
        passed:
          lines.reduce((sum, line) => sum + (line.amountMinor ?? 0), 0) === expense.totalMinor,
      },
      {
        code: 'REPEATED_FILES',
        level: new Set(hashes).size === hashes.length ? 'INFO' : 'WARNING',
        passed: new Set(hashes).size === hashes.length,
      },
    ],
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
