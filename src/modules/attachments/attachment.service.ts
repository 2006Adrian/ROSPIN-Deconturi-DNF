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
  AttachmentAutoRedactionStatus,
  AttachmentClassificationSource,
  AttachmentSensitivityStatus,
  Branch,
  ExpenseStatus,
  Prisma,
  Role,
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
import { OcrError, localDocumentRedactor, type DocumentRedactionResult } from '@/modules/ocr';
import { AppError, ERROR_CODES, G1_ERROR_CODES } from '@/shared/contracts/errors';
import { assertFeatureEnabled, getFeatureFlags } from '@/shared/contracts/feature-flags';
import type { StagedFileHandle, StorageProvider } from '@/shared/contracts/storage';
import { toExpenseDto, type AttachmentDto, type ExpenseDto } from '@/shared/dto/expense-dto';
import { hasVerifiedRedactedCopy } from '@/shared/privacy/attachment-e01';
import {
  AutoRedactionDetectedKindsSchema,
  type AutoRedactionDetectedKind,
} from '@/shared/validation/g1-schemas';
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

export interface AttachmentAutoRedactor {
  redact(file: Buffer, mimeType: AllowedAttachmentMimeType): Promise<DocumentRedactionResult>;
}

export interface AttachmentServiceDeps {
  readonly db?: PrismaClient;
  readonly audit?: AuditService;
  readonly storage?: StorageProvider;
  readonly autoRedactor?: AttachmentAutoRedactor;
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

type AutoRedactionRunOutcome =
  | {
      readonly kind: 'REDACTED';
      readonly detectedKinds: readonly AutoRedactionDetectedKind[];
      readonly pageCount: number;
      readonly redactedBuffer: Buffer;
      readonly redactedMimeType: AllowedAttachmentMimeType;
    }
  | { readonly kind: 'NONE'; readonly pageCount: number }
  | { readonly kind: 'FAILED'; readonly reasonCode: string; readonly ocrError?: OcrError };

function toAutoRedactionAppError(reasonCode: string, ocrError?: OcrError): AppError {
  const details = { reason: reasonCode };
  if (ocrError) {
    if (ocrError.httpStatus === 504) {
      return new AppError(
        504,
        G1_ERROR_CODES.OCR_TIMEOUT,
        'Redactarea automată a depășit timpul limită. Documentul necesită verificare manuală de către FINANCIAR.',
        details
      );
    }
    if (ocrError.httpStatus === 503) {
      return new AppError(
        503,
        ERROR_CODES.INTERNAL_ERROR,
        'Motorul local de redactare este indisponibil momentan. Încearcă din nou sau verifică manual.',
        details
      );
    }
  }
  return new AppError(
    422,
    ERROR_CODES.VALIDATION_ERROR,
    'Documentul nu a putut fi procesat pentru redactare automată și necesită verificare manuală de către FINANCIAR.',
    details
  );
}

export class AttachmentService {
  private readonly db: PrismaClient;
  private readonly audit: AuditService;
  private readonly storage: StorageProvider;
  private readonly autoRedactor: AttachmentAutoRedactor;

  constructor(deps: AttachmentServiceDeps = {}) {
    this.db = deps.db ?? prisma;
    this.audit = deps.audit ?? auditService;
    this.storage = deps.storage ?? localDiskStorageProvider;
    this.autoRedactor = deps.autoRedactor ?? localDocumentRedactor;
  }

