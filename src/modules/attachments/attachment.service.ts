/**
 * AttachmentService — Private Storage, E01 Classification & Redaction Governance
 * (Issue #10 / G0-05).
 *
 * Enforces:
 * - [PDF] pp. 3, 7 (private storage, authorized download route only, privacy)
 * - [DECISION] E01 (STANDARD / RESTRICTED_SENSITIVE / UNCLASSIFIED + verified redaction)
 * - [DECISION] E07 (DTO serialization exclusively via `toExpenseDto(expense, viewer)`)
 * - [DECISION] E10 (stage -> DB tx + AuditLog -> finalize; rollback deletes staged file;
 *   delete removes DB row first then disk file; orphan reconciliation helper)
 * - [DECISION] E14 (atomic PostgreSQL transactions with AuditService)
 * - [DECISION] E15 (server-side RBAC + branch scope, 404 out-of-scope masking)
 */

import {
  type Attachment,
  AttachmentClassificationSource,
  AttachmentSensitivityStatus,
  ExpenseStatus,
  Role,
  type Prisma,
  type PrismaClient,
} from '@prisma/client';
import { prisma } from '@/infrastructure/db/prisma';
import {
  LocalDiskStorageProvider,
  localDiskStorageProvider,
  type CleanupOrphansOptions,
} from '@/infrastructure/storage/local-disk-storage.provider';
import { auditService, type AuditService } from '@/modules/audit/audit.service';
import { canAccessBranchForRole } from '@/modules/auth/branch-scope';
import { assertCanEditExpense, assertCanViewExpense } from '@/modules/auth/rbac';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import {
  EXPENSE_DETAIL_INCLUDE,
  type ExpenseWithDetails,
} from '@/modules/expenses/expense.service';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import type { StorageProvider } from '@/shared/contracts/storage';
import { toExpenseDto, type AttachmentDto, type ExpenseDto } from '@/shared/dto/expense-dto';
import { hasVerifiedRedactedCopy } from '@/shared/privacy/attachment-e01';
import {
  detectMagicMimeType,
  validateUploadedFile,
  type AllowedAttachmentMimeType,
} from './file-validation';
import {
  parseClassificationPatchInput,
  parseRedactedUploadFormData,
  parseUploadAttachmentFormData,
  type AttachmentDownloadVariant,
} from './schemas';

export interface AttachmentServiceDeps {
  readonly db?: PrismaClient;
  readonly audit?: AuditService;
  readonly storage?: StorageProvider;
}

export interface UploadAttachmentResult {
  readonly attachment: AttachmentDto;
  readonly expense: ExpenseDto;
}

export interface DownloadAttachmentResult {
  readonly bytes: Buffer;
  readonly mimeType: AllowedAttachmentMimeType;
  readonly originalName: string;
  readonly isRedacted: boolean;
  /** Internal: identifies the exact stored file that was read. Never serialize it. */
  readonly storageKey: string;
  readonly expenseId: string;
}

export interface ReadableAttachmentFile {
  readonly attachment: Pick<
    Attachment,
    'id' | 'expenseLineId' | 'mimeType' | 'originalName' | 'sensitivityStatus'
  >;
  readonly expenseId: string;
  /** Immutable and unique per stored file, so the same key means the same content. */
  readonly storageKey: string;
  readonly isRedacted: boolean;
  readonly isRestrictedOriginal: boolean;
}

function findAttachmentDtoOrThrow(expenseDto: ExpenseDto, attachmentId: string): AttachmentDto {
  for (const line of expenseDto.lines ?? []) {
    const found = line.attachments?.find((att) => att.id === attachmentId);
    if (found) {
      return found;
    }
  }
  throw new AppError(500, ERROR_CODES.INTERNAL_ERROR, 'Atașamentul serializat lipsește.');
}

function isAllowedMimeType(value: string): value is AllowedAttachmentMimeType {
  return value === 'image/jpeg' || value === 'image/png' || value === 'application/pdf';
}

export class AttachmentService {
  private readonly db: PrismaClient;
  private readonly audit: AuditService;
  private readonly storage: StorageProvider;

  constructor(deps: AttachmentServiceDeps = {}) {
    this.db = deps.db ?? prisma;
    this.audit = deps.audit ?? auditService;
    this.storage = deps.storage ?? localDiskStorageProvider;
  }

