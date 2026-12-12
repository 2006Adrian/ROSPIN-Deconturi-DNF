/**
 * WorkflowService — Sole owner of `Expense.status` transitions (Issue #9 / G0-04).
 *
 * Enforces:
 * - [PDF] pp. 2–3, 7–8 (server-side RBAC, exact 6 states, mandatory reject reason, AC-2, AC-3)
 * - [DECISION] E01 (attachment classification gate on approve -> `409 ATTACHMENT_REVIEW_REQUIRED`)
 * - [DECISION] E05 (VERIFIED -> REJECTED marks active ExpenseDocument `VOIDED`, keeping bytes)
 * - [DECISION] E06 (free-text IBAN detection on `rejectionReason` via `parseRejectExpenseInput`)
 * - [DECISION] E08 (CSRF validated before domain auth in route handlers; distinct error codes)
 * - [DECISION] E09 (persisted snapshot validation via `validateExpenseForSubmission` on submit/resubmit)
 * - [DECISION] E11 (injected `WorkflowHookRegistry`, empty in G0, zero G1/G2 imports, DB-only tx)
 * - [DECISION] E14 (atomic conditional update + AuditLog inside single PostgreSQL transaction)
 */

import {
  DocumentLifecycleStatus,
  ExpenseStatus,
  type Prisma,
  type PrismaClient,
} from '@prisma/client';
import { prisma } from '@/infrastructure/db/prisma';
import { auditService, type AuditAction, type AuditService } from '@/modules/audit/audit.service';
import { assertCanTransitionExpense, type WorkflowTransitionAction } from '@/modules/auth/rbac';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import { EXPENSE_DETAIL_INCLUDE } from '@/modules/expenses/expense.service';
import { validateExpenseForSubmission } from '@/modules/expenses/submission';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import type {
  WorkflowHookContext,
  WorkflowHookRegistryInterface,
} from '@/shared/contracts/workflow';
import { toExpenseDto, type ExpenseDto } from '@/shared/dto/expense-dto';
import { isAttachmentReadyForCoordinatorReview } from '@/shared/privacy/attachment-e01';
import {
  WorkflowActionInputSchema,
  parseRejectExpenseInput,
} from '@/shared/validation/expense-schemas';
import { WorkflowHookRegistry } from './hook-registry';
import { resolveTargetStatus } from './state-machine';

const AUDIT_ACTION_BY_TRANSITION: Readonly<Record<WorkflowTransitionAction, AuditAction>> = {
  submit: 'decont.submitted',
  approve: 'decont.approved',
  reject: 'decont.rejected',
  verify: 'decont.verified',
  pay: 'decont.paid',
};

function parseWorkflowVersionInput(raw: unknown): number {
  const parsed = WorkflowActionInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Date invalide pentru acțiunea de workflow.',
      {
        issues: parsed.error.issues,
      }
    );
  }
  return parsed.data.version;
}

export interface WorkflowServiceDeps {
  readonly db?: PrismaClient;
  readonly audit?: AuditService;
  readonly hooks?: WorkflowHookRegistryInterface;
}

