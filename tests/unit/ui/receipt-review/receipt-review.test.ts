import { describe, expect, it } from 'vitest';
import {
  canAutoExtractAttachment,
  getAttachmentAutoRedactionDisplay,
  getAttachmentSafeDownloadForVolunteer,
  mergeOcrSuggestionsRespectingUserEdits,
  receiptReviewMessages,
  reviewableAttachments,
  snapshotReceiptDraft,
  toReceiptDraft,
} from '@/lib/client/receipt-review';
import type { EditableLineDraft } from '@/lib/client/iban-client';
import type { ClientAttachmentDto } from '@/lib/client/types';
import { EXTRACTION_WARNINGS } from '@/modules/ocr/schema';
import type { ReceiptExtractionV2 } from '@/shared/contracts/ocr';

function makeAttachment(overrides: Partial<ClientAttachmentDto> = {}): ClientAttachmentDto {
  return {
    id: 'att-1',
    expenseLineId: 'line-1',
    originalName: 'bon.png',
    mimeType: 'image/png',
    sizeBytes: 1024,
    sensitivityStatus: 'STANDARD',
    classificationSource: 'UPLOADER_ATTESTATION',
    classifiedAt: '2026-12-12T10:00:00.000Z',
    hasVerifiedRedaction: false,
    downloadUrl: '/api/attachments/att-1',
    createdAt: '2026-12-12T10:00:00.000Z',
    ...overrides,
  };
}

const SAMPLE_EXTRACTION: ReceiptExtractionV2 = {
  supplier: 'Papetărie Demo SRL',
  documentDate: '2026-12-10',
  documentType: 'FISCAL_RECEIPT',
  documentNumber: 'BF-2026-0042',
  amountMinor: 4550,
  beneficiaryCui: '45667935',
  warnings: ['DATE_LOW_CONFIDENCE'],
  evidence: {
    supplier: [{ page: 1, snippet: 'PAPETARIE DEMO SRL', confidence: 'HIGH', ruleId: 'test-sup' }],
    amountMinor: [{ page: 1, snippet: 'TOTAL 45,50 LEI', confidence: 'HIGH', ruleId: 'test-amt' }],
  },
  engineVersion: 'e1',
  parserVersion: 'p1',
};