  /**
   * Uploads an attachment to an editable `DRAFT`/`REJECTED` expense line owned by `viewer`.
   * Lifecycle: validate -> pre-check auth/state -> stage -> tx(Attachment + AuditLog) -> finalize.
   * On any DB/AuditLog failure, deletes the staged file before rethrowing (E10 / E14).
   */
  async upload(
    viewer: AuthenticatedViewer,
    expenseId: string,
    lineId: string,
    formData: FormData,
    options: { readonly maxUploadSizeBytes?: number } = {}
  ): Promise<UploadAttachmentResult> {
    const parsed = parseUploadAttachmentFormData(formData);

    // Pre-check visibility, ownership, editable status, line existence, and version BEFORE
    // buffering the file bytes via `file.arrayBuffer()` (auth/DB failures must win over
    // content validation and must never force an unauthorized body into memory).
    const preflight = await this.db.expense.findUnique({
      where: { id: expenseId },
      select: {
        id: true,
        authorId: true,
        branch: true,
        status: true,
        version: true,
        lines: { select: { id: true } },
      },
    });

    if (!preflight) {
      throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
    }

    assertCanEditExpense(viewer, preflight);

    if (!preflight.lines.some((l) => l.id === lineId)) {
      throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Linia nu a fost găsită.');
    }

    if (preflight.version !== parsed.version) {
      throw new AppError(
        409,
        ERROR_CODES.CONFLICT,
        'Versiunea decontului nu mai este actuală. Reîncarcă datele.'
      );
    }

    const validated = await validateUploadedFile(parsed.file, options);
    const staged = await this.storage.stage(validated.buffer, validated.mimeType);

    let result: {
      readonly attachmentId: string;
      readonly expense: ExpenseWithDetails;
    };
    try {
      result = await this.db.$transaction(async (tx) => {
        const existing = await tx.expense.findUnique({
          where: { id: expenseId },
          select: {
            id: true,
            authorId: true,
            branch: true,
            status: true,
            version: true,
            lines: { select: { id: true } },
          },
        });

        if (!existing) {
          throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
        }

        assertCanEditExpense(viewer, existing);

        if (!existing.lines.some((l) => l.id === lineId)) {
          throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Linia nu a fost găsită.');
        }

        if (existing.version !== parsed.version) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Versiunea decontului nu mai este actuală. Reîncarcă datele.'
          );
        }

        const lock = await tx.expense.updateMany({
          where: {
            id: expenseId,
            version: existing.version,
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

        const now = new Date();
        const isConfirmedOrDeclared =
          parsed.derivedSensitivityStatus !== AttachmentSensitivityStatus.UNCLASSIFIED;

        const created = await tx.attachment.create({
          data: {
            expenseLineId: lineId,
            storageKey: staged.storageKey,
            originalName: validated.originalName,
            mimeType: validated.mimeType,
            sizeBytes: staged.sizeBytes,
            sha256: staged.sha256,
            sensitivityStatus: parsed.derivedSensitivityStatus,
            classificationSource: AttachmentClassificationSource.UPLOADER_ATTESTATION,
            classifiedById: isConfirmedOrDeclared ? viewer.id : null,
            classifiedAt: isConfirmedOrDeclared ? now : null,
          },
        });

        await this.audit.log(tx, {
          actorId: viewer.id,
          action: 'decont.attachment_added',
          entity: 'Attachment',
          entityId: created.id,
          details: {
            expenseId,
            expenseLineId: lineId,
            mimeType: validated.mimeType,
            sizeBytes: staged.sizeBytes,
            sha256: staged.sha256,
            sensitivityStatus: created.sensitivityStatus,
            classificationSource: created.classificationSource,
            version: existing.version + 1,
          },
        });

        const updatedExpense = await tx.expense.findUniqueOrThrow({
          where: { id: expenseId },
          include: EXPENSE_DETAIL_INCLUDE,
        });

        return { attachmentId: created.id, expense: updatedExpense };
      });
    } catch (err) {
      await this.storage.delete(staged.storageKey).catch(() => {});
      throw err;
    }

    await this.storage.finalize(staged.storageKey);

    const expenseDto = toExpenseDto(result.expense, viewer);
    const attachmentDto = findAttachmentDtoOrThrow(expenseDto, result.attachmentId);

    return {
      attachment: attachmentDto,
      expense: expenseDto,
    };
  }

  /**
   * Decides which stored file `viewer` may read, enforcing RBAC + E15 branch scope + E01
   * sensitivity rules. Reads no file and writes no audit: use `download` to obtain the bytes.
   */
  async resolveReadableFile(
    viewer: AuthenticatedViewer,
    attachmentId: string,
    variant: AttachmentDownloadVariant,
    client: PrismaClient | Prisma.TransactionClient = this.db
  ): Promise<ReadableAttachmentFile> {
    const attachment = await client.attachment.findUnique({
      where: { id: attachmentId },
      include: {
        expenseLine: {
          include: {
            expense: {
              select: {
                id: true,
                authorId: true,
                branch: true,
                status: true,
              },
            },
          },
        },
      },
    });

    if (!attachment) {
      throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
    }

    const expense = attachment.expenseLine.expense;
    assertCanViewExpense(viewer, expense);

    const isScopedFinance = canAccessBranchForRole(viewer, Role.FINANCIAR, expense.branch);
    const hasVerifiedRedaction = hasVerifiedRedactedCopy(attachment);

    let targetStorageKey: string;
    let isRedacted = false;
    let isRestrictedOriginal = false;

    if (variant === 'redacted') {
      if (hasVerifiedRedaction && attachment.redactedStorageKey) {
        targetStorageKey = attachment.redactedStorageKey;
        isRedacted = true;
      } else if (
        isScopedFinance ||
        attachment.sensitivityStatus === AttachmentSensitivityStatus.STANDARD
      ) {
        throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Copia redactată nu există.');
      } else {
        throw new AppError(
          403,
          ERROR_CODES.FORBIDDEN,
          'Documentul necesită verificare și redactare de către FINANCIAR.'
        );
      }
    } else if (variant === 'original') {
      if (attachment.sensitivityStatus === AttachmentSensitivityStatus.STANDARD) {
        targetStorageKey = attachment.storageKey;
      } else if (isScopedFinance) {
        targetStorageKey = attachment.storageKey;
        isRestrictedOriginal = true;
      } else {
        throw new AppError(
          403,
          ERROR_CODES.FORBIDDEN,
          'Accesul la documentul original restricționat este permis exclusiv rolului FINANCIAR autorizat.'
        );
      }
    } else {
      if (attachment.sensitivityStatus === AttachmentSensitivityStatus.STANDARD) {
        targetStorageKey = attachment.storageKey;
      } else if (isScopedFinance) {
        targetStorageKey = attachment.storageKey;
        isRestrictedOriginal = true;
      } else if (hasVerifiedRedaction && attachment.redactedStorageKey) {
        targetStorageKey = attachment.redactedStorageKey;
        isRedacted = true;
      } else {
        throw new AppError(
          403,
          ERROR_CODES.FORBIDDEN,
          'Accesul la acest document necesită clasificare STANDARD sau copie redactată verificată.'
        );
      }
    }

    return {
      attachment,
      expenseId: expense.id,
      storageKey: targetStorageKey,
      isRedacted,
      isRestrictedOriginal,
    };
  }

  /**
   * Downloads an attachment or its Finance-verified redacted copy while enforcing
   * session + RBAC + E15 branch scope + E01 sensitivity access rules.
   */
  async download(
    viewer: AuthenticatedViewer,
    attachmentId: string,
    variant: AttachmentDownloadVariant
  ): Promise<DownloadAttachmentResult> {
    const { attachment, expenseId, storageKey, isRedacted, isRestrictedOriginal } =
      await this.resolveReadableFile(viewer, attachmentId, variant);

    let bytes: Buffer;
    try {
      bytes = await this.storage.read(storageKey);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new AppError(
          404,
          ERROR_CODES.RESOURCE_NOT_FOUND,
          'Fișierul atașat nu a fost găsit în stocare.'
        );
      }
      throw err;
    }

    if (isRestrictedOriginal) {
      await this.db.$transaction(async (tx) => {
        await this.audit.log(tx, {
          actorId: viewer.id,
          action: 'decont.attachment_accessed',
          entity: 'Attachment',
          entityId: attachment.id,
          details: {
            expenseId,
            expenseLineId: attachment.expenseLineId,
            sensitivityStatus: attachment.sensitivityStatus,
            accessMode: 'ORIGINAL_FINANCE',
          },
        });
      });
    }

    const detectedMime = isRedacted ? detectMagicMimeType(bytes) : null;
    const effectiveMimeType: AllowedAttachmentMimeType =
      detectedMime ??
      (isAllowedMimeType(attachment.mimeType) ? attachment.mimeType : 'application/pdf');

    return {
      bytes,
      mimeType: effectiveMimeType,
      originalName: attachment.originalName,
      isRedacted,
      storageKey,
      expenseId,
    };
  }