export interface WorkflowTransitionOptions {
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export class WorkflowService {
  private readonly db: PrismaClient;
  private readonly audit: AuditService;
  private readonly hooks: WorkflowHookRegistryInterface;

  constructor(deps: WorkflowServiceDeps = {}) {
    this.db = deps.db ?? prisma;
    this.audit = deps.audit ?? auditService;
    this.hooks = deps.hooks ?? new WorkflowHookRegistry();
  }

  async submit(
    viewer: AuthenticatedViewer,
    expenseId: string,
    rawBody: unknown
  ): Promise<ExpenseDto> {
    const version = parseWorkflowVersionInput(rawBody);
    return this.transition(viewer, expenseId, 'submit', version);
  }

  async approve(
    viewer: AuthenticatedViewer,
    expenseId: string,
    rawBody: unknown,
    options?: WorkflowTransitionOptions
  ): Promise<ExpenseDto> {
    const version = parseWorkflowVersionInput(rawBody);
    return this.transition(viewer, expenseId, 'approve', version, undefined, options?.metadata);
  }

  async reject(
    viewer: AuthenticatedViewer,
    expenseId: string,
    rawBody: unknown
  ): Promise<ExpenseDto> {
    const parsed = parseRejectExpenseInput(rawBody);
    return this.transition(viewer, expenseId, 'reject', parsed.version, parsed.reason);
  }

  async verify(
    viewer: AuthenticatedViewer,
    expenseId: string,
    rawBody: unknown
  ): Promise<ExpenseDto> {
    const version = parseWorkflowVersionInput(rawBody);
    return this.transition(viewer, expenseId, 'verify', version);
  }

  async pay(
    viewer: AuthenticatedViewer,
    expenseId: string,
    rawBody: unknown,
    options?: WorkflowTransitionOptions
  ): Promise<ExpenseDto> {
    const version = parseWorkflowVersionInput(rawBody);
    return this.transition(viewer, expenseId, 'pay', version, undefined, options?.metadata);
  }

  private async transition(
    viewer: AuthenticatedViewer,
    expenseId: string,
    action: WorkflowTransitionAction,
    expectedVersion: number,
    rejectionReason?: string,
    metadata?: Readonly<Record<string, unknown>>
  ): Promise<ExpenseDto> {
    const updated = await this.db.$transaction(async (tx) => {
      // 1. Read persisted expense (+ lines + attachments) inside the transaction
      const existing = await tx.expense.findUnique({
        where: { id: expenseId },
        include: EXPENSE_DETAIL_INCLUDE,
      });

      if (!existing) {
        throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
      }

      // 2. Enforce visibility (404), AC-3 anti-self-approval (403 SELF_APPROVAL_FORBIDDEN),
      //    role + E15 branch scope (403 FORBIDDEN), and expected state precondition (409)
      assertCanTransitionExpense(viewer, existing, action);

      // 3. Optimistic locking check & target state resolution
      if (existing.version !== expectedVersion) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Versiunea decontului nu mai este actuală. Reîncarcă datele.'
        );
      }

      const fromStatus = existing.status;
      const toStatus = resolveTargetStatus(action, fromStatus);

      // 4. Transition-specific domain checks
      let validatedSubmitTotalMinor: number | undefined;
      if (action === 'submit') {
        const result = validateExpenseForSubmission(existing);
        validatedSubmitTotalMinor = result.totalMinor;
      }

      if (action === 'approve') {
        const hasUnreadyAttachment = existing.lines.some((line) =>
          line.attachments.some((att) => !isAttachmentReadyForCoordinatorReview(att))
        );
        if (hasUnreadyAttachment) {
          throw new AppError(
            409,
            ERROR_CODES.ATTACHMENT_REVIEW_REQUIRED,
            'Aprobarea necesită clasificarea atașamentelor sau verificarea copiei redactate pentru documentele sensibile.'
          );
        }
      }

      const nextVersion = expectedVersion + 1;
      const hookCtx: WorkflowHookContext = {
        tx,
        actorId: viewer.id,
        expenseId,
        fromStatus,
        toStatus,
        expenseVersion: nextVersion,
        metadata: {
          ...(metadata ?? {}),
          actorViewer: viewer,
        },
      };

      const orderedHooks = this.hooks.getOrderedHooks();

      // 5. Run beforeTransition hooks in deterministic order (E11)
      for (const hook of orderedHooks) {
        if (hook.beforeTransition) {
          await hook.beforeTransition(hookCtx);
        }
      }

      // 6. Conditional atomic Expense update (WHERE id AND version AND status)
      const now = new Date();
      const updateData: Prisma.ExpenseUpdateManyMutationInput = {
        status: toStatus,
        version: { increment: 1 },
      };

      if (action === 'submit') {
        updateData.totalMinor = validatedSubmitTotalMinor;
        updateData.submittedAt = now;
        updateData.approvedAt = null;
        updateData.verifiedAt = null;
        updateData.paidAt = null;
        updateData.rejectionReason = null;
        if (fromStatus === ExpenseStatus.REJECTED) {
          updateData.expenseContentVersion = { increment: 1 };
        }
      } else if (action === 'approve') {
        updateData.approvedAt = now;
      } else if (action === 'verify') {
        updateData.verifiedAt = now;
      } else if (action === 'pay') {
        updateData.paidAt = now;
      } else if (action === 'reject') {
        updateData.rejectionReason = rejectionReason ?? null;
      }

      const updateRes = await tx.expense.updateMany({
        where: {
          id: expenseId,
          version: expectedVersion,
          status: fromStatus,
        },
        data: updateData,
      });

      if (updateRes.count !== 1) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Decontul a fost modificat concurent. Reîncarcă versiunea curentă.'
        );
      }

      // 7. [DECISION] E05: On VERIFIED -> REJECTED, mark active ExpenseDocument(s) VOIDED keeping bytes
      let voidedDocuments = 0;
      if (fromStatus === ExpenseStatus.VERIFIED && toStatus === ExpenseStatus.REJECTED) {
        const voidRes = await tx.expenseDocument.updateMany({
          where: {
            expenseId,
            lifecycleStatus: DocumentLifecycleStatus.ACTIVE,
          },
          data: {
            lifecycleStatus: DocumentLifecycleStatus.VOIDED,
            voidedAt: now,
            voidReason: 'EXPENSE_REJECTED_FROM_VERIFIED',
          },
        });
        voidedDocuments = voidRes.count;
      }

      // 8. Run afterTransition hooks in deterministic order (E11)
      for (const hook of orderedHooks) {
        if (hook.afterTransition) {
          await hook.afterTransition(hookCtx);
        }
      }

      // 9. Atomic AuditLog in the same transaction (E14)
      const auditDetails: Record<string, unknown> = {
        fromStatus,
        toStatus,
        version: nextVersion,
        ...(validatedSubmitTotalMinor !== undefined
          ? { totalMinor: validatedSubmitTotalMinor }
          : {}),
        ...(rejectionReason !== undefined ? { reason: rejectionReason } : {}),
        ...(voidedDocuments > 0 ? { voidedDocuments } : {}),
      };

      await this.audit.log(tx, {
        actorId: viewer.id,
        action: AUDIT_ACTION_BY_TRANSITION[action],
        entity: 'Expense',
        entityId: expenseId,
        details: auditDetails,
      });

      return tx.expense.findUniqueOrThrow({
        where: { id: expenseId },
        include: EXPENSE_DETAIL_INCLUDE,
      });
    });

    return toExpenseDto(updated, viewer);
  }
}

export const workflowService = new WorkflowService();
