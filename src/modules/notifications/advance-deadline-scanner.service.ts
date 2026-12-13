/**
 * Idempotent Advance Deadline & Overdue Scanner (#101 / P2-11, ADR-0005 §4.2).
 *
 * Evaluates `ISSUED` advances with a persisted `settlementDueDate` against the
 * `Europe/Bucharest` calendar date (injectable `referenceDateIso` for deterministic testing).
 *
 * Guarantees:
 * - Zero external email/SMS/push adapters; strictly in-app PostgreSQL `Notification` rows.
 * - Deterministic `eventKey` including `settlementDueDateIso` so repeated/concurrent scans
 *   never create duplicates (`@@unique([recipientId, eventKey])` + `skipDuplicates: true`),
 *   while extending `settlementDueDate` cleanly re-arms reminders for the new deadline.
 */

import {
  AdvanceStatus,
  Branch,
  NotificationType,
  Prisma,
  type PrismaClient,
  Role,
} from '@prisma/client';
import { prisma } from '@/infrastructure/db/prisma';
import { assertFeatureEnabled, getP2FinancialConfig } from '@/shared/contracts/feature-flags';
import { computeAdvanceDueMetrics, getCurrentBucharestIsoDate } from '@/shared/dto/advance-dto';

export type AdvanceDeadlineNotificationType =
  | typeof NotificationType.ADVANCE_DEADLINE_UPCOMING
  | typeof NotificationType.ADVANCE_DEADLINE_DUE
  | typeof NotificationType.ADVANCE_OVERDUE;

export interface AdvanceDeadlineMilestone {
  readonly type: AdvanceDeadlineNotificationType;
  readonly eventKey: string;
  readonly settlementDueDateIso: string;
  readonly reminderDaysBefore: number | null;
}

export interface EvaluateAdvanceDeadlineMilestonesInput {
  readonly advanceId: string;
  readonly status: AdvanceStatus;
  readonly settlementDueDate: Date | string | null | undefined;
  readonly referenceDateIso?: string;
  readonly reminderDaysBefore?: readonly number[];
}

export interface ScanAdvanceDeadlinesOptions {
  readonly branches?: readonly Branch[];
  readonly referenceDateIso?: string;
  readonly env?: Record<string, string | undefined>;
  readonly client?: PrismaClient | Prisma.TransactionClient;
}

export interface ScanAdvanceDeadlinesResult {
  readonly scannedCount: number;
  readonly createdCount: number;
}

function toIsoDateOnly(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (typeof value === 'string') {
    return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
  }
  return value.toISOString().slice(0, 10);
}

export function buildAdvanceDeadlineEventKey(
  advanceId: string,
  kind: 'upcoming' | 'due' | 'overdue',
  settlementDueDateIso: string,
  reminderDaysBefore?: number
): string {
  if (kind === 'upcoming') {
    if (
      reminderDaysBefore === undefined ||
      !Number.isInteger(reminderDaysBefore) ||
      reminderDaysBefore < 1
    ) {
      throw new RangeError(
        `Upcoming reminder requires a positive integer day offset: ${reminderDaysBefore}`
      );
    }
    return `advance:${advanceId}:deadline:upcoming:${reminderDaysBefore}:${settlementDueDateIso}`;
  }
  return `advance:${advanceId}:deadline:${kind}:${settlementDueDateIso}`;
}

/**
 * Pure calendar evaluation of deadline notification milestones for one Advance against
 * `Europe/Bucharest` `referenceDateIso`.
 *
 * - Before deadline (`daysUntilDue > 0`): emits an `ADVANCE_DEADLINE_UPCOMING` milestone for
 *   every configured offset `d` where `daysUntilDue <= d`.
 * - On deadline (`daysUntilDue === 0`): emits `ADVANCE_DEADLINE_DUE`.
 * - After deadline (`daysOverdue >= 1`): emits `ADVANCE_OVERDUE`.
 */
export function evaluateAdvanceDeadlineMilestones(
  input: EvaluateAdvanceDeadlineMilestonesInput
): readonly AdvanceDeadlineMilestone[] {
  if (input.status !== AdvanceStatus.ISSUED) {
    return [];
  }

  const settlementDueDateIso = toIsoDateOnly(input.settlementDueDate);
  if (!settlementDueDateIso) {
    return [];
  }

  const referenceDateIso = input.referenceDateIso ?? getCurrentBucharestIsoDate();
  const due = computeAdvanceDueMetrics(input.status, settlementDueDateIso, referenceDateIso);

  if (due.isOverdue && due.daysOverdue !== null && due.daysOverdue >= 1) {
    return [
      {
        type: NotificationType.ADVANCE_OVERDUE,
        eventKey: buildAdvanceDeadlineEventKey(input.advanceId, 'overdue', settlementDueDateIso),
        settlementDueDateIso,
        reminderDaysBefore: null,
      },
    ];
  }

  if (due.daysUntilDue === 0) {
    return [
      {
        type: NotificationType.ADVANCE_DEADLINE_DUE,
        eventKey: buildAdvanceDeadlineEventKey(input.advanceId, 'due', settlementDueDateIso),
        settlementDueDateIso,
        reminderDaysBefore: null,
      },
    ];
  }

  if (due.daysUntilDue !== null && due.daysUntilDue > 0) {
    const offsets = input.reminderDaysBefore ?? getP2FinancialConfig().ADVANCE_REMINDER_DAYS_BEFORE;
    const seen = new Set<number>();
    const milestones: AdvanceDeadlineMilestone[] = [];
    for (const offset of offsets) {
      if (!Number.isInteger(offset) || offset < 1 || seen.has(offset)) {
        continue;
      }
      seen.add(offset);
      if (due.daysUntilDue <= offset) {
        milestones.push({
          type: NotificationType.ADVANCE_DEADLINE_UPCOMING,
          eventKey: buildAdvanceDeadlineEventKey(
            input.advanceId,
            'upcoming',
            settlementDueDateIso,
            offset
          ),
          settlementDueDateIso,
          reminderDaysBefore: offset,
        });
      }
    }
    return milestones;
  }

  return [];
}