  /**
   * Deletes an attachment (author-only in `DRAFT`/`REJECTED`).
   * Removes DB row + writes atomic `decont.attachment_removed` AuditLog FIRST,
   * then deletes original and redacted files from disk after commit (E10).
   */
  async remove(
    viewer: AuthenticatedViewer,
    attachmentId: string,
    expectedVersion: number
  ): Promise<{ readonly deleted: true; readonly expense: ExpenseDto }> {
    const { keysToDelete, updatedExpense } = await this.db.$transaction(async (tx) => {
      const attachment = await tx.attachment.findUnique({
        where: { id: attachmentId },
        include: {
          expenseLine: {
            include: {
              expense: {
                select: {
                  id: true,
                  authorId: true,
                  branch: true,
                  status: true,
                  version: true,
                },
              },
            },
          },
        },
      });

      if (!attachment) {
        throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
      }

      const expense = attachment.expenseLine.expense;
      assertCanEditExpense(viewer, expense);

      if (expense.version !== expectedVersion) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Versiunea decontului nu mai este actuală. Reîncarcă datele.'
        );
      }

      const lock = await tx.expense.updateMany({
        where: {
          id: expense.id,
          version: expense.version,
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

      await tx.attachment.delete({
        where: { id: attachmentId },
      });

      await this.audit.log(tx, {
        actorId: viewer.id,
        action: 'decont.attachment_removed',
        entity: 'Attachment',
        entityId: attachmentId,
        details: {
          expenseId: expense.id,
          expenseLineId: attachment.expenseLineId,
          mimeType: attachment.mimeType,
          sizeBytes: attachment.sizeBytes,
          sensitivityStatus: attachment.sensitivityStatus,
          version: expense.version + 1,
        },
      });

      const refreshed = await tx.expense.findUniqueOrThrow({
        where: { id: expense.id },
        include: EXPENSE_DETAIL_INCLUDE,
      });

      const candidateKeys: string[] = [attachment.storageKey];
      if (attachment.redactedStorageKey) {
        candidateKeys.push(attachment.redactedStorageKey);
      }
      const retainedKeys = await this.findRetainedRevisionStorageKeys(tx, candidateKeys);
      const keys = candidateKeys.filter((key) => !retainedKeys.has(key));

      return { keysToDelete: keys, updatedExpense: refreshed };
    });

    await Promise.allSettled(keysToDelete.map((key) => this.storage.delete(key)));

    return {
      deleted: true,
      expense: toExpenseDto(updatedExpense, viewer),
    };
  }

  /**
   * E01 §2.4 Classification update:
   * - Scoped `FINANCIAR` may escalate an attachment to `RESTRICTED_SENSITIVE` (never auto-downgraded).
   * - Author in `DRAFT`/`REJECTED` may re-attest `UNCLASSIFIED` -> `STANDARD` or `RESTRICTED_SENSITIVE`
   *   via explicit confirmation flags (never downgrades `RESTRICTED_SENSITIVE`).
   */
  async updateClassification(
    viewer: AuthenticatedViewer,
    attachmentId: string,
    rawBody: unknown
  ): Promise<{ readonly attachment: AttachmentDto }> {
    const parsed = parseClassificationPatchInput(rawBody);

    const updatedExpense = await this.db.$transaction(async (tx) => {
      const attachment = await tx.attachment.findUnique({
        where: { id: attachmentId },
        include: {
          expenseLine: {
            include: {
              expense: {
                select: {
                  id: true,
                  authorId: true,
                  branch: true,
                  status: true,
                  version: true,
                },
              },
            },
          },
        },
      });

      if (!attachment) {
        throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
      }

      const expense = attachment.expenseLine.expense;
      assertCanViewExpense(viewer, expense);

      const now = new Date();

      if (parsed.kind === 'FINANCE_STATUS') {
        if (!canAccessBranchForRole(viewer, Role.FINANCIAR, expense.branch)) {
          throw new AppError(
            403,
            ERROR_CODES.FORBIDDEN,
            'Clasificarea atașamentelor este permisă exclusiv pentru rolul FINANCIAR în scope.'
          );
        }

        if (parsed.sensitivityStatus !== AttachmentSensitivityStatus.RESTRICTED_SENSITIVE) {
          if (attachment.sensitivityStatus === AttachmentSensitivityStatus.RESTRICTED_SENSITIVE) {
            throw new AppError(
              409,
              ERROR_CODES.CONFLICT,
              'Clasificarea RESTRICTED_SENSITIVE nu poate fi coborâtă automat.'
            );
          }
          throw new AppError(
            400,
            ERROR_CODES.VALIDATION_ERROR,
            'FINANCIAR poate escalada clasificarea exclusiv la RESTRICTED_SENSITIVE.'
          );
        }

        // E01 §2.4: lock the parent expense so a concurrent `WorkflowService.approve` cannot
        // pass its readiness check and approve an expense after Finance escalates an attachment.
        const lockedRows = await tx.$queryRaw<
          Array<{ id: string; status: ExpenseStatus; version: number }>
        >`SELECT id, status, version FROM "Expense" WHERE id = ${expense.id} FOR UPDATE`;
        const lockedExpense = lockedRows[0];
        if (!lockedExpense) {
          throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
        }

        if (lockedExpense.status === ExpenseStatus.PAID) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Clasificarea atașamentelor nu mai poate fi modificată după plata decontului.'
          );
        }

        if (parsed.version !== undefined && lockedExpense.version !== parsed.version) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Versiunea decontului nu mai este actuală. Reîncarcă datele.'
          );
        }

        await tx.expense.update({
          where: { id: lockedExpense.id },
          data: { version: { increment: 1 } },
        });

        await tx.attachment.update({
          where: { id: attachmentId },
          data: {
            sensitivityStatus: AttachmentSensitivityStatus.RESTRICTED_SENSITIVE,
            classificationSource: AttachmentClassificationSource.FINANCE_REVIEW,
            classifiedById: viewer.id,
            classifiedAt: now,
          },
        });

        await this.audit.log(tx, {
          actorId: viewer.id,
          action: 'decont.attachment_classified',
          entity: 'Attachment',
          entityId: attachmentId,
          details: {
            expenseId: expense.id,
            expenseLineId: attachment.expenseLineId,
            fromStatus: attachment.sensitivityStatus,
            toStatus: AttachmentSensitivityStatus.RESTRICTED_SENSITIVE,
            classificationSource: AttachmentClassificationSource.FINANCE_REVIEW,
            version: lockedExpense.version + 1,
          },
        });
      } else {
        assertCanEditExpense(viewer, expense);

        if (expense.version !== parsed.version) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Versiunea decontului nu mai este actuală. Reîncarcă datele.'
          );
        }

        // E01 §2.2: Finance review provenance is authoritative. The author must never be able to
        // overwrite `FINANCE_REVIEW` / `classifiedById` for an already-restricted attachment.
        if (attachment.sensitivityStatus === AttachmentSensitivityStatus.RESTRICTED_SENSITIVE) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Clasificarea RESTRICTED_SENSITIVE stabilită de FINANCIAR este finală și nu poate fi modificată de autor.'
          );
        }

        const lock = await tx.expense.updateMany({
          where: {
            id: expense.id,
            version: expense.version,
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

        const targetStatus =
          parsed.targetStatus === 'RESTRICTED_SENSITIVE'
            ? AttachmentSensitivityStatus.RESTRICTED_SENSITIVE
            : AttachmentSensitivityStatus.STANDARD;

        await tx.attachment.update({
          where: { id: attachmentId },
          data: {
            sensitivityStatus: targetStatus,
            classificationSource: AttachmentClassificationSource.UPLOADER_ATTESTATION,
            classifiedById: viewer.id,
            classifiedAt: now,
          },
        });

        await this.audit.log(tx, {
          actorId: viewer.id,
          action: 'decont.attachment_classified',
          entity: 'Attachment',
          entityId: attachmentId,
          details: {
            expenseId: expense.id,
            expenseLineId: attachment.expenseLineId,
            fromStatus: attachment.sensitivityStatus,
            toStatus: targetStatus,
            classificationSource: AttachmentClassificationSource.UPLOADER_ATTESTATION,
            version: expense.version + 1,
          },
        });
      }

      return tx.expense.findUniqueOrThrow({
        where: { id: expense.id },
        include: EXPENSE_DETAIL_INCLUDE,
      });
    });

    const expenseDto = toExpenseDto(updatedExpense, viewer);
    return {
      attachment: findAttachmentDtoOrThrow(expenseDto, attachmentId),
    };
  }

  /**
   * Finance uploads and optionally verifies (`verifyRedaction=true`) a redacted copy
   * for non-finance viewers (E01).
   */
  async uploadRedacted(
    viewer: AuthenticatedViewer,
    attachmentId: string,
    formData: FormData,
    options: { readonly maxUploadSizeBytes?: number } = {}
  ): Promise<{ readonly attachment: AttachmentDto }> {
    const parsed = parseRedactedUploadFormData(formData);

    const preflight = await this.db.attachment.findUnique({
      where: { id: attachmentId },
      include: {
        expenseLine: {
          include: {
            expense: {
              select: {
                id: true,
                authorId: true,
                branch: true,
                status: true,
              },
            },
          },
        },
      },
    });

    if (!preflight) {
      throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
    }

    assertCanViewExpense(viewer, preflight.expenseLine.expense);

    if (!canAccessBranchForRole(viewer, Role.FINANCIAR, preflight.expenseLine.expense.branch)) {
      throw new AppError(
        403,
        ERROR_CODES.FORBIDDEN,
        'Încărcarea și verificarea copiei redactate sunt permise exclusiv pentru rolul FINANCIAR în scope.'
      );
    }

    if (preflight.expenseLine.expense.status === ExpenseStatus.PAID) {
      throw new AppError(
        409,
        ERROR_CODES.CONFLICT,
        'Copia redactată nu mai poate fi modificată după plata decontului.'
      );
    }

    if (preflight.sensitivityStatus !== AttachmentSensitivityStatus.RESTRICTED_SENSITIVE) {
      throw new AppError(
        409,
        ERROR_CODES.CONFLICT,
        'Copia redactată poate fi încărcată exclusiv pentru un atașament RESTRICTED_SENSITIVE.'
      );
    }

    if (!parsed.verifyRedaction && preflight.redactionVerifiedAt !== null) {
      throw new AppError(
        409,
        ERROR_CODES.CONFLICT,
        'O copie redactată deja verificată nu poate fi retrogradată la „neverificată”.'
      );
    }

    const validated = await validateUploadedFile(parsed.file, options);
    const staged = await this.storage.stage(validated.buffer, validated.mimeType);

    let txResult: {
      readonly oldRedactedStorageKey: string | null;
      readonly updatedExpense: ExpenseWithDetails;
    };

    try {
      txResult = await this.db.$transaction(async (tx) => {
        const attachment = await tx.attachment.findUnique({
          where: { id: attachmentId },
          include: {
            expenseLine: {
              include: {
                expense: {
                  select: {
                    id: true,
                    authorId: true,
                    branch: true,
                    status: true,
                  },
                },
              },
            },
          },
        });

        if (!attachment) {
          throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
        }

        const expense = attachment.expenseLine.expense;
        assertCanViewExpense(viewer, expense);

        if (!canAccessBranchForRole(viewer, Role.FINANCIAR, expense.branch)) {
          throw new AppError(
            403,
            ERROR_CODES.FORBIDDEN,
            'Încărcarea și verificarea copiei redactate sunt permise exclusiv pentru rolul FINANCIAR în scope.'
          );
        }

        // Lock the parent expense so a concurrent approve/verify cannot race the redacted-copy change.
        const lockedRows = await tx.$queryRaw<
          Array<{ id: string; status: ExpenseStatus; version: number }>
        >`SELECT id, status, version FROM "Expense" WHERE id = ${expense.id} FOR UPDATE`;
        const lockedExpense = lockedRows[0];
        if (!lockedExpense) {
          throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
        }

        if (lockedExpense.status === ExpenseStatus.PAID) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Copia redactată nu mai poate fi modificată după plata decontului.'
          );
        }

        if (attachment.sensitivityStatus !== AttachmentSensitivityStatus.RESTRICTED_SENSITIVE) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Copia redactată poate fi încărcată exclusiv pentru un atașament RESTRICTED_SENSITIVE.'
          );
        }

        if (!parsed.verifyRedaction && attachment.redactionVerifiedAt !== null) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'O copie redactată deja verificată nu poate fi retrogradată la „neverificată”.'
          );
        }

        if (lockedExpense.status === ExpenseStatus.SUBMITTED) {
          await tx.expense.update({
            where: { id: lockedExpense.id },
            data: { version: { increment: 1 } },
          });
        }

        const now = new Date();
        await tx.attachment.update({
          where: { id: attachmentId },
          data: {
            redactedStorageKey: staged.storageKey,
            redactedSha256: staged.sha256,
            redactionVerifiedById: parsed.verifyRedaction ? viewer.id : null,
            redactionVerifiedAt: parsed.verifyRedaction ? now : null,
          },
        });

        await this.audit.log(tx, {
          actorId: viewer.id,
          action: 'decont.attachment_classified',
          entity: 'Attachment',
          entityId: attachmentId,
          details: {
            expenseId: expense.id,
            expenseLineId: attachment.expenseLineId,
            event: parsed.verifyRedaction ? 'redaction_verified' : 'redacted_uploaded',
            sensitivityStatus: attachment.sensitivityStatus,
            redactedSha256: staged.sha256,
            verifyRedaction: parsed.verifyRedaction,
          },
        });

        const updatedExpense = await tx.expense.findUniqueOrThrow({
          where: { id: expense.id },
          include: EXPENSE_DETAIL_INCLUDE,
        });

        let deletableOldRedactedKey = attachment.redactedStorageKey;
        if (deletableOldRedactedKey && deletableOldRedactedKey !== staged.storageKey) {
          const retainedKeys = await this.findRetainedRevisionStorageKeys(tx, [
            deletableOldRedactedKey,
          ]);
          if (retainedKeys.has(deletableOldRedactedKey)) {
            deletableOldRedactedKey = null;
          }
        }

        return {
          oldRedactedStorageKey: deletableOldRedactedKey,
          updatedExpense,
        };
      });
    } catch (err) {
      await this.storage.delete(staged.storageKey).catch(() => {});
      throw err;
    }

    await this.storage.finalize(staged.storageKey);

    if (txResult.oldRedactedStorageKey && txResult.oldRedactedStorageKey !== staged.storageKey) {
      await this.storage.delete(txResult.oldRedactedStorageKey).catch(() => {});
    }

    const expenseDto = toExpenseDto(txResult.updatedExpense, viewer);
    return {
      attachment: findAttachmentDtoOrThrow(expenseDto, attachmentId),
    };
  }

  /**
   * Returns storage keys that are still referenced by at least one immutable `ExpenseRevisionAttachment`
   * so post-commit disk cleanup never deletes historically submitted originals or redacted copies (ADR-0002).
   */
  private async findRetainedRevisionStorageKeys(
    client: PrismaClient | Prisma.TransactionClient,
    candidateKeys: readonly string[]
  ): Promise<Set<string>> {
    if (candidateKeys.length === 0) return new Set();
    const rows = await client.expenseRevisionAttachment.findMany({
      where: {
        OR: [
          { storageKey: { in: [...candidateKeys] } },
          { redactedStorageKey: { in: [...candidateKeys] } },
        ],
      },
      select: {
        storageKey: true,
        redactedStorageKey: true,
      },
    });
    const retained = new Set<string>();
    for (const row of rows) {
      retained.add(row.storageKey);
      if (row.redactedStorageKey) {
        retained.add(row.redactedStorageKey);
      }
    }
    return retained;
  }

  /**
   * Reconciles private disk storage against authoritative PostgreSQL `Attachment` and
   * `ExpenseRevisionAttachment` keys and deletes orphaned files (E10, ADR-0002).
   */
  async reconcileOrphanedStorageFiles(options: CleanupOrphansOptions = {}): Promise<string[]> {
    const [rows, revisionRows] = await Promise.all([
      this.db.attachment.findMany({
        select: {
          storageKey: true,
          redactedStorageKey: true,
        },
      }),
      this.db.expenseRevisionAttachment.findMany({
        select: {
          storageKey: true,
          redactedStorageKey: true,
        },
      }),
    ]);

    const validKeys = new Set<string>();
    for (const row of [...rows, ...revisionRows]) {
      validKeys.add(row.storageKey);
      if (row.redactedStorageKey) {
        validKeys.add(row.redactedStorageKey);
      }
    }

    if (this.storage instanceof LocalDiskStorageProvider) {
      return this.storage.cleanupOrphans(validKeys, options);
    }
    return this.storage.cleanupOrphans(validKeys);
  }
}

export const attachmentService = new AttachmentService();
