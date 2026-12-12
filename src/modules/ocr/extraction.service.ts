/**
 * Runs the local extractor on one attachment and stores its suggestions (#21 / G1-04).
 *
 * - Access is decided by `AttachmentService` (RBAC, E15, E01): a viewer who may only open the redacted
 *   copy gets suggestions from that copy. The cache key is the hash of the bytes that viewer may read.
 * - The engine runs between two short transactions, never inside one.
 * - The second transaction checks access again and stores the result only if the same file is still
 *   the one the viewer may read.
 * - `Expense` and `ExpenseLine` are never written.
 */

import { createHash } from 'node:crypto';
import {
  Prisma,
  type PrismaClient,
  type ReceiptExtraction,
  ReceiptExtractionStatus,
} from '@prisma/client';
import { ZodError } from 'zod';
import { prisma } from '@/infrastructure/db/prisma';
import {
  attachmentService,
  type AttachmentService,
  type DownloadAttachmentResult,
} from '@/modules/attachments/attachment.service';
import { auditService, type AuditService } from '@/modules/audit/audit.service';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import { AppError, ERROR_CODES, G1_ERROR_CODES } from '@/shared/contracts/errors';
import { assertFeatureEnabled, getFeatureFlags } from '@/shared/contracts/feature-flags';
import type { ReceiptExtractionSuggestions, ReceiptExtractionV2 } from '@/shared/contracts/ocr';
import {
  ReceiptExtractionSuggestionsSchema,
  toStoredReceiptSuggestions,
} from '@/shared/validation/g1-schemas';
import { OcrError } from './errors';
import { LocalReceiptExtractor } from './extractor';
import { OCR_ENGINE_VERSION, OCR_LIMITS, RECEIPT_PARSER_VERSION } from './limits';

/** A `PENDING` row older than this was abandoned, for example by a server restart. */
export const ABANDONED_AFTER_MS = 2 * OCR_LIMITS.timeoutMs;

export interface ReceiptExtractionServiceDeps {
  readonly db?: PrismaClient;
  readonly audit?: AuditService;
  readonly attachments?: Pick<AttachmentService, 'download' | 'resolveReadableFile'>;
  readonly runExtractor?: (file: Buffer, mimeType: string) => Promise<ReceiptExtractionV2>;
}

/** One attempt. Nobody else writes the row while it is `PENDING` with this `updatedAt`. */
interface Claim {
  readonly id: string;
  readonly updatedAt: Date;
}

type Outcome =
  | {
      readonly status: 'SUCCEEDED';
      readonly result: ReceiptExtractionV2;
      readonly suggestions: ReceiptExtractionSuggestions;
    }
  | { readonly status: 'FAILED' | 'TIMED_OUT'; readonly error: OcrError };

function runLocalExtractor(file: Buffer, mimeType: string): Promise<ReceiptExtractionV2> {
  return new LocalReceiptExtractor({ flags: getFeatureFlags() }).extract(file, mimeType);
}

function isDatabaseError(err: unknown, code: string): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === code;
}

function notFound(): AppError {
  return new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
}

function inProgress(): AppError {
  return new AppError(
    409,
    ERROR_CODES.CONFLICT,
    'Documentul este deja în curs de citire. Încearcă din nou în câteva momente.'
  );
}

