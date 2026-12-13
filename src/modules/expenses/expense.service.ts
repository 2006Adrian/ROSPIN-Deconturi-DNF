/**
 * Expense & ExpenseLine CRUD service (Issue #8 / G0-03).
 *
 * Enforces:
 * - [PDF] pp. 6–8 (`AC-1` exact integer minor units, `AC-4` single DTO boundary)
 * - [DECISION] E07 (`toExpenseDto` + 5-case PATCH IBAN semantics)
 * - [DECISION] E09 (partial `DRAFT` saves; rejects client `status`/`authorId`/`branch`/`totalMinor`)
 * - [DECISION] E14 (atomic `prisma.$transaction` with `AuditService` + optimistic locking)
 * - [DECISION] E15 (server-side branch scope resolution on create & read)
 */

import { ExpenseStatus, Role, type Prisma, type PrismaClient } from '@prisma/client';
import { mapP2ConstraintError } from '@/infrastructure/db/constraint-errors';
import { prisma } from '@/infrastructure/db/prisma';
import { localDiskStorageProvider } from '@/infrastructure/storage/local-disk-storage.provider';
import { auditService, type AuditService } from '@/modules/audit/audit.service';
import { canAccessBranchForRole, validateCreateBranch } from '@/modules/auth/branch-scope';
import {
  assertCanDeleteDraftExpense,
  assertCanEditExpense,
  assertCanViewExpense,
  canViewExpense,
  getVisibleExpenseBranches,
} from '@/modules/auth/rbac';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import type { StorageProvider } from '@/shared/contracts/storage';
import { toExpenseDto, type ExpenseDto } from '@/shared/dto/expense-dto';
import {
  MAX_EXPENSE_LINES,
  parseDraftExpenseInput,
  parseExpensePatchInput,
  validateForeignCurrencyLineCoherence,
  type DraftExpenseLineInput,
} from '@/shared/validation/expense-schemas';
import { convertForeignMinorToRonMinor, previewTotalMinor } from './money';
import {
  parseAddLineInput,
  parsePatchLineInput,
  parseVerifyLineCurrencyInput,
  type ListExpensesQuery,
  type PatchLineInput,
} from './schemas';

export const EXPENSE_DETAIL_INCLUDE = {
  author: {
    select: {
      id: true,
      name: true,
      email: true,
    },
  },
  lines: {
    orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
    include: {
      attachments: {
        orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
      },
    },
  },
} satisfies Prisma.ExpenseInclude;

export type ExpenseWithDetails = Prisma.ExpenseGetPayload<{
  include: typeof EXPENSE_DETAIL_INCLUDE;
}>;

function parseIsoDateOnlyOrNull(value: string | null | undefined): Date | null {
  if (value === null || value === undefined) {
    return null;
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, `Dată calendaristică invalidă: ${value}`);
  }
  return parsed;
}

function normalizeOptionalText(value: string | null | undefined): string | null {
  return value && value.length > 0 ? value : null;
}

function resolveNewLinePersistenceFields(line: DraftExpenseLineInput) {
  const isForeign = typeof line.originalCurrency === 'string' && line.originalCurrency !== 'RON';
  const amountMinor = isForeign
    ? convertForeignMinorToRonMinor(line.originalAmountMinor!, line.exchangeRateMicros!)
    : (line.amountMinor ?? null);

  return {
    date: parseIsoDateOnlyOrNull(line.date),
    supplier: line.supplier ?? null,
    supplierCui: normalizeOptionalText(line.supplierCui),
    description: normalizeOptionalText(line.description),
    documentType: line.documentType ?? null,
    documentNumber: line.documentNumber ?? null,
    amountMinor,
    originalCurrency: line.originalCurrency ?? null,
    originalAmountMinor: isForeign ? (line.originalAmountMinor ?? null) : null,
    exchangeRateMicros: isForeign ? (line.exchangeRateMicros ?? null) : null,
    exchangeRateDate: isForeign ? parseIsoDateOnlyOrNull(line.exchangeRateDate) : null,
    exchangeRateSource: isForeign ? (line.exchangeRateSource ?? null) : null,
  };
}

