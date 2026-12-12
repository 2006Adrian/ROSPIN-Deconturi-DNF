import {
  AttachmentClassificationSource,
  AttachmentSensitivityStatus,
  Branch,
  DocumentType,
  ExpenseStatus,
  Role,
} from '@prisma/client';
import { describe, expect, it } from 'vitest';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import { toExpenseDto, type ExpenseSource } from '@/shared/dto/expense-dto';
import { detectForbiddenIbanInText } from '@/shared/privacy/iban-detector';
import { isValidDemoIbanFormat } from '@/shared/privacy/iban-mask';
import {
  DEFAULT_MAX_UPLOAD_SIZE_BYTES,
  MAX_EXPENSE_TOTAL_MINOR,
  MAX_LINE_AMOUNT_MINOR,
  PG_INT4_MAX,
  WorkflowActionInputSchema,
  hasVerifiedRedactedCopy,
  isAttachmentDtoReadyForCoordinatorReview,
  isAttachmentReadyForCoordinatorReview,
  isValidIsoCalendarDate,
  parseDraftExpenseInput,
  parseExpensePatchInput,
  parseRejectExpenseInput,
  sumExpenseLinesMinor,
  validatePersistedExpenseForSubmit,
} from '@/shared/validation/expense-schemas';

function makeViewer(
  id: string,
  roles: Array<{ role: Role; branch: Branch | null }>
): AuthenticatedViewer {
  return {
    id,
    email: `${id}@example.com`,
    name: `Demo ${id}`,
    birthDate: null,
    branch: null,
    syntheticParentalConsentRecorded: false,
    roles,
  };
}

const SAMPLE_EXPENSE: ExpenseSource = {
  id: 'exp-dto-1',
  authorId: 'vol-cj',
  project: 'ROSDC',
  branch: Branch.CLUJ_NAPOCA,
  status: ExpenseStatus.SUBMITTED,
  iban: 'RO00TEST0000000000001234',
  totalMinor: 15000,
  version: 2,
  expenseContentVersion: 1,
  rejectionReason: null,
  submittedAt: new Date(Date.UTC(2026, 11, 11, 12, 0, 0)),
  approvedAt: null,
  verifiedAt: null,
  paidAt: null,
  createdAt: new Date(Date.UTC(2026, 11, 11, 10, 0, 0)),
  updatedAt: new Date(Date.UTC(2026, 11, 11, 12, 0, 0)),
  lines: [
    {
      id: 'line-1',
      expenseId: 'exp-dto-1',
      date: new Date(Date.UTC(2026, 11, 10)),
      supplier: 'Papetărie Demo SRL',
      documentType: DocumentType.FISCAL_RECEIPT,
      documentNumber: 'BF-001',
      amountMinor: 4550,
      createdAt: new Date(Date.UTC(2026, 11, 11, 10, 0, 0)),
      updatedAt: new Date(Date.UTC(2026, 11, 11, 10, 0, 0)),
      attachments: [
        {
          id: 'att-1',
          expenseLineId: 'line-1',
          originalName: 'bon.png',
          mimeType: 'image/png',
          sizeBytes: 1024,
          sha256: 'abc123',
          sensitivityStatus: AttachmentSensitivityStatus.STANDARD,
          classificationSource: AttachmentClassificationSource.UPLOADER_ATTESTATION,
          classifiedAt: new Date(Date.UTC(2026, 11, 11, 10, 5, 0)),
          redactionVerifiedAt: null,
          createdAt: new Date(Date.UTC(2026, 11, 11, 10, 5, 0)),
        },
      ],
    },
  ],
};

