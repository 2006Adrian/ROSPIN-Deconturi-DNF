/**
 * GET /api/advances/outstanding
 *
 * Scoped register of `ISSUED` advances with dynamically derived `isOverdue`,
 * `daysUntilDue`, `daysOverdue`, and active linked expense summary (#101 / P2-11, ADR-0005 §4.2).
 */

import { AdvanceStatus, Prisma, Role } from '@prisma/client';
import { prisma } from '@/infrastructure/db/prisma';
import { resolveRoleScope } from '@/modules/auth/branch-scope';
import { getVisibleAdvanceBranches } from '@/modules/auth/rbac';
import { requireAuth } from '@/modules/auth/session';
import { jsonError, jsonOk } from '@/modules/expenses/http';
import { parseReadQuery } from '@/modules/read-models/query';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import { assertFeatureEnabled } from '@/shared/contracts/feature-flags';
import { getCurrentBucharestIsoDate, toOutstandingAdvanceDto } from '@/shared/dto/advance-dto';
import { OutstandingAdvancesQuerySchema } from '@/shared/validation/p2-advance-schemas';

export async function GET(request: Request) {
  try {
    const { viewer } = await requireAuth(request);
    assertFeatureEnabled('ADVANCES_ENABLED');
    const query = parseReadQuery(request, OutstandingAdvancesQuerySchema);

    const visibility = getVisibleAdvanceBranches(viewer);
    let scopeWhere: Prisma.AdvanceWhereInput;

    if (visibility.ownOnly) {
      if (query.branch !== undefined) {
        const volunteerBranches = resolveRoleScope(viewer, Role.VOLUNTAR).allowedBranches;
        if (!volunteerBranches.includes(query.branch)) {
          throw new AppError(
            403,
            ERROR_CODES.BRANCH_NOT_ALLOWED,
            'Filiala solicitată nu se află în scope-ul autorizat.'
          );
        }
        scopeWhere = { authorId: viewer.id, branch: query.branch };
      } else {
        scopeWhere = { authorId: viewer.id };
      }
    } else if (query.branch !== undefined) {
      if (!visibility.scopedBranches.includes(query.branch)) {
        throw new AppError(
          403,
          ERROR_CODES.BRANCH_NOT_ALLOWED,
          'Filiala solicitată nu se află în scope-ul autorizat.'
        );
      }
      scopeWhere = { branch: query.branch };
    } else {
      scopeWhere = {
        OR: [{ authorId: viewer.id }, { branch: { in: [...visibility.scopedBranches] } }],
      };
    }

    const referenceDateIso = getCurrentBucharestIsoDate();
    const referenceDateUtc = new Date(`${referenceDateIso}T00:00:00.000Z`);

    const baseWhere: Prisma.AdvanceWhereInput = {
      ...scopeWhere,
      status: AdvanceStatus.ISSUED,
      issuedMinor: { not: null },
      issuedTransactionDate: { not: null },
      settlementDueDate: { not: null },
      ...(query.project !== undefined ? { project: query.project } : {}),
    };

    const listWhere: Prisma.AdvanceWhereInput = query.overdueOnly
      ? {
          ...baseWhere,
          settlementDueDate: { lt: referenceDateUtc },
        }
      : baseWhere;

    const overdueWhere: Prisma.AdvanceWhereInput = {
      ...baseWhere,
      settlementDueDate: { lt: referenceDateUtc },
    };

    const [rows, total, overdueCount] = await prisma.$transaction(
      [
        prisma.advance.findMany({
          where: listWhere,
          orderBy: [{ settlementDueDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
          select: {
            id: true,
            authorId: true,
            project: true,
            branch: true,
            issuedMinor: true,
            issuedTransactionDate: true,
            settlementDueDate: true,
            purpose: true,
            author: { select: { id: true, name: true } },
            projectCatalog: { select: { code: true, name: true } },
            settlements: {
              where: { unlinkedAt: null },
              take: 1,
              select: {
                expense: {
                  select: { id: true, status: true },
                },
              },
            },
          },
        }),
        prisma.advance.count({ where: listWhere }),
        prisma.advance.count({ where: overdueWhere }),
      ],
      { isolationLevel: 'RepeatableRead' }
    );

    const advances = rows.map((row) =>
      toOutstandingAdvanceDto(
        {
          id: row.id,
          authorId: row.authorId,
          project: row.project,
          branch: row.branch,
          issuedMinor: row.issuedMinor!,
          issuedTransactionDate: row.issuedTransactionDate!,
          settlementDueDate: row.settlementDueDate!,
          purpose: row.purpose,
          author: row.author,
          projectCatalog: row.projectCatalog,
          linkedExpense: row.settlements[0]?.expense ?? null,
        },
        referenceDateIso
      )
    );

    return jsonOk({
      advances,
      total,
      overdueCount,
      page: query.page,
      pageSize: query.pageSize,
    });
  } catch (error) {
    return jsonError(error);
  }
}