  private async runAutoRedactorSafely(
    buffer: Buffer,
    mimeType: AllowedAttachmentMimeType
  ): Promise<AutoRedactionRunOutcome> {
    try {
      const outcome = await this.autoRedactor.redact(buffer, mimeType);
      if (outcome.status === 'REDACTED') {
        const parsedKinds = AutoRedactionDetectedKindsSchema.safeParse(outcome.detectedKinds);
        if (!parsedKinds.success || parsedKinds.data.length === 0) {
          return { kind: 'FAILED', reasonCode: 'INVALID_DETECTED_KINDS' };
        }
        return {
          kind: 'REDACTED',
          detectedKinds: parsedKinds.data,
          pageCount: outcome.pageCount,
          redactedBuffer: outcome.redactedBuffer,
          redactedMimeType: outcome.mimeType,
        };
      }
      return { kind: 'NONE', pageCount: outcome.pageCount };
    } catch (err) {
      if (err instanceof OcrError) {
        return { kind: 'FAILED', reasonCode: err.code, ocrError: err };
      }
      return { kind: 'FAILED', reasonCode: 'REDACTION_FAILED' };
    }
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

    // Run local OCR & irreversible redaction OUTSIDE any DB transaction (E11) when enabled.
    const autoRedactionEnabled = getFeatureFlags().AUTO_REDACTION_ENABLED;
    const scanOutcome: AutoRedactionRunOutcome | null = autoRedactionEnabled
      ? await this.runAutoRedactorSafely(validated.buffer, validated.mimeType)
      : null;

    const staged = await this.storage.stage(validated.buffer, validated.mimeType);
    let stagedRedacted: StagedFileHandle | null = null;
    if (scanOutcome?.kind === 'REDACTED') {
      try {
        stagedRedacted = await this.storage.stage(
          scanOutcome.redactedBuffer,
          scanOutcome.redactedMimeType
        );
      } catch (err) {
        await this.storage.delete(staged.storageKey).catch(() => {});
        throw err;
      }
    }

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

        let effectiveSensitivityStatus: AttachmentSensitivityStatus =
          parsed.derivedSensitivityStatus;
        let effectiveClassificationSource: AttachmentClassificationSource =
          AttachmentClassificationSource.UPLOADER_ATTESTATION;
        let effectiveClassifiedById: string | null = isConfirmedOrDeclared ? viewer.id : null;
        let effectiveClassifiedAt: Date | null = isConfirmedOrDeclared ? now : null;
        let autoRedactionStatus: AttachmentAutoRedactionStatus = AttachmentAutoRedactionStatus.NONE;
        let autoRedactionDetectedKinds: Prisma.InputJsonValue | undefined;
        let redactedStorageKey: string | null = null;
        let redactedSha256: string | null = null;
        let redactionVerifiedAt: Date | null = null;

        if (scanOutcome?.kind === 'REDACTED' && stagedRedacted) {
          effectiveSensitivityStatus = AttachmentSensitivityStatus.RESTRICTED_SENSITIVE;
          effectiveClassificationSource = AttachmentClassificationSource.AUTO_OCR_REDACTION;
          effectiveClassifiedById = null;
          effectiveClassifiedAt = now;
          autoRedactionStatus = AttachmentAutoRedactionStatus.REDACTED;
          autoRedactionDetectedKinds = [...scanOutcome.detectedKinds];
          redactedStorageKey = stagedRedacted.storageKey;
          redactedSha256 = stagedRedacted.sha256;
          redactionVerifiedAt = now;
        } else if (scanOutcome?.kind === 'FAILED') {
          // Fail-closed: NEVER allow STANDARD or a verified redacted copy on processing failure.
          autoRedactionStatus = AttachmentAutoRedactionStatus.FAILED;
          if (
            parsed.derivedSensitivityStatus !== AttachmentSensitivityStatus.RESTRICTED_SENSITIVE
          ) {
            effectiveSensitivityStatus = AttachmentSensitivityStatus.UNCLASSIFIED;
            effectiveClassificationSource = AttachmentClassificationSource.AUTO_OCR_REDACTION;
            effectiveClassifiedById = null;
            effectiveClassifiedAt = null;
          }
        }

        const created = await tx.attachment.create({
          data: {
            expenseLineId: lineId,
            storageKey: staged.storageKey,
            originalName: validated.originalName,
            mimeType: validated.mimeType,
            sizeBytes: staged.sizeBytes,
            sha256: staged.sha256,
            sensitivityStatus: effectiveSensitivityStatus,
            classificationSource: effectiveClassificationSource,
            classifiedById: effectiveClassifiedById,
            classifiedAt: effectiveClassifiedAt,
            redactedStorageKey,
            redactedSha256,
            redactionVerifiedById: null,
            redactionVerifiedAt,
            autoRedactionStatus,
            ...(autoRedactionDetectedKinds !== undefined ? { autoRedactionDetectedKinds } : {}),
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

        if (scanOutcome !== null) {
          await this.audit.log(tx, {
            actorId: viewer.id,
            action: 'decont.attachment_auto_redacted',
            entity: 'Attachment',
            entityId: created.id,
            details: {
              expenseId,
              expenseLineId: lineId,
              autoRedactionStatus,
              detectedKinds: scanOutcome.kind === 'REDACTED' ? [...scanOutcome.detectedKinds] : [],
              pageCount: scanOutcome.kind === 'FAILED' ? 0 : scanOutcome.pageCount,
              sensitivityStatus: created.sensitivityStatus,
              ...(stagedRedacted ? { redactedSha256: stagedRedacted.sha256 } : {}),
              ...(scanOutcome.kind === 'FAILED' ? { reasonCode: scanOutcome.reasonCode } : {}),
            },
          });
        }

        const updatedExpense = await tx.expense.findUniqueOrThrow({
          where: { id: expenseId },
          include: EXPENSE_DETAIL_INCLUDE,
        });

        return { attachmentId: created.id, expense: updatedExpense };
      });
    } catch (err) {
      await Promise.allSettled([
        this.storage.delete(staged.storageKey),
        ...(stagedRedacted ? [this.storage.delete(stagedRedacted.storageKey)] : []),
      ]);
      throw err;
    }

    await this.storage.finalize(staged.storageKey);
    if (stagedRedacted) {
      await this.storage.finalize(stagedRedacted.storageKey);
    }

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
    const isAccessibleStandard =
      attachment.sensitivityStatus === AttachmentSensitivityStatus.STANDARD &&
      attachment.autoRedactionStatus !== AttachmentAutoRedactionStatus.FAILED;

    let targetStorageKey: string;
    let isRedacted = false;
    let isRestrictedOriginal = false;

    if (variant === 'redacted') {
      if (hasVerifiedRedaction && attachment.redactedStorageKey) {
        targetStorageKey = attachment.redactedStorageKey;
        isRedacted = true;
      } else if (isScopedFinance || isAccessibleStandard) {
        throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Copia redactată nu există.');
      } else {
        throw new AppError(
          403,
          ERROR_CODES.FORBIDDEN,
          'Documentul necesită verificare și redactare de către FINANCIAR.'
        );
      }
    } else if (variant === 'original') {
      if (isAccessibleStandard) {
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
      if (isAccessibleStandard) {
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

        const targetStatus =
          parsed.targetStatus === 'RESTRICTED_SENSITIVE'
            ? AttachmentSensitivityStatus.RESTRICTED_SENSITIVE
            : AttachmentSensitivityStatus.STANDARD;

        // Fail-closed BP-03 guard: once automatic redaction fails, the author cannot self-attest STANDARD.
        if (
          attachment.autoRedactionStatus === AttachmentAutoRedactionStatus.FAILED &&
          targetStatus === AttachmentSensitivityStatus.STANDARD
        ) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Redactarea automată a eșuat; atașamentul necesită verificare FINANCIAR și nu poate fi atestat STANDARD de autor.'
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
   * Executes local OCR sensitive-data detection & irreversible redaction for an existing
   * attachment, gated by `AUTO_REDACTION_ENABLED` (#70 / BP-03).
   *
   * - OCR/redaction executes strictly outside DB transactions (E11).
   * - Fails closed on processing error/timeout: persists `autoRedactionStatus = FAILED` +
   *   `UNCLASSIFIED`/`RESTRICTED_SENSITIVE` (never `STANDARD`, never verified redacted copy) +
   *   atomic `AuditLog`, then throws `504 OCR_TIMEOUT` / `422` / `503`.
   * - Zero detections NEVER downgrade `RESTRICTED_SENSITIVE` to `STANDARD`.
   */
  async autoRedact(
    viewer: AuthenticatedViewer,
    attachmentId: string
  ): Promise<{ readonly attachment: AttachmentDto; readonly expense: ExpenseDto }> {
    assertFeatureEnabled('AUTO_REDACTION_ENABLED');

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

    const preflightExpense = preflight.expenseLine.expense;
    this.assertCanTriggerAutoRedaction(viewer, preflightExpense);

    if (!isAllowedMimeType(preflight.mimeType)) {
      throw new AppError(
        415,
        ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
        'Tip media neacceptat pentru redactare automată.'
      );
    }

    let originalBytes: Buffer;
    try {
      originalBytes = await this.storage.read(preflight.storageKey);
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

    const scanOutcome = await this.runAutoRedactorSafely(originalBytes, preflight.mimeType);
    const stagedRedacted =
      scanOutcome.kind === 'REDACTED'
        ? await this.storage.stage(scanOutcome.redactedBuffer, scanOutcome.redactedMimeType)
        : null;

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
        this.assertCanTriggerAutoRedaction(viewer, expense);

        const lockedRows = await tx.$queryRaw<
          Array<{ id: string; status: ExpenseStatus; version: number }>
        >`SELECT id, status, version FROM "Expense" WHERE id = ${expense.id} FOR UPDATE`;
        const lockedExpense = lockedRows[0];
        if (!lockedExpense) {
          throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
        }

        this.assertCanTriggerAutoRedaction(viewer, { ...expense, status: lockedExpense.status });

        if (attachment.storageKey !== preflight.storageKey) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Atașamentul a fost înlocuit în timpul procesării. Încearcă din nou.'
          );
        }

        if (lockedExpense.status === ExpenseStatus.SUBMITTED) {
          await tx.expense.update({
            where: { id: lockedExpense.id },
            data: { version: { increment: 1 } },
          });
        }

        const now = new Date();
        const isScopedFinance = canAccessBranchForRole(viewer, Role.FINANCIAR, expense.branch);
        const hasManualFinanceRedaction = attachment.redactionVerifiedById !== null;
        if (hasManualFinanceRedaction && !isScopedFinance) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Copia redactată verificată manual de FINANCIAR nu poate fi suprascrisă de autor.'
          );
        }

        let nextSensitivityStatus: AttachmentSensitivityStatus = attachment.sensitivityStatus;
        let nextClassificationSource: AttachmentClassificationSource =
          attachment.classificationSource;
        let nextClassifiedById: string | null = attachment.classifiedById;
        let nextClassifiedAt: Date | null = attachment.classifiedAt;
        let nextRedactedStorageKey: string | null = attachment.redactedStorageKey;
        let nextRedactedSha256: string | null = attachment.redactedSha256;
        let nextRedactionVerifiedById: string | null = attachment.redactionVerifiedById;
        let nextRedactionVerifiedAt: Date | null = attachment.redactionVerifiedAt;
        let nextAutoRedactionStatus: AttachmentAutoRedactionStatus =
          AttachmentAutoRedactionStatus.NONE;
        let nextDetectedKinds: Prisma.InputJsonValue | typeof Prisma.DbNull = Prisma.DbNull;
        let candidateOldKeyToDelete: string | null = null;

        if (scanOutcome.kind === 'REDACTED' && stagedRedacted) {
          nextSensitivityStatus = AttachmentSensitivityStatus.RESTRICTED_SENSITIVE;
          nextClassificationSource = AttachmentClassificationSource.AUTO_OCR_REDACTION;
          nextClassifiedById = null;
          nextClassifiedAt = now;
          nextRedactedStorageKey = stagedRedacted.storageKey;
          nextRedactedSha256 = stagedRedacted.sha256;
          nextRedactionVerifiedById = null;
          nextRedactionVerifiedAt = now;
          nextAutoRedactionStatus = AttachmentAutoRedactionStatus.REDACTED;
          nextDetectedKinds = [...scanOutcome.detectedKinds];
          candidateOldKeyToDelete = attachment.redactedStorageKey;
        } else if (scanOutcome.kind === 'FAILED') {
          nextAutoRedactionStatus = AttachmentAutoRedactionStatus.FAILED;
          nextDetectedKinds = Prisma.DbNull;
          if (!hasManualFinanceRedaction) {
            candidateOldKeyToDelete = attachment.redactedStorageKey;
            nextRedactedStorageKey = null;
            nextRedactedSha256 = null;
            nextRedactionVerifiedById = null;
            nextRedactionVerifiedAt = null;
            if (attachment.sensitivityStatus === AttachmentSensitivityStatus.STANDARD) {
              nextSensitivityStatus = AttachmentSensitivityStatus.UNCLASSIFIED;
              nextClassificationSource = AttachmentClassificationSource.AUTO_OCR_REDACTION;
              nextClassifiedById = null;
              nextClassifiedAt = null;
            }
          }
        } else if (attachment.autoRedactionStatus === AttachmentAutoRedactionStatus.REDACTED) {
          // 0 detections NEVER downgrade RESTRICTED_SENSITIVE or erase an existing verified auto-redaction.
          nextAutoRedactionStatus = AttachmentAutoRedactionStatus.REDACTED;
          nextDetectedKinds =
            attachment.autoRedactionDetectedKinds === null
              ? Prisma.DbNull
              : (attachment.autoRedactionDetectedKinds as Prisma.InputJsonValue);
        } else {
          // 0 detections NEVER downgrade RESTRICTED_SENSITIVE or bypass E01.
          nextAutoRedactionStatus = AttachmentAutoRedactionStatus.NONE;
          nextDetectedKinds = Prisma.DbNull;
        }

        await tx.attachment.update({
          where: { id: attachmentId },
          data: {
            sensitivityStatus: nextSensitivityStatus,
            classificationSource: nextClassificationSource,
            classifiedById: nextClassifiedById,
            classifiedAt: nextClassifiedAt,
            redactedStorageKey: nextRedactedStorageKey,
            redactedSha256: nextRedactedSha256,
            redactionVerifiedById: nextRedactionVerifiedById,
            redactionVerifiedAt: nextRedactionVerifiedAt,
            autoRedactionStatus: nextAutoRedactionStatus,
            autoRedactionDetectedKinds: nextDetectedKinds,
          },
        });

        await this.audit.log(tx, {
          actorId: viewer.id,
          action: 'decont.attachment_auto_redacted',
          entity: 'Attachment',
          entityId: attachmentId,
          details: {
            expenseId: expense.id,
            expenseLineId: attachment.expenseLineId,
            autoRedactionStatus: nextAutoRedactionStatus,
            detectedKinds: scanOutcome.kind === 'REDACTED' ? [...scanOutcome.detectedKinds] : [],
            pageCount: scanOutcome.kind === 'FAILED' ? 0 : scanOutcome.pageCount,
            sensitivityStatus: nextSensitivityStatus,
            ...(stagedRedacted ? { redactedSha256: stagedRedacted.sha256 } : {}),
            ...(scanOutcome.kind === 'FAILED' ? { reasonCode: scanOutcome.reasonCode } : {}),
          },
        });

        const updatedExpense = await tx.expense.findUniqueOrThrow({
          where: { id: expense.id },
          include: EXPENSE_DETAIL_INCLUDE,
        });

        let deletableOldRedactedKey = candidateOldKeyToDelete;
        if (deletableOldRedactedKey && deletableOldRedactedKey !== stagedRedacted?.storageKey) {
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
      if (stagedRedacted) {
        await this.storage.delete(stagedRedacted.storageKey).catch(() => {});
      }
      throw err;
    }

    if (stagedRedacted) {
      await this.storage.finalize(stagedRedacted.storageKey);
    }
    if (
      txResult.oldRedactedStorageKey &&
      txResult.oldRedactedStorageKey !== stagedRedacted?.storageKey
    ) {
      await this.storage.delete(txResult.oldRedactedStorageKey).catch(() => {});
    }

    if (scanOutcome.kind === 'FAILED') {
      throw toAutoRedactionAppError(scanOutcome.reasonCode, scanOutcome.ocrError);
    }

    const expenseDto = toExpenseDto(txResult.updatedExpense, viewer);
    return {
      attachment: findAttachmentDtoOrThrow(expenseDto, attachmentId),
      expense: expenseDto,
    };
  }

  private assertCanTriggerAutoRedaction(
    viewer: AuthenticatedViewer,
    expense: {
      readonly id: string;
      readonly authorId: string;
      readonly branch: Branch;
      readonly status: ExpenseStatus;
    }
  ): void {
    assertCanViewExpense(viewer, expense);
    if (canAccessBranchForRole(viewer, Role.FINANCIAR, expense.branch)) {
      if (expense.status === ExpenseStatus.PAID) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Redactarea automată nu mai poate fi rulată după plata decontului.'
        );
      }
      return;
    }
    if (expense.authorId === viewer.id) {
      if (expense.status !== ExpenseStatus.DRAFT && expense.status !== ExpenseStatus.REJECTED) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Autorul poate rula redactarea automată numai în starea DRAFT sau REJECTED.'
        );
      }
      return;
    }
    throw new AppError(
      403,
      ERROR_CODES.FORBIDDEN,
      'Redactarea automată poate fi declanșată exclusiv de autor (DRAFT/REJECTED) sau de FINANCIAR în scope.'
    );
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
