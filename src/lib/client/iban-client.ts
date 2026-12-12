/**
 * Client-side helpers for E07 PATCH IBAN semantics, E01 upload attestation FormData,
 * and E09 client-side submit readiness checklist (UX mirror — never substitutes server validation).
 */

import { isValidG0ProjectCode } from '@/shared/contracts/projects';
import { isAttachmentDtoReadyForCoordinatorReview } from '@/shared/privacy/attachment-e01';
import { detectForbiddenIbanInText } from '@/shared/privacy/iban-detector';
import {
  isMaskedIbanPlaceholder,
  isValidDemoIbanFormat,
  normalizeIban,
} from '@/shared/privacy/iban-mask';
import {
  CLIENT_MAX_EXPENSE_TOTAL_MINOR,
  convertForeignMinorToRonMinor,
  parseDecimalToMinor,
  parseExchangeRateToMicros,
  parseRonToMinor,
  sumLineAmountsMinor,
  type DecimalParseFailureReason,
} from './money';
import type {
  AttachmentSensitivityCode,
  ClientAttachmentDto,
  ClientExpenseLineDto,
  DocumentTypeCode,
  DraftExpenseLinePayload,
  PatchExpensePayload,
  UploadAttachmentInput,
  VolunteerExpenseDto,
} from './types';
import type { VolunteerMessages } from './volunteer-i18n';

export const ALLOWED_CLIENT_ATTACHMENT_MIMES: readonly string[] = [
  'image/jpeg',
  'image/png',
  'application/pdf',
];

export const CLIENT_MAX_UPLOAD_SIZE_BYTES = 10 * 1024 * 1024; // 10 MiB
export const CLIENT_MAX_EXPENSE_LINES = 100;

/**
 * Validates that a `YYYY-MM-DD` string represents a real calendar date (rejects e.g. `2026-02-31`).
 */
export function isValidCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parts = value.split('-');
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

/**
 * Formats a file size in bytes into a compact human-readable label.
 */
export function formatFileSize(sizeBytes: number): string {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) return '0 B';
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 * 1024) return `${Math.max(1, Math.round(sizeBytes / 1024))} KB`;
  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Detects whether the user has unsaved metadata edits on a persisted expense.
 */
export function hasUnsavedExpenseDetails(
  expense: Pick<VolunteerExpenseDto, 'project' | 'hasIban'> | null,
  current: {
    readonly project: string;
    readonly ibanMode: IbanEditMode;
    readonly newIban: string;
  }
): boolean {
  if (!expense) return false;
  const projectChanged = (current.project || null) !== (expense.project ?? null);
  if (projectChanged) return true;

  if (expense.hasIban) {
    if (current.ibanMode === 'clear') return true;
    if (current.ibanMode === 'replace' && current.newIban.trim().length > 0) return true;
    return false;
  }

  return current.newIban.trim().length > 0;
}

export type CurrencyMode = 'RON' | 'EUR' | 'OTHER';

export function resolveDraftCurrencyCode(draft: {
  readonly currencyMode?: CurrencyMode;
  readonly customCurrency?: string;
}): string {
  if (!draft.currencyMode || draft.currencyMode === 'RON') {
    return 'RON';
  }
  if (draft.currencyMode === 'EUR') {
    return 'EUR';
  }
  return (draft.customCurrency ?? '').trim().toUpperCase();
}

/**
 * Detects whether a line draft differs from its persisted server state (or has not been saved yet).
 */
