/**
 * Advance Lifecycle Service (Issue #20 / P2-05, ADR-0005 §4.1–§4.2).
 *
 * Sole owner of Advance CRUD and pre-settlement lifecycle transitions:
 *   DRAFT -> SUBMITTED -> APPROVED -> ISSUED (plus REJECTED -> SUBMITTED and deadline extensions).
 *
 * Enforces:
 * - Feature flag guard (`assertFeatureEnabled('ADVANCES_ENABLED')` -> `403 FEATURE_DISABLED`).
 * - E15 branch scoping (`validateCreateBranch`, `getVisibleAdvanceBranches`, `assertCanViewAdvance`).
 * - Strict AC-3 anti-self-approval (`403 SELF_APPROVAL_FORBIDDEN` BEFORE role/state checks on
 *   `approve`, `reject`, `issue`, `extend_deadline`). Read-only `ADMIN` oversight (`403 FORBIDDEN`).
 * - Canonical row lock (`SELECT id FROM "Advance" WHERE id = $1 FOR UPDATE`) + optimistic locking
 *   (`version` -> `409 CONFLICT`) + `mapP2ConstraintError`.
 * - Atomic `prisma.$transaction` with `AuditService` and append-only `FinancialMovement` (`ADVANCE_ISSUED`,
 *   idempotency key `advance:${id}:issue`) / `AdvanceDeadlineExtension`.
 * - Derived `OVERDUE` metrics via `toAdvanceDto` (NEVER a new enum value) + non-blocking overdue warning
 *   on `createAdvance` and `submitAdvance`.
 * - Zero PDF bytes loaded or serialized (`documents.revisions` selects metadata columns only).
 * - Optional `AdvanceLifecycleHooks` (`onApprove`, `onIssue`, `onReject`) for Wave 3 (`#98`) budget ledger.
 */

import {
  AdvanceStatus,
  FinancialMovementType,
  type Branch,
  type Prisma,
  type PrismaClient,
} from '@prisma/client';
import { mapP2ConstraintError } from '@/infrastructure/db/constraint-errors';
import { prisma } from '@/infrastructure/db/prisma';
import { auditService, type AuditService } from '@/modules/audit/audit.service';
import { validateCreateBranch } from '@/modules/auth/branch-scope';
import {
  assertCanEditAdvance,
  assertCanTransitionAdvance,
  assertCanViewAdvance,
  getVisibleAdvanceBranches,
} from '@/modules/auth/rbac';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import { AppError, ERROR_CODES, P2_ERROR_CODES } from '@/shared/contracts/errors';
import { assertFeatureEnabled, getP2FinancialConfig } from '@/shared/contracts/feature-flags';
import {
  getCurrentBucharestIsoDate,
  toAdvanceDto,
  type AdvanceDto,
} from '@/shared/dto/advance-dto';
import {
  AdvanceWorkflowActionInputSchema,
  parseAdvanceCreateInput,
  parseAdvancePatchInput,
  parseApproveAdvanceInput,
  parseExtendAdvanceDeadlineInput,
  parseIssueAdvanceInput,
  parseRejectAdvanceInput,
  type AdvanceListQuery,
} from '@/shared/validation/p2-advance-schemas';
import {
  assertNewDueDateAfterCurrent,
  computeSettlementDueDate,
  parseIsoCalendarDateToUtcDate,
  resolveAdvanceTargetStatus,
  validateIssuedAmountMatchesRequested,
} from './advance-state-machine';

export const ADVANCE_LIST_INCLUDE = {
  author: {
    select: {
      id: true,
      name: true,
    },
  },
  projectCatalog: {
    select: {
      code: true,
      name: true,
    },
  },
  settlements: {
    orderBy: [{ linkedAt: 'desc' as const }, { id: 'desc' as const }],
  },
} satisfies Prisma.AdvanceInclude;

/**
 * Detail include for `getAdvance` and mutation responses.
 * Strictly selects metadata fields ONLY on `documents.revisions` so `fullPdfBytes` and
 * `redactedPdfBytes` are never loaded from PostgreSQL or passed across DTO boundaries.
 */
