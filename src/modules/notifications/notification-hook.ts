import { ExpenseStatus, NotificationType, Role } from '@prisma/client';
import { G2_WORKFLOW_HOOK_ORDER, type WorkflowHook } from '@/shared/contracts/workflow';

const TYPES = {
  SUBMITTED: NotificationType.EXPENSE_SUBMITTED,
  APPROVED: NotificationType.EXPENSE_APPROVED,
  VERIFIED: NotificationType.EXPENSE_VERIFIED,
  PAID: NotificationType.EXPENSE_PAID,
  REJECTED: NotificationType.EXPENSE_REJECTED,
} as const;

export const notificationWorkflowHook: WorkflowHook = {
  name: 'expense-notification',
  order: G2_WORKFLOW_HOOK_ORDER.notification,
  async afterTransition({ tx, actorId, expenseId, expenseVersion, toStatus, fromStatus }) {
    if (toStatus === ExpenseStatus.DRAFT) return;
    const expense = await tx.expense.findUniqueOrThrow({
      where: { id: expenseId },
      select: { authorId: true, branch: true },
    });
    const isSubmission = toStatus === ExpenseStatus.SUBMITTED;
    const staffRole = isSubmission ? Role.COORDONATOR_FILIALA : Role.FINANCIAR;
    const recipients = new Set(isSubmission ? [] : [expense.authorId]);
    if (isSubmission || toStatus === ExpenseStatus.APPROVED) {
      const users = await tx.userRole.findMany({
        where: { role: staffRole, OR: [{ branch: null }, { branch: expense.branch }] },
        select: { userId: true },
      });
      for (const { userId } of users) recipients.add(userId);
    }
    recipients.delete(actorId);
    if (recipients.size === 0) return;
    const type =
      isSubmission && fromStatus === ExpenseStatus.REJECTED
        ? NotificationType.EXPENSE_RESUBMITTED
        : TYPES[toStatus];
    await tx.notification.createMany({
      data: [...recipients].map((recipientId) => ({
        recipientId,
        type,
        entity: 'Expense',
        entityId: expenseId,
        eventKey: `expense:${expenseId}:${expenseVersion}:${type}`,
      })),
      skipDuplicates: true,
    });
  },
};
