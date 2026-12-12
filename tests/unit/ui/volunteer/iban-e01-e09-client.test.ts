import { describe, expect, it } from 'vitest';
import {
  CLIENT_MAX_UPLOAD_SIZE_BYTES,
  buildAttachmentUploadFormData,
  buildSafeExpensePatchPayload,
  derivePreviewAttachmentClassification,
  evaluateSubmitReadiness,
  formatFileSize,
  hasUnsavedExpenseDetails,
  isAttachmentReadyForSubmit,
  isLineDraftDirty,
  isValidCalendarDate,
  mergeRefreshedLineDrafts,
  validateClientAttachmentFile,
  type ClientExpenseLineDto,
  type EditableLineDraft,
} from '@/lib/client';

describe('G0-08 E07 PATCH IBAN Client Builder', () => {
  it('omits iban completely in keep mode so editing non-IBAN fields preserves DB IBAN and never sends masked placeholder', () => {
    const res = buildSafeExpensePatchPayload({
      version: 3,
      project: 'MASTERCLASS',
      includeProject: true,
      ibanState: { mode: 'keep', newIban: 'RO00 **** 1234' },
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.payload).toEqual({ version: 3, project: 'MASTERCLASS' });
      expect('iban' in res.payload).toBe(false);
    }
  });

  it('sends iban: null in clear mode and normalized synthetic TEST IBAN in replace mode', () => {
    const cleared = buildSafeExpensePatchPayload({
      version: 2,
      ibanState: { mode: 'clear', newIban: '' },
    });
    expect(cleared).toEqual({ ok: true, payload: { version: 2, iban: null } });

    const replaced = buildSafeExpensePatchPayload({
      version: 2,
      ibanState: { mode: 'replace', newIban: 'ro00 test 0000 0000 0000 5678' },
    });
    expect(replaced).toEqual({
      ok: true,
      payload: { version: 2, iban: 'RO00TEST0000000000005678' },
    });
  });

  it('rejects empty, masked placeholder, and real-looking IBANs in replace mode', () => {
    expect(
      buildSafeExpensePatchPayload({
        version: 1,
        ibanState: { mode: 'replace', newIban: '   ' },
      })
    ).toEqual({ ok: false, errorKey: 'ibanEmpty' });

    expect(
      buildSafeExpensePatchPayload({
        version: 1,
        ibanState: { mode: 'replace', newIban: 'RO00 **** 1234' },
      })
    ).toEqual({ ok: false, errorKey: 'ibanMaskedRejected' });

    expect(
      buildSafeExpensePatchPayload({
        version: 1,
        ibanState: { mode: 'replace', newIban: 'RO66BACX0000001234567890' },
      })
    ).toEqual({ ok: false, errorKey: 'ibanRealRejected' });
  });
});