export const ADVANCE_DETAIL_INCLUDE = {
  author: {
    select: {
      id: true,
      name: true,
    },
  },
  projectCatalog: {
    select: {
      code: true,
      name: true,
    },
  },
  settlements: {
    orderBy: [{ linkedAt: 'desc' as const }, { id: 'desc' as const }],
  },
  deadlineExtensions: {
    orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
    include: {
      actor: {
        select: {
          id: true,
          name: true,
        },
      },
    },
  },
  financialMovements: {
    orderBy: [{ recordedAt: 'asc' as const }, { id: 'asc' as const }],
    include: {
      confirmedBy: {
        select: {
          id: true,
          name: true,
        },
      },
    },
  },
  documents: {
    orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
    include: {
      revisions: {
        orderBy: [{ revision: 'desc' as const }],
        select: {
          id: true,
          revision: true,
          advanceRowVersionAtGeneration: true,
          templateVersion: true,
          generatedById: true,
          generatedAt: true,
          fullSha256: true,
          redactedSha256: true,
        },
      },
    },
  },
} satisfies Prisma.AdvanceInclude;

export interface AdvanceOverdueWarning {
  readonly hasOverdueAdvances: boolean;
  readonly overdueCount: number;
  readonly overdueAdvanceIds: readonly string[];
}

export interface AdvanceMutationWithWarningResult {
  readonly advance: AdvanceDto;
  readonly overdueWarning: AdvanceOverdueWarning;
}

export interface AdvanceListResult {
  readonly items: readonly AdvanceDto[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export interface AdvanceLifecycleHookAdvance {
  readonly id: string;
  readonly authorId: string;
  readonly project: string;
  readonly branch: Branch;
  readonly budgetId: string | null;
  readonly requestedMinor: number;
  readonly issuedMinor: number | null;
  readonly status: AdvanceStatus;
  readonly version: number;
  readonly approvedAt: Date | null;
  readonly issuedAt: Date | null;
  readonly issuedTransactionDate: Date | null;
  readonly settlementDueDate: Date | null;
}

export interface AdvanceLifecycleHookContext {
  readonly viewer: AuthenticatedViewer;
  readonly fromStatus: AdvanceStatus;
  readonly toStatus: AdvanceStatus;
  readonly nextVersion: number;
  readonly now: Date;
  readonly overspendJustification?: string | null;
  readonly rejectionReason?: string;
  readonly issuedTransactionDate?: string;
  readonly issuedReference?: string;
  readonly settlementDueDate?: string;
}

export interface AdvancePreLockSnapshot {
  readonly id: string;
  readonly project: string;
  readonly branch: Branch;
  readonly budgetId: string | null;
  readonly status: AdvanceStatus;
  readonly requestedMinor: number;
}

export type AdvanceBeforeLockHookHandler = (
  tx: Prisma.TransactionClient,
  preAdvance: AdvancePreLockSnapshot
) => Promise<void>;

export type AdvanceLifecycleHookHandler = (
  tx: Prisma.TransactionClient,
  advance: AdvanceLifecycleHookAdvance,
  ctx: AdvanceLifecycleHookContext
) => Promise<void>;

/**
 * Optional transactional hooks invoked inside the same `prisma.$transaction` on lifecycle transitions.
 * Default no-op in Wave 2 (#20); Wave 3 (#98) plugs in budget ledger & P2 notification hooks cleanly.
 */
export interface AdvanceLifecycleHooks {
  readonly beforeAdvanceLock?: AdvanceBeforeLockHookHandler;
  readonly onSubmit?: AdvanceLifecycleHookHandler;
  readonly onApprove?: AdvanceLifecycleHookHandler;
  readonly onIssue?: AdvanceLifecycleHookHandler;
  readonly onReject?: AdvanceLifecycleHookHandler;
}

export interface AdvanceServiceDeps {
  readonly db?: PrismaClient;
  readonly auditService?: AuditService;
  readonly now?: () => Date;
  readonly env?: Record<string, string | undefined>;
  readonly lifecycleHooks?: AdvanceLifecycleHooks;
}

const NOOP_LIFECYCLE_HOOKS: AdvanceLifecycleHooks = {};

function parseWorkflowVersionInput(raw: unknown): number {
  const parsed = AdvanceWorkflowActionInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Date invalide pentru acțiunea asupra avansului.',
      { issues: parsed.error.issues }
    );
  }
  return parsed.data.version;
}

async function lockBudgetRow(tx: Prisma.TransactionClient, budgetId: string): Promise<void> {
  await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "ProjectBudget" WHERE "id" = ${budgetId} FOR UPDATE
  `;
}

async function lockAdvanceRow(tx: Prisma.TransactionClient, advanceId: string): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "Advance" WHERE id = ${advanceId} FOR UPDATE
  `;
  if (rows.length === 0) {
    throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
  }
}