function makeValidPersistedSubmitSnapshot() {
  return {
    id: 'exp-submit-1',
    authorId: 'vol-cj',
    project: 'ROSDC',
    branch: Branch.CLUJ_NAPOCA,
    iban: 'RO00TEST0000000000001234',
    lines: [
      {
        id: 'l-1',
        date: '2026-12-10',
        supplier: 'Magazin Demo SRL',
        documentType: DocumentType.FISCAL_RECEIPT,
        documentNumber: 'BF-42',
        amountMinor: 4550,
        attachments: [
          {
            id: 'att-1',
            mimeType: 'image/png',
            sizeBytes: 1024,
            sensitivityStatus: AttachmentSensitivityStatus.STANDARD as AttachmentSensitivityStatus,
          },
        ],
      },
      {
        id: 'l-2',
        date: '2026-12-10',
        supplier: 'Transport Demo SA',
        documentType: DocumentType.INVOICE,
        documentNumber: 'FAC-104',
        amountMinor: 10450,
        attachments: [
          {
            id: 'att-2',
            mimeType: 'application/pdf',
            sizeBytes: 2048,
            sensitivityStatus: AttachmentSensitivityStatus.STANDARD as AttachmentSensitivityStatus,
          },
        ],
      },
    ],
  };
}

describe('G0-02 Unified DTO Boundary (Technical Errata E07 & AC-4)', () => {
  it('returns full IBAN ONLY for authorized in-scope FINANCIAR and masks/omits it for all other roles', () => {
    const finCluj = makeViewer('fin-cj', [{ role: Role.FINANCIAR, branch: Branch.CLUJ_NAPOCA }]);
    const finBuc = makeViewer('fin-b', [{ role: Role.FINANCIAR, branch: Branch.BUCURESTI }]);
    const vol = makeViewer('vol-cj', [{ role: Role.VOLUNTAR, branch: Branch.CLUJ_NAPOCA }]);
    const coord = makeViewer('coord-cj', [
      { role: Role.COORDONATOR_FILIALA, branch: Branch.CLUJ_NAPOCA },
    ]);
    const admin = makeViewer('admin', [{ role: Role.ADMIN, branch: null }]);

    const finDto = toExpenseDto(SAMPLE_EXPENSE, finCluj);
    expect(finDto.iban).toBe('RO00TEST0000000000001234');
    expect(finDto.ibanMasked).toBe('RO00 **** 1234');
    expect(finDto.hasIban).toBe(true);

    for (const nonFin of [finBuc, vol, coord, admin]) {
      const dto = toExpenseDto(SAMPLE_EXPENSE, nonFin);
      expect('iban' in dto).toBe(false);
      expect(dto.ibanMasked).toBe('RO00 **** 1234');
      expect(dto.hasIban).toBe(true);
      expect(JSON.stringify(dto)).not.toContain('RO00TEST0000000000001234');
    }
  });

  it('never leaks internal storageKey or redactedStorageKey paths in AttachmentDto and requires both key + timestamp for hasVerifiedRedaction', () => {
    const vol = makeViewer('vol-cj', [{ role: Role.VOLUNTAR, branch: Branch.CLUJ_NAPOCA }]);
    const baseAttachment = SAMPLE_EXPENSE.lines![0]!.attachments![0]!;

    // Timestamp WITHOUT redactedStorageKey MUST NOT count as verified
    const timestampOnlyDto = toExpenseDto(
      {
        ...SAMPLE_EXPENSE,
        lines: [
          {
            ...SAMPLE_EXPENSE.lines![0]!,
            attachments: [
              {
                ...baseAttachment,
                sensitivityStatus: AttachmentSensitivityStatus.RESTRICTED_SENSITIVE,
                redactedStorageKey: null,
                redactionVerifiedAt: new Date(Date.UTC(2026, 11, 11, 12, 0, 0)),
              },
            ],
          },
        ],
      },
      vol
    );
    expect(timestampOnlyDto.lines?.[0]?.attachments?.[0]?.hasVerifiedRedaction).toBe(false);

    // redactedStorageKey WITHOUT redactionVerifiedAt MUST NOT count as verified
    const keyOnlyDto = toExpenseDto(
      {
        ...SAMPLE_EXPENSE,
        lines: [
          {
            ...SAMPLE_EXPENSE.lines![0]!,
            attachments: [
              {
                ...baseAttachment,
                sensitivityStatus: AttachmentSensitivityStatus.RESTRICTED_SENSITIVE,
                redactedStorageKey: 'redacted/secret-key-1.pdf',
                redactionVerifiedAt: null,
              },
            ],
          },
        ],
      },
      vol
    );
    expect(keyOnlyDto.lines?.[0]?.attachments?.[0]?.hasVerifiedRedaction).toBe(false);
    expect(JSON.stringify(keyOnlyDto)).not.toContain('redacted/secret-key-1.pdf');

    // BOTH redactedStorageKey AND redactionVerifiedAt -> verified, without leaking key
    const bothPresentDto = toExpenseDto(
      {
        ...SAMPLE_EXPENSE,
        lines: [
          {
            ...SAMPLE_EXPENSE.lines![0]!,
            attachments: [
              {
                ...baseAttachment,
                sensitivityStatus: AttachmentSensitivityStatus.UNCLASSIFIED,
                redactedStorageKey: 'redacted/verified-key-2.pdf',
                redactionVerifiedAt: new Date(Date.UTC(2026, 11, 11, 12, 0, 0)),
              },
            ],
          },
        ],
      },
      vol
    );
    expect(bothPresentDto.lines?.[0]?.attachments?.[0]?.hasVerifiedRedaction).toBe(true);
    expect(bothPresentDto.lines?.[0]?.attachments?.[0]?.downloadUrl).toBe('/api/attachments/att-1');
    expect(JSON.stringify(bothPresentDto)).not.toContain('storageKey');
    expect(JSON.stringify(bothPresentDto)).not.toContain('redacted/verified-key-2.pdf');
  });
});