export function isLineDraftDirty(
  draft: {
    readonly persistedId?: string;
    readonly date: string;
    readonly supplier: string;
    readonly supplierCui?: string;
    readonly description?: string;
    readonly documentType: string;
    readonly documentNumber: string;
    readonly amountMinor: number | null;
    readonly currencyMode?: CurrencyMode;
    readonly customCurrency?: string;
    readonly originalAmountMinor?: number | null;
    readonly exchangeRateMicros?: number | null;
    readonly exchangeRateDate?: string;
    readonly exchangeRateSource?: string;
  },
  persisted: ClientExpenseLineDto | undefined
): boolean {
  if (!draft.persistedId || !persisted) return true;

  const persistedCurrency = (persisted.originalCurrency ?? 'RON').trim().toUpperCase() || 'RON';
  const draftCurrency = resolveDraftCurrencyCode(draft) || 'OTHER';
  const isForeignDraft = draftCurrency !== 'RON';
  const effOrigMinor = isForeignDraft ? (draft.originalAmountMinor ?? null) : null;
  const effRateMicros = isForeignDraft ? (draft.exchangeRateMicros ?? null) : null;
  const effRateDate = isForeignDraft ? draft.exchangeRateDate?.trim() || null : null;
  const effRateSource = isForeignDraft ? draft.exchangeRateSource?.trim() || null : null;

  return (
    (draft.date || null) !== (persisted.date ?? null) ||
    (draft.supplier.trim() || null) !== (persisted.supplier ?? null) ||
    ((draft.supplierCui ?? '').trim() || null) !== (persisted.supplierCui ?? null) ||
    ((draft.description ?? '').trim() || null) !== (persisted.description ?? null) ||
    draft.documentType !== (persisted.documentType ?? 'FISCAL_RECEIPT') ||
    (draft.documentNumber.trim() || null) !== (persisted.documentNumber ?? null) ||
    draft.amountMinor !== (persisted.amountMinor ?? null) ||
    draftCurrency !== persistedCurrency ||
    effOrigMinor !== (persisted.originalAmountMinor ?? null) ||
    effRateMicros !== (persisted.exchangeRateMicros ?? null) ||
    effRateDate !== (persisted.exchangeRateDate ?? null) ||
    effRateSource !== (persisted.exchangeRateSource ?? null)
  );
}

export type IbanEditMode = 'keep' | 'replace' | 'clear';

export interface IbanEditState {
  readonly mode: IbanEditMode;
  readonly newIban: string;
}

export type PatchPayloadBuildResult =
  | { readonly ok: true; readonly payload: PatchExpensePayload }
  | {
      readonly ok: false;
      readonly errorKey: 'ibanEmpty' | 'ibanMaskedRejected' | 'ibanRealRejected';
    };

/**
 * [DECISION] E07 — Builds a safe `PATCH /api/expenses/:id` payload:
 * - `keep`: OMITS the `iban` key completely so the existing DB IBAN is preserved and the masked
 *   placeholder is NEVER sent back on non-IBAN saves.
 * - `clear`: sends `iban: null`.
 * - `replace`: validates non-empty, non-masked, synthetic `TEST` demo IBAN format and sends normalized value.
 */
export function buildSafeExpensePatchPayload(args: {
  readonly version: number;
  readonly project?: string | null;
  readonly includeProject?: boolean;
  readonly ibanState: IbanEditState;
}): PatchPayloadBuildResult {
  const base: { version: number; project?: string | null; iban?: string | null } = {
    version: args.version,
  };

  if (args.includeProject) {
    base.project = args.project ?? null;
  }

  if (args.ibanState.mode === 'keep') {
    // Critical E07 invariant: `iban` key is absent (`!('iban' in base)`)
    return { ok: true, payload: base };
  }

  if (args.ibanState.mode === 'clear') {
    base.iban = null;
    return { ok: true, payload: base };
  }

  const trimmed = args.ibanState.newIban.trim();
  if (!trimmed) {
    return { ok: false, errorKey: 'ibanEmpty' };
  }
  if (isMaskedIbanPlaceholder(trimmed)) {
    return { ok: false, errorKey: 'ibanMaskedRejected' };
  }
  if (!isValidDemoIbanFormat(trimmed)) {
    return { ok: false, errorKey: 'ibanRealRejected' };
  }

  base.iban = normalizeIban(trimmed);
  return { ok: true, payload: base };
}

/**
 * [DECISION] E01 — Derives the preview classification that the server will assign
 * based strictly on the uploader's explicit checkboxes (never submitted as `sensitivityStatus`).
 */
export function derivePreviewAttachmentClassification(flags: {
  readonly confirmedNoSensitiveData: boolean;
  readonly containsSensitiveData: boolean;
}): AttachmentSensitivityCode {
  if (flags.containsSensitiveData) {
    return 'RESTRICTED_SENSITIVE';
  }
  if (flags.confirmedNoSensitiveData) {
    return 'STANDARD';
  }
  return 'UNCLASSIFIED';
}

export type FileValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'EMPTY' | 'TOO_LARGE' | 'UNSUPPORTED_TYPE' };