interface ExistingLineCurrencySnapshot {
  readonly id: string;
  readonly amountMinor: number | null;
  readonly originalCurrency: string | null;
  readonly originalAmountMinor: number | null;
  readonly exchangeRateMicros: number | null;
  readonly exchangeRateDate: Date | null;
  readonly exchangeRateSource: string | null;
  readonly exchangeRateVerifiedById: string | null;
  readonly exchangeRateVerifiedAt: Date | null;
}

function resolveUpdatedLineFields(
  existingLine: ExistingLineCurrencySnapshot,
  input: PatchLineInput,
  presentKeys: ReadonlySet<string>
): Prisma.ExpenseLineUncheckedUpdateInput {
  const lineData: Prisma.ExpenseLineUncheckedUpdateInput = {};
  if (presentKeys.has('date')) {
    lineData.date = parseIsoDateOnlyOrNull(input.date);
  }
  if (presentKeys.has('supplier')) {
    lineData.supplier = input.supplier ?? null;
  }
  if (presentKeys.has('supplierCui')) {
    lineData.supplierCui = normalizeOptionalText(input.supplierCui);
  }
  if (presentKeys.has('description')) {
    lineData.description = normalizeOptionalText(input.description);
  }
  if (presentKeys.has('documentType')) {
    lineData.documentType = input.documentType ?? null;
  }
  if (presentKeys.has('documentNumber')) {
    lineData.documentNumber = input.documentNumber ?? null;
  }

  const currencyKeys = [
    'originalCurrency',
    'originalAmountMinor',
    'exchangeRateMicros',
    'exchangeRateDate',
    'exchangeRateSource',
  ] as const;
  const touchesCurrency = currencyKeys.some((key) => presentKeys.has(key));
  const nextCurrency = presentKeys.has('originalCurrency')
    ? (input.originalCurrency ?? null)
    : existingLine.originalCurrency;

  if (nextCurrency === null || nextCurrency === 'RON') {
    const mergedRonCheck: DraftExpenseLineInput = {
      originalCurrency: nextCurrency,
      originalAmountMinor: presentKeys.has('originalAmountMinor')
        ? input.originalAmountMinor
        : presentKeys.has('originalCurrency')
          ? null
          : existingLine.originalAmountMinor,
      exchangeRateMicros: presentKeys.has('exchangeRateMicros')
        ? input.exchangeRateMicros
        : presentKeys.has('originalCurrency')
          ? null
          : existingLine.exchangeRateMicros,
      exchangeRateDate: presentKeys.has('exchangeRateDate')
        ? input.exchangeRateDate
        : presentKeys.has('originalCurrency')
          ? null
          : existingLine.exchangeRateDate
            ? existingLine.exchangeRateDate.toISOString().slice(0, 10)
            : null,
      exchangeRateSource: presentKeys.has('exchangeRateSource')
        ? input.exchangeRateSource
        : presentKeys.has('originalCurrency')
          ? null
          : existingLine.exchangeRateSource,
    };
    const issues = validateForeignCurrencyLineCoherence(mergedRonCheck);
    if (issues.length > 0) {
      throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Metadate valutare invalide.', {
        issues,
      });
    }

    if (presentKeys.has('originalCurrency')) {
      lineData.originalCurrency = nextCurrency;
      lineData.originalAmountMinor = null;
      lineData.exchangeRateMicros = null;
      lineData.exchangeRateDate = null;
      lineData.exchangeRateSource = null;
      lineData.exchangeRateVerifiedById = null;
      lineData.exchangeRateVerifiedAt = null;
    }
    if (presentKeys.has('amountMinor')) {
      lineData.amountMinor = input.amountMinor ?? null;
    }
    return lineData;
  }

  const mergedForeign: DraftExpenseLineInput = {
    ...(presentKeys.has('amountMinor') &&
    input.amountMinor !== undefined &&
    input.amountMinor !== null
      ? { amountMinor: input.amountMinor }
      : {}),
    originalCurrency: nextCurrency,
    originalAmountMinor: presentKeys.has('originalAmountMinor')
      ? input.originalAmountMinor
      : existingLine.originalAmountMinor,
    exchangeRateMicros: presentKeys.has('exchangeRateMicros')
      ? input.exchangeRateMicros
      : existingLine.exchangeRateMicros,
    exchangeRateDate: presentKeys.has('exchangeRateDate')
      ? input.exchangeRateDate
      : existingLine.exchangeRateDate
        ? existingLine.exchangeRateDate.toISOString().slice(0, 10)
        : null,
    exchangeRateSource: presentKeys.has('exchangeRateSource')
      ? input.exchangeRateSource
      : existingLine.exchangeRateSource,
  };
  const issues = validateForeignCurrencyLineCoherence(mergedForeign);
  if (issues.length > 0) {
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Metadate valutare invalide.', {
      issues,
    });
  }

  const computedRonMinor = convertForeignMinorToRonMinor(
    mergedForeign.originalAmountMinor!,
    mergedForeign.exchangeRateMicros!
  );

  if (presentKeys.has('originalCurrency')) {
    lineData.originalCurrency = nextCurrency;
  }
  if (presentKeys.has('originalAmountMinor')) {
    lineData.originalAmountMinor = mergedForeign.originalAmountMinor!;
  }
  if (presentKeys.has('exchangeRateMicros')) {
    lineData.exchangeRateMicros = mergedForeign.exchangeRateMicros!;
  }
  if (presentKeys.has('exchangeRateDate')) {
    lineData.exchangeRateDate = parseIsoDateOnlyOrNull(mergedForeign.exchangeRateDate);
  }
  if (presentKeys.has('exchangeRateSource')) {
    lineData.exchangeRateSource = mergedForeign.exchangeRateSource!;
  }
  lineData.amountMinor = computedRonMinor;

  if (
    touchesCurrency &&
    (existingLine.exchangeRateVerifiedById !== null || existingLine.exchangeRateVerifiedAt !== null)
  ) {
    lineData.exchangeRateVerifiedById = null;
    lineData.exchangeRateVerifiedAt = null;
  }

  return lineData;
}

