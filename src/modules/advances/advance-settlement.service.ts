/**
 * Transactional Advance Association, Reconciliation (Scenarios 1–3) & Scenario 4 Full Return
 * Service (#97 / P2-06, ADR-0005 §§4.3–4.5).
 *
 * Security, concurrency & accounting invariants:
 * - Feature-flag guarded (`assertFeatureEnabled('ADVANCES_ENABLED')`, fail-closed on linked settlement
 *   when flag is disabled: `409 ADVANCE_SETTLEMENT_ACTIVE_WHILE_FLAG_DISABLED`).
 * - Canonical row-locking order (`P2_CANONICAL_LOCK_ORDER`): ALWAYS locks `Advance` (`FOR UPDATE`)
 *   BEFORE `Expense` (`FOR UPDATE`) to prevent circular deadlocks.
 * - E03 association: max 1 active link per advance & per expense (`409 ADVANCE_ALREADY_LINKED`),
 *   logical unlink ONLY (`unlinkedAt`, NEVER physical delete).
 * - Strict AC-3 anti-self-approval (`403 SELF_APPROVAL_FORBIDDEN` BEFORE role/state checks).
 * - `Expense.totalMinor` ALWAYS stays gross justified expenditure (`E`), never overwritten by net.
 * - Scenario 2 (`E == A`) creates ZERO `FinancialMovement` rows; Scenario 4 (`FULL_RETURN_WITHOUT_EXPENSE`)
 *   creates ZERO fictitious `Expense` rows.
 * - Atomic `AuditService.log(tx, ...)` inside the SAME PostgreSQL transaction (E14).
 */

import {
  AdvanceSettlementMode,
  AdvanceStatus,
  FinancialMovementType,
  type Branch,
  type Prisma,
  type PrismaClient,
} from '@prisma/client';
import { z } from 'zod';
import { mapP2ConstraintError } from '@/infrastructure/db/constraint-errors';
import { prisma } from '@/infrastructure/db/prisma';
import { auditService, type AuditService } from '@/modules/audit/audit.service';
import {
  assertCanEditExpense,
  assertCanLinkAdvanceToExpense,
  assertCanTransitionAdvance,
  assertCanViewAdvance,
} from '@/modules/auth/rbac';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import { AppError, ERROR_CODES, G1_ERROR_CODES, P2_ERROR_CODES } from '@/shared/contracts/errors';
import { assertFeatureEnabled, getFeatureFlags } from '@/shared/contracts/feature-flags';
import {
  toAdvanceDto,
  toAdvanceSettlementDto,
  toFinancialMovementDto,
  type AdvanceDto,
  type AdvanceSettlementDto,
  type FinancialMovementDto,
} from '@/shared/dto/advance-dto';
import {
  AdvanceIdParamsSchema,
  parseFullReturnAdvanceInput,
  parseLinkAdvanceToExpenseInput,
  type SettlementConfirmationInput,
} from '@/shared/validation/p2-advance-schemas';
import {
  calculateExpenseReconciliation,
  calculateFullReturnWithoutExpense,
  parseIsoCalendarDateUtc,
  validateSettlementConfirmationForExpense,
  type ExpenseReconciliationCalculation,
} from './advance-settlement.math';

const FINANCIAL_MOVEMENT_INCLUDE = {
  confirmedBy: {
    select: {
      id: true,
      name: true,
    },
  },
} satisfies Prisma.FinancialMovementInclude;

const ADVANCE_SETTLEMENT_DETAIL_INCLUDE = {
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
    include: FINANCIAL_MOVEMENT_INCLUDE,
  },
  documents: {
    orderBy: [{ createdAt: 'desc' as const }, { id: 'desc' as const }],
    include: {
      revisions: {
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
        orderBy: [{ revision: 'desc' as const }],
      },
    },
  },
} satisfies Prisma.AdvanceInclude;

type FinancialMovementWithConfirmer = Prisma.FinancialMovementGetPayload<{
  include: typeof FINANCIAL_MOVEMENT_INCLUDE;
}>;