describe('G0-02 Synthetic Demo IBAN Restriction (V1 §4.3) & PATCH 5-Case Semantics (E07)', () => {
  it('accepts clearly synthetic TEST demo IBANs and strictly rejects real-looking IBANs', () => {
    const validSynthetic = [
      'RO00TEST0000000000001234',
      'RO49 TEST 0000 0000 0000 1234',
      'RO99-TEST-0000-0000-0000-9999',
      'DE00TEST00000000001234',
    ];
    for (const iban of validSynthetic) {
      expect(isValidDemoIbanFormat(iban)).toBe(true);
    }

    const realLookingIbans = [
      'DE89 3704 0044 0532 0130 00',
      'RO49 AAAA 1B31 0075 9384 0000',
      'RO66 BACX 0000 0012 3456 7890',
      'GB82 WEST 1234 5698 7654 32',
      'RO00 ABCD 0000 0000 0000 1234',
      'RO00TEST0000', // too short for RO (must be 24)
    ];
    for (const realIban of realLookingIbans) {
      expect(isValidDemoIbanFormat(realIban)).toBe(false);
      expect(() => parseDraftExpenseInput({ iban: realIban })).toThrow(AppError);
      expect(() => parseExpensePatchInput({ version: 1, iban: realIban })).toThrow(AppError);
    }
  });

  it('handles omitted iban (PRESERVE), replacement (REPLACE), and null (CLEAR)', () => {
    const omitted = parseExpensePatchInput({ version: 1, project: 'ROSDC' });
    expect(omitted.ibanAction).toEqual({ kind: 'PRESERVE' });

    const replaced = parseExpensePatchInput({
      version: 1,
      iban: 'ro00 test 0000 0000 0000 5678',
    });
    expect(replaced.ibanAction).toEqual({
      kind: 'REPLACE',
      value: 'RO00TEST0000000000005678',
    });

    const cleared = parseExpensePatchInput({ version: 1, iban: null });
    expect(cleared.ibanAction).toEqual({ kind: 'CLEAR' });
  });

  it('rejects empty/whitespace IBAN with 400 IBAN_EMPTY and masked placeholder with 400 IBAN_MASKED_PLACEHOLDER_NOT_ACCEPTED', () => {
    for (const emptyVal of ['', '   ']) {
      try {
        parseExpensePatchInput({ version: 1, iban: emptyVal });
        expect.fail('Expected IBAN_EMPTY');
      } catch (err) {
        expect(err).toBeInstanceOf(AppError);
        expect((err as AppError).status).toBe(400);
        expect((err as AppError).code).toBe(ERROR_CODES.IBAN_EMPTY);
      }
    }

    for (const masked of ['RO49 **** 1234', 'RO00****1234', '**** 5678']) {
      try {
        parseExpensePatchInput({ version: 1, iban: masked });
        expect.fail('Expected IBAN_MASKED_PLACEHOLDER_NOT_ACCEPTED');
      } catch (err) {
        expect(err).toBeInstanceOf(AppError);
        expect((err as AppError).status).toBe(400);
        expect((err as AppError).code).toBe(ERROR_CODES.IBAN_MASKED_PLACEHOLDER_NOT_ACCEPTED);
      }
    }
  });

  it('rejects generic mutation of protected fields (status, authorId, branch, totalMinor)', () => {
    for (const payload of [
      { version: 1, status: 'PAID' },
      { version: 1, authorId: 'other' },
      { version: 1, branch: 'BUCURESTI' },
      { version: 1, totalMinor: 999999 },
    ]) {
      expect(() => parseExpensePatchInput(payload)).toThrow(AppError);
    }
  });
});

