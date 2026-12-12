import { Prisma, Role, type NotificationType } from '@prisma/client';
import type { z } from 'zod';
import { prisma } from '@/infrastructure/db/prisma';
import { resolveRoleScope } from '@/modules/auth/branch-scope';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import { assertFeatureEnabled } from '@/shared/contracts/feature-flags';
import type { NotificationListQuerySchema } from '@/shared/validation/g2-schemas';

type InboxItem = {
  id: string;
  type: NotificationType;
  entityId: string;
  createdAt: Date;
  readAt: Date | null;
};

function scope(viewer: AuthenticatedViewer) {
  const coordinator = [...resolveRoleScope(viewer, Role.COORDONATOR_FILIALA).allowedBranches];
  const finance = [...resolveRoleScope(viewer, Role.FINANCIAR).allowedBranches];
  const isVolunteer = viewer.roles.some(({ role }) => role === Role.VOLUNTAR);
  return Prisma.sql`n."recipientId" = ${viewer.id} AND n."entity" = 'Expense' AND (
      (${isVolunteer} AND e."authorId" = ${viewer.id})
      OR (${coordinator.length ? Prisma.sql`e."branch"::text IN (${Prisma.join(coordinator)})` : Prisma.sql`false`}
        AND n."type" IN ('EXPENSE_SUBMITTED', 'EXPENSE_RESUBMITTED'))
      OR (${finance.length ? Prisma.sql`e."branch"::text IN (${Prisma.join(finance)})` : Prisma.sql`false`}
        AND n."type" = 'EXPENSE_APPROVED')
    )`;
}

export async function listNotifications(
  viewer: AuthenticatedViewer,
  query: z.output<typeof NotificationListQuerySchema>
) {
  assertFeatureEnabled('NOTIFICATIONS_ENABLED');
  const filter =
    query.unread === undefined
      ? Prisma.empty
      : query.unread
        ? Prisma.sql`AND n."readAt" IS NULL`
        : Prisma.sql`AND n."readAt" IS NOT NULL`;
  const where = Prisma.sql`FROM "Notification" n JOIN "Expense" e ON e.id = n."entityId"
    WHERE ${scope(viewer)} ${filter}`;
  const [notifications, total] = await prisma.$transaction(
    [
      prisma.$queryRaw<InboxItem[]>`SELECT n.id, n.type, n."entityId", n."createdAt", n."readAt"
      ${where} ORDER BY n."createdAt" DESC, n.id ASC
      LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}`,
      prisma.$queryRaw<{ count: bigint }[]>`SELECT count(*) AS count ${where}`,
    ],
    { isolationLevel: 'RepeatableRead' }
  );
  return {
    notifications,
    total: Number(total[0]?.count ?? 0n),
    page: query.page,
    pageSize: query.pageSize,
  };
}

export async function markNotificationRead(viewer: AuthenticatedViewer, id: string) {
  assertFeatureEnabled('NOTIFICATIONS_ENABLED');
  const [row] = await prisma.$queryRaw<InboxItem[]>`UPDATE "Notification" n
    SET "readAt" = COALESCE(n."readAt", CURRENT_TIMESTAMP)
    FROM "Expense" e
    WHERE e.id = n."entityId" AND n.id = ${id} AND ${scope(viewer)}
    RETURNING n.id, n.type, n."entityId", n."createdAt", n."readAt"`;
  if (!row) throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
  return row;
}
