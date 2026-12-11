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
import {
  SubmitExpenseInputSchema,
  parseDraftExpenseInput,
  parseExpensePatchInput,
  parseRejectExpenseInput,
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

  it('never leaks internal storageKey paths in AttachmentDto', () => {
    const vol = makeViewer('vol-cj', [{ role: Role.VOLUNTAR, branch: Branch.CLUJ_NAPOCA }]);
    const dto = toExpenseDto(SAMPLE_EXPENSE, vol);
    expect(dto.lines?.[0]?.attachments?.[0]?.downloadUrl).toBe('/api/attachments/att-1');
    expect(JSON.stringify(dto)).not.toContain('storageKey');
  });
});

describe('G0-02 PATCH IBAN 5-Case Semantics (Technical Errata E07)', () => {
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

describe('G0-02 Partial DRAFT vs Complete Submit Validation (E09) & IBAN-in-Free-Text (E06)', () => {
  it('allows partial DRAFT with zero lines, no IBAN, and no project', () => {
    const draft = parseDraftExpenseInput({});
    expect(draft).toEqual({});
  });

  it('validates SubmitExpenseInput strictly against static G0 project catalog', () => {
    const valid = SubmitExpenseInputSchema.safeParse({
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
          attachmentCount: 1,
        },
        {
          id: 'l-2',
          date: '2026-12-10',
          supplier: 'Transport Demo SA',
          documentType: DocumentType.INVOICE,
          documentNumber: 'FAC-104',
          amountMinor: 10450,
          attachmentCount: 1,
        },
      ],
    });
    expect(valid.success).toBe(true);

    const unknownProject = SubmitExpenseInputSchema.safeParse({
      project: 'NON_EXISTENT_PROJECT',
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
          attachmentCount: 1,
        },
      ],
    });
    expect(unknownProject.success).toBe(false);
  });

  it('detects synthetic MOD-97 IBAN, invalid-checksum RO BBAN, spaced/hyphenated IBAN, and fixtures in rejectionReason (E06)', () => {
    // Standard synthetic ISO 13616 MOD-97 test example (never used in seed/UI, isolated to unit test per E06 §7.4)
    const positiveCases = [
      'Trimite banii în DE89 3704 0044 0532 0130 00 vă rog',
      'IBAN greșit RO99-ABCD-1234-5678-9012-3456 în motiv',
      'Cont demo RO00TEST0000000000001234 inclus accidental',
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
