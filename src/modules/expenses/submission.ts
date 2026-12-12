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

import type {
  AttachmentAutoRedactionStatus,
  AttachmentSensitivityStatus,
  Branch,
  DocumentType,
} from '@prisma/client';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import { assertNoForbiddenIbanInFreeText } from '@/shared/privacy/iban-detector';
import {
  CurrencyCodeSchema,
  IsoCalendarDateSchema,
  MAX_EXCHANGE_RATE_MICROS,
  MAX_LINE_AMOUNT_MINOR,
  type PersistedSubmitExpenseSnapshot,
  validatePersistedExpenseForSubmit,
} from '@/shared/validation/expense-schemas';
import { convertForeignMinorToRonMinor } from './money';

export interface PersistedAttachmentForSubmit {
  readonly id: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly sensitivityStatus: AttachmentSensitivityStatus;
  readonly redactedStorageKey?: string | null;
  readonly redactionVerifiedAt?: Date | null;
  readonly autoRedactionStatus?: AttachmentAutoRedactionStatus;
}

export interface PersistedLineForSubmit {
  readonly id: string;
  readonly date: Date | null;
  readonly supplier: string | null;
  readonly supplierCui?: string | null;
  readonly description?: string | null;
  readonly documentType: DocumentType | null;
  readonly documentNumber: string | null;
  readonly amountMinor: number | null;
  readonly originalCurrency?: string | null;
  readonly originalAmountMinor?: number | null;
  readonly exchangeRateMicros?: number | null;
  readonly exchangeRateDate?: Date | null;
  readonly exchangeRateSource?: string | null;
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

function assertPersistedLineAdditiveRules(line: PersistedLineForSubmit, index: number): void {
  if (typeof line.description === 'string' && line.description.length > 0) {
    assertNoForbiddenIbanInFreeText(line.description, 'description');
  }
  if (typeof line.supplierCui === 'string' && line.supplierCui.length > 0) {
    assertNoForbiddenIbanInFreeText(line.supplierCui, 'supplierCui');
  }
  if (typeof line.exchangeRateSource === 'string' && line.exchangeRateSource.length > 0) {
    assertNoForbiddenIbanInFreeText(line.exchangeRateSource, 'exchangeRateSource');
  }

  const rawCurrency = line.originalCurrency;
  const isForeign = typeof rawCurrency === 'string' && rawCurrency.trim().toUpperCase() !== 'RON';

  if (!isForeign) {
    if (
      line.originalAmountMinor != null ||
      line.exchangeRateMicros != null ||
      line.exchangeRateDate != null ||
      line.exchangeRateSource != null
    ) {
      throw new AppError(
        422,
        ERROR_CODES.EXPENSE_INCOMPLETE,
        'Decontul conține metadate valutare inconsistente pentru o linie în RON.',
        { issues: [{ path: ['lines', index, 'originalCurrency'] }] }
      );
    }
    return;
  }

  const parsedCurrency = CurrencyCodeSchema.safeParse(rawCurrency);
  if (!parsedCurrency.success || parsedCurrency.data !== rawCurrency) {
    throw new AppError(
      422,
      ERROR_CODES.EXPENSE_INCOMPLETE,
      'Codul monedei originale pentru linia în valută este invalid.',
      { issues: [{ path: ['lines', index, 'originalCurrency'] }] }
    );
  }

  if (
    typeof line.originalAmountMinor !== 'number' ||
    !Number.isInteger(line.originalAmountMinor) ||
    line.originalAmountMinor <= 0 ||
    line.originalAmountMinor > MAX_LINE_AMOUNT_MINOR
  ) {
    throw new AppError(
      422,
      ERROR_CODES.EXPENSE_INCOMPLETE,
      'Linia în valută necesită suma originală pozitivă în unități minore.',
      { issues: [{ path: ['lines', index, 'originalAmountMinor'] }] }
    );
  }

  if (
    typeof line.exchangeRateMicros !== 'number' ||
    !Number.isInteger(line.exchangeRateMicros) ||
    line.exchangeRateMicros <= 0 ||
    line.exchangeRateMicros > MAX_EXCHANGE_RATE_MICROS
  ) {
    throw new AppError(
      422,
      ERROR_CODES.EXPENSE_INCOMPLETE,
      'Linia în valută necesită cursul de schimb BNR explicit (exchangeRateMicros).',
      { issues: [{ path: ['lines', index, 'exchangeRateMicros'] }] }
    );
  }

  const rateDateIso =
    line.exchangeRateDate instanceof Date ? line.exchangeRateDate.toISOString().slice(0, 10) : null;
  if (!rateDateIso || !IsoCalendarDateSchema.safeParse(rateDateIso).success) {
    throw new AppError(
      422,
      ERROR_CODES.EXPENSE_INCOMPLETE,
      'Linia în valută necesită data de referință a cursului de schimb.',
      { issues: [{ path: ['lines', index, 'exchangeRateDate'] }] }
    );
  }

  if (
    typeof line.exchangeRateSource !== 'string' ||
    line.exchangeRateSource.trim().length === 0 ||
    line.exchangeRateSource.trim().length > 120
  ) {
    throw new AppError(
      422,
      ERROR_CODES.EXPENSE_INCOMPLETE,
      'Linia în valută necesită sursa explicită a cursului de schimb.',
      { issues: [{ path: ['lines', index, 'exchangeRateSource'] }] }
    );
  }

  let expectedRonMinor: number;
  try {
    expectedRonMinor = convertForeignMinorToRonMinor(
      line.originalAmountMinor,
      line.exchangeRateMicros
    );
  } catch {
    throw new AppError(
      422,
      ERROR_CODES.EXPENSE_INCOMPLETE,
      'Conversia valutară depășește limitele admise sau produce o sumă RON invalidă.',
      { issues: [{ path: ['lines', index, 'amountMinor'] }] }
    );
  }

  if (line.amountMinor !== expectedRonMinor) {
    throw new AppError(
      422,
      ERROR_CODES.EXPENSE_INCOMPLETE,
      'Suma în RON a liniei în valută nu corespunde conversiei deterministe.',
      { issues: [{ path: ['lines', index, 'amountMinor'] }] }
    );
  }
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
      ...(line.supplierCui !== undefined ? { supplierCui: line.supplierCui } : {}),
      ...(line.description !== undefined ? { description: line.description } : {}),
      documentType: line.documentType,
      documentNumber: line.documentNumber,
      amountMinor: line.amountMinor,
      ...(line.originalCurrency !== undefined ? { originalCurrency: line.originalCurrency } : {}),
      ...(line.originalAmountMinor !== undefined
        ? { originalAmountMinor: line.originalAmountMinor }
        : {}),
      ...(line.exchangeRateMicros !== undefined
        ? { exchangeRateMicros: line.exchangeRateMicros }
        : {}),
      ...(line.exchangeRateDate !== undefined
        ? {
            exchangeRateDate: line.exchangeRateDate
              ? line.exchangeRateDate.toISOString().slice(0, 10)
              : null,
          }
        : {}),
      ...(line.exchangeRateSource !== undefined
        ? { exchangeRateSource: line.exchangeRateSource }
        : {}),
      attachments: line.attachments.map((att) => ({
        id: att.id,
        mimeType: att.mimeType,
        sizeBytes: att.sizeBytes,
        sensitivityStatus: att.sensitivityStatus,
        redactedStorageKey: att.redactedStorageKey ?? null,
        redactionVerifiedAt: att.redactionVerifiedAt ?? null,
        ...(att.autoRedactionStatus !== undefined
          ? { autoRedactionStatus: att.autoRedactionStatus }
          : {}),
      })),
    })),
  };
}

/**
 * Validates a persisted PostgreSQL Expense record for `DRAFT`/`REJECTED -> SUBMITTED`.
 * Throws `422 EXPENSE_INCOMPLETE` if any required field, line, foreign-currency conversion field,
 * or attachment is missing/invalid.
 */
export function validateExpenseForSubmission(
  expense: PersistedExpenseForSubmit,
  options: { maxUploadSizeBytes?: number } = {}
): { readonly snapshot: PersistedSubmitExpenseSnapshot; readonly totalMinor: number } {
  for (let i = 0; i < expense.lines.length; i++) {
    assertPersistedLineAdditiveRules(expense.lines[i]!, i);
  }
  const maxUploadSizeBytes = options.maxUploadSizeBytes ?? getConfiguredMaxUploadBytes();
  return validatePersistedExpenseForSubmit(buildSubmitSnapshot(expense), {
    ...(maxUploadSizeBytes !== undefined ? { maxUploadSizeBytes } : {}),
  });
}