describe('G0-08 E01 Upload Attestation & File Validation', () => {
  it('defaults unchecked checkbox to UNCLASSIFIED, checked to STANDARD, sensitive flag to RESTRICTED_SENSITIVE, and never sends sensitivityStatus', () => {
    expect(
      derivePreviewAttachmentClassification({
        confirmedNoSensitiveData: false,
        containsSensitiveData: false,
      })
    ).toBe('UNCLASSIFIED');

    expect(
      derivePreviewAttachmentClassification({
        confirmedNoSensitiveData: true,
        containsSensitiveData: false,
      })
    ).toBe('STANDARD');

    expect(
      derivePreviewAttachmentClassification({
        confirmedNoSensitiveData: false,
        containsSensitiveData: true,
      })
    ).toBe('RESTRICTED_SENSITIVE');

    const file = new File(['demo-receipt'], 'bon.png', { type: 'image/png' });
    const uncheckedForm = buildAttachmentUploadFormData({
      version: 1,
      file,
      confirmedNoSensitiveData: false,
      containsSensitiveData: false,
    });
    expect(uncheckedForm.get('confirmedNoSensitiveData')).toBe('false');
    expect(uncheckedForm.get('containsSensitiveData')).toBe('false');
    expect(uncheckedForm.has('sensitivityStatus')).toBe(false);

    const checkedForm = buildAttachmentUploadFormData({
      version: 1,
      file,
      confirmedNoSensitiveData: true,
      containsSensitiveData: false,
    });
    expect(checkedForm.get('confirmedNoSensitiveData')).toBe('true');
    expect(checkedForm.has('sensitivityStatus')).toBe(false);

    expect(() =>
      buildAttachmentUploadFormData({
        version: 1,
        file,
        confirmedNoSensitiveData: true,
        containsSensitiveData: true,
      })
    ).toThrow();
  });

  it('rejects empty, oversized (>10MB), and unsupported MIME files (SVG/HTML)', () => {
    expect(validateClientAttachmentFile({ type: 'image/png', size: 1024 })).toEqual({ ok: true });
    expect(validateClientAttachmentFile({ type: 'image/jpeg', size: 1024 })).toEqual({ ok: true });
    expect(validateClientAttachmentFile({ type: 'application/pdf', size: 1024 })).toEqual({
      ok: true,
    });
    expect(validateClientAttachmentFile({ type: 'image/png', size: 0 })).toEqual({
      ok: false,
      reason: 'EMPTY',
    });
    expect(
      validateClientAttachmentFile({ type: 'image/png', size: CLIENT_MAX_UPLOAD_SIZE_BYTES + 1 })
    ).toEqual({ ok: false, reason: 'TOO_LARGE' });
    expect(validateClientAttachmentFile({ type: 'image/svg+xml', size: 512 })).toEqual({
      ok: false,
      reason: 'UNSUPPORTED_TYPE',
    });
    expect(validateClientAttachmentFile({ type: 'text/html', size: 512 })).toEqual({
      ok: false,
      reason: 'UNSUPPORTED_TYPE',
    });
  });
});