export interface ExpenseServiceDeps {
  readonly db?: PrismaClient;
  readonly audit?: AuditService;
  /** Optional private StorageProvider (`#10`) for post-commit attachment cleanup on draft deletion. */
  readonly storage?: StorageProvider;
}

export class ExpenseService {
  private readonly db: PrismaClient;
  private readonly audit: AuditService;
  private readonly storage?: StorageProvider;

  constructor(deps: ExpenseServiceDeps = {}) {
    this.db = deps.db ?? prisma;
    this.audit = deps.audit ?? auditService;
    this.storage = deps.storage;
  }

  /**
   * Lists expenses visible to the authenticated viewer in their role/branch scope (E15).
   * All results pass through `toExpenseDto(expense, viewer)` (E07).
   */
  async list(viewer: AuthenticatedViewer, query: ListExpensesQuery = {}): Promise<ExpenseDto[]> {
    const { ownOnly, scopedBranches } = getVisibleExpenseBranches(viewer);

    const scopeWhere: Prisma.ExpenseWhereInput = ownOnly
      ? { authorId: viewer.id }
      : {
          OR: [{ authorId: viewer.id }, { branch: { in: [...scopedBranches] } }],
        };

    const where: Prisma.ExpenseWhereInput = query.status
      ? { AND: [scopeWhere, { status: query.status }] }
      : scopeWhere;

    const expenses = await this.db.expense.findMany({
      where,
      include: EXPENSE_DETAIL_INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: 100,
    });

    return expenses.map((expense) => toExpenseDto(expense, viewer));
  }

  /**
   * Loads a single expense by ID, enforcing visibility (`404 RESOURCE_NOT_FOUND` out-of-scope).
   */
  async get(viewer: AuthenticatedViewer, expenseId: string): Promise<ExpenseDto> {
    const expense = await this.db.expense.findUnique({
      where: { id: expenseId },
      include: EXPENSE_DETAIL_INCLUDE,
    });

    if (!expense || !canViewExpense(viewer, expense)) {
      throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
    }

    return toExpenseDto(expense, viewer);
  }