/**
 * Scans `ISSUED` advances (optionally restricted to `branches`) and idempotently inserts
 * deadline notifications via PostgreSQL `skipDuplicates: true`.
 */
export async function scanAdvanceDeadlines(
  options: ScanAdvanceDeadlinesOptions = {}
): Promise<ScanAdvanceDeadlinesResult> {
  assertFeatureEnabled(['ADVANCES_ENABLED', 'NOTIFICATIONS_ENABLED'], options.env);

  if (options.branches !== undefined && options.branches.length === 0) {
    return { scannedCount: 0, createdCount: 0 };
  }

  const db = options.client ?? prisma;
  const referenceDateIso = options.referenceDateIso ?? getCurrentBucharestIsoDate();
  const config = getP2FinancialConfig(options.env);

  const advances = await db.advance.findMany({
    where: {
      status: AdvanceStatus.ISSUED,
      settlementDueDate: { not: null },
      ...(options.branches ? { branch: { in: [...options.branches] } } : {}),
    },
    select: {
      id: true,
      authorId: true,
      branch: true,
      status: true,
      settlementDueDate: true,
    },
  });

  const scannedCount = advances.length;
  if (scannedCount === 0) {
    return { scannedCount: 0, createdCount: 0 };
  }

  const evaluated = advances.map((advance) => ({
    advance,
    milestones: evaluateAdvanceDeadlineMilestones({
      advanceId: advance.id,
      status: advance.status,
      settlementDueDate: advance.settlementDueDate,
      referenceDateIso,
      reminderDaysBefore: config.ADVANCE_REMINDER_DAYS_BEFORE,
    }),
  }));

  const branchesNeedingStaff = new Set<Branch>();
  for (const { advance, milestones } of evaluated) {
    if (
      milestones.some(
        (m) =>
          m.type === NotificationType.ADVANCE_DEADLINE_DUE ||
          m.type === NotificationType.ADVANCE_OVERDUE
      )
    ) {
      branchesNeedingStaff.add(advance.branch);
    }
  }

  const staffGrants =
    branchesNeedingStaff.size > 0
      ? await db.userRole.findMany({
          where: {
            role: { in: [Role.FINANCIAR, Role.COORDONATOR_FILIALA] },
            OR: [{ branch: null }, { branch: { in: [...branchesNeedingStaff] } }],
          },
          select: { userId: true, role: true, branch: true },
        })
      : [];

  const getScopedUsers = (role: Role, branch: Branch): string[] =>
    staffGrants
      .filter((grant) => grant.role === role && (grant.branch === null || grant.branch === branch))
      .map((grant) => grant.userId);

  const dedupeKeys = new Set<string>();
  const rows: Prisma.NotificationCreateManyInput[] = [];

  for (const { advance, milestones } of evaluated) {
    for (const milestone of milestones) {
      const recipients = new Set<string>([advance.authorId]);

      if (milestone.type === NotificationType.ADVANCE_DEADLINE_DUE) {
        for (const userId of getScopedUsers(Role.FINANCIAR, advance.branch)) {
          recipients.add(userId);
        }
      } else if (milestone.type === NotificationType.ADVANCE_OVERDUE) {
        for (const userId of getScopedUsers(Role.COORDONATOR_FILIALA, advance.branch)) {
          recipients.add(userId);
        }
        for (const userId of getScopedUsers(Role.FINANCIAR, advance.branch)) {
          recipients.add(userId);
        }
      }

      for (const recipientId of recipients) {
        const pairKey = `${recipientId}\0${milestone.eventKey}`;
        if (dedupeKeys.has(pairKey)) continue;
        dedupeKeys.add(pairKey);
        rows.push({
          recipientId,
          type: milestone.type,
          entity: 'Advance',
          entityId: advance.id,
          eventKey: milestone.eventKey,
        });
      }
    }
  }

  if (rows.length === 0) {
    return { scannedCount, createdCount: 0 };
  }

  const result = await db.notification.createMany({
    data: rows,
    skipDuplicates: true,
  });

  return { scannedCount, createdCount: result.count };
}