export function validateClientAttachmentFile(file: {
  readonly type: string;
  readonly size: number;
}): FileValidationResult {
  if (file.size <= 0) {
    return { ok: false, reason: 'EMPTY' };
  }
  if (file.size > CLIENT_MAX_UPLOAD_SIZE_BYTES) {
    return { ok: false, reason: 'TOO_LARGE' };
  }
  if (!ALLOWED_CLIENT_ATTACHMENT_MIMES.includes(file.type)) {
    return { ok: false, reason: 'UNSUPPORTED_TYPE' };
  }
  return { ok: true };
}

/**
 * [DECISION] E01 — Builds multipart FormData for `POST /api/expenses/:id/lines/:lineId/attachments`.
 *
 * Security invariant:
 * - NEVER appends a raw `sensitivityStatus` field (server derives status authoritatively from flags).
 * - Rejects contradictory flags (`confirmedNoSensitiveData && containsSensitiveData`).
 */
export function buildAttachmentUploadFormData(input: UploadAttachmentInput): FormData {
  if (input.confirmedNoSensitiveData && input.containsSensitiveData) {
    throw new Error('Contradictory E01 upload attestation flags');
  }

  const formData = new FormData();
  formData.append('file', input.file);
  formData.append('version', String(input.version));
  formData.append('confirmedNoSensitiveData', String(input.confirmedNoSensitiveData));
  formData.append('containsSensitiveData', String(input.containsSensitiveData));
  return formData;
}

export interface EditableLineDraft {
  readonly localKey: string;
  readonly persistedId?: string;
  readonly date: string;
  readonly supplier: string;
  readonly supplierCui?: string;
  readonly description?: string;
  readonly documentType: DocumentTypeCode;
  readonly documentNumber: string;
  readonly amountInput: string;
  readonly currencyMode?: CurrencyMode;
  readonly customCurrency?: string;
  readonly originalAmountInput?: string;
  readonly exchangeRateInput?: string;
  readonly exchangeRateDate?: string;
  readonly exchangeRateSource?: string;
}

export interface LineFieldErrors {
  readonly date?: string;
  readonly supplierCui?: string;
  readonly description?: string;
  readonly amount?: string;
  readonly customCurrency?: string;
  readonly originalAmount?: string;
  readonly exchangeRate?: string;
  readonly exchangeRateDate?: string;
  readonly exchangeRateSource?: string;
}

export type LinePayloadBuildResult =
  | { readonly ok: true; readonly payload: DraftExpenseLinePayload }
  | { readonly ok: false; readonly fieldErrors: LineFieldErrors };

function translateMoneyReason(
  reason: DecimalParseFailureReason,
  messages: Pick<VolunteerMessages, 'form'>
): string {
  switch (reason) {
    case 'EMPTY':
      return messages.form.clientValidation.moneyEmpty;
    case 'TOO_MANY_DECIMALS':
      return messages.form.clientValidation.moneyTooManyDecimals;
    case 'NOT_POSITIVE':
      return messages.form.clientValidation.moneyNotPositive;
    case 'OVERFLOW':
      return messages.form.clientValidation.moneyOverflow;
    default:
      return messages.form.clientValidation.moneyInvalid;
  }
}

function translateExchangeRateReason(
  reason: DecimalParseFailureReason,
  messages: Pick<VolunteerMessages, 'form'>
): string {
  switch (reason) {
    case 'EMPTY':
      return messages.form.clientValidation.exchangeRateEmpty;
    case 'TOO_MANY_DECIMALS':
      return messages.form.clientValidation.exchangeRateTooManyDecimals;
    case 'NOT_POSITIVE':
      return messages.form.clientValidation.exchangeRateNotPositive;
    case 'OVERFLOW':
      return messages.form.clientValidation.exchangeRateOverflow;
    default:
      return messages.form.clientValidation.exchangeRateInvalid;
  }
}

/**
 * Computes live RON minor units for a line draft (either direct RON input or deterministic
 * `BigInt` foreign-currency conversion preview).
 */
