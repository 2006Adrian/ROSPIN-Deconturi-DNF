import en from '../../../messages/en.json';
import ro from '../../../messages/ro.json';
import type { ReceiptExtractionV2 } from '@/shared/contracts/ocr';
import { isAttachmentDtoReadyForCoordinatorReview } from '@/shared/privacy/attachment-e01';
import type { EditableLineDraft } from './iban-client';
import { minorToInputString } from './money';
import type {
  ClientAttachmentDto,
  DetectedSensitiveKindCode,
  DocumentTypeCode,
  SupportedLocale,
} from './types';

export interface ReceiptDraftValues {
  readonly supplier: string;
  readonly date: string;
  readonly documentType: DocumentTypeCode;
  readonly documentNumber: string;
  readonly amountInput: string;
}

export type ReceiptDraftFieldKey = keyof ReceiptDraftValues;

export interface SafeOcrMergeResult {
  readonly patch: Partial<ReceiptDraftValues>;
  readonly appliedFields: readonly ReceiptDraftFieldKey[];
  readonly preservedUserFields: readonly ReceiptDraftFieldKey[];
}

export interface AutoRedactionDisplayState {
  readonly kind: 'AUTO_REDACTED' | 'AUTO_REDACTION_FAILED' | 'FINANCE_REDACTED' | 'NONE';
  readonly detectedKinds: readonly DetectedSensitiveKindCode[];
  readonly readyForCoordinator: boolean;
}

export interface VolunteerSafeAttachmentDownload {
  readonly href: string;
  readonly isRedactedCopy: boolean;
}

export function receiptReviewMessages(locale: SupportedLocale) {
  return (locale === 'ro' ? ro : en).receiptReview;
}

export function reviewableAttachments(
  attachments: readonly ClientAttachmentDto[],
  pdfEnabled: boolean
) {
  return attachments.filter(
    (attachment) =>
      isAttachmentDtoReadyForCoordinatorReview(attachment) &&
      (attachment.mimeType !== 'application/pdf' || pdfEnabled)
  );
}

/**
 * Determines whether a newly uploaded attachment should automatically trigger local OCR extraction
 * under the current feature flags and E01 sensitivity / auto-redaction status.
 */
export function canAutoExtractAttachment(
  attachment: ClientAttachmentDto,
  features?: { readonly ocr: boolean; readonly pdf: boolean } | null
): boolean {
  if (!features?.ocr) return false;
  return reviewableAttachments([attachment], features.pdf).length === 1;
}

export function snapshotReceiptDraft(draft: EditableLineDraft): ReceiptDraftValues {
  return {
    supplier: draft.supplier,
    date: draft.date,
    documentType: draft.documentType,
    documentNumber: draft.documentNumber,
    amountInput: draft.amountInput,
  };
}

export function toReceiptDraft(
  result: ReceiptExtractionV2,
  draft: EditableLineDraft
): ReceiptDraftValues {
  return {
    supplier: result.supplier ?? draft.supplier,
    date: result.documentDate ?? draft.date,
    documentType: result.documentType ?? draft.documentType,
    documentNumber: result.documentNumber ?? draft.documentNumber,
    amountInput:
      result.amountMinor === null ? draft.amountInput : minorToInputString(result.amountMinor),
  };
}

/**
 * Stale-result & manual-edit guard (`#23 / G1-06`):
 * Applies non-null OCR suggestions ONLY to fields the volunteer has NOT manually edited since
 * extraction started (`baselineDraft`). Any field edited by the user in parallel is preserved
 * untouched and listed in `preservedUserFields`.
 */