async function assertActiveProject(
  tx: Prisma.TransactionClient,
  projectCode: string
): Promise<void> {
  const project = await tx.project.findUnique({
    where: { code: projectCode },
    select: { code: true, active: true },
  });
  if (!project || !project.active) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Proiectul selectat nu există sau nu este activ.',
      { field: 'project', project: projectCode }
    );
  }
}

async function findAuthorOverdueAdvances(
  tx: Prisma.TransactionClient,
  authorId: string,
  referenceDateIso: string
): Promise<AdvanceOverdueWarning> {
  const referenceUtcDate = parseIsoCalendarDateToUtcDate(referenceDateIso);
  const overdueRows = await tx.advance.findMany({
    where: {
      authorId,
      status: AdvanceStatus.ISSUED,
      settlementDueDate: { lt: referenceUtcDate },
    },
    select: { id: true },
    orderBy: [{ settlementDueDate: 'asc' }, { id: 'asc' }],
  });

  return {
    hasOverdueAdvances: overdueRows.length > 0,
    overdueCount: overdueRows.length,
    overdueAdvanceIds: overdueRows.map((row) => row.id),
  };
}

export class AdvanceService {
  private readonly db: PrismaClient;
  private readonly audit: AuditService;
  private readonly now: () => Date;
  private readonly envOverride?: Record<string, string | undefined>;
  private lifecycleHooks: AdvanceLifecycleHooks;

  constructor(deps: AdvanceServiceDeps = {}) {
    this.db = deps.db ?? prisma;
    this.audit = deps.auditService ?? auditService;
    this.now = deps.now ?? (() => new Date());
    this.envOverride = deps.env;
    this.lifecycleHooks = deps.lifecycleHooks ?? NOOP_LIFECYCLE_HOOKS;
  }

  /**
   * Attaches or replaces transactional lifecycle hooks at runtime bootstrap
   * (enables Wave 3 #98 budget ledger & notification wiring on the exported singleton).
   */
  setLifecycleHooks(hooks: AdvanceLifecycleHooks): void {
    this.lifecycleHooks = hooks;
  }

  /**
   * Acquires locks in canonical ADR-0005 §5.2 order (`Project -> ProjectBudget -> Advance`):
   * reads a lightweight snapshot, locks any already-bound `ProjectBudget` and invokes optional
   * `beforeAdvanceLock` BEFORE locking the `Advance` row. Callers MUST still re-read the full
   * `Advance` row and verify optimistic `version` after locking.
   */
  private async lockAdvanceInCanonicalOrder(
    tx: Prisma.TransactionClient,
    advanceId: string
  ): Promise<void> {
    const preAdvance = await tx.advance.findUnique({
      where: { id: advanceId },
      select: {
        id: true,
        project: true,
        branch: true,
        budgetId: true,
        status: true,
        requestedMinor: true,
      },
    });

    if (preAdvance) {
      if (preAdvance.budgetId) {
        await lockBudgetRow(tx, preAdvance.budgetId);
      }
      if (this.lifecycleHooks.beforeAdvanceLock) {
        await this.lifecycleHooks.beforeAdvanceLock(tx, preAdvance);
      }
    }

    await lockAdvanceRow(tx, advanceId);
  }

  private getEnv(): Record<string, string | undefined> {
    return this.envOverride ?? process.env;
  }

  private assertEnabled(): void {
    assertFeatureEnabled('ADVANCES_ENABLED', this.getEnv());
  }

  private getReferenceDateIso(at: Date = this.now()): string {
    return getCurrentBucharestIsoDate(at);
  }