export function resolveLineDraftRonMinor(draft: EditableLineDraft): {
  readonly amountMinor: number | null;
  readonly originalAmountMinor: number | null;
  readonly exchangeRateMicros: number | null;
} {
  const mode = draft.currencyMode ?? 'RON';
  if (mode === 'RON') {
    const parsed = parseRonToMinor(draft.amountInput);
    return {
      amountMinor: parsed.ok ? parsed.amountMinor : null,
      originalAmountMinor: null,
      exchangeRateMicros: null,
    };
  }

  const parsedOrig = parseDecimalToMinor(draft.originalAmountInput ?? '');
  const parsedRate = parseExchangeRateToMicros(draft.exchangeRateInput ?? '');
  const originalAmountMinor = parsedOrig.ok ? parsedOrig.amountMinor : null;
  const exchangeRateMicros = parsedRate.ok ? parsedRate.exchangeRateMicros : null;

  if (originalAmountMinor === null || exchangeRateMicros === null) {
    return { amountMinor: null, originalAmountMinor, exchangeRateMicros };
  }

  const converted = convertForeignMinorToRonMinor(originalAmountMinor, exchangeRateMicros);
  return {
    amountMinor: converted.ok ? converted.amountMinor : null,
    originalAmountMinor,
    exchangeRateMicros,
  };
}

/**
 * Validates and builds a `#69`/`#72`-compliant `ExpenseLine` create/patch payload,
 * enforcing E06 IBAN-in-text checks and coherent foreign-currency metadata without
 * ever guessing an exchange rate date silently.
 */
export function validateAndBuildLinePayload(
  draft: EditableLineDraft,
  persisted: Pick<ClientExpenseLineDto, 'originalCurrency'> | undefined,
  messages: Pick<VolunteerMessages, 'form' | 'errors'>
): LinePayloadBuildResult {
  const fieldErrors: {
    date?: string;
    supplierCui?: string;
    description?: string;
    amount?: string;
    customCurrency?: string;
    originalAmount?: string;
    exchangeRate?: string;
    exchangeRateDate?: string;
    exchangeRateSource?: string;
  } = {};

  if (draft.date && !isValidCalendarDate(draft.date)) {
    fieldErrors.date = messages.form.clientValidation.invalidDate;
  }

  const trimmedCui = (draft.supplierCui ?? '').trim();
  if (trimmedCui.length > 32) {
    fieldErrors.supplierCui = messages.form.clientValidation.supplierCuiTooLong;
  } else if (
    trimmedCui.length > 0 &&
    detectForbiddenIbanInText(trimmedCui, 'supplierCui').detected
  ) {
    fieldErrors.supplierCui = messages.errors.SENSITIVE_DATA_FORBIDDEN_IN_TEXT;
  }

  const trimmedDesc = (draft.description ?? '').trim();
  if (trimmedDesc.length > 500) {
    fieldErrors.description = messages.form.clientValidation.descriptionTooLong;
  } else if (
    trimmedDesc.length > 0 &&
    detectForbiddenIbanInText(trimmedDesc, 'description').detected
  ) {
    fieldErrors.description = messages.errors.SENSITIVE_DATA_FORBIDDEN_IN_TEXT;
  }

  const mode = draft.currencyMode ?? 'RON';
  if (mode === 'RON') {
    let amountMinor: number | null = null;
    if (draft.amountInput.trim().length > 0) {
      const parsed = parseRonToMinor(draft.amountInput);
      if (!parsed.ok) {
        fieldErrors.amount = translateMoneyReason(parsed.reason, messages);
      } else {
        amountMinor = parsed.amountMinor;
      }
    }

    if (Object.keys(fieldErrors).length > 0) {
      return { ok: false, fieldErrors };
    }

    const wasForeign = Boolean(persisted?.originalCurrency && persisted.originalCurrency !== 'RON');
    return {
      ok: true,
      payload: {
        date: draft.date || null,
        supplier: draft.supplier.trim() || null,
        supplierCui: trimmedCui || null,
        description: trimmedDesc || null,
        documentType: draft.documentType,
        documentNumber: draft.documentNumber.trim() || null,
        amountMinor,
        ...(wasForeign
          ? {
              originalCurrency: null,
              originalAmountMinor: null,
              exchangeRateMicros: null,
              exchangeRateDate: null,
              exchangeRateSource: null,
            }
          : {}),
      },
    };
  }

  const currencyCode = resolveDraftCurrencyCode(draft);
  if (!/^[A-Z]{3}$/.test(currencyCode) || currencyCode === 'RON') {
    fieldErrors.customCurrency = messages.form.clientValidation.currencyCodeInvalid;
  }

  const parsedOrig = parseDecimalToMinor(draft.originalAmountInput ?? '');
  if (!parsedOrig.ok) {
    fieldErrors.originalAmount = translateMoneyReason(parsedOrig.reason, messages);
  }

  const parsedRate = parseExchangeRateToMicros(draft.exchangeRateInput ?? '');
  if (!parsedRate.ok) {
    fieldErrors.exchangeRate = translateExchangeRateReason(parsedRate.reason, messages);
  }

  const trimmedRateDate = (draft.exchangeRateDate ?? '').trim();
  if (!trimmedRateDate || !isValidCalendarDate(trimmedRateDate)) {
    fieldErrors.exchangeRateDate = messages.form.clientValidation.exchangeRateDateRequired;
  }

  const trimmedRateSource = (draft.exchangeRateSource ?? '').trim();
  if (!trimmedRateSource) {
    fieldErrors.exchangeRateSource = messages.form.clientValidation.exchangeRateSourceRequired;
  } else if (trimmedRateSource.length > 120) {
    fieldErrors.exchangeRateSource = messages.form.clientValidation.exchangeRateSourceTooLong;
  } else if (detectForbiddenIbanInText(trimmedRateSource, 'exchangeRateSource').detected) {
    fieldErrors.exchangeRateSource = messages.errors.SENSITIVE_DATA_FORBIDDEN_IN_TEXT;
  }

  let convertedAmountMinor: number | null = null;
  if (parsedOrig.ok && parsedRate.ok) {
    const converted = convertForeignMinorToRonMinor(
      parsedOrig.amountMinor,
      parsedRate.exchangeRateMicros
    );
    if (!converted.ok) {
      fieldErrors.originalAmount = translateMoneyReason(converted.reason, messages);
    } else {
      convertedAmountMinor = converted.amountMinor;
    }
  }

  if (
    Object.keys(fieldErrors).length > 0 ||
    !parsedOrig.ok ||
    !parsedRate.ok ||
    convertedAmountMinor === null
  ) {
    return { ok: false, fieldErrors };
  }

  return {
    ok: true,
    payload: {
      date: draft.date || null,
      supplier: draft.supplier.trim() || null,
      supplierCui: trimmedCui || null,
      description: trimmedDesc || null,
      documentType: draft.documentType,
      documentNumber: draft.documentNumber.trim() || null,
      amountMinor: convertedAmountMinor,
      originalCurrency: currencyCode,
      originalAmountMinor: parsedOrig.amountMinor,
      exchangeRateMicros: parsedRate.exchangeRateMicros,
      exchangeRateDate: trimmedRateDate,
      exchangeRateSource: trimmedRateSource,
    },
  };
}

