import { describe, expect, it } from 'vitest';
import {
  receiptReviewMessages,
  reviewableAttachments,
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

describe('G1-06 Receipt Review helpers & RO/EN i18n parity (#23)', () => {
  it('filters reviewable attachments strictly by E01 sensitivity and PDF extraction flag', () => {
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
        hasVerifiedRedaction: true,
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