  /**
   * Creates a partial or populated `DRAFT` expense (E09, E15).
   * Server strictly assigns `authorId`, `branch`, `status = DRAFT`, `version = 1`, and `totalMinor`.
   */
  async create(viewer: AuthenticatedViewer, rawBody: unknown): Promise<ExpenseDto> {
    const input = parseDraftExpenseInput(rawBody);
    const branch = validateCreateBranch(viewer, input.branch);
    const resolvedLines = (input.lines ?? []).map(resolveNewLinePersistenceFields);
    const totalMinor = previewTotalMinor(resolvedLines.map((l) => l.amountMinor));

    const created = await this.db.$transaction(async (tx) => {
      const expense = await tx.expense.create({
        data: {
          authorId: viewer.id,
          project: input.project ?? null,
          branch,
          status: ExpenseStatus.DRAFT,
          iban: input.iban ?? null,
          totalMinor,
          version: 1,
          expenseContentVersion: 1,
          lines:
            resolvedLines.length > 0
              ? {
                  create: resolvedLines,
                }
              : undefined,
        },
        include: EXPENSE_DETAIL_INCLUDE,
      });

      await this.audit.log(tx, {
        actorId: viewer.id,
        action: 'decont.created',
        entity: 'Expense',
        entityId: expense.id,
        details: {
          branch: expense.branch,
          project: expense.project,
          version: expense.version,
          lineCount: expense.lines.length,
          totalMinor: expense.totalMinor,
        },
      });

      return expense;
    });

    return toExpenseDto(created, viewer);
  }