describe('G0-02 Monetary Overflow Bounds (V1 §3.3 & §13.2)', () => {
  it('keeps single-line and aggregate bounds strictly below PostgreSQL INT4 max (2,147,483,647)', () => {
    expect(MAX_LINE_AMOUNT_MINOR).toBeLessThan(PG_INT4_MAX);
    expect(MAX_EXPENSE_TOTAL_MINOR).toBeLessThan(PG_INT4_MAX);
    expect(sumExpenseLinesMinor([4550, 10450])).toBe(15000);
    expect(sumExpenseLinesMinor([MAX_LINE_AMOUNT_MINOR, MAX_LINE_AMOUNT_MINOR])).toBe(
      MAX_EXPENSE_TOTAL_MINOR
    );
  });

  it('rejects single-line amounts above MAX_LINE_AMOUNT_MINOR or PG_INT4_MAX', () => {
    for (const badAmount of [
      0,
      -100,
      12.5,
      MAX_LINE_AMOUNT_MINOR + 1,
      PG_INT4_MAX + 1,
      10_000_000_000,
    ]) {
      expect(() => sumExpenseLinesMinor([badAmount])).toThrow(AppError);
      expect(() => parseDraftExpenseInput({ lines: [{ amountMinor: badAmount }] })).toThrow(
        AppError
      );
    }
  });

  it('rejects aggregate multi-line overflow even when every individual line is valid', () => {
    // 3 lines of 800,000,000 bani = 2,400,000,000 > MAX_EXPENSE_TOTAL_MINOR (and > PG_INT4_MAX)
    const overflowingLines = [800_000_000, 800_000_000, 800_000_000];
    expect(() => sumExpenseLinesMinor(overflowingLines)).toThrow(AppError);
    expect(() =>
      parseDraftExpenseInput({
        lines: overflowingLines.map((amountMinor) => ({ amountMinor })),
      })
    ).toThrow(AppError);

    const snapshot = makeValidPersistedSubmitSnapshot();
    snapshot.lines = overflowingLines.map((amountMinor, idx) => ({
      id: `l-${idx}`,
      date: '2026-12-10',
      supplier: 'Furnizor Demo SRL',
      documentType: DocumentType.INVOICE,
      documentNumber: `FAC-${idx}`,
      amountMinor,
      attachments: [
        {
          id: `att-${idx}`,
          mimeType: 'application/pdf' as const,
          sizeBytes: 1024,
          sensitivityStatus: AttachmentSensitivityStatus.STANDARD,
        },
      ],
    }));

    try {
      validatePersistedExpenseForSubmit(snapshot);
      expect.fail('Expected aggregate overflow to throw 422 EXPENSE_INCOMPLETE');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).status).toBe(422);
      expect((err as AppError).code).toBe(ERROR_CODES.EXPENSE_INCOMPLETE);
    }
  });
});