/**
 * Merges refreshed server lines into local editable drafts without discarding unsaved edits.
 *
 * - Omit `savedLocalKey` for attachment-only updates (upload/delete): preserves ALL local edits
 *   on every line, including the line whose attachment changed.
 * - Pass `savedLocalKey` ONLY after explicitly saving/removing that specific line's fields.
 */
export function mergeRefreshedLineDrafts(
  previousDrafts: readonly EditableLineDraft[],
  serverLines: readonly EditableLineDraft[],
  savedLocalKey?: string
): EditableLineDraft[] {
  const serverById = new Map(serverLines.map((l) => [l.persistedId, l]));
  const merged: EditableLineDraft[] = [];
  const consumedServerIds = new Set<string>();

  for (const item of previousDrafts) {
    if (savedLocalKey && item.localKey === savedLocalKey && !item.persistedId) {
      // Newly persisted line will be appended from serverLines below
      continue;
    }
    if (item.persistedId) {
      const fresh = serverById.get(item.persistedId);
      if (!fresh) {
        // Deleted on server
        continue;
      }
      consumedServerIds.add(item.persistedId);
      if (savedLocalKey && item.localKey === savedLocalKey) {
        merged.push(fresh);
      } else {
        // Preserve user's in-progress edits on this line
        merged.push(item);
      }
    } else {
      // Preserve unrelated unsaved local draft lines
      merged.push(item);
    }
  }

  for (const srv of serverLines) {
    if (srv.persistedId && !consumedServerIds.has(srv.persistedId)) {
      merged.push(srv);
    }
  }

  return merged;
}