describe('G1-06 Receipt Review helpers & RO/EN i18n parity (#23)', () => {
  it('filters reviewable attachments strictly by E01 sensitivity, auto-redaction failure, and PDF extraction flag', () => {
    const attachments: ClientAttachmentDto[] = [
      makeAttachment({ id: 'std-png', mimeType: 'image/png', sensitivityStatus: 'STANDARD' }),
      makeAttachment({ id: 'std-pdf', mimeType: 'application/pdf', sensitivityStatus: 'STANDARD' }),
      makeAttachment({
        id: 'restricted-no-redaction',
        mimeType: 'image/png',
        sensitivityStatus: 'RESTRICTED_SENSITIVE',
        hasVerifiedRedaction: false,
      }),
      makeAttachment({
        id: 'restricted-with-redaction',
        mimeType: 'image/png',
        sensitivityStatus: 'RESTRICTED_SENSITIVE',
        classificationSource: 'AUTO_OCR_REDACTION',
        autoRedactionStatus: 'REDACTED',
        autoRedactionDetectedKinds: ['IBAN'],
        hasVerifiedRedaction: true,
      }),
      makeAttachment({
        id: 'failed-auto-redaction',
        mimeType: 'image/png',
        sensitivityStatus: 'STANDARD',
        autoRedactionStatus: 'FAILED',
        hasVerifiedRedaction: false,
      }),
      makeAttachment({
        id: 'unclassified',
        mimeType: 'image/png',
        sensitivityStatus: 'UNCLASSIFIED',
        hasVerifiedRedaction: false,
      }),
    ];

    expect(reviewableAttachments(attachments, false).map((a) => a.id)).toEqual([
      'std-png',
      'restricted-with-redaction',
    ]);
    expect(reviewableAttachments(attachments, true).map((a) => a.id)).toEqual([
      'std-png',
      'std-pdf',
      'restricted-with-redaction',
    ]);
  });

  it('decides auto-extract eligibility strictly from feature flags and E01 readiness', () => {
    const stdPng = makeAttachment({ id: 'a1', mimeType: 'image/png' });
    const stdPdf = makeAttachment({ id: 'a2', mimeType: 'application/pdf' });
    const failedAuto = makeAttachment({
      id: 'a3',
      mimeType: 'image/png',
      autoRedactionStatus: 'FAILED',
      hasVerifiedRedaction: false,
    });

    expect(canAutoExtractAttachment(stdPng, { ocr: false, pdf: true })).toBe(false);
    expect(canAutoExtractAttachment(stdPng, { ocr: true, pdf: false })).toBe(true);
    expect(canAutoExtractAttachment(stdPdf, { ocr: true, pdf: false })).toBe(false);
    expect(canAutoExtractAttachment(stdPdf, { ocr: true, pdf: true })).toBe(true);
    expect(canAutoExtractAttachment(failedAuto, { ocr: true, pdf: true })).toBe(false);
  });

  it('applies non-null OCR suggestions to a line draft without clobbering existing fields on null', () => {
    const existing: EditableLineDraft = {
      localKey: 'k1',
      persistedId: 'line-1',
      date: '2026-12-01',
      supplier: 'Furnizor Initial SRL',
      documentType: 'INVOICE',
      documentNumber: 'FAC-1',
      amountInput: '10.00',
    };
    const extraction: ReceiptExtractionV2 = {
      supplier: 'Papetărie Demo SRL',
      documentDate: null,
      documentType: 'FISCAL_RECEIPT',
      documentNumber: null,
      amountMinor: 4550,
      beneficiaryCui: '9999901017',
      warnings: ['DATE_NOT_FOUND'],
      evidence: {},
      engineVersion: 'e1',
      parserVersion: 'p1',
    };

    expect(toReceiptDraft(extraction, existing)).toEqual({
      supplier: 'Papetărie Demo SRL',
      date: '2026-12-01',
      documentType: 'FISCAL_RECEIPT',
      documentNumber: 'FAC-1',
      amountInput: '45.50',
    });
  });

  it('preserves manually edited fields when a late OCR response arrives (stale-result guard)', () => {
    const baseline = snapshotReceiptDraft({
      localKey: 'k1',
      persistedId: 'line-1',
      date: '',
      supplier: '',
      documentType: 'FISCAL_RECEIPT',
      documentNumber: '',
      amountInput: '',
    });

    // Volunteer typed supplier and amount while OCR was running in the background
    const current = {
      ...baseline,
      supplier: 'Librărie Manuală SRL',
      amountInput: '99.90',
    };

    const merged = mergeOcrSuggestionsRespectingUserEdits(SAMPLE_EXTRACTION, current, baseline);

    expect(merged.patch).toEqual({
      date: '2026-12-10',
      documentType: 'FISCAL_RECEIPT',
      documentNumber: 'BF-2026-0042',
    });
    expect(merged.appliedFields).toEqual(['date', 'documentType', 'documentNumber']);
    expect(merged.preservedUserFields).toEqual(['supplier', 'amountInput']);
  });

  it('derives accurate auto-redaction display states and E01-safe volunteer download URLs', () => {
    const autoRedacted = makeAttachment({
      id: 'att-auto',
      sensitivityStatus: 'RESTRICTED_SENSITIVE',
      classificationSource: 'AUTO_OCR_REDACTION',
      hasVerifiedRedaction: true,
      autoRedactionStatus: 'REDACTED',
      autoRedactionDetectedKinds: ['IBAN', 'CNP', 'IBAN'],
    });
    expect(getAttachmentAutoRedactionDisplay(autoRedacted)).toEqual({
      kind: 'AUTO_REDACTED',
      detectedKinds: ['IBAN', 'CNP'],
      readyForCoordinator: true,
    });
    expect(getAttachmentSafeDownloadForVolunteer(autoRedacted)).toEqual({
      href: '/api/attachments/att-1?variant=redacted',
      isRedactedCopy: true,
    });

    const failedAuto = makeAttachment({
      id: 'att-fail',
      sensitivityStatus: 'RESTRICTED_SENSITIVE',
      hasVerifiedRedaction: false,
      autoRedactionStatus: 'FAILED',
      autoRedactionDetectedKinds: ['CNP'],
    });
    expect(getAttachmentAutoRedactionDisplay(failedAuto)).toEqual({
      kind: 'AUTO_REDACTION_FAILED',
      detectedKinds: ['CNP'],
      readyForCoordinator: false,
    });
    expect(getAttachmentSafeDownloadForVolunteer(failedAuto)).toBeNull();

    const unclassified = makeAttachment({
      id: 'att-unclass',
      sensitivityStatus: 'UNCLASSIFIED',
      hasVerifiedRedaction: false,
    });
    expect(getAttachmentSafeDownloadForVolunteer(unclassified)).toBeNull();

    const standard = makeAttachment({
      id: 'att-std',
      sensitivityStatus: 'STANDARD',
      downloadUrl: '/api/attachments/att-std',
    });
    expect(getAttachmentSafeDownloadForVolunteer(standard)).toEqual({
      href: '/api/attachments/att-std',
      isRedactedCopy: false,
    });
  });

  it('keeps RO and EN receiptReview keys in sync and covers every OCR warning code', () => {
    const ro = receiptReviewMessages('ro');
    const en = receiptReviewMessages('en');
    expect(Object.keys(ro).sort()).toEqual(Object.keys(en).sort());
    expect(Object.keys(ro.warnings).sort()).toEqual(Object.keys(en.warnings).sort());
    for (const warning of EXTRACTION_WARNINGS) {
      expect(ro.warnings[warning]?.trim().length, `ro warning ${warning}`).toBeGreaterThan(0);
      expect(en.warnings[warning]?.trim().length, `en warning ${warning}`).toBeGreaterThan(0);
    }
  });
});