/** The contract has no OCR code besides the timeout, so `details.reason` carries the exact one. */
function toAppError({ code, httpStatus }: OcrError): AppError {
  const details = { reason: code };
  switch (httpStatus) {
    case 403:
      return new AppError(
        403,
        ERROR_CODES.FEATURE_DISABLED,
        'Citirea automată a acestui tip de document este dezactivată. Completează manual.',
        details
      );
    case 413:
      return new AppError(
        413,
        ERROR_CODES.PAYLOAD_TOO_LARGE,
        'Fișierul este prea mare pentru citirea automată. Completează manual.',
        details
      );
    case 415:
      return new AppError(
        415,
        ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
        'Tipul fișierului nu poate fi citit automat. Completează manual.',
        details
      );
    case 503:
      return new AppError(
        503,
        ERROR_CODES.INTERNAL_ERROR,
        'Citirea automată nu este disponibilă momentan. Completează manual sau încearcă mai târziu.',
        details
      );
    case 504:
      return new AppError(
        504,
        G1_ERROR_CODES.OCR_TIMEOUT,
        'Citirea automată a durat prea mult. Completează manual sau încearcă din nou.',
        details
      );
    default:
      return new AppError(
        422,
        ERROR_CODES.VALIDATION_ERROR,
        'Documentul nu a putut fi citit automat. Completează manual.',
        details
      );
  }
}

function toResult(row: ReceiptExtraction): ReceiptExtractionV2 {
  return {
    ...(ReceiptExtractionSuggestionsSchema.parse(row.suggestions) as ReceiptExtractionSuggestions),
    engineVersion: row.engineVersion,
    parserVersion: row.parserVersion,
  };
}

export class ReceiptExtractionService {
  private readonly db: PrismaClient;
  private readonly audit: AuditService;
  private readonly attachments: Pick<AttachmentService, 'download' | 'resolveReadableFile'>;
  private readonly runExtractor: (file: Buffer, mimeType: string) => Promise<ReceiptExtractionV2>;

  constructor(deps: ReceiptExtractionServiceDeps = {}) {
    this.db = deps.db ?? prisma;
    this.audit = deps.audit ?? auditService;
    this.attachments = deps.attachments ?? attachmentService;
    this.runExtractor = deps.runExtractor ?? runLocalExtractor;
  }

  /** Returns the stored result if this content was already read, otherwise reads it now. */
  async extract(viewer: AuthenticatedViewer, attachmentId: string): Promise<ReceiptExtractionV2> {
    assertFeatureEnabled('OCR_ENABLED');
    const readable = await this.attachments.resolveReadableFile(viewer, attachmentId, undefined);
    if (!readable.isRedacted && readable.attachment.mimeType === 'application/pdf') {
      assertFeatureEnabled('PDF_EXTRACTION_ENABLED');
    }
    const file = await this.attachments.download(viewer, attachmentId, undefined);
    if (file.mimeType === 'application/pdf') assertFeatureEnabled('PDF_EXTRACTION_ENABLED');

    const claimed = await this.claim(attachmentId, file.bytes);
    if ('suggestions' in claimed) return toResult(claimed);

    try {
      const outcome = await this.run(file);
      await this.finish(viewer, attachmentId, file, claimed, outcome);
      if (outcome.status === 'SUCCEEDED') return outcome.result;
      throw toAppError(outcome.error);
    } catch (err) {
      // Nothing was stored for this attempt: drop it, so that a retry does not have to wait.
      // After a stored outcome the row is no longer PENDING and stays.
      await this.db.receiptExtraction
        .deleteMany({ where: { ...claimed, status: ReceiptExtractionStatus.PENDING } })
        .catch(() => undefined);
      throw err;
    }
  }