export function mergeOcrSuggestionsRespectingUserEdits(
  result: ReceiptExtractionV2,
  currentDraft: ReceiptDraftValues,
  baselineDraft: ReceiptDraftValues
): SafeOcrMergeResult {
  const candidates: Partial<ReceiptDraftValues> = {
    ...(result.supplier !== null ? { supplier: result.supplier } : {}),
    ...(result.documentDate !== null ? { date: result.documentDate } : {}),
    ...(result.documentType !== null ? { documentType: result.documentType } : {}),
    ...(result.documentNumber !== null ? { documentNumber: result.documentNumber } : {}),
    ...(result.amountMinor !== null ? { amountInput: minorToInputString(result.amountMinor) } : {}),
  };

  const patch: Partial<Record<ReceiptDraftFieldKey, string>> = {};
  const appliedFields: ReceiptDraftFieldKey[] = [];
  const preservedUserFields: ReceiptDraftFieldKey[] = [];

  const keys: readonly ReceiptDraftFieldKey[] = [
    'supplier',
    'date',
    'documentType',
    'documentNumber',
    'amountInput',
  ];

  for (const key of keys) {
    const suggested = candidates[key];
    if (suggested === undefined) continue;

    const userEditedField = currentDraft[key] !== baselineDraft[key];
    if (userEditedField) {
      if (currentDraft[key] !== suggested) {
        preservedUserFields.push(key);
      }
      continue;
    }

    patch[key] = suggested;
    appliedFields.push(key);
  }

  return {
    patch: patch as Partial<ReceiptDraftValues>,
    appliedFields,
    preservedUserFields,
  };
}

function normalizeDetectedSensitiveKinds(
  kinds: readonly DetectedSensitiveKindCode[] | null | undefined
): readonly DetectedSensitiveKindCode[] {
  if (!Array.isArray(kinds) || kinds.length === 0) return [];
  const allowed = new Set<DetectedSensitiveKindCode>();
  for (const kind of kinds) {
    if (kind === 'IBAN' || kind === 'CNP') {
      allowed.add(kind);
    }
  }
  return Array.from(allowed);
}

/**
 * Derives clear, non-leaky UI presentation state for E01 & automatic OCR masking (`#70` / `BP-03`).
 */
export function getAttachmentAutoRedactionDisplay(
  attachment: Pick<
    ClientAttachmentDto,
    | 'sensitivityStatus'
    | 'classificationSource'
    | 'hasVerifiedRedaction'
    | 'autoRedactionStatus'
    | 'autoRedactionDetectedKinds'
  >
): AutoRedactionDisplayState {
  const detectedKinds = normalizeDetectedSensitiveKinds(attachment.autoRedactionDetectedKinds);
  const readyForCoordinator = isAttachmentDtoReadyForCoordinatorReview(attachment);

  if (attachment.autoRedactionStatus === 'FAILED' && !attachment.hasVerifiedRedaction) {
    return {
      kind: 'AUTO_REDACTION_FAILED',
      detectedKinds,
      readyForCoordinator: false,
    };
  }

  if (
    attachment.autoRedactionStatus === 'REDACTED' ||
    (attachment.classificationSource === 'AUTO_OCR_REDACTION' && attachment.hasVerifiedRedaction)
  ) {
    return {
      kind: 'AUTO_REDACTED',
      detectedKinds,
      readyForCoordinator,
    };
  }

  if (attachment.sensitivityStatus !== 'STANDARD' && attachment.hasVerifiedRedaction) {
    return {
      kind: 'FINANCE_REDACTED',
      detectedKinds: [],
      readyForCoordinator: true,
    };
  }

  return {
    kind: 'NONE',
    detectedKinds: [],
    readyForCoordinator,
  };
}

/**
 * [DECISION] E01 — Volunteer download link guard:
 * - `autoRedactionStatus === 'FAILED'` without verified redaction -> `null` (fail-closed).
 * - `STANDARD` -> direct attachment download URL.
 * - `hasVerifiedRedaction` -> verified redacted copy (`?variant=redacted`), NEVER the restricted original.
 * - Otherwise (`UNCLASSIFIED` / `RESTRICTED_SENSITIVE` unverified) -> `null` (never renders restricted URL).
 */
export function getAttachmentSafeDownloadForVolunteer(
  attachment: Pick<
    ClientAttachmentDto,
    'downloadUrl' | 'sensitivityStatus' | 'hasVerifiedRedaction' | 'autoRedactionStatus'
  >
): VolunteerSafeAttachmentDownload | null {
  if (attachment.autoRedactionStatus === 'FAILED' && !attachment.hasVerifiedRedaction) {
    return null;
  }
  if (attachment.sensitivityStatus === 'STANDARD') {
    return { href: attachment.downloadUrl, isRedactedCopy: false };
  }
  if (attachment.hasVerifiedRedaction) {
    const separator = attachment.downloadUrl.includes('?') ? '&' : '?';
    return {
      href: `${attachment.downloadUrl}${separator}variant=redacted`,
      isRedactedCopy: true,
    };
  }
  return null;
}
