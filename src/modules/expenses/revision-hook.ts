import { ExpenseStatus } from '@prisma/client';
import { detectForbiddenIbanInText } from '@/shared/privacy/iban-detector';
import { G2_WORKFLOW_HOOK_ORDER, type WorkflowHook } from '@/shared/contracts/workflow';
import { ExpenseRevisionSnapshotSchema } from '@/shared/validation/g2-schemas';

function safeMetadata(text: string | null) {
  return text && !detectForbiddenIbanInText(text).detected ? text : null;
}

export const revisionWorkflowHook: WorkflowHook = {
  name: 'expense-revision',
  order: G2_WORKFLOW_HOOK_ORDER.expenseRevision,
  async afterTransition({ tx, toStatus, expenseId, expenseVersion, actorId }) {
    if (toStatus !== ExpenseStatus.SUBMITTED) return;
    const expense = await tx.expense.findUniqueOrThrow({
      where: { id: expenseId },
      select: {
        project: true,
        branch: true,
        totalMinor: true,
        submittedAt: true,
        lines: {
          select: {
            date: true,
            supplier: true,
            documentType: true,
            documentNumber: true,
            amountMinor: true,
            _count: { select: { attachments: true } },
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
      },
    });
    if (!expense.submittedAt) throw new Error('Submitted expense is missing its timestamp.');
    const snapshot = ExpenseRevisionSnapshotSchema.parse({
      project: expense.project,
      branch: expense.branch,
      totalMinor: expense.totalMinor,
      lines: expense.lines.map((line) => ({
        date: line.date?.toISOString().slice(0, 10),
        supplier: safeMetadata(line.supplier),
        documentType: line.documentType,
        documentNumber: safeMetadata(line.documentNumber),
        amountMinor: line.amountMinor,
        attachmentCount: line._count.attachments,
      })),
    });
    await tx.expenseRevision.create({
      data: { expenseId, expenseVersion, actorId, submittedAt: expense.submittedAt, snapshot },
    });
  },
};