  /** Reserves the row of this content, or returns it if it already holds a result. */
  private async claim(attachmentId: string, bytes: Buffer): Promise<ReceiptExtraction | Claim> {
    const key = {
      attachmentId,
      contentHash: createHash('sha256').update(bytes).digest('hex'),
      engineVersion: OCR_ENGINE_VERSION,
      parserVersion: RECEIPT_PARSER_VERSION,
    };
    const existing = await this.db.receiptExtraction.findUnique({
      where: { attachmentId_contentHash_engineVersion_parserVersion: key },
    });
    const updatedAt = new Date();

    if (!existing) {
      try {
        const { id } = await this.db.receiptExtraction.create({
          data: { ...key, updatedAt },
          select: { id: true },
        });
        return { id, updatedAt };
      } catch (err) {
        if (isDatabaseError(err, 'P2002')) {
          const raced = await this.db.receiptExtraction.findUnique({
            where: { attachmentId_contentHash_engineVersion_parserVersion: key },
          });
          if (raced?.status === ReceiptExtractionStatus.SUCCEEDED) return raced;
          throw inProgress();
        }
        if (isDatabaseError(err, 'P2003')) throw notFound();
        throw err;
      }
    }

    if (existing.status === ReceiptExtractionStatus.SUCCEEDED) return existing;
    const age = updatedAt.getTime() - existing.updatedAt.getTime();
    if (existing.status === ReceiptExtractionStatus.PENDING && age < ABANDONED_AFTER_MS) {
      throw inProgress();
    }
    const { count } = await this.db.receiptExtraction.updateMany({
      where: { id: existing.id, status: existing.status, updatedAt: existing.updatedAt },
      data: { status: ReceiptExtractionStatus.PENDING, errorCode: null, updatedAt },
    });
    if (count !== 1) throw inProgress();
    return { id: existing.id, updatedAt };
  }

  private async run({ bytes, mimeType }: DownloadAttachmentResult): Promise<Outcome> {
    try {
      const result = await this.runExtractor(bytes, mimeType);
      const suggestions = toStoredReceiptSuggestions(result);
      return { status: ReceiptExtractionStatus.SUCCEEDED, result, suggestions };
    } catch (err) {
      // The storage schema refused the result, for example because of an IBAN: nobody gets to see it.
      if (err instanceof ZodError) {
        return { status: ReceiptExtractionStatus.FAILED, error: new OcrError('OCR_FAILED') };
      }
      if (!(err instanceof OcrError)) throw err;
      const status =
        err.code === 'OCR_TIMEOUT'
          ? ReceiptExtractionStatus.TIMED_OUT
          : ReceiptExtractionStatus.FAILED;
      return { status, error: err };
    }
  }

  /** Stores the outcome and its audit entry together, or throws and stores neither. */
  private async finish(
    viewer: AuthenticatedViewer,
    attachmentId: string,
    file: DownloadAttachmentResult,
    claim: Claim,
    outcome: Outcome
  ): Promise<void> {
    const stored =
      outcome.status === 'SUCCEEDED'
        ? {
            status: outcome.status,
            suggestions: outcome.suggestions as unknown as Prisma.InputJsonObject,
          }
        : { status: outcome.status, errorCode: outcome.error.code };

    await this.db.$transaction(async (tx) => {
      // Waits for a concurrent delete or reclassification, then blocks new ones until commit.
      await tx.$queryRaw`SELECT "id" FROM "Attachment" WHERE "id" = ${attachmentId} FOR SHARE`;
      const current = await this.attachments.resolveReadableFile(
        viewer,
        attachmentId,
        undefined,
        tx
      );
      if (current.storageKey !== file.storageKey) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Documentul a fost înlocuit în timpul citirii. Încearcă din nou.'
        );
      }

      const { count } = await tx.receiptExtraction.updateMany({
        where: { ...claim, status: ReceiptExtractionStatus.PENDING },
        data: stored,
      });
      if (count !== 1) throw inProgress();

      await this.audit.log(tx, {
        actorId: viewer.id,
        action: 'decont.ocr_extracted',
        entity: 'Attachment',
        entityId: attachmentId,
        details: {
          expenseId: file.expenseId,
          extractionId: claim.id,
          status: outcome.status,
          isRedacted: file.isRedacted,
          engineVersion: OCR_ENGINE_VERSION,
          parserVersion: RECEIPT_PARSER_VERSION,
          // Codes and field names only, never values read from the document.
          ...(outcome.status === 'SUCCEEDED'
            ? {
                warnings: outcome.result.warnings,
                fieldsWithEvidence: Object.keys(outcome.result.evidence).sort(),
              }
            : { errorCode: outcome.error.code }),
        },
      });
    });
  }
}

export const receiptExtractionService = new ReceiptExtractionService();
