import { AttachmentSensitivityStatus, Branch, DocumentType } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import {
  validateExpenseForSubmission,
  type PersistedExpenseForSubmit,
} from '@/modules/expenses/submission';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';

function makeCompletePersistedExpense(): PersistedExpenseForSubmit {
  return {
    id: 'exp-1',
    authorId: 'user-vol-1',
    project: 'ROSDC',
    branch: Branch.CLUJ_NAPOCA,
    iban: 'RO00TEST0000000000001234',
    lines: [
      {
        id: 'line-1',
        date: new Date(Date.UTC(2026, 11, 10)),
        supplier: 'Papetărie Demo SRL',
        documentType: DocumentType.FISCAL_RECEIPT,
        documentNumber: 'BF-001',
        amountMinor: 4550,
        attachments: [
          {
            id: 'att-1',
            mimeType: 'image/png',
            sizeBytes: 1024,
            sensitivityStatus: AttachmentSensitivityStatus.STANDARD,
          },
        ],
      },
      {
        id: 'line-2',
        date: new Date(Date.UTC(2026, 11, 11)),
        supplier: 'Transport Demo SA',
        documentType: DocumentType.INVOICE,
        documentNumber: 'FAC-002',
        amountMinor: 10450,
        attachments: [
          {
            id: 'att-2',
            mimeType: 'application/pdf',
            sizeBytes: 2048,
            sensitivityStatus: AttachmentSensitivityStatus.STANDARD,
          },
        ],
      },
    ],
  };
}

function expectIncomplete(expense: PersistedExpenseForSubmit): void {
  try {
    validateExpenseForSubmission(expense);
    expect.unreachable('Expected validateExpenseForSubmission to throw 422 EXPENSE_INCOMPLETE');
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).status).toBe(422);
    expect((err as AppError).code).toBe(ERROR_CODES.EXPENSE_INCOMPLETE);
  }
}

describe('G0-03 Persisted Submission Snapshot Validator (E09)', () => {
  it('validates a complete persisted expense and computes exact integer totalMinor (15000)', () => {
    const result = validateExpenseForSubmission(makeCompletePersistedExpense());
    expect(result.totalMinor).toBe(15000);
    expect(result.snapshot.lines).toHaveLength(2);
    expect(result.snapshot.lines[0]!.date).toBe('2026-12-10');
  });

  it('rejects incomplete persisted expenses with 422 EXPENSE_INCOMPLETE for every missing requirement', () => {
    const base = makeCompletePersistedExpense();

    // Missing project
    expectIncomplete({ ...base, project: null });

    // Unknown project outside static G0 catalog
    expectIncomplete({ ...base, project: 'UNKNOWN_PROJECT' });

    // Missing IBAN
    expectIncomplete({ ...base, iban: null });

    // Zero lines
    expectIncomplete({ ...base, lines: [] });

    // Line missing attachment
    expectIncomplete({
      ...base,
      lines: [{ ...base.lines[0]!, attachments: [] }],
    });

    // Line missing date
    expectIncomplete({
      ...base,
      lines: [{ ...base.lines[0]!, date: null }],
    });

    // Line missing supplier
    expectIncomplete({
      ...base,
      lines: [{ ...base.lines[0]!, supplier: null }],
    });

    // Line missing documentType
    expectIncomplete({
      ...base,
      lines: [{ ...base.lines[0]!, documentType: null }],
    });

    // Line missing documentNumber
    expectIncomplete({
      ...base,
      lines: [{ ...base.lines[0]!, documentNumber: null }],
    });

    // Line missing amountMinor
    expectIncomplete({
      ...base,
      lines: [{ ...base.lines[0]!, amountMinor: null }],
    });
  });

  it('enforces E01 redactedStorageKey + redactionVerifiedAt on UNCLASSIFIED and RESTRICTED_SENSITIVE attachments', () => {
    const base = makeCompletePersistedExpense();

    // UNCLASSIFIED without verified redaction -> 422
    expectIncomplete({
      ...base,
      lines: [
        {
          ...base.lines[0]!,
          attachments: [
            {
              id: 'att-unclass-raw',
              mimeType: 'image/png',
              sizeBytes: 1024,
              sensitivityStatus: AttachmentSensitivityStatus.UNCLASSIFIED,
              redactedStorageKey: null,
              redactionVerifiedAt: null,
            },
          ],
        },
        base.lines[1]!,
      ],
    });

    // RESTRICTED_SENSITIVE with timestamp ONLY (no redactedStorageKey) -> 422
    expectIncomplete({
      ...base,
      lines: [
        {
          ...base.lines[0]!,
          attachments: [
            {
              id: 'att-restricted-no-key',
              mimeType: 'image/png',
              sizeBytes: 1024,
              sensitivityStatus: AttachmentSensitivityStatus.RESTRICTED_SENSITIVE,
              redactedStorageKey: null,
              redactionVerifiedAt: new Date(Date.UTC(2026, 11, 11, 12, 0, 0)),
            },
          ],
        },
        base.lines[1]!,
      ],
    });

    // RESTRICTED_SENSITIVE with key ONLY (no redactionVerifiedAt) -> 422
    expectIncomplete({
      ...base,
      lines: [
        {
          ...base.lines[0]!,
          attachments: [
            {
              id: 'att-restricted-no-ts',
              mimeType: 'image/png',
              sizeBytes: 1024,
              sensitivityStatus: AttachmentSensitivityStatus.RESTRICTED_SENSITIVE,
              redactedStorageKey: 'redacted/att-restricted-no-ts.png',
              redactionVerifiedAt: null,
            },
          ],
        },
        base.lines[1]!,
      ],
    });

    // UNCLASSIFIED & RESTRICTED_SENSITIVE with BOTH redactedStorageKey + redactionVerifiedAt -> passes
    const verifiedResult = validateExpenseForSubmission({
      ...base,
      lines: [
        {
          ...base.lines[0]!,
          attachments: [
            {
              id: 'att-unclass-ok',
              mimeType: 'image/png',
              sizeBytes: 1024,
              sensitivityStatus: AttachmentSensitivityStatus.UNCLASSIFIED,
              redactedStorageKey: 'redacted/att-unclass-ok.png',
              redactionVerifiedAt: new Date(Date.UTC(2026, 11, 11, 12, 0, 0)),
            },
          ],
        },
        {
          ...base.lines[1]!,
          attachments: [
            {
              id: 'att-restricted-ok',
              mimeType: 'application/pdf',
              sizeBytes: 2048,
              sensitivityStatus: AttachmentSensitivityStatus.RESTRICTED_SENSITIVE,
              redactedStorageKey: 'redacted/att-restricted-ok.pdf',
              redactionVerifiedAt: new Date(Date.UTC(2026, 11, 11, 12, 5, 0)),
            },
          ],
        },
      ],
    });
    expect(verifiedResult.totalMinor).toBe(15000);
    expect(verifiedResult.snapshot.lines[0]!.attachments[0]!.redactedStorageKey).toBe(
      'redacted/att-unclass-ok.png'
    );
  });
});

