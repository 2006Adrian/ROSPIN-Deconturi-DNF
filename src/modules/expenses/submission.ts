/**
 * Server-authoritative submission snapshot builder & validator ([DECISION] E01 & E09).
 *
 * Maps a PostgreSQL-loaded Expense (+ lines + attachments, including `redactedStorageKey` and
 * `redactionVerifiedAt`) to the strict `PersistedSubmitExpenseSnapshotSchema` from `dev1`
 * and returns `{ snapshot, totalMinor }`, throwing `422 EXPENSE_INCOMPLETE` on any missing or
 * invalid field (including unverified `UNCLASSIFIED` / `RESTRICTED_SENSITIVE` attachments per E09 §10.2).
 *
 * Coordinator approval (`WorkflowService`) additionally enforces `409 ATTACHMENT_REVIEW_REQUIRED`
 * using the same shared E01 predicate as defense-in-depth (e.g., seeded fixtures or Finance escalations).
 */

import type { AttachmentSensitivityStatus, Branch, DocumentType } from '@prisma/client';
import {
  type PersistedSubmitExpenseSnapshot,
  validatePersistedExpenseForSubmit,
} from '@/shared/validation/expense-schemas';

export interface PersistedAttachmentForSubmit {
  readonly id: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly sensitivityStatus: AttachmentSensitivityStatus;
  readonly redactedStorageKey?: string | null;
  readonly redactionVerifiedAt?: Date | null;
}

export interface PersistedLineForSubmit {
  readonly id: string;
  readonly date: Date | null;
  readonly supplier: string | null;
  readonly documentType: DocumentType | null;
  readonly documentNumber: string | null;
  readonly amountMinor: number | null;
  readonly attachments: readonly PersistedAttachmentForSubmit[];
}

export interface PersistedExpenseForSubmit {
  readonly id: string;
  readonly authorId: string;
  readonly project: string | null;
  readonly branch: Branch;
  readonly iban: string | null;
  readonly lines: readonly PersistedLineForSubmit[];
}

function getConfiguredMaxUploadBytes(): number | undefined {
  const parsed = Number(process.env.MAX_UPLOAD_SIZE_BYTES);
  if (Number.isInteger(parsed) && parsed > 0) {
    return parsed;
  }
  return undefined;
}

/**
 * Builds the exact strict object shape expected by `PersistedSubmitExpenseSnapshotSchema`.
 */
export function buildSubmitSnapshot(expense: PersistedExpenseForSubmit) {
  return {
    id: expense.id,
    authorId: expense.authorId,
    project: expense.project,
    branch: expense.branch,
    iban: expense.iban,
    lines: expense.lines.map((line) => ({
      id: line.id,
      date: line.date ? line.date.toISOString().slice(0, 10) : null,
      supplier: line.supplier,
      documentType: line.documentType,
      documentNumber: line.documentNumber,
      amountMinor: line.amountMinor,
      attachments: line.attachments.map((att) => ({
        id: att.id,
        mimeType: att.mimeType,
        sizeBytes: att.sizeBytes,
        sensitivityStatus: att.sensitivityStatus,
        redactedStorageKey: att.redactedStorageKey ?? null,
        redactionVerifiedAt: att.redactionVerifiedAt ?? null,
      })),
    })),
  };
}

/**
 * Validates a persisted PostgreSQL Expense record for `DRAFT`/`REJECTED -> SUBMITTED`.
 * Throws `422 EXPENSE_INCOMPLETE` if any required field, line, or attachment is missing/invalid.
 */
export function validateExpenseForSubmission(
  expense: PersistedExpenseForSubmit,
  options: { maxUploadSizeBytes?: number } = {}
): { readonly snapshot: PersistedSubmitExpenseSnapshot; readonly totalMinor: number } {
  const maxUploadSizeBytes = options.maxUploadSizeBytes ?? getConfiguredMaxUploadBytes();
  return validatePersistedExpenseForSubmit(buildSubmitSnapshot(expense), {
    ...(maxUploadSizeBytes !== undefined ? { maxUploadSizeBytes } : {}),
  });
}