  /**
   * Updates editable `DRAFT`/`REJECTED` header fields (`project`, `iban`) with E07 IBAN semantics
   * and optimistic locking (`409 CONFLICT`).
   */
  async update(
    viewer: AuthenticatedViewer,
    expenseId: string,
    rawBody: unknown
  ): Promise<ExpenseDto> {
    const parsed = parseExpensePatchInput(rawBody);

    const updated = await this.db.$transaction(async (tx) => {
      const existing = await tx.expense.findUnique({
        where: { id: expenseId },
        include: { lines: { select: { amountMinor: true } } },
      });

      if (!existing) {
        throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
      }

      assertCanEditExpense(viewer, existing);

      if (existing.version !== parsed.version) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Versiunea decontului nu mai este actuală. Reîncarcă datele.'
        );
      }

      const recomputedTotalMinor = previewTotalMinor(existing.lines.map((l) => l.amountMinor));
      const changedFields: string[] = [];
      const updateData: Prisma.ExpenseUpdateManyMutationInput = {
        version: { increment: 1 },
        totalMinor: recomputedTotalMinor,
      };

      if (Object.prototype.hasOwnProperty.call(parsed, 'project')) {
        const nextProject = parsed.project ?? null;
        if (nextProject !== existing.project) {
          const activeSettlement = await tx.advanceSettlement.findFirst({
            where: {
              expenseId,
              unlinkedAt: null,
            },
            select: { id: true },
          });
          if (activeSettlement) {
            throw new AppError(
              409,
              ERROR_CODES.ADVANCE_ALREADY_LINKED,
              'Proiectul decontului nu poate fi modificat cât timp există un avans asociat activ.'
            );
          }
        }
        updateData.project = nextProject;
        changedFields.push('project');
      }

      if (parsed.ibanAction.kind === 'CLEAR') {
        updateData.iban = null;
        changedFields.push('ibanCleared');
      } else if (parsed.ibanAction.kind === 'REPLACE') {
        updateData.iban = parsed.ibanAction.value;
        changedFields.push('ibanReplaced');
      }

      const res = await tx.expense.updateMany({
        where: {
          id: expenseId,
          version: parsed.version,
          status: { in: [ExpenseStatus.DRAFT, ExpenseStatus.REJECTED] },
        },
        data: updateData,
      });

      if (res.count !== 1) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Decontul a fost modificat concurent. Reîncarcă versiunea curentă.'
        );
      }

      const nextVersion = parsed.version + 1;
      await this.audit.log(tx, {
        actorId: viewer.id,
        action: 'decont.updated',
        entity: 'Expense',
        entityId: expenseId,
        details: {
          version: nextVersion,
          changedFields,
          totalMinor: recomputedTotalMinor,
        },
      });

      return tx.expense.findUniqueOrThrow({
        where: { id: expenseId },
        include: EXPENSE_DETAIL_INCLUDE,
      });
    });

    return toExpenseDto(updated, viewer);
  }

  /**
   * Deletes an author's own `DRAFT` expense with optimistic locking and atomic `decont.deleted` audit.
   *
   * Attachment storage safety (E10 / AGENTS.md §8.3):
   * - If no `StorageProvider` is wired, refuses deletion with `409 CONFLICT` (`EXPENSE_HAS_ATTACHMENTS`)
   *   when any persisted attachments still exist, preventing orphaned files in Docker persistent storage.
   * - If a `StorageProvider` is injected, deletes the DB rows atomically inside `tx` and cleans up
   *   both original `storageKey` and `redactedStorageKey` files AFTER commit (never inside `tx`).
   */
  async remove(viewer: AuthenticatedViewer, expenseId: string, version: number): Promise<void> {
    let keysToCleanup: string[];
    try {
      keysToCleanup = await this.db.$transaction(async (tx) => {
        const existing = await tx.expense.findUnique({
          where: { id: expenseId },
          select: {
            id: true,
            authorId: true,
            branch: true,
            status: true,
            project: true,
            version: true,
            lines: {
              select: {
                attachments: {
                  select: {
                    storageKey: true,
                    redactedStorageKey: true,
                  },
                },
              },
            },
          },
        });

        if (!existing) {
          throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
        }

        assertCanDeleteDraftExpense(viewer, existing);

        if (existing.version !== version) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Versiunea decontului nu mai este actuală. Reîncarcă datele.'
          );
        }

        const attachmentKeys: string[] = [];
        let attachmentCount = 0;
        for (const line of existing.lines) {
          for (const att of line.attachments) {
            attachmentCount += 1;
            attachmentKeys.push(att.storageKey);
            if (att.redactedStorageKey) {
              attachmentKeys.push(att.redactedStorageKey);
            }
          }
        }

        if (attachmentCount > 0 && !this.storage) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Elimină mai întâi atașamentele decontului înainte de a șterge draftul.',
            { reason: 'EXPENSE_HAS_ATTACHMENTS' }
          );
        }

        const deleted = await tx.expense.deleteMany({
          where: {
            id: expenseId,
            version,
            status: ExpenseStatus.DRAFT,
          },
        });

        if (deleted.count !== 1) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Decontul a fost modificat concurent și nu a putut fi șters.'
          );
        }

        await this.audit.log(tx, {
          actorId: viewer.id,
          action: 'decont.deleted',
          entity: 'Expense',
          entityId: expenseId,
          details: {
            branch: existing.branch,
            project: existing.project,
            version,
            ...(attachmentCount > 0 ? { deletedAttachments: attachmentCount } : {}),
          },
        });

        if (attachmentKeys.length > 0) {
          const retainedRows = await tx.expenseRevisionAttachment.findMany({
            where: {
              OR: [
                { storageKey: { in: attachmentKeys } },
                { redactedStorageKey: { in: attachmentKeys } },
              ],
            },
            select: { storageKey: true, redactedStorageKey: true },
          });
          const retained = new Set<string>();
          for (const row of retainedRows) {
            retained.add(row.storageKey);
            if (row.redactedStorageKey) retained.add(row.redactedStorageKey);
          }
          return attachmentKeys.filter((key) => !retained.has(key));
        }

        return attachmentKeys;
      });
    } catch (err) {
      throw mapP2ConstraintError(err);
    }

    if (this.storage && keysToCleanup.length > 0) {
      await Promise.allSettled(keysToCleanup.map((key) => this.storage!.delete(key)));
    }
  }

  /**
   * Adds an `ExpenseLine` to an editable `DRAFT`/`REJECTED` expense, bumps parent version,
   * recalculates `totalMinor` server-side inside `tx`, and writes `decont.updated` atomically.
   */
  async addLine(
    viewer: AuthenticatedViewer,
    expenseId: string,
    rawBody: unknown
  ): Promise<ExpenseDto> {
    const input = parseAddLineInput(rawBody);
    const resolvedLine = resolveNewLinePersistenceFields(input);

    const updated = await this.db.$transaction(async (tx) => {
      const existing = await tx.expense.findUnique({
        where: { id: expenseId },
        include: { lines: { select: { id: true, amountMinor: true } } },
      });

      if (!existing) {
        throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
      }

      assertCanEditExpense(viewer, existing);

      if (existing.version !== input.version) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Versiunea decontului nu mai este actuală. Reîncarcă datele.'
        );
      }

      if (existing.lines.length >= MAX_EXPENSE_LINES) {
        throw new AppError(
          400,
          ERROR_CODES.VALIDATION_ERROR,
          `Decontul nu poate depăși ${MAX_EXPENSE_LINES} linii.`
        );
      }

      const lock = await tx.expense.updateMany({
        where: {
          id: expenseId,
          version: input.version,
          status: { in: [ExpenseStatus.DRAFT, ExpenseStatus.REJECTED] },
        },
        data: { version: { increment: 1 } },
      });

      if (lock.count !== 1) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Decontul a fost modificat concurent. Reîncarcă versiunea curentă.'
        );
      }

      const createdLine = await tx.expenseLine.create({
        data: {
          expenseId,
          ...resolvedLine,
        },
      });

      const currentLines = await tx.expenseLine.findMany({
        where: { expenseId },
        select: { amountMinor: true },
      });
      const totalMinor = previewTotalMinor(currentLines.map((l) => l.amountMinor));

      await tx.expense.update({
        where: { id: expenseId },
        data: { totalMinor },
      });

      await this.audit.log(tx, {
        actorId: viewer.id,
        action: 'decont.updated',
        entity: 'Expense',
        entityId: expenseId,
        details: {
          version: input.version + 1,
          lineId: createdLine.id,
          lineAction: 'added',
          totalMinor,
        },
      });

      return tx.expense.findUniqueOrThrow({
        where: { id: expenseId },
        include: EXPENSE_DETAIL_INCLUDE,
      });
    });

    return toExpenseDto(updated, viewer);
  }

  /**
   * Updates an `ExpenseLine` inside an editable `DRAFT`/`REJECTED` expense.
   * Omitted fields are preserved; `null` clears optional draft fields.
   */
  async updateLine(
    viewer: AuthenticatedViewer,
    expenseId: string,
    lineId: string,
    rawBody: unknown
  ): Promise<ExpenseDto> {
    const { data: input, presentKeys } = parsePatchLineInput(rawBody);

    const updated = await this.db.$transaction(async (tx) => {
      const existing = await tx.expense.findUnique({
        where: { id: expenseId },
        include: {
          lines: {
            select: {
              id: true,
              amountMinor: true,
              originalCurrency: true,
              originalAmountMinor: true,
              exchangeRateMicros: true,
              exchangeRateDate: true,
              exchangeRateSource: true,
              exchangeRateVerifiedById: true,
              exchangeRateVerifiedAt: true,
            },
          },
        },
      });

      if (!existing) {
        throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
      }

      assertCanEditExpense(viewer, existing);

      const targetLine = existing.lines.find((l) => l.id === lineId);
      if (!targetLine) {
        throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Linia nu a fost găsită.');
      }

      if (existing.version !== input.version) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Versiunea decontului nu mai este actuală. Reîncarcă datele.'
        );
      }

      const lineData = resolveUpdatedLineFields(targetLine, input, presentKeys);

      const lock = await tx.expense.updateMany({
        where: {
          id: expenseId,
          version: input.version,
          status: { in: [ExpenseStatus.DRAFT, ExpenseStatus.REJECTED] },
        },
        data: { version: { increment: 1 } },
      });

      if (lock.count !== 1) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Decontul a fost modificat concurent. Reîncarcă versiunea curentă.'
        );
      }

      await tx.expenseLine.update({
        where: { id: lineId },
        data: lineData,
      });

      const currentLines = await tx.expenseLine.findMany({
        where: { expenseId },
        select: { amountMinor: true },
      });
      const totalMinor = previewTotalMinor(currentLines.map((l) => l.amountMinor));

      await tx.expense.update({
        where: { id: expenseId },
        data: { totalMinor },
      });

      await this.audit.log(tx, {
        actorId: viewer.id,
        action: 'decont.updated',
        entity: 'Expense',
        entityId: expenseId,
        details: {
          version: input.version + 1,
          lineId,
          lineAction: 'updated',
          totalMinor,
        },
      });

      return tx.expense.findUniqueOrThrow({
        where: { id: expenseId },
        include: EXPENSE_DETAIL_INCLUDE,
      });
    });

    return toExpenseDto(updated, viewer);
  }

  /**
   * Deletes an `ExpenseLine` inside an editable `DRAFT`/`REJECTED` expense.
   * Refuses deletion with `409 CONFLICT` (`LINE_HAS_ATTACHMENTS`) when attachments still exist
   * so private storage cleanup stays cleanly owned by #10.
   */
  async deleteLine(
    viewer: AuthenticatedViewer,
    expenseId: string,
    lineId: string,
    version: number
  ): Promise<ExpenseDto> {
    const updated = await this.db.$transaction(async (tx) => {
      const existing = await tx.expense.findUnique({
        where: { id: expenseId },
        include: {
          lines: {
            select: {
              id: true,
              _count: { select: { attachments: true } },
            },
          },
        },
      });

      if (!existing) {
        throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
      }

      assertCanEditExpense(viewer, existing);

      const targetLine = existing.lines.find((l) => l.id === lineId);
      if (!targetLine) {
        throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Linia nu a fost găsită.');
      }

      if (existing.version !== version) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Versiunea decontului nu mai este actuală. Reîncarcă datele.'
        );
      }

      if (targetLine._count.attachments > 0) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Elimină mai întâi atașamentele liniei înainte de a șterge linia.',
          { reason: 'LINE_HAS_ATTACHMENTS' }
        );
      }

      const lock = await tx.expense.updateMany({
        where: {
          id: expenseId,
          version,
          status: { in: [ExpenseStatus.DRAFT, ExpenseStatus.REJECTED] },
        },
        data: { version: { increment: 1 } },
      });

      if (lock.count !== 1) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Decontul a fost modificat concurent. Reîncarcă versiunea curentă.'
        );
      }

      await tx.expenseLine.delete({
        where: { id: lineId },
      });

      const currentLines = await tx.expenseLine.findMany({
        where: { expenseId },
        select: { amountMinor: true },
      });
      const totalMinor = previewTotalMinor(currentLines.map((l) => l.amountMinor));

      await tx.expense.update({
        where: { id: expenseId },
        data: { totalMinor },
      });

      await this.audit.log(tx, {
        actorId: viewer.id,
        action: 'decont.updated',
        entity: 'Expense',
        entityId: expenseId,
        details: {
          version: version + 1,
          lineId,
          lineAction: 'deleted',
          totalMinor,
        },
      });

      return tx.expense.findUniqueOrThrow({
        where: { id: expenseId },
        include: EXPENSE_DETAIL_INCLUDE,
      });
    });

    return toExpenseDto(updated, viewer);
  }

  /**
   * Authorized Finance verification of a foreign-currency line conversion (#72 / G1-12).
   * Enforces scoped `FINANCIAR` (E15), `AC-3` anti-self-verification, optimistic locking (`version`),
   * and atomic `AuditLog` (`decont.currency_conversion_verified`) without altering the historical amount.
   */
  async verifyLineCurrency(
    viewer: AuthenticatedViewer,
    expenseId: string,
    lineId: string,
    rawBody: unknown
  ): Promise<ExpenseDto> {
    const { version } = parseVerifyLineCurrencyInput(rawBody);

    const updated = await this.db.$transaction(async (tx) => {
      const existing = await tx.expense.findUnique({
        where: { id: expenseId },
        include: {
          lines: {
            select: {
              id: true,
              amountMinor: true,
              originalCurrency: true,
              originalAmountMinor: true,
              exchangeRateMicros: true,
              exchangeRateDate: true,
              exchangeRateSource: true,
              exchangeRateVerifiedById: true,
              exchangeRateVerifiedAt: true,
            },
          },
        },
      });

      if (!existing) {
        throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
      }

      assertCanViewExpense(viewer, existing);

      if (existing.authorId === viewer.id) {
        throw new AppError(
          403,
          ERROR_CODES.SELF_APPROVAL_FORBIDDEN,
          'Nu poți verifica conversia valutară pentru propriul tău decont.'
        );
      }

      if (!canAccessBranchForRole(viewer, Role.FINANCIAR, existing.branch)) {
        throw new AppError(
          403,
          ERROR_CODES.FORBIDDEN,
          'Verificarea conversiei valutare este permisă exclusiv pentru rolul FINANCIAR în scope.'
        );
      }

      const targetLine = existing.lines.find((l) => l.id === lineId);
      if (!targetLine) {
        throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Linia nu a fost găsită.');
      }

      if (
        existing.status !== ExpenseStatus.SUBMITTED &&
        existing.status !== ExpenseStatus.APPROVED &&
        existing.status !== ExpenseStatus.VERIFIED
      ) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Conversia valutară poate fi verificată doar după depunere și înainte de plată.'
        );
      }

      if (
        !targetLine.originalCurrency ||
        targetLine.originalCurrency === 'RON' ||
        targetLine.originalAmountMinor === null ||
        targetLine.exchangeRateMicros === null ||
        targetLine.exchangeRateDate === null ||
        !targetLine.exchangeRateSource
      ) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Linia nu conține o conversie valutară străină completă de verificat.'
        );
      }

      let expectedRonMinor: number;
      try {
        expectedRonMinor = convertForeignMinorToRonMinor(
          targetLine.originalAmountMinor,
          targetLine.exchangeRateMicros
        );
      } catch {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Conversia valutară persistată este inconsistentă și necesită corectare înainte de verificare.'
        );
      }
      if (targetLine.amountMinor !== expectedRonMinor) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Suma în RON a liniei nu corespunde conversiei deterministe și nu poate fi verificată.'
        );
      }

      if (
        targetLine.exchangeRateVerifiedAt !== null ||
        targetLine.exchangeRateVerifiedById !== null
      ) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Conversia valutară a acestei linii a fost deja verificată.'
        );
      }

      if (existing.version !== version) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Versiunea decontului nu mai este actuală. Reîncarcă datele.'
        );
      }

      const lock = await tx.expense.updateMany({
        where: {
          id: expenseId,
          version,
          status: existing.status,
        },
        data: { version: { increment: 1 } },
      });

      if (lock.count !== 1) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Decontul a fost modificat concurent. Reîncarcă versiunea curentă.'
        );
      }

      const verifiedAt = new Date();
      const lineLock = await tx.expenseLine.updateMany({
        where: {
          id: lineId,
          expenseId,
          exchangeRateVerifiedById: null,
          exchangeRateVerifiedAt: null,
        },
        data: {
          exchangeRateVerifiedById: viewer.id,
          exchangeRateVerifiedAt: verifiedAt,
        },
      });

      if (lineLock.count !== 1) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Conversia valutară a fost deja verificată concurent.'
        );
      }

      await this.audit.log(tx, {
        actorId: viewer.id,
        action: 'decont.currency_conversion_verified',
        entity: 'Expense',
        entityId: expenseId,
        details: {
          version: version + 1,
          lineId,
          originalCurrency: targetLine.originalCurrency,
          originalAmountMinor: targetLine.originalAmountMinor,
          exchangeRateMicros: targetLine.exchangeRateMicros,
          exchangeRateDate: targetLine.exchangeRateDate.toISOString().slice(0, 10),
          exchangeRateSource: targetLine.exchangeRateSource,
          amountMinor: targetLine.amountMinor,
        },
      });

      return tx.expense.findUniqueOrThrow({
        where: { id: expenseId },
        include: EXPENSE_DETAIL_INCLUDE,
      });
    });

    return toExpenseDto(updated, viewer);
  }
}

export const expenseService = new ExpenseService({ storage: localDiskStorageProvider });