const UnlinkAdvanceOptionsSchema = z
  .object({
    expenseVersion: z.number().int().positive().optional(),
  })
  .strict();

export type UnlinkAdvanceOptions = z.infer<typeof UnlinkAdvanceOptionsSchema>;

export interface LinkAdvanceToExpenseResult {
  readonly settlement: AdvanceSettlementDto;
  readonly advance: AdvanceDto;
  readonly expenseVersion: number;
}

export interface UnlinkAdvanceFromExpenseResult {
  readonly settlement: AdvanceSettlementDto;
  readonly expenseVersion: number;
}

export interface ReconcileLinkedAdvanceParams {
  readonly actor: AuthenticatedViewer;
  readonly expense: {
    readonly id: string;
    readonly authorId: string;
    readonly branch: Branch;
    readonly project: string | null;
    readonly totalMinor: number;
    readonly version: number;
  };
  readonly settlementConfirmation?: SettlementConfirmationInput | null;
  readonly now?: Date;
}

export interface ReconcileLinkedAdvanceResult {
  readonly advance: AdvanceDto;
  readonly settlement: AdvanceSettlementDto;
  readonly movement: FinancialMovementDto | null;
  readonly calculation: ExpenseReconciliationCalculation;
}

export interface FullReturnSettledHookContext {
  readonly tx: Prisma.TransactionClient;
  readonly actorId: string;
  readonly advanceId: string;
  readonly advanceVersion: number;
  readonly budgetId: string | null;
  readonly branch: Branch;
  readonly project: string;
  readonly issuedMinor: number;
  readonly settlementId: string;
  readonly movementId: string;
  readonly settledAt: Date;
}

export type FullReturnSettledHook = (ctx: FullReturnSettledHookContext) => Promise<void>;

export interface FullReturnWithoutExpenseResult {
  readonly advance: AdvanceDto;
  readonly settlement: AdvanceSettlementDto;
  readonly movement: FinancialMovementDto;
}

export interface AdvanceSettlementServiceDeps {
  readonly db?: PrismaClient;
  readonly audit?: AuditService;
  readonly now?: () => Date;
  readonly onFullReturnSettled?: FullReturnSettledHook;
}

function assertValidResourceId(id: string, fieldName: string): string {
  const parsed = AdvanceIdParamsSchema.safeParse({ id });
  if (!parsed.success) {
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, `Identificator invalid: ${fieldName}.`, {
      field: fieldName,
    });
  }
  return parsed.data.id;
}

function parseUnlinkOptions(raw: unknown): UnlinkAdvanceOptions {
  if (raw === undefined) {
    return {};
  }
  const parsed = UnlinkAdvanceOptionsSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Date invalide pentru dezasocierea avansului.',
      { issues: parsed.error.issues }
    );
  }
  return parsed.data;
}

function assertTransactionClient(tx: Prisma.TransactionClient): void {
  if (!tx || typeof tx !== 'object' || '$transaction' in tx) {
    throw new Error(
      'reconcileLinkedAdvanceInTransaction requires an active Prisma.TransactionClient.'
    );
  }
}

/**
 * Acquires a PostgreSQL `FOR UPDATE` row lock on `ProjectBudget` (`P2_CANONICAL_LOCK_ORDER` position 2).
 * MUST always be called BEFORE `lockAdvanceRowForUpdate` and `lockExpenseRowForUpdate`.
 */
async function lockProjectBudgetRowForUpdate(
  tx: Prisma.TransactionClient,
  budgetId: string
): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "ProjectBudget" WHERE "id" = ${budgetId} FOR UPDATE
  `;
  return rows.length > 0;
}

/**
 * Acquires a PostgreSQL `FOR UPDATE` row lock on `Advance` (`P2_CANONICAL_LOCK_ORDER` position 3).
 * MUST always be called BEFORE `lockExpenseRowForUpdate`.
 */
async function lockAdvanceRowForUpdate(
  tx: Prisma.TransactionClient,
  advanceId: string
): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "Advance" WHERE id = ${advanceId} FOR UPDATE
  `;
  return rows.length > 0;
}