describe('G0-02 Partial DRAFT vs Server-Authoritative Submit Snapshot (E09) & IBAN-in-Free-Text (E06)', () => {
  it('allows partial DRAFT with zero lines, no IBAN, and no project', () => {
    const draft = parseDraftExpenseInput({});
    expect(draft).toEqual({});
  });

  it('rejects client attempts to spoof attachmentCount, lines, branch, or totalMinor on submit HTTP payload', () => {
    expect(WorkflowActionInputSchema.safeParse({ version: 1 }).success).toBe(true);
    expect(WorkflowActionInputSchema.safeParse({ version: 1, attachmentCount: 1 }).success).toBe(
      false
    );
    expect(
      WorkflowActionInputSchema.safeParse({ version: 1, branch: Branch.BUCURESTI }).success
    ).toBe(false);
    expect(WorkflowActionInputSchema.safeParse({ version: 1, totalMinor: 15000 }).success).toBe(
      false
    );
    expect(WorkflowActionInputSchema.safeParse({ version: 1, lines: [] }).success).toBe(false);
  });

  it('validates persisted PostgreSQL expense snapshot strictly (attachments, MIME, size, static G0 project, synthetic IBAN)', () => {
    const valid = validatePersistedExpenseForSubmit(makeValidPersistedSubmitSnapshot());
    expect(valid.totalMinor).toBe(15000);

    // Line with zero persisted attachments -> 422 EXPENSE_INCOMPLETE
    const noAttachments = makeValidPersistedSubmitSnapshot();
    noAttachments.lines[0]!.attachments = [];
    expect(() => validatePersistedExpenseForSubmit(noAttachments)).toThrow(AppError);

    // Spoofed attachmentCount field without real attachments -> rejected by strict schema
    const spoofedCount = {
      ...makeValidPersistedSubmitSnapshot(),
      lines: [
        {
          id: 'l-1',
          date: '2026-12-10',
          supplier: 'Magazin Demo SRL',
          documentType: DocumentType.FISCAL_RECEIPT,
          documentNumber: 'BF-42',
          amountMinor: 4550,
          attachmentCount: 1,
        },
      ],
    };
    expect(() => validatePersistedExpenseForSubmit(spoofedCount)).toThrow(AppError);

    // Unsupported MIME type (e.g. SVG) -> rejected
    const badMime = makeValidPersistedSubmitSnapshot();
    badMime.lines[0]!.attachments[0] = {
      id: 'att-svg',
      mimeType: 'image/svg+xml' as 'image/png',
      sizeBytes: 512,
      sensitivityStatus: AttachmentSensitivityStatus.STANDARD,
    };
    expect(() => validatePersistedExpenseForSubmit(badMime)).toThrow(AppError);

    // Oversized attachment -> rejected
    const oversized = makeValidPersistedSubmitSnapshot();
    oversized.lines[0]!.attachments[0]!.sizeBytes = DEFAULT_MAX_UPLOAD_SIZE_BYTES + 1;
    expect(() => validatePersistedExpenseForSubmit(oversized)).toThrow(AppError);

    // Unknown project -> rejected
    const unknownProject = makeValidPersistedSubmitSnapshot();
    unknownProject.project = 'NON_EXISTENT_PROJECT';
    expect(() => validatePersistedExpenseForSubmit(unknownProject)).toThrow(AppError);

    // Real-looking IBAN -> rejected
    const realIban = makeValidPersistedSubmitSnapshot();
    realIban.iban = 'RO66BACX0000001234567890';
    expect(() => validatePersistedExpenseForSubmit(realIban)).toThrow(AppError);
  });

  it('rejects impossible calendar dates (e.g. 2026-99-99, 2026-02-31, 2026-02-29) in both draft and submit schemas', () => {
    expect(isValidIsoCalendarDate('2026-12-10')).toBe(true);
    expect(isValidIsoCalendarDate('2024-02-29')).toBe(true);
    expect(isValidIsoCalendarDate('2026-02-28')).toBe(true);

    for (const badDate of ['2026-99-99', '2026-02-31', '2026-02-29', '2026-00-10', '2026-04-31']) {
      expect(isValidIsoCalendarDate(badDate)).toBe(false);
      expect(() => parseDraftExpenseInput({ lines: [{ date: badDate }] })).toThrow(AppError);

      const snapshot = makeValidPersistedSubmitSnapshot();
      snapshot.lines[0]!.date = badDate;
      expect(() => validatePersistedExpenseForSubmit(snapshot)).toThrow(AppError);
    }
  });

  it('enforces E01/E09 redactedStorageKey + redactionVerifiedAt on persisted submit snapshot (STANDARD vs UNCLASSIFIED/RESTRICTED_SENSITIVE)', () => {
    // Authoritative predicate checks
    expect(
      hasVerifiedRedactedCopy({
        redactedStorageKey: 'redacted/att-1.pdf',
        redactionVerifiedAt: new Date(Date.UTC(2026, 11, 11, 12, 0, 0)),
      })
    ).toBe(true);
    expect(
      hasVerifiedRedactedCopy({
        redactedStorageKey: null,
        redactionVerifiedAt: new Date(Date.UTC(2026, 11, 11, 12, 0, 0)),
      })
    ).toBe(false);
    expect(
      hasVerifiedRedactedCopy({
        redactedStorageKey: '   ',
        redactionVerifiedAt: new Date(Date.UTC(2026, 11, 11, 12, 0, 0)),
      })
    ).toBe(false);
    expect(
      hasVerifiedRedactedCopy({
        redactedStorageKey: 'redacted/att-1.pdf',
        redactionVerifiedAt: null,
      })
    ).toBe(false);

    // STANDARD without redaction -> allowed
    expect(
      isAttachmentReadyForCoordinatorReview({
        sensitivityStatus: AttachmentSensitivityStatus.STANDARD,
        redactedStorageKey: null,
        redactionVerifiedAt: null,
      })
    ).toBe(true);
    expect(
      isAttachmentDtoReadyForCoordinatorReview({
        sensitivityStatus: AttachmentSensitivityStatus.UNCLASSIFIED,
        hasVerifiedRedaction: true,
      })
    ).toBe(true);
    expect(
      isAttachmentDtoReadyForCoordinatorReview({
        sensitivityStatus: AttachmentSensitivityStatus.UNCLASSIFIED,
        hasVerifiedRedaction: false,
      })
    ).toBe(false);

    // UNCLASSIFIED without verified redaction -> rejected with 422 EXPENSE_INCOMPLETE
    const unclassifiedUnverified = makeValidPersistedSubmitSnapshot();
    unclassifiedUnverified.lines[0]!.attachments[0] = {
      id: 'att-unclass',
      mimeType: 'image/png',
      sizeBytes: 1024,
      sensitivityStatus: AttachmentSensitivityStatus.UNCLASSIFIED,
    };
    try {
      validatePersistedExpenseForSubmit(unclassifiedUnverified);
      expect.fail('Expected UNCLASSIFIED without verified redaction to fail submit validation');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).status).toBe(422);
      expect((err as AppError).code).toBe(ERROR_CODES.EXPENSE_INCOMPLETE);
    }

    // RESTRICTED_SENSITIVE with timestamp ONLY (missing redactedStorageKey) -> rejected with 422 EXPENSE_INCOMPLETE
    const restrictedTimestampOnly = {
      ...makeValidPersistedSubmitSnapshot(),
      lines: [
        {
          ...makeValidPersistedSubmitSnapshot().lines[0]!,
          attachments: [
            {
              id: 'att-restricted-no-file',
              mimeType: 'application/pdf' as const,
              sizeBytes: 2048,
              sensitivityStatus: AttachmentSensitivityStatus.RESTRICTED_SENSITIVE,
              redactedStorageKey: null,
              redactionVerifiedAt: new Date(Date.UTC(2026, 11, 11, 12, 0, 0)),
            },
          ],
        },
        makeValidPersistedSubmitSnapshot().lines[1]!,
      ],
    };
    expect(() => validatePersistedExpenseForSubmit(restrictedTimestampOnly)).toThrow(AppError);

    // RESTRICTED_SENSITIVE with key ONLY (missing redactionVerifiedAt) -> rejected with 422 EXPENSE_INCOMPLETE
    const restrictedKeyOnly = {
      ...makeValidPersistedSubmitSnapshot(),
      lines: [
        {
          ...makeValidPersistedSubmitSnapshot().lines[0]!,
          attachments: [
            {
              id: 'att-restricted-unverified',
              mimeType: 'application/pdf' as const,
              sizeBytes: 2048,
              sensitivityStatus: AttachmentSensitivityStatus.RESTRICTED_SENSITIVE,
              redactedStorageKey: 'redacted/att-unverified.pdf',
              redactionVerifiedAt: null,
            },
          ],
        },
        makeValidPersistedSubmitSnapshot().lines[1]!,
      ],
    };
    expect(() => validatePersistedExpenseForSubmit(restrictedKeyOnly)).toThrow(AppError);

    // UNCLASSIFIED & RESTRICTED_SENSITIVE WITH BOTH redactedStorageKey + redactionVerifiedAt -> allowed
    const verifiedSnapshot = {
      ...makeValidPersistedSubmitSnapshot(),
      lines: [
        {
          ...makeValidPersistedSubmitSnapshot().lines[0]!,
          attachments: [
            {
              id: 'att-unclass-ok',
              mimeType: 'image/png' as const,
              sizeBytes: 1024,
              sensitivityStatus: AttachmentSensitivityStatus.UNCLASSIFIED,
              redactedStorageKey: 'redacted/att-unclass-ok.png',
              redactionVerifiedAt: new Date(Date.UTC(2026, 11, 11, 12, 0, 0)),
            },
          ],
        },
        {
          ...makeValidPersistedSubmitSnapshot().lines[1]!,
          attachments: [
            {
              id: 'att-restricted-ok',
              mimeType: 'application/pdf' as const,
              sizeBytes: 2048,
              sensitivityStatus: AttachmentSensitivityStatus.RESTRICTED_SENSITIVE,
              redactedStorageKey: 'redacted/att-restricted-ok.pdf',
              redactionVerifiedAt: '2026-12-11T12:00:00.000Z',
            },
          ],
        },
      ],
    };
    expect(validatePersistedExpenseForSubmit(verifiedSnapshot).totalMinor).toBe(15000);
  });

  it('detects synthetic MOD-97 IBAN, invalid-checksum RO BBAN, spaced/hyphenated IBAN, and fixtures in rejectionReason (E06)', () => {
    // Standard synthetic ISO 13616 MOD-97 test example (never used in seed/UI, isolated to unit test per E06 §7.4)
    const positiveCases = [
      'Trimite banii în DE89 3704 0044 0532 0130 00 vă rog',
      'IBAN greșit RO99-ABCD-1234-5678-9012-3456 în motiv',
      'Cont demo RO00TEST0000000000001234 inclus accidental',
      'Cont demo RO 00TEST0000000000001234 inclus accidental',
      'Cont demo IBANRO00TEST0000000000001234 inclus accidental',
      'Cont demo RO00.TEST.0000.0000.0000.1234 inclus accidental',
      'Cont demo RO00  TEST\u00a00000\n0000 0000 1234 inclus accidental',
    ];

    for (const reason of positiveCases) {
      expect(detectForbiddenIbanInText(reason, 'reason').detected).toBe(true);
      try {
        parseRejectExpenseInput({ version: 1, reason });
        expect.fail('Expected SENSITIVE_DATA_FORBIDDEN_IN_TEXT');
      } catch (err) {
        expect(err).toBeInstanceOf(AppError);
        expect((err as AppError).status).toBe(400);
        expect((err as AppError).code).toBe(ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT);
        // Must NEVER echo the detected IBAN value in error payload
        expect(JSON.stringify((err as AppError).toResponseBody())).not.toContain('DE89');
        expect(JSON.stringify((err as AppError).toResponseBody())).not.toContain('RO99');
        expect(JSON.stringify((err as AppError).toResponseBody())).not.toContain('RO00TEST');
      }
    }
  });

  it('produces zero false positives on invoice numbers, project codes, order numbers, and normal Romanian text (E06)', () => {
    const safeTexts = [
      'Lipseste factura FAC2026000012345678 pentru proiectul ROSDC.',
      'Număr comandă XY12ABCDEFGHIJKL1234 neeligibil în luna curentă.',
      'Bonul fiscal BF-2026-009876543210 nu are CUI-ul organizației vizibil.',
      'Vă rugăm să reîncărcați poza bonului mai clară pentru linia 2.',
    ];

    for (const reason of safeTexts) {
      expect(detectForbiddenIbanInText(reason, 'reason').detected).toBe(false);
      expect(parseRejectExpenseInput({ version: 1, reason }).reason).toBe(reason);
    }
  });
});
