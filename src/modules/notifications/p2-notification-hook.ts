/**
 * Transactional P2 notification helpers for Advance lifecycle transitions and
 * ProjectBudget threshold/overspend alerts (#101 / P2-11, ADR-0005 §§3.5, 4.2).
 *
 * Guarantees:
 * - Runs exclusively inside the caller's `Prisma.TransactionClient` (no external I/O).
 * - Uses deterministic `eventKey` + `createMany({ skipDuplicates: true })` backed by
 *   PostgreSQL `@@unique([recipientId, eventKey])`.
 * - Stores ONLY typed event metadata (`type`, `entity`, `entityId`, `eventKey`) — zero IBAN or free-text.
 */

import { AdvanceStatus, Branch, NotificationType, Prisma, Role } from '@prisma/client';
import { getFeatureFlags } from '@/shared/contracts/feature-flags';

export interface RecordAdvanceTransitionNotificationsInput {
  readonly advanceId: string;
  readonly branch: Branch;
  readonly authorId: string;
  readonly version: number;
  readonly toStatus: AdvanceStatus;
  readonly isResubmit?: boolean;
  readonly actorId?: string;
  readonly env?: Record<string, string | undefined>;
}

export interface RecordBudgetThresholdNotificationsInput {
  readonly budgetId: string;
  readonly branch: Branch;
  readonly entryId: string;
  readonly crossedThresholds: readonly number[];
  readonly availableMinor: number;
  readonly env?: Record<string, string | undefined>;
}

const ADVANCE_STATUS_NOTIFICATION_TYPES = {
  [AdvanceStatus.SUBMITTED]: NotificationType.ADVANCE_SUBMITTED,
  [AdvanceStatus.APPROVED]: NotificationType.ADVANCE_APPROVED,
  [AdvanceStatus.REJECTED]: NotificationType.ADVANCE_REJECTED,
  [AdvanceStatus.ISSUED]: NotificationType.ADVANCE_ISSUED,
  [AdvanceStatus.SETTLED]: NotificationType.ADVANCE_SETTLED,
} as const;

export function buildAdvanceTransitionEventKey(
  advanceId: string,
  version: number,
  type: NotificationType
): string {
  return `advance:${advanceId}:${version}:${type}`;
}

export function buildBudgetThresholdEventKey(
  budgetId: string,
  entryId: string,
  threshold: number
): string {
  return `budget:${budgetId}:entry:${entryId}:threshold:${threshold}`;
}

export function buildBudgetOverspendEventKey(budgetId: string, entryId: string): string {
  return `budget:${budgetId}:entry:${entryId}:overspend`;
}

/**
 * Records idempotent in-app notifications for an Advance lifecycle transition inside the caller's transaction.
 */
export async function recordAdvanceTransitionNotifications(
  tx: Prisma.TransactionClient,
  input: RecordAdvanceTransitionNotificationsInput
): Promise<number> {
  if (!getFeatureFlags(input.env).NOTIFICATIONS_ENABLED) {
    return 0;
  }

  if (input.toStatus === AdvanceStatus.DRAFT) {
    return 0;
  }

  const isSubmission = input.toStatus === AdvanceStatus.SUBMITTED;
  const type: NotificationType =
    isSubmission && input.isResubmit
      ? NotificationType.ADVANCE_RESUBMITTED
      : ADVANCE_STATUS_NOTIFICATION_TYPES[input.toStatus];

  const recipients = new Set<string>(isSubmission ? [] : [input.authorId]);

  if (isSubmission || input.toStatus === AdvanceStatus.APPROVED) {
    const staffRole = isSubmission ? Role.COORDONATOR_FILIALA : Role.FINANCIAR;
    const users = await tx.userRole.findMany({
      where: {
        role: staffRole,
        OR: [{ branch: null }, { branch: input.branch }],
      },
      select: { userId: true },
    });
    for (const { userId } of users) {
      recipients.add(userId);
    }
  }

  // Never notify the triggering actor (and on submit/resubmit, never notify the submitting author)
  if (input.actorId) {
    recipients.delete(input.actorId);
  }
  if (isSubmission) {
    recipients.delete(input.authorId);
  }

  if (recipients.size === 0) {
    return 0;
  }

  const eventKey = buildAdvanceTransitionEventKey(input.advanceId, input.version, type);
  const result = await tx.notification.createMany({
    data: [...recipients].map((recipientId) => ({
      recipientId,
      type,
      entity: 'Advance',
      entityId: input.advanceId,
      eventKey,
    })),
    skipDuplicates: true,
  });

  return result.count;
}

/**
 * Records idempotent `BUDGET_THRESHOLD_WARNING` / `BUDGET_OVERSPEND_ALERT` notifications for
 * scoped `COORDONATOR_FILIALA` and `FINANCIAR` staff (NEVER `VOLUNTAR`) inside the caller's transaction.
 */
export async function recordBudgetThresholdNotifications(
  tx: Prisma.TransactionClient,
  input: RecordBudgetThresholdNotificationsInput
): Promise<number> {
  if (!getFeatureFlags(input.env).NOTIFICATIONS_ENABLED) {
    return 0;
  }

  const validThresholds = input.crossedThresholds.filter(
    (threshold) => Number.isInteger(threshold) && threshold > 0
  );

  let event: { readonly type: NotificationType; readonly eventKey: string } | null = null;

  if (input.availableMinor < 0) {
    event = {
      type: NotificationType.BUDGET_OVERSPEND_ALERT,
      eventKey: buildBudgetOverspendEventKey(input.budgetId, input.entryId),
    };
  } else if (validThresholds.length > 0) {
    const highestThreshold = Math.max(...validThresholds);
    event = {
      type: NotificationType.BUDGET_THRESHOLD_WARNING,
      eventKey: buildBudgetThresholdEventKey(input.budgetId, input.entryId, highestThreshold),
    };
  }

  if (!event) {
    return 0;
  }

  const staff = await tx.userRole.findMany({
    where: {
      role: { in: [Role.COORDONATOR_FILIALA, Role.FINANCIAR] },
      OR: [{ branch: null }, { branch: input.branch }],
    },
    select: { userId: true },
  });

  const recipients = new Set(staff.map((row) => row.userId));
  if (recipients.size === 0) {
    return 0;
  }

  const result = await tx.notification.createMany({
    data: [...recipients].map((recipientId) => ({
      recipientId,
      type: event.type,
      entity: 'ProjectBudget',
      entityId: input.budgetId,
      eventKey: event.eventKey,
    })),
    skipDuplicates: true,
  });

  return result.count;
}
