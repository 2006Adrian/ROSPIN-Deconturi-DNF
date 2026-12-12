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

import { ExpenseStatus, type Prisma, type PrismaClient } from '@prisma/client';
import { prisma } from '@/infrastructure/db/prisma';
import { localDiskStorageProvider } from '@/infrastructure/storage/local-disk-storage.provider';
import { auditService, type AuditService } from '@/modules/audit/audit.service';
import { validateCreateBranch } from '@/modules/auth/branch-scope';
import {
  assertCanDeleteDraftExpense,
  assertCanEditExpense,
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
} from '@/shared/validation/expense-schemas';
import { previewTotalMinor } from './money';
import { parseAddLineInput, parsePatchLineInput, type ListExpensesQuery } from './schemas';

export const EXPENSE_DETAIL_INCLUDE = {
  author: {
    select: {
      id: true,
      name: true,
      email: true,
    },
  },
  lines: {
    orderBy: { createdAt: 'asc' as const },
    include: {
      attachments: {
        orderBy: { createdAt: 'asc' as const },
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
    const linesInput = input.lines ?? [];
    const totalMinor = previewTotalMinor(linesInput.map((l) => l.amountMinor));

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
            linesInput.length > 0
              ? {
                  create: linesInput.map((line) => ({
                    date: parseIsoDateOnlyOrNull(line.date),
                    supplier: line.supplier ?? null,
                    documentType: line.documentType ?? null,
                    documentNumber: line.documentNumber ?? null,
                    amountMinor: line.amountMinor ?? null,
                  })),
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
        updateData.project = parsed.project ?? null;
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
    const keysToCleanup = await this.db.$transaction(async (tx) => {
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
          date: parseIsoDateOnlyOrNull(input.date),
          supplier: input.supplier ?? null,
          documentType: input.documentType ?? null,
          documentNumber: input.documentNumber ?? null,
          amountMinor: input.amountMinor ?? null,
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
        include: { lines: { select: { id: true } } },
      });

      if (!existing) {
        throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
      }

      assertCanEditExpense(viewer, existing);

      if (!existing.lines.some((l) => l.id === lineId)) {
        throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Linia nu a fost găsită.');
      }

      if (existing.version !== input.version) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Versiunea decontului nu mai este actuală. Reîncarcă datele.'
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

      const lineData: Prisma.ExpenseLineUpdateInput = {};
      if (presentKeys.has('date')) {
        lineData.date = parseIsoDateOnlyOrNull(input.date);
      }
      if (presentKeys.has('supplier')) {
        lineData.supplier = input.supplier ?? null;
      }
      if (presentKeys.has('documentType')) {
        lineData.documentType = input.documentType ?? null;
      }
      if (presentKeys.has('documentNumber')) {
        lineData.documentNumber = input.documentNumber ?? null;
      }
      if (presentKeys.has('amountMinor')) {
        lineData.amountMinor = input.amountMinor ?? null;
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
}

export const expenseService = new ExpenseService({ storage: localDiskStorageProvider });
