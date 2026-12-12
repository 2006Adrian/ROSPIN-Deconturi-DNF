import en from '../../../messages/en.json';
import ro from '../../../messages/ro.json';
import type { ReceiptExtractionV2 } from '@/shared/contracts/ocr';
import type { EditableLineDraft } from './iban-client';
import { minorToInputString } from './money';
import type { ClientAttachmentDto, SupportedLocale } from './types';

export function receiptReviewMessages(locale: SupportedLocale) {
  return (locale === 'ro' ? ro : en).receiptReview;
}

export function reviewableAttachments(
  attachments: readonly ClientAttachmentDto[],
  pdfEnabled: boolean
) {
  return attachments.filter(
    (attachment) =>
      (attachment.sensitivityStatus === 'STANDARD' || attachment.hasVerifiedRedaction) &&
      (attachment.mimeType !== 'application/pdf' || pdfEnabled)
  );
}

export function toReceiptDraft(result: ReceiptExtractionV2, draft: EditableLineDraft) {
  return {
    supplier: result.supplier ?? draft.supplier,
    date: result.documentDate ?? draft.date,
    documentType: result.documentType ?? draft.documentType,
    documentNumber: result.documentNumber ?? draft.documentNumber,
    amountInput:
      result.amountMinor === null ? draft.amountInput : minorToInputString(result.amountMinor),
  };
}