describe('G0-08 E09 Submit Readiness Checklist Mirror', () => {
  const completeLine: ClientExpenseLineDto = {
    id: 'l-1',
    expenseId: 'exp-1',
    date: '2026-12-10',
    supplier: 'Papetărie Demo SRL',
    documentType: 'FISCAL_RECEIPT',
    documentNumber: 'BF-001',
    amountMinor: 4550,
    createdAt: '2026-12-10T10:00:00.000Z',
    updatedAt: '2026-12-10T10:00:00.000Z',
    attachments: [
      {
        id: 'att-1',
        expenseLineId: 'l-1',
        originalName: 'bon.png',
        mimeType: 'image/png',
        sizeBytes: 1024,
        sensitivityStatus: 'STANDARD',
        classificationSource: 'UPLOADER_ATTESTATION',
        classifiedAt: '2026-12-10T10:01:00.000Z',
        hasVerifiedRedaction: false,
        createdAt: '2026-12-10T10:01:00.000Z',
        downloadUrl: '/api/attachments/att-1',
      },
    ],
  };

  it('blocks submit readiness on partial drafts and enables submit when all E09 checks pass', () => {
    const partial = evaluateSubmitReadiness({ project: null, hasIban: false }, []);
    expect(partial.canSubmit).toBe(false);
    expect(partial.hasValidProject).toBe(false);
    expect(partial.hasIban).toBe(false);
    expect(partial.hasAtLeastOneLine).toBe(false);

    const missingAttachment = evaluateSubmitReadiness({ project: 'ROSDC', hasIban: true }, [
      { ...completeLine, attachments: [] },
    ]);
    expect(missingAttachment.canSubmit).toBe(false);
    expect(missingAttachment.allLinesHaveAttachments).toBe(false);

    const unknownProject = evaluateSubmitReadiness({ project: 'UNKNOWN_PROJECT', hasIban: true }, [
      completeLine,
    ]);
    expect(unknownProject.canSubmit).toBe(false);
    expect(unknownProject.hasValidProject).toBe(false);

    const invalidDate = evaluateSubmitReadiness({ project: 'ROSDC', hasIban: true }, [
      { ...completeLine, date: '2026-02-31' },
    ]);
    expect(invalidDate.canSubmit).toBe(false);
    expect(invalidDate.allLinesComplete).toBe(false);

    const ready = evaluateSubmitReadiness({ project: 'ROSDC', hasIban: true }, [completeLine]);
    expect(ready.canSubmit).toBe(true);
    expect(ready.allAttachmentsClassifiedSafe).toBe(true);
  });

  it('enforces E01 attachment classification readiness for STANDARD, UNCLASSIFIED, and RESTRICTED_SENSITIVE', () => {
    const baseAttachment = completeLine.attachments![0]!;

    // 1. STANDARD without redaction -> ready
    expect(
      isAttachmentReadyForSubmit({ sensitivityStatus: 'STANDARD', hasVerifiedRedaction: false })
    ).toBe(true);
    expect(
      evaluateSubmitReadiness({ project: 'ROSDC', hasIban: true }, [completeLine]).canSubmit
    ).toBe(true);

    // 2. UNCLASSIFIED without verified redaction -> blocked
    const unclassifiedUnverified = evaluateSubmitReadiness({ project: 'ROSDC', hasIban: true }, [
      {
        ...completeLine,
        attachments: [
          { ...baseAttachment, sensitivityStatus: 'UNCLASSIFIED', hasVerifiedRedaction: false },
        ],
      },
    ]);
    expect(unclassifiedUnverified.allLinesHaveAttachments).toBe(true);
    expect(unclassifiedUnverified.allAttachmentsClassifiedSafe).toBe(false);
    expect(unclassifiedUnverified.canSubmit).toBe(false);

    // 2b. UNCLASSIFIED with verified redaction -> ready
    const unclassifiedVerified = evaluateSubmitReadiness({ project: 'ROSDC', hasIban: true }, [
      {
        ...completeLine,
        attachments: [
          { ...baseAttachment, sensitivityStatus: 'UNCLASSIFIED', hasVerifiedRedaction: true },
        ],
      },
    ]);
    expect(unclassifiedVerified.allAttachmentsClassifiedSafe).toBe(true);
    expect(unclassifiedVerified.canSubmit).toBe(true);

    // 3. RESTRICTED_SENSITIVE without verified redaction -> blocked
    const restrictedUnverified = evaluateSubmitReadiness({ project: 'ROSDC', hasIban: true }, [
      {
        ...completeLine,
        attachments: [
          {
            ...baseAttachment,
            sensitivityStatus: 'RESTRICTED_SENSITIVE',
            hasVerifiedRedaction: false,
          },
        ],
      },
    ]);
    expect(restrictedUnverified.allLinesHaveAttachments).toBe(true);
    expect(restrictedUnverified.allAttachmentsClassifiedSafe).toBe(false);
    expect(restrictedUnverified.canSubmit).toBe(false);

    // 3b. RESTRICTED_SENSITIVE with verified redaction -> ready
    const restrictedVerified = evaluateSubmitReadiness({ project: 'ROSDC', hasIban: true }, [
      {
        ...completeLine,
        attachments: [
          {
            ...baseAttachment,
            sensitivityStatus: 'RESTRICTED_SENSITIVE',
            hasVerifiedRedaction: true,
          },
        ],
      },
    ]);
    expect(restrictedVerified.allAttachmentsClassifiedSafe).toBe(true);
    expect(restrictedVerified.canSubmit).toBe(true);

    // 4. Mixed line (STANDARD + unverified RESTRICTED_SENSITIVE) -> blocked
    const mixedLine = evaluateSubmitReadiness({ project: 'ROSDC', hasIban: true }, [
      {
        ...completeLine,
        attachments: [
          { ...baseAttachment, id: 'att-std', sensitivityStatus: 'STANDARD' },
          {
            ...baseAttachment,
            id: 'att-rest',
            sensitivityStatus: 'RESTRICTED_SENSITIVE',
            hasVerifiedRedaction: false,
          },
        ],
      },
    ]);
    expect(mixedLine.allAttachmentsClassifiedSafe).toBe(false);
    expect(mixedLine.canSubmit).toBe(false);
  });

  it('preserves unsaved supplier and date edits on the same line after attachment-only refresh (P2 regression)', () => {
    const serverLines: EditableLineDraft[] = [
      {
        localKey: 'line-1',
        persistedId: 'line-1',
        date: '2026-12-10',
        supplier: 'Papetărie Demo SRL',
        documentType: 'FISCAL_RECEIPT',
        documentNumber: 'BF-001',
        amountInput: '45.50',
      },
      {
        localKey: 'line-2',
        persistedId: 'line-2',
        date: '2026-12-10',
        supplier: 'Transport Demo SA',
        documentType: 'INVOICE',
        documentNumber: 'FAC-104',
        amountInput: '104.50',
      },
    ];

    // User edits line-1 supplier + date without saving, plus adds an unsaved local line-3
    const previousDrafts: EditableLineDraft[] = [
      {
        ...serverLines[0]!,
        supplier: 'Furnizor Editat Nesalvat SRL',
        date: '2026-12-11',
      },
      {
        ...serverLines[1]!,
        supplier: 'Transport Editat Nesalvat SA',
      },
      {
        localKey: 'draft-local-3',
        date: '2026-12-12',
        supplier: 'Linie Locală Nesalvată',
        documentType: 'RECEIPT',
        documentNumber: 'CH-99',
        amountInput: '25.00',
      },
    ];

    // Attachment upload on line-1 calls mergeRefreshedLineDrafts WITHOUT savedLocalKey
    const afterAttachmentUpload = mergeRefreshedLineDrafts(previousDrafts, serverLines);
    expect(afterAttachmentUpload).toHaveLength(3);
    expect(afterAttachmentUpload[0]?.supplier).toBe('Furnizor Editat Nesalvat SRL');
    expect(afterAttachmentUpload[0]?.date).toBe('2026-12-11');
    expect(afterAttachmentUpload[1]?.supplier).toBe('Transport Editat Nesalvat SA');
    expect(afterAttachmentUpload[2]?.localKey).toBe('draft-local-3');

    // Explicit line save on line-1 passes savedLocalKey='line-1': syncs line-1 only, keeps line-2 & local line-3
    const afterExplicitSave = mergeRefreshedLineDrafts(previousDrafts, serverLines, 'line-1');
    expect(afterExplicitSave[0]?.supplier).toBe('Papetărie Demo SRL');
    expect(afterExplicitSave[0]?.date).toBe('2026-12-10');
    expect(afterExplicitSave[1]?.supplier).toBe('Transport Editat Nesalvat SA');
    expect(afterExplicitSave[2]?.localKey).toBe('draft-local-3');
  });

  it('validates real Gregorian calendar dates, formats file sizes, and detects unsaved dirty edits', () => {
    expect(isValidCalendarDate('2026-02-28')).toBe(true);
    expect(isValidCalendarDate('2024-02-29')).toBe(true);
    expect(isValidCalendarDate('2026-02-29')).toBe(false);
    expect(isValidCalendarDate('2026-02-31')).toBe(false);
    expect(isValidCalendarDate('2026-13-01')).toBe(false);

    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(2048)).toBe('2 KB');
    expect(formatFileSize(1.5 * 1024 * 1024)).toBe('1.5 MB');

    expect(
      hasUnsavedExpenseDetails(
        { project: 'ROSDC', hasIban: true },
        { project: 'ROSDC', ibanMode: 'keep', newIban: '' }
      )
    ).toBe(false);
    expect(
      hasUnsavedExpenseDetails(
        { project: 'ROSDC', hasIban: true },
        { project: 'MASTERCLASS', ibanMode: 'keep', newIban: '' }
      )
    ).toBe(true);
    expect(
      hasUnsavedExpenseDetails(
        { project: 'ROSDC', hasIban: true },
        { project: 'ROSDC', ibanMode: 'clear', newIban: '' }
      )
    ).toBe(true);

    expect(
      isLineDraftDirty(
        {
          persistedId: 'l-1',
          date: '2026-12-10',
          supplier: 'Papetărie Demo SRL',
          documentType: 'FISCAL_RECEIPT',
          documentNumber: 'BF-001',
          amountMinor: 4550,
        },
        completeLine
      )
    ).toBe(false);
    expect(
      isLineDraftDirty(
        {
          persistedId: 'l-1',
          date: '2026-12-10',
          supplier: 'Furnizor Editat SRL',
          documentType: 'FISCAL_RECEIPT',
          documentNumber: 'BF-001',
          amountMinor: 4550,
        },
        completeLine
      )
    ).toBe(true);
    expect(
      isLineDraftDirty(
        {
          date: '2026-12-10',
          supplier: 'Linie Nouă',
          documentType: 'INVOICE',
          documentNumber: 'FAC-2',
          amountMinor: 10450,
        },
        undefined
      )
    ).toBe(true);
  });
});