/**
 * Acquires a PostgreSQL `FOR UPDATE` row lock on `Expense` (`P2_CANONICAL_LOCK_ORDER` position 4).
 * MUST always be called AFTER `lockAdvanceRowForUpdate` when both entities are locked.
 */
async function lockExpenseRowForUpdate(
  tx: Prisma.TransactionClient,
  expenseId: string
): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "Expense" WHERE id = ${expenseId} FOR UPDATE
  `;
  return rows.length > 0;
}

export class AdvanceSettlementService {
  private readonly db: PrismaClient;
  private readonly audit: AuditService;
  private readonly now: () => Date;
  private onFullReturnSettled?: FullReturnSettledHook;

  constructor(deps: AdvanceSettlementServiceDeps = {}) {
    this.db = deps.db ?? prisma;
    this.audit = deps.audit ?? auditService;
    this.now = deps.now ?? (() => new Date());
    this.onFullReturnSettled = deps.onFullReturnSettled;
  }

  /**
   * Registers (or clears when `undefined`) the runtime callback invoked atomically inside
   * `recordFullReturnWithoutExpense`'s transaction (used by Wave 3 `#98` for `-A` budget
   * release and `ADVANCE_SETTLED` notifications).
   */
  setOnFullReturnSettled(hook?: FullReturnSettledHook): void {
    this.onFullReturnSettled = hook;
  }

  /**
   * Associates an `ISSUED` advance with an editable (`DRAFT`/`REJECTED`) expense (`POST /api/expenses/:id/advance`).
   * Enforces canonical `Advance -> Expense` row lock ordering, E03 uniqueness, optimistic locking, and atomic audit.
   */
  async linkAdvanceToExpense(
    viewer: AuthenticatedViewer,
    expenseId: string,
    rawInput: unknown
  ): Promise<LinkAdvanceToExpenseResult> {
    assertFeatureEnabled('ADVANCES_ENABLED');
    const validExpenseId = assertValidResourceId(expenseId, 'expenseId');
    const input = parseLinkAdvanceToExpenseInput(rawInput);

    try {
      return await this.db.$transaction(async (tx) => {
        // Canonical lock order (P2_CANONICAL_LOCK_ORDER): ALWAYS lock Advance BEFORE Expense.
        await lockAdvanceRowForUpdate(tx, input.advanceId);
        await lockExpenseRowForUpdate(tx, validExpenseId);

        const expense = await tx.expense.findUnique({
          where: { id: validExpenseId },
          select: {
            id: true,
            authorId: true,
            branch: true,
            project: true,
            status: true,
            version: true,
          },
        });
        if (!expense) {
          throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
        }

        // Check expense visibility & author/status editability FIRST so out-of-scope callers get 404.
        assertCanEditExpense(viewer, expense);

        const advance = await tx.advance.findUnique({
          where: { id: input.advanceId },
          select: {
            id: true,
            authorId: true,
            branch: true,
            project: true,
            status: true,
          },
        });
        if (!advance) {
          throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
        }

        // Check advance visibility before version/conflict checks to prevent existence leaks.
        assertCanViewAdvance(viewer, advance);

        if (input.expenseVersion !== undefined && expense.version !== input.expenseVersion) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Versiunea decontului nu mai este actuală. Reîncarcă datele.'
          );
        }

        assertCanLinkAdvanceToExpense(viewer, advance, expense);

        const existingActive = await tx.advanceSettlement.findFirst({
          where: {
            unlinkedAt: null,
            OR: [{ advanceId: advance.id }, { expenseId: expense.id }],
          },
          select: { id: true },
        });
        if (existingActive) {
          throw new AppError(
            409,
            ERROR_CODES.ADVANCE_ALREADY_LINKED,
            'Avansul sau decontul are deja o asociere activă.'
          );
        }

        const linkedAt = this.now();
        const settlement = await tx.advanceSettlement.create({
          data: {
            advanceId: advance.id,
            expenseId: expense.id,
            mode: AdvanceSettlementMode.EXPENSE_RECONCILIATION,
            linkedAt,
          },
        });

        const nextExpenseVersion = expense.version + 1;
        const expenseUpdate = await tx.expense.updateMany({
          where: { id: expense.id, version: expense.version },
          data: { version: { increment: 1 } },
        });
        if (expenseUpdate.count !== 1) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Decontul a fost modificat concurent. Reîncarcă versiunea curentă.'
          );
        }

        await this.audit.log(tx, {
          actorId: viewer.id,
          action: 'advance.linked_to_expense',
          entity: 'Advance',
          entityId: advance.id,
          details: {
            advanceId: advance.id,
            expenseId: expense.id,
            settlementId: settlement.id,
            expenseVersion: nextExpenseVersion,
            branch: advance.branch,
            project: advance.project,
            linkedAt: linkedAt.toISOString(),
          },
        });

        const reloadedAdvance = await tx.advance.findUniqueOrThrow({
          where: { id: advance.id },
          include: ADVANCE_SETTLEMENT_DETAIL_INCLUDE,
        });

        return {
          settlement: toAdvanceSettlementDto(settlement),
          advance: toAdvanceDto(reloadedAdvance),
          expenseVersion: nextExpenseVersion,
        };
      });
    } catch (err) {
      throw mapP2ConstraintError(err);
    }
  }

  /**
   * Logically unlinks an unsettled active advance from an editable (`DRAFT`/`REJECTED`) expense
   * (`DELETE /api/expenses/:id/advance`). Sets `unlinkedAt` — NEVER physically deletes history.
   */
  async unlinkAdvanceFromExpense(
    viewer: AuthenticatedViewer,
    expenseId: string,
    rawOptions?: unknown
  ): Promise<UnlinkAdvanceFromExpenseResult> {
    assertFeatureEnabled('ADVANCES_ENABLED');
    const validExpenseId = assertValidResourceId(expenseId, 'expenseId');
    const options = parseUnlinkOptions(rawOptions);

    return this.db.$transaction(async (tx) => {
      // Discover active link before locking so we strictly uphold `Advance -> Expense` lock order.
      const preActive = await tx.advanceSettlement.findFirst({
        where: {
          expenseId: validExpenseId,
          unlinkedAt: null,
        },
        select: { id: true, advanceId: true },
      });

      if (preActive) {
        await lockAdvanceRowForUpdate(tx, preActive.advanceId);
      }
      await lockExpenseRowForUpdate(tx, validExpenseId);

      const expense = await tx.expense.findUnique({
        where: { id: validExpenseId },
        select: {
          id: true,
          authorId: true,
          branch: true,
          status: true,
          version: true,
        },
      });
      if (!expense) {
        throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
      }

      // Author-only, DRAFT/REJECTED only (404 out-of-scope, 403 non-author, 409 non-editable status).
      assertCanEditExpense(viewer, expense);

      if (options.expenseVersion !== undefined && expense.version !== options.expenseVersion) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Versiunea decontului nu mai este actuală. Reîncarcă datele.'
        );
      }

      const active = await tx.advanceSettlement.findFirst({
        where: {
          expenseId: expense.id,
          unlinkedAt: null,
        },
      });
      if (!active) {
        throw new AppError(
          404,
          ERROR_CODES.RESOURCE_NOT_FOUND,
          'Decontul nu are un avans asociat activ.'
        );
      }

      if (!preActive || active.id !== preActive.id) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Asocierea avansului a fost modificată concurent. Reîncarcă datele.'
        );
      }

      if (active.settledAt !== null) {
        throw new AppError(
          409,
          P2_ERROR_CODES.ADVANCE_ALREADY_SETTLED,
          'Avansul asociat a fost deja decontat și nu mai poate fi dezasociat.'
        );
      }

      const unlinkedAt = this.now();
      const unlinkUpdate = await tx.advanceSettlement.updateMany({
        where: {
          id: active.id,
          unlinkedAt: null,
          settledAt: null,
        },
        data: { unlinkedAt },
      });
      if (unlinkUpdate.count !== 1) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Asocierea avansului a fost modificată concurent. Reîncarcă datele.'
        );
      }

      const nextExpenseVersion = expense.version + 1;
      const expenseUpdate = await tx.expense.updateMany({
        where: { id: expense.id, version: expense.version },
        data: { version: { increment: 1 } },
      });
      if (expenseUpdate.count !== 1) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Decontul a fost modificat concurent. Reîncarcă versiunea curentă.'
        );
      }

      await this.audit.log(tx, {
        actorId: viewer.id,
        action: 'advance.unlinked_from_expense',
        entity: 'Advance',
        entityId: active.advanceId,
        details: {
          advanceId: active.advanceId,
          expenseId: expense.id,
          settlementId: active.id,
          expenseVersion: nextExpenseVersion,
          unlinkedAt: unlinkedAt.toISOString(),
        },
      });

      const unlinkedSettlement = await tx.advanceSettlement.findUniqueOrThrow({
        where: { id: active.id },
      });

      return {
        settlement: toAdvanceSettlementDto(unlinkedSettlement),
        expenseVersion: nextExpenseVersion,
      };
    });
  }

  /**
   * Reusable transactional reconciliation for Scenarios 1, 2, and 3.
   *
   * Designed for Wave 3 `#98` (`WorkflowHook` on `VERIFIED -> PAID`) and direct PostgreSQL tests:
   * - Returns `null` immediately for ordinary expenses with no active linked advance.
   * - Fails closed (`409 ADVANCE_SETTLEMENT_ACTIVE_WHILE_FLAG_DISABLED`) if an active unsettled link
   *   exists while `ADVANCES_ENABLED=false`.
   * - Locks `Advance` (`FOR UPDATE`), enforces AC-3 (`403 SELF_APPROVAL_FORBIDDEN`) & scoped `FINANCIAR`.
   * - Never mutates `Expense.totalMinor` (gross `E` preserved).
   * - Writes ZERO `FinancialMovement` rows for Scenario 2 (`E == A`).
   */
  async reconcileLinkedAdvanceInTransaction(
    tx: Prisma.TransactionClient,
    params: ReconcileLinkedAdvanceParams
  ): Promise<ReconcileLinkedAdvanceResult | null> {
    assertTransactionClient(tx);

    const preActive = await tx.advanceSettlement.findFirst({
      where: {
        expenseId: params.expense.id,
        unlinkedAt: null,
        mode: AdvanceSettlementMode.EXPENSE_RECONCILIATION,
      },
      select: { id: true, advanceId: true, settledAt: true },
    });
    if (!preActive) {
      return null;
    }

    if (preActive.settledAt === null && !getFeatureFlags().ADVANCES_ENABLED) {
      throw new AppError(
        409,
        P2_ERROR_CODES.ADVANCE_SETTLEMENT_ACTIVE_WHILE_FLAG_DISABLED,
        'Decontul are un avans activ neînchis, iar modulul de avansuri este dezactivat.'
      );
    }

    await lockAdvanceRowForUpdate(tx, preActive.advanceId);

    const activeSettlement = await tx.advanceSettlement.findFirst({
      where: {
        id: preActive.id,
        expenseId: params.expense.id,
        unlinkedAt: null,
        mode: AdvanceSettlementMode.EXPENSE_RECONCILIATION,
      },
    });
    if (!activeSettlement) {
      return null;
    }

    const advance = await tx.advance.findUnique({
      where: { id: activeSettlement.advanceId },
      select: {
        id: true,
        authorId: true,
        branch: true,
        project: true,
        status: true,
        version: true,
        issuedMinor: true,
      },
    });
    if (!advance) {
      throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
    }

    // Enforces 404 out-of-scope, 403 SELF_APPROVAL_FORBIDDEN before role/state, scoped FINANCIAR,
    // 409 ADVANCE_ALREADY_SETTLED, and 409 ADVANCE_NOT_ISSUED.
    assertCanTransitionAdvance(params.actor, advance, 'settle');

    if (activeSettlement.settledAt !== null) {
      throw new AppError(
        409,
        P2_ERROR_CODES.ADVANCE_ALREADY_SETTLED,
        'Avansul asociat a fost deja decontat definitiv.'
      );
    }

    if (
      advance.authorId !== params.expense.authorId ||
      advance.branch !== params.expense.branch ||
      params.expense.project === null ||
      advance.project !== params.expense.project
    ) {
      throw new AppError(
        409,
        G1_ERROR_CODES.SCOPE_MISMATCH,
        'Avansul și decontul trebuie să aparțină aceluiași autor, aceluiași proiect și aceleiași filiale.'
      );
    }

    if (advance.issuedMinor === null) {
      throw new AppError(
        409,
        P2_ERROR_CODES.ADVANCE_NOT_ISSUED,
        'Avansul nu are o sumă emisă înregistrată.'
      );
    }

    if (!Number.isInteger(params.expense.version) || params.expense.version < 1) {
      throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Versiune decont invalidă.');
    }

    const calculation = calculateExpenseReconciliation(
      advance.issuedMinor,
      params.expense.totalMinor
    );
    const confirmation = validateSettlementConfirmationForExpense(
      calculation,
      params.settlementConfirmation
    );

    const settledAt = params.now ?? this.now();
    const returnRecordedAt = calculation.scenario === 'RETURN_SURPLUS' ? settledAt : null;

    const settlementUpdate = await tx.advanceSettlement.updateMany({
      where: {
        id: activeSettlement.id,
        unlinkedAt: null,
        settledAt: null,
      },
      data: {
        expenseVersion: params.expense.version,
        issuedMinor: calculation.issuedMinor,
        justifiedMinor: calculation.justifiedMinor,
        dueToVolunteerMinor: calculation.dueToVolunteerMinor,
        dueToOrganizationMinor: calculation.dueToOrganizationMinor,
        returnRecordedAt,
        settledAt,
        reconciliationConfirmedById: params.actor.id,
        reconciliationTransactionDate: confirmation.transactionDate,
        reconciliationReference: confirmation.reference,
        reconciliationNote: confirmation.note,
      },
    });
    if (settlementUpdate.count !== 1) {
      throw new AppError(
        409,
        P2_ERROR_CODES.ADVANCE_ALREADY_SETTLED,
        'Asocierea avansului a fost deja decontată sau modificată concurent.'
      );
    }

    let movementRecord: FinancialMovementWithConfirmer | null = null;
    if (calculation.requiresFinancialMovement && calculation.movementType) {
      movementRecord = await tx.financialMovement.create({
        data: {
          movementType: calculation.movementType,
          advanceId: advance.id,
          expenseId: params.expense.id,
          settlementId: activeSettlement.id,
          branch: advance.branch,
          project: advance.project,
          amountMinor: calculation.movementAmountMinor,
          transactionDate: confirmation.transactionDate!,
          recordedAt: settledAt,
          reference: confirmation.reference!,
          confirmedById: params.actor.id,
          idempotencyKey: `settlement:${activeSettlement.id}:${calculation.movementType}`,
        },
        include: FINANCIAL_MOVEMENT_INCLUDE,
      });
    }

    const nextAdvanceVersion = advance.version + 1;
    const advanceUpdate = await tx.advance.updateMany({
      where: {
        id: advance.id,
        status: AdvanceStatus.ISSUED,
        version: advance.version,
      },
      data: {
        status: AdvanceStatus.SETTLED,
        settledAt,
        version: { increment: 1 },
      },
    });
    if (advanceUpdate.count !== 1) {
      throw new AppError(
        409,
        ERROR_CODES.CONFLICT,
        'Avansul a fost modificat concurent. Reîncarcă versiunea curentă.'
      );
    }

    await this.audit.log(tx, {
      actorId: params.actor.id,
      action: 'advance.settled',
      entity: 'Advance',
      entityId: advance.id,
      details: {
        advanceId: advance.id,
        expenseId: params.expense.id,
        settlementId: activeSettlement.id,
        expenseVersion: params.expense.version,
        advanceVersion: nextAdvanceVersion,
        scenario: calculation.scenario,
        issuedMinor: calculation.issuedMinor,
        justifiedMinor: calculation.justifiedMinor,
        dueToVolunteerMinor: calculation.dueToVolunteerMinor,
        dueToOrganizationMinor: calculation.dueToOrganizationMinor,
        movementId: movementRecord?.id ?? null,
        movementType: calculation.movementType,
        movementAmountMinor: calculation.movementAmountMinor,
        reconciliationTransactionDate: confirmation.transactionDateIso,
        reconciliationReference: confirmation.reference,
        reconciliationNote: confirmation.note,
      },
    });

    const [settledAdvance, updatedSettlement] = await Promise.all([
      tx.advance.findUniqueOrThrow({
        where: { id: advance.id },
        include: ADVANCE_SETTLEMENT_DETAIL_INCLUDE,
      }),
      tx.advanceSettlement.findUniqueOrThrow({
        where: { id: activeSettlement.id },
      }),
    ]);

    return {
      advance: toAdvanceDto(settledAdvance),
      settlement: toAdvanceSettlementDto(updatedSettlement),
      movement: movementRecord ? toFinancialMovementDto(movementRecord) : null,
      calculation,
    };
  }

  /**
   * Scenario 4 (`POST /api/advances/:id/full-return`): records full return of an `ISSUED` advance
   * without creating any fictitious `Expense` (`mode = FULL_RETURN_WITHOUT_EXPENSE`, `expenseId = null`).
   */
  async recordFullReturnWithoutExpense(
    viewer: AuthenticatedViewer,
    advanceId: string,
    rawInput: unknown,
    options?: { readonly onFullReturnSettled?: FullReturnSettledHook }
  ): Promise<FullReturnWithoutExpenseResult> {
    assertFeatureEnabled('ADVANCES_ENABLED');
    const validAdvanceId = assertValidResourceId(advanceId, 'advanceId');
    const input = parseFullReturnAdvanceInput(rawInput);

    try {
      return await this.db.$transaction(async (tx) => {
        // Canonical lock order (P2_CANONICAL_LOCK_ORDER): lock ProjectBudget BEFORE Advance when bound.
        const preAdvance = await tx.advance.findUnique({
          where: { id: validAdvanceId },
          select: { budgetId: true },
        });
        if (preAdvance?.budgetId) {
          await lockProjectBudgetRowForUpdate(tx, preAdvance.budgetId);
        }
        await lockAdvanceRowForUpdate(tx, validAdvanceId);

        const advance = await tx.advance.findUnique({
          where: { id: validAdvanceId },
          select: {
            id: true,
            authorId: true,
            branch: true,
            project: true,
            budgetId: true,
            status: true,
            version: true,
            issuedMinor: true,
          },
        });
        if (!advance) {
          throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
        }

        // Enforces 404 out-of-scope, 403 SELF_APPROVAL_FORBIDDEN before role/state, scoped FINANCIAR,
        // 409 ADVANCE_ALREADY_SETTLED, and 409 ADVANCE_NOT_ISSUED.
        assertCanTransitionAdvance(viewer, advance, 'full_return');

        if (advance.version !== input.version) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Versiunea avansului nu mai este actuală. Reîncarcă datele.'
          );
        }

        if (advance.issuedMinor === null) {
          throw new AppError(
            409,
            P2_ERROR_CODES.ADVANCE_NOT_ISSUED,
            'Avansul nu are o sumă emisă înregistrată.'
          );
        }

        if (input.amountMinor !== undefined && input.amountMinor !== advance.issuedMinor) {
          throw new AppError(
            409,
            P2_ERROR_CODES.ADVANCE_ISSUED_AMOUNT_MISMATCH,
            'Suma restituită integral trebuie să fie egală cu suma emisă a avansului.'
          );
        }

        const activeSettlement = await tx.advanceSettlement.findFirst({
          where: { advanceId: advance.id, unlinkedAt: null },
          select: { id: true },
        });
        if (activeSettlement) {
          throw new AppError(
            409,
            P2_ERROR_CODES.ADVANCE_FULL_RETURN_BLOCKED_BY_LINKED_EXPENSE,
            'Restituirea integrală fără decont este blocată cât timp avansul are un decont asociat activ.'
          );
        }

        const calculation = calculateFullReturnWithoutExpense(advance.issuedMinor);
        const transactionDate = parseIsoCalendarDateUtc(input.transactionDate, 'transactionDate');
        const settledAt = this.now();

        const settlement = await tx.advanceSettlement.create({
          data: {
            advanceId: advance.id,
            expenseId: null,
            mode: AdvanceSettlementMode.FULL_RETURN_WITHOUT_EXPENSE,
            linkedAt: settledAt,
            unlinkedAt: null,
            expenseVersion: null,
            issuedMinor: calculation.issuedMinor,
            justifiedMinor: 0,
            dueToVolunteerMinor: 0,
            dueToOrganizationMinor: calculation.dueToOrganizationMinor,
            returnRecordedAt: settledAt,
            settledAt,
            reconciliationConfirmedById: viewer.id,
            reconciliationTransactionDate: transactionDate,
            reconciliationReference: input.reference,
            reconciliationNote: input.note ?? null,
          },
        });

        const movement = await tx.financialMovement.create({
          data: {
            movementType: FinancialMovementType.ADVANCE_FULL_RETURN,
            advanceId: advance.id,
            expenseId: null,
            settlementId: settlement.id,
            branch: advance.branch,
            project: advance.project,
            amountMinor: calculation.movementAmountMinor,
            transactionDate,
            recordedAt: settledAt,
            reference: input.reference,
            confirmedById: viewer.id,
            idempotencyKey: `advance:${advance.id}:full_return`,
          },
          include: FINANCIAL_MOVEMENT_INCLUDE,
        });

        const nextVersion = advance.version + 1;
        const advanceUpdate = await tx.advance.updateMany({
          where: {
            id: advance.id,
            status: AdvanceStatus.ISSUED,
            version: advance.version,
          },
          data: {
            status: AdvanceStatus.SETTLED,
            settledAt,
            version: { increment: 1 },
          },
        });
        if (advanceUpdate.count !== 1) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Avansul a fost modificat concurent. Reîncarcă versiunea curentă.'
          );
        }

        const hook = options?.onFullReturnSettled ?? this.onFullReturnSettled;
        if (hook) {
          await hook({
            tx,
            actorId: viewer.id,
            advanceId: advance.id,
            advanceVersion: nextVersion,
            budgetId: advance.budgetId,
            branch: advance.branch,
            project: advance.project,
            issuedMinor: calculation.issuedMinor,
            settlementId: settlement.id,
            movementId: movement.id,
            settledAt,
          });
        }

        await this.audit.log(tx, {
          actorId: viewer.id,
          action: 'advance.full_return_settled',
          entity: 'Advance',
          entityId: advance.id,
          details: {
            advanceId: advance.id,
            settlementId: settlement.id,
            movementId: movement.id,
            scenario: calculation.scenario,
            issuedMinor: calculation.issuedMinor,
            justifiedMinor: 0,
            dueToVolunteerMinor: 0,
            dueToOrganizationMinor: calculation.dueToOrganizationMinor,
            transactionDate: input.transactionDate,
            reference: input.reference,
            note: input.note ?? null,
            version: nextVersion,
          },
        });

        const settledAdvance = await tx.advance.findUniqueOrThrow({
          where: { id: advance.id },
          include: ADVANCE_SETTLEMENT_DETAIL_INCLUDE,
        });

        return {
          advance: toAdvanceDto(settledAdvance),
          settlement: toAdvanceSettlementDto(settlement),
          movement: toFinancialMovementDto(movement),
        };
      });
    } catch (err) {
      throw mapP2ConstraintError(err);
    }
  }
}

export const advanceSettlementService = new AdvanceSettlementService();