describe('G1-12 Foreign-Currency & Additive ROSPIN Fields Submission Validator', () => {
  it('accepts coherent foreign-currency lines with matching BigInt RON amountMinor and additive metadata', () => {
    const base = makeCompletePersistedExpense();
    const result = validateExpenseForSubmission({
      ...base,
      project: 'ROSPIN_SAT_1',
      lines: [
        {
          ...base.lines[0]!,
          supplierCui: 'DE123456789',
          description: 'Componente antenă ROSPIN-SAT-1',
          originalCurrency: 'EUR',
          originalAmountMinor: 10_000,
          exchangeRateMicros: 4_975_000,
          exchangeRateDate: new Date(Date.UTC(2026, 11, 10)),
          exchangeRateSource: 'BNR_MANUAL',
          amountMinor: 49_750,
        },
        base.lines[1]!,
      ],
    });

    expect(result.totalMinor).toBe(49_750 + 10_450);
  });

  it('rejects foreign-currency submission with 422 EXPENSE_INCOMPLETE when rate, date, source, or amount mismatches', () => {
    const base = makeCompletePersistedExpense();
    const validForeignLine = {
      ...base.lines[0]!,
      originalCurrency: 'EUR',
      originalAmountMinor: 10_000,
      exchangeRateMicros: 4_975_000,
      exchangeRateDate: new Date(Date.UTC(2026, 11, 10)),
      exchangeRateSource: 'BNR_MANUAL',
      amountMinor: 49_750,
    };

    // Missing exchangeRateMicros -> 422
    expectIncomplete({
      ...base,
      lines: [{ ...validForeignLine, exchangeRateMicros: null }],
    });

    // Missing exchangeRateDate -> 422 (never silently assumes today's date)
    expectIncomplete({
      ...base,
      lines: [{ ...validForeignLine, exchangeRateDate: null }],
    });

    // Missing / blank exchangeRateSource -> 422
    expectIncomplete({
      ...base,
      lines: [{ ...validForeignLine, exchangeRateSource: null }],
    });
    expectIncomplete({
      ...base,
      lines: [{ ...validForeignLine, exchangeRateSource: '   ' }],
    });

    // Missing originalAmountMinor -> 422
    expectIncomplete({
      ...base,
      lines: [{ ...validForeignLine, originalAmountMinor: null }],
    });

    // Tampered RON amountMinor not matching BigInt conversion -> 422
    expectIncomplete({
      ...base,
      lines: [{ ...validForeignLine, amountMinor: 10_000 }],
    });

    // Stray foreign fields on RON line -> 422
    expectIncomplete({
      ...base,
      lines: [{ ...base.lines[0]!, originalCurrency: 'RON', exchangeRateMicros: 4_975_000 }],
    });
  });

  it('rejects IBAN inside persisted description with 400 SENSITIVE_DATA_FORBIDDEN_IN_TEXT (E06)', () => {
    const base = makeCompletePersistedExpense();
    try {
      validateExpenseForSubmission({
        ...base,
        lines: [
          {
            ...base.lines[0]!,
            description: 'Transfer către RO00TEST0000000000001234',
          },
        ],
      });
      expect.unreachable('Expected E06 IBAN rejection');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).status).toBe(400);
      expect((err as AppError).code).toBe(ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT);
    }
  });

  it('rejects submission (422 EXPENSE_INCOMPLETE) when an attachment has autoRedactionStatus FAILED without verified redaction', () => {
    const base = makeCompletePersistedExpense();
    expect(() =>
      validateExpenseForSubmission({
        ...base,
        lines: [
          {
            ...base.lines[0]!,
            attachments: [
              {
                ...base.lines[0]!.attachments[0]!,
                sensitivityStatus: 'STANDARD',
                autoRedactionStatus: 'FAILED',
                redactedStorageKey: null,
                redactionVerifiedAt: null,
              },
            ],
          },
        ],
      })
    ).toThrowError(AppError);
  });
});