/**
 * [DECISION] E01 & E09 — Delegates to the single authoritative shared E01 DTO predicate
 * (`src/shared/privacy/attachment-e01.ts`):
 * - `STANDARD`: acceptable directly.
 * - `UNCLASSIFIED` or `RESTRICTED_SENSITIVE`: requires `hasVerifiedRedaction === true`
 *   (computed server-side from BOTH non-empty `redactedStorageKey` AND non-null `redactionVerifiedAt`).
 */
export function isAttachmentReadyForSubmit(
  attachment: Pick<
    ClientAttachmentDto,
    'sensitivityStatus' | 'hasVerifiedRedaction' | 'autoRedactionStatus'
  >
): boolean {
  return isAttachmentDtoReadyForCoordinatorReview(attachment);
}

export interface SubmitReadinessChecklist {
  readonly hasValidProject: boolean;
  readonly hasIban: boolean;
  readonly hasAtLeastOneLine: boolean;
  readonly allLinesComplete: boolean;
  readonly allLinesHaveAttachments: boolean;
  readonly allAttachmentsClassifiedSafe: boolean;
  readonly totalWithinLimit: boolean;
  readonly canSubmit: boolean;
}

/**
 * [DECISION] E01 & E09 — Client-side UX readiness mirror before calling `POST /api/expenses/:id/submit`.
 * Server remains authoritative via `validatePersistedExpenseForSubmit()` and approval/download gates.
 */
export function evaluateSubmitReadiness(
  expense: Pick<VolunteerExpenseDto, 'project' | 'hasIban'>,
  lines: readonly ClientExpenseLineDto[]
): SubmitReadinessChecklist {
  const hasValidProject = Boolean(expense.project && isValidG0ProjectCode(expense.project));
  const hasIban = expense.hasIban;
  const hasAtLeastOneLine = lines.length >= 1;

  const allLinesComplete =
    hasAtLeastOneLine &&
    lines.every((line) => {
      const baseOk =
        Boolean(line.date && isValidCalendarDate(line.date)) &&
        Boolean(line.supplier && line.supplier.trim().length > 0) &&
        Boolean(line.documentType) &&
        Boolean(line.documentNumber && line.documentNumber.trim().length > 0) &&
        typeof line.amountMinor === 'number' &&
        Number.isInteger(line.amountMinor) &&
        line.amountMinor > 0;
      if (!baseOk) return false;
      const isForeign = Boolean(line.originalCurrency && line.originalCurrency !== 'RON');
      if (!isForeign) return true;
      return (
        /^[A-Z]{3}$/.test(line.originalCurrency ?? '') &&
        typeof line.originalAmountMinor === 'number' &&
        Number.isInteger(line.originalAmountMinor) &&
        line.originalAmountMinor > 0 &&
        typeof line.exchangeRateMicros === 'number' &&
        Number.isInteger(line.exchangeRateMicros) &&
        line.exchangeRateMicros > 0 &&
        Boolean(line.exchangeRateDate && isValidCalendarDate(line.exchangeRateDate)) &&
        Boolean(line.exchangeRateSource && line.exchangeRateSource.trim().length > 0)
      );
    });

  const allLinesHaveAttachments =
    hasAtLeastOneLine && lines.every((line) => (line.attachments?.length ?? 0) >= 1);

  const allAttachmentsClassifiedSafe =
    allLinesHaveAttachments &&
    lines.every((line) => (line.attachments ?? []).every(isAttachmentReadyForSubmit));

  const { totalMinor, overflow } = sumLineAmountsMinor(lines.map((l) => l.amountMinor));
  const totalWithinLimit = !overflow && totalMinor <= CLIENT_MAX_EXPENSE_TOTAL_MINOR;

  return {
    hasValidProject,
    hasIban,
    hasAtLeastOneLine,
    allLinesComplete,
    allLinesHaveAttachments,
    allAttachmentsClassifiedSafe,
    totalWithinLimit,
    canSubmit:
      hasValidProject &&
      hasIban &&
      hasAtLeastOneLine &&
      allLinesComplete &&
      allLinesHaveAttachments &&
      allAttachmentsClassifiedSafe &&
      totalWithinLimit,
  };
}