  /**
   * Lists advances visible within the authenticated viewer's E15 role & branch scope.
   */
  async listAdvances(
    viewer: AuthenticatedViewer,
    query: AdvanceListQuery
  ): Promise<AdvanceListResult> {
    this.assertEnabled();

    const { ownOnly, scopedBranches } = getVisibleAdvanceBranches(viewer);
    const scopeWhere: Prisma.AdvanceWhereInput = ownOnly
      ? { authorId: viewer.id }
      : {
          OR: [{ authorId: viewer.id }, { branch: { in: [...scopedBranches] } }],
        };

    const filters: Prisma.AdvanceWhereInput[] = [scopeWhere];
    if (query.status !== undefined) {
      filters.push({ status: query.status });
    }
    if (query.branch !== undefined) {
      filters.push({ branch: query.branch });
    }
    if (query.project !== undefined) {
      filters.push({ project: query.project });
    }

    const where: Prisma.AdvanceWhereInput = filters.length === 1 ? scopeWhere : { AND: filters };
    const skip = (query.page - 1) * query.pageSize;

    const [rows, total] = await Promise.all([
      this.db.advance.findMany({
        where,
        include: ADVANCE_LIST_INCLUDE,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip,
        take: query.pageSize,
      }),
      this.db.advance.count({ where }),
    ]);

    const referenceDateIso = this.getReferenceDateIso();
    return {
      items: rows.map((row) => toAdvanceDto(row, { referenceDateIso })),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  /**
   * Loads a single Advance by ID, enforcing visibility (`404 RESOURCE_NOT_FOUND` out-of-scope)
   * and returning document metadata only (never PDF bytea columns).
   */
  async getAdvance(viewer: AuthenticatedViewer, advanceId: string): Promise<AdvanceDto> {
    this.assertEnabled();

    const advance = await this.db.advance.findUnique({
      where: { id: advanceId },
      include: ADVANCE_DETAIL_INCLUDE,
    });

    if (!advance) {
      throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
    }

    assertCanViewAdvance(viewer, advance);
    return toAdvanceDto(advance, { referenceDateIso: this.getReferenceDateIso() });
  }

  /**
   * Creates a new `DRAFT` advance (`VOLUNTAR` in E15 scope), validates active `Project`,
   * writes atomic `advance.created` audit log, and returns non-blocking overdue warnings.
   */
  async createAdvance(
    viewer: AuthenticatedViewer,
    rawBody: unknown
  ): Promise<AdvanceMutationWithWarningResult> {
    this.assertEnabled();

    const input = parseAdvanceCreateInput(rawBody);
    const branch = validateCreateBranch(viewer, input.branch);
    const referenceDateIso = this.getReferenceDateIso();

    try {
      return await this.db.$transaction(async (tx) => {
        await assertActiveProject(tx, input.project);

        const created = await tx.advance.create({
          data: {
            authorId: viewer.id,
            project: input.project,
            branch,
            requestedMinor: input.requestedMinor,
            purpose: input.purpose,
            status: AdvanceStatus.DRAFT,
            version: 1,
          },
          include: ADVANCE_DETAIL_INCLUDE,
        });

        await this.audit.log(tx, {
          actorId: viewer.id,
          action: 'advance.created',
          entity: 'Advance',
          entityId: created.id,
          details: {
            branch: created.branch,
            project: created.project,
            requestedMinor: created.requestedMinor,
            status: created.status,
            version: created.version,
          },
        });

        const overdueWarning = await findAuthorOverdueAdvances(tx, viewer.id, referenceDateIso);

        return {
          advance: toAdvanceDto(created, { referenceDateIso }),
          overdueWarning,
        };
      });
    } catch (err) {
      throw mapP2ConstraintError(err);
    }
  }

  /**
   * Updates editable `DRAFT`/`REJECTED` advance fields by its author with row locking,
   * optimistic concurrency (`409 CONFLICT`), and atomic `advance.updated` audit log.
   */
  async updateAdvance(
    viewer: AuthenticatedViewer,
    advanceId: string,
    rawBody: unknown
  ): Promise<AdvanceDto> {
    this.assertEnabled();

    const input = parseAdvancePatchInput(rawBody);
    const referenceDateIso = this.getReferenceDateIso();

    try {
      return await this.db.$transaction(async (tx) => {
        await lockAdvanceRow(tx, advanceId);

        const existing = await tx.advance.findUnique({
          where: { id: advanceId },
        });
        if (!existing) {
          throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
        }

        assertCanEditAdvance(viewer, existing);

        if (existing.version !== input.version) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Versiunea avansului nu mai este actuală. Reîncarcă datele.'
          );
        }

        if (input.project !== undefined && input.project !== existing.project) {
          await assertActiveProject(tx, input.project);
        }

        const changedFields: string[] = [];
        const updateData: Prisma.AdvanceUncheckedUpdateManyInput = {
          version: { increment: 1 },
        };

        if (input.project !== undefined) {
          updateData.project = input.project;
          changedFields.push('project');
        }
        if (input.requestedMinor !== undefined) {
          updateData.requestedMinor = input.requestedMinor;
          changedFields.push('requestedMinor');
        }
        if (input.purpose !== undefined) {
          updateData.purpose = input.purpose;
          changedFields.push('purpose');
        }

        const res = await tx.advance.updateMany({
          where: {
            id: advanceId,
            version: input.version,
            status: { in: [AdvanceStatus.DRAFT, AdvanceStatus.REJECTED] },
          },
          data: updateData,
        });

        if (res.count !== 1) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Avansul a fost modificat concurent. Reîncarcă versiunea curentă.'
          );
        }

        const nextVersion = input.version + 1;
        await this.audit.log(tx, {
          actorId: viewer.id,
          action: 'advance.updated',
          entity: 'Advance',
          entityId: advanceId,
          details: {
            version: nextVersion,
            changedFields,
            branch: existing.branch,
            project: input.project ?? existing.project,
            requestedMinor: input.requestedMinor ?? existing.requestedMinor,
          },
        });

        const updated = await tx.advance.findUniqueOrThrow({
          where: { id: advanceId },
          include: ADVANCE_DETAIL_INCLUDE,
        });

        return toAdvanceDto(updated, { referenceDateIso });
      });
    } catch (err) {
      throw mapP2ConstraintError(err);
    }
  }

  /**
   * Submits (`DRAFT -> SUBMITTED`) or resubmits (`REJECTED -> SUBMITTED`) an advance by its author.
   * Returns non-blocking `overdueWarning` alongside the updated DTO.
   */
  async submitAdvance(
    viewer: AuthenticatedViewer,
    advanceId: string,
    rawBody: unknown
  ): Promise<AdvanceMutationWithWarningResult> {
    this.assertEnabled();

    const expectedVersion = parseWorkflowVersionInput(rawBody);
    const now = this.now();
    const referenceDateIso = this.getReferenceDateIso(now);

    try {
      return await this.db.$transaction(async (tx) => {
        await lockAdvanceRow(tx, advanceId);

        const existing = await tx.advance.findUnique({
          where: { id: advanceId },
        });
        if (!existing) {
          throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
        }

        assertCanTransitionAdvance(viewer, existing, 'submit');

        if (existing.version !== expectedVersion) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Versiunea avansului nu mai este actuală. Reîncarcă datele.'
          );
        }

        const fromStatus = existing.status;
        const toStatus = resolveAdvanceTargetStatus('submit', fromStatus);
        const nextVersion = expectedVersion + 1;

        const res = await tx.advance.updateMany({
          where: {
            id: advanceId,
            version: expectedVersion,
            status: fromStatus,
          },
          data: {
            status: toStatus,
            version: { increment: 1 },
            submittedAt: now,
            rejectionReason: null,
            approvedAt: null,
            approvedById: null,
            budgetOverspendJustification: null,
          },
        });

        if (res.count !== 1) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Avansul a fost modificat concurent. Reîncarcă versiunea curentă.'
          );
        }

        if (this.lifecycleHooks.onSubmit) {
          const hookAdvance: AdvanceLifecycleHookAdvance = {
            id: existing.id,
            authorId: existing.authorId,
            project: existing.project,
            branch: existing.branch,
            budgetId: existing.budgetId,
            requestedMinor: existing.requestedMinor,
            issuedMinor: existing.issuedMinor,
            status: toStatus,
            version: nextVersion,
            approvedAt: null,
            issuedAt: existing.issuedAt,
            issuedTransactionDate: existing.issuedTransactionDate,
            settlementDueDate: existing.settlementDueDate,
          };
          await this.lifecycleHooks.onSubmit(tx, hookAdvance, {
            viewer,
            fromStatus,
            toStatus,
            nextVersion,
            now,
          });
        }

        await this.audit.log(tx, {
          actorId: viewer.id,
          action:
            fromStatus === AdvanceStatus.REJECTED ? 'advance.resubmitted' : 'advance.submitted',
          entity: 'Advance',
          entityId: advanceId,
          details: {
            fromStatus,
            toStatus,
            version: nextVersion,
            branch: existing.branch,
            project: existing.project,
            requestedMinor: existing.requestedMinor,
          },
        });

        const updated = await tx.advance.findUniqueOrThrow({
          where: { id: advanceId },
          include: ADVANCE_DETAIL_INCLUDE,
        });
        const overdueWarning = await findAuthorOverdueAdvances(
          tx,
          existing.authorId,
          referenceDateIso
        );

        return {
          advance: toAdvanceDto(updated, { referenceDateIso }),
          overdueWarning,
        };
      });
    } catch (err) {
      throw mapP2ConstraintError(err);
    }
  }

  /**
   * Approves a `SUBMITTED` advance (`COORDONATOR_FILIALA` in branch scope, `actorId !== authorId`).
   */
  async approveAdvance(
    viewer: AuthenticatedViewer,
    advanceId: string,
    rawBody: unknown
  ): Promise<AdvanceDto> {
    this.assertEnabled();

    const input = parseApproveAdvanceInput(rawBody);
    const now = this.now();
    const referenceDateIso = this.getReferenceDateIso(now);

    try {
      return await this.db.$transaction(async (tx) => {
        await this.lockAdvanceInCanonicalOrder(tx, advanceId);

        const existing = await tx.advance.findUnique({
          where: { id: advanceId },
        });
        if (!existing) {
          throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
        }

        assertCanTransitionAdvance(viewer, existing, 'approve');

        if (existing.version !== input.version) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Versiunea avansului nu mai este actuală. Reîncarcă datele.'
          );
        }

        const fromStatus = existing.status;
        const toStatus = resolveAdvanceTargetStatus('approve', fromStatus);
        const nextVersion = input.version + 1;
        const overspendJustification = input.overspendJustification ?? null;

        const res = await tx.advance.updateMany({
          where: {
            id: advanceId,
            version: input.version,
            status: fromStatus,
          },
          data: {
            status: toStatus,
            version: { increment: 1 },
            approvedAt: now,
            approvedById: viewer.id,
            budgetOverspendJustification: overspendJustification,
          },
        });

        if (res.count !== 1) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Avansul a fost modificat concurent. Reîncarcă versiunea curentă.'
          );
        }

        if (this.lifecycleHooks.onApprove) {
          const hookAdvance: AdvanceLifecycleHookAdvance = {
            id: existing.id,
            authorId: existing.authorId,
            project: existing.project,
            branch: existing.branch,
            budgetId: existing.budgetId,
            requestedMinor: existing.requestedMinor,
            issuedMinor: existing.issuedMinor,
            status: toStatus,
            version: nextVersion,
            approvedAt: now,
            issuedAt: existing.issuedAt,
            issuedTransactionDate: existing.issuedTransactionDate,
            settlementDueDate: existing.settlementDueDate,
          };
          await this.lifecycleHooks.onApprove(tx, hookAdvance, {
            viewer,
            fromStatus,
            toStatus,
            nextVersion,
            now,
            overspendJustification,
          });
        }

        await this.audit.log(tx, {
          actorId: viewer.id,
          action: 'advance.approved',
          entity: 'Advance',
          entityId: advanceId,
          details: {
            fromStatus,
            toStatus,
            version: nextVersion,
            branch: existing.branch,
            project: existing.project,
            requestedMinor: existing.requestedMinor,
            ...(overspendJustification ? { overspendJustification } : {}),
          },
        });

        const updated = await tx.advance.findUniqueOrThrow({
          where: { id: advanceId },
          include: ADVANCE_DETAIL_INCLUDE,
        });

        return toAdvanceDto(updated, { referenceDateIso });
      });
    } catch (err) {
      throw mapP2ConstraintError(err);
    }
  }

  /**
   * Rejects a `SUBMITTED` (`COORDONATOR_FILIALA`) or `APPROVED` (`FINANCIAR`) advance
   * (`actorId !== authorId`, mandatory E06-validated reason).
   */
  async rejectAdvance(
    viewer: AuthenticatedViewer,
    advanceId: string,
    rawBody: unknown
  ): Promise<AdvanceDto> {
    this.assertEnabled();

    const input = parseRejectAdvanceInput(rawBody);
    const now = this.now();
    const referenceDateIso = this.getReferenceDateIso(now);

    try {
      return await this.db.$transaction(async (tx) => {
        await this.lockAdvanceInCanonicalOrder(tx, advanceId);

        const existing = await tx.advance.findUnique({
          where: { id: advanceId },
        });
        if (!existing) {
          throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
        }

        assertCanTransitionAdvance(viewer, existing, 'reject');

        if (existing.version !== input.version) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Versiunea avansului nu mai este actuală. Reîncarcă datele.'
          );
        }

        const fromStatus = existing.status;
        const toStatus = resolveAdvanceTargetStatus('reject', fromStatus);
        const nextVersion = input.version + 1;

        const res = await tx.advance.updateMany({
          where: {
            id: advanceId,
            version: input.version,
            status: fromStatus,
          },
          data: {
            status: toStatus,
            version: { increment: 1 },
            rejectionReason: input.reason,
            approvedAt: null,
            approvedById: null,
            budgetOverspendJustification: null,
          },
        });

        if (res.count !== 1) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Avansul a fost modificat concurent. Reîncarcă versiunea curentă.'
          );
        }

        if (this.lifecycleHooks.onReject) {
          const hookAdvance: AdvanceLifecycleHookAdvance = {
            id: existing.id,
            authorId: existing.authorId,
            project: existing.project,
            branch: existing.branch,
            budgetId: existing.budgetId,
            requestedMinor: existing.requestedMinor,
            issuedMinor: existing.issuedMinor,
            status: toStatus,
            version: nextVersion,
            approvedAt: null,
            issuedAt: existing.issuedAt,
            issuedTransactionDate: existing.issuedTransactionDate,
            settlementDueDate: existing.settlementDueDate,
          };
          await this.lifecycleHooks.onReject(tx, hookAdvance, {
            viewer,
            fromStatus,
            toStatus,
            nextVersion,
            now,
            rejectionReason: input.reason,
          });
        }

        await this.audit.log(tx, {
          actorId: viewer.id,
          action: 'advance.rejected',
          entity: 'Advance',
          entityId: advanceId,
          details: {
            fromStatus,
            toStatus,
            version: nextVersion,
            branch: existing.branch,
            project: existing.project,
            reason: input.reason,
          },
        });

        const updated = await tx.advance.findUniqueOrThrow({
          where: { id: advanceId },
          include: ADVANCE_DETAIL_INCLUDE,
        });

        return toAdvanceDto(updated, { referenceDateIso });
      });
    } catch (err) {
      throw mapP2ConstraintError(err);
    }
  }

  /**
   * Issues an `APPROVED` advance (`FINANCIAR` in scope, `actorId !== authorId`):
   * - Enforces `issuedMinor === requestedMinor` (`409 ADVANCE_ISSUED_AMOUNT_MISMATCH`).
   * - Persists `settlementDueDate = addCalendarDaysIso(transactionDate, ADVANCE_DEFAULT_SETTLEMENT_DAYS)`.
   * - Creates append-only `FinancialMovement` (`ADVANCE_ISSUED`, idempotency key `advance:${id}:issue`).
   * - Writes atomic `advance.issued` `AuditLog` in the same transaction.
   */
  async issueAdvance(
    viewer: AuthenticatedViewer,
    advanceId: string,
    rawBody: unknown
  ): Promise<AdvanceDto> {
    this.assertEnabled();

    const input = parseIssueAdvanceInput(rawBody);
    const config = getP2FinancialConfig(this.getEnv());
    const now = this.now();
    const referenceDateIso = this.getReferenceDateIso(now);

    try {
      return await this.db.$transaction(async (tx) => {
        await this.lockAdvanceInCanonicalOrder(tx, advanceId);

        const existing = await tx.advance.findUnique({
          where: { id: advanceId },
        });
        if (!existing) {
          throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
        }

        assertCanTransitionAdvance(viewer, existing, 'issue');

        if (existing.version !== input.version) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Versiunea avansului nu mai este actuală. Reîncarcă datele.'
          );
        }

        const issuedMinor = validateIssuedAmountMatchesRequested(
          existing.requestedMinor,
          input.issuedMinor
        );
        const settlementDueDateIso = computeSettlementDueDate(
          input.transactionDate,
          config.ADVANCE_DEFAULT_SETTLEMENT_DAYS
        );
        const issuedTransactionDate = parseIsoCalendarDateToUtcDate(input.transactionDate);
        const settlementDueDate = parseIsoCalendarDateToUtcDate(settlementDueDateIso);

        const fromStatus = existing.status;
        const toStatus = resolveAdvanceTargetStatus('issue', fromStatus);
        const nextVersion = input.version + 1;

        const res = await tx.advance.updateMany({
          where: {
            id: advanceId,
            version: input.version,
            status: fromStatus,
          },
          data: {
            status: toStatus,
            version: { increment: 1 },
            issuedMinor,
            issuedAt: now,
            issuedTransactionDate,
            issuedReference: input.reference,
            issuedById: viewer.id,
            settlementDueDate,
          },
        });

        if (res.count !== 1) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Avansul a fost modificat concurent. Reîncarcă versiunea curentă.'
          );
        }

        await tx.financialMovement.create({
          data: {
            movementType: FinancialMovementType.ADVANCE_ISSUED,
            advanceId,
            expenseId: null,
            settlementId: null,
            branch: existing.branch,
            project: existing.project,
            amountMinor: issuedMinor,
            transactionDate: issuedTransactionDate,
            recordedAt: now,
            reference: input.reference,
            confirmedById: viewer.id,
            idempotencyKey: `advance:${advanceId}:issue`,
          },
        });

        if (this.lifecycleHooks.onIssue) {
          const hookAdvance: AdvanceLifecycleHookAdvance = {
            id: existing.id,
            authorId: existing.authorId,
            project: existing.project,
            branch: existing.branch,
            budgetId: existing.budgetId,
            requestedMinor: existing.requestedMinor,
            issuedMinor,
            status: toStatus,
            version: nextVersion,
            approvedAt: existing.approvedAt,
            issuedAt: now,
            issuedTransactionDate,
            settlementDueDate,
          };
          await this.lifecycleHooks.onIssue(tx, hookAdvance, {
            viewer,
            fromStatus,
            toStatus,
            nextVersion,
            now,
            issuedTransactionDate: input.transactionDate,
            issuedReference: input.reference,
            settlementDueDate: settlementDueDateIso,
          });
        }

        await this.audit.log(tx, {
          actorId: viewer.id,
          action: 'advance.issued',
          entity: 'Advance',
          entityId: advanceId,
          details: {
            fromStatus,
            toStatus,
            version: nextVersion,
            branch: existing.branch,
            project: existing.project,
            issuedMinor,
            transactionDate: input.transactionDate,
            settlementDueDate: settlementDueDateIso,
            reference: input.reference,
          },
        });

        const updated = await tx.advance.findUniqueOrThrow({
          where: { id: advanceId },
          include: ADVANCE_DETAIL_INCLUDE,
        });

        return toAdvanceDto(updated, { referenceDateIso });
      });
    } catch (err) {
      throw mapP2ConstraintError(err);
    }
  }

  /**
   * Extends the settlement deadline of an `ISSUED` advance (`FINANCIAR` in scope, `actorId !== authorId`):
   * - Validates `newDueDate > currentDueDate` (`400 VALIDATION_ERROR`).
   * - Updates `Advance.settlementDueDate` + increments `version`.
   * - Appends an `AdvanceDeadlineExtension` history row + atomic `advance.deadline_extended` `AuditLog`.
   */
  async extendAdvanceDeadline(
    viewer: AuthenticatedViewer,
    advanceId: string,
    rawBody: unknown
  ): Promise<AdvanceDto> {
    this.assertEnabled();

    const input = parseExtendAdvanceDeadlineInput(rawBody);
    const referenceDateIso = this.getReferenceDateIso();

    try {
      return await this.db.$transaction(async (tx) => {
        await lockAdvanceRow(tx, advanceId);

        const existing = await tx.advance.findUnique({
          where: { id: advanceId },
        });
        if (!existing) {
          throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
        }

        assertCanTransitionAdvance(viewer, existing, 'extend_deadline');

        if (existing.version !== input.version) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Versiunea avansului nu mai este actuală. Reîncarcă datele.'
          );
        }

        if (!existing.settlementDueDate) {
          throw new AppError(
            409,
            P2_ERROR_CODES.ADVANCE_NOT_ISSUED,
            'Avansul nu are un termen de decontare stabilit.'
          );
        }

        const previousDueDateIso = existing.settlementDueDate.toISOString().slice(0, 10);
        assertNewDueDateAfterCurrent(previousDueDateIso, input.newDueDate);
        const newDueDate = parseIsoCalendarDateToUtcDate(input.newDueDate);

        const nextVersion = input.version + 1;
        const res = await tx.advance.updateMany({
          where: {
            id: advanceId,
            version: input.version,
            status: AdvanceStatus.ISSUED,
          },
          data: {
            settlementDueDate: newDueDate,
            version: { increment: 1 },
          },
        });

        if (res.count !== 1) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Avansul a fost modificat concurent. Reîncarcă versiunea curentă.'
          );
        }

        await tx.advanceDeadlineExtension.create({
          data: {
            advanceId,
            previousDueDate: existing.settlementDueDate,
            newDueDate,
            reason: input.reason,
            actorId: viewer.id,
          },
        });

        await this.audit.log(tx, {
          actorId: viewer.id,
          action: 'advance.deadline_extended',
          entity: 'Advance',
          entityId: advanceId,
          details: {
            version: nextVersion,
            branch: existing.branch,
            project: existing.project,
            previousDueDate: previousDueDateIso,
            newDueDate: input.newDueDate,
            reason: input.reason,
          },
        });

        const updated = await tx.advance.findUniqueOrThrow({
          where: { id: advanceId },
          include: ADVANCE_DETAIL_INCLUDE,
        });

        return toAdvanceDto(updated, { referenceDateIso });
      });
    } catch (err) {
      throw mapP2ConstraintError(err);
    }
  }
}

export const advanceService = new AdvanceService();
