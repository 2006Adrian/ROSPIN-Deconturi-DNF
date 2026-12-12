import { randomUUID } from 'node:crypto';
import {
  AttachmentAutoRedactionStatus,
  AttachmentClassificationSource,
  Branch,
  PrismaClient,
} from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { G0_DEMO_PROJECTS } from '@/shared/contracts/projects';
import { SEED_IDS, runSeed } from '../../../prisma/seed';

const describePg = process.env.DATABASE_URL?.trim() ? describe : describe.skip;

const run = `g109-${randomUUID().slice(0, 8)}`;
const AUTHOR = SEED_IDS.users.voluntarCluj;
const FINANCE = SEED_IDS.users.financiarGlobal;
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

describePg('G1-09 PostgreSQL integrity constraints & official project seed (#69, ADR-0004)', () => {
  const client = new PrismaClient();
  let seq = 0;
  const nextId = (kind: string) => `${run}-${kind}-${++seq}`;

  const createExpense = () =>
    client.expense.create({
      data: {
        id: nextId('expense'),
        authorId: AUTHOR,
        branch: Branch.CLUJ_NAPOCA,
        project: 'ROSPIN_SAT_1',
      },
    });

  beforeAll(async () => {
    await runSeed(client);
  });

  afterAll(async () => {
    const mine = { startsWith: run };
    await client.expense.deleteMany({ where: { id: mine } });
    await client.$disconnect();
  });

  it('seeds all 8 official ROSPIN Google Form projects and retained G0 codes idempotently', async () => {
    const expectedCodes = [
      'ROSPIN_SAT_1',
      'FAST_EXPO',
      'ROSDC',
      'ADMIN_HQ',
      'RIVER_ROVER',
      'ROSPIN_SCHOOL',
      'FILIALA_CLUJ_NAPOCA',
      'OTHER',
      'MASTERCLASS',
      'ROSPIN_ACADEMY',
    ];
    const rows = await client.project.findMany({
      where: { code: { in: expectedCodes } },
    });
    const found = new Set(rows.map((r) => r.code));
    for (const code of expectedCodes) {
      expect(found.has(code), `Expected seeded project ${code}`).toBe(true);
    }
    expect(rows.length).toBe(G0_DEMO_PROJECTS.length);

    // Re-running seed stays idempotent
    await runSeed(client);
    const afterCount = await client.project.count({ where: { code: { in: expectedCodes } } });
    expect(afterCount).toBe(expectedCodes.length);
  });

  it('accepts RON-only lines and coherent foreign-currency lines, and rejects partial or non-positive currency metadata', async () => {
    const expense = await createExpense();

    // Valid RON-only line with additive Google Form fields
    const ronLine = await client.expenseLine.create({
      data: {
        id: nextId('line'),
        expenseId: expense.id,
        supplier: 'Furnizor Demo SRL',
        supplierCui: 'RO12345678',
        description: 'Materiale educaționale ROSPIN School',
        amountMinor: 12000,
      },
    });
    expect(ronLine.originalCurrency).toBeNull();
    expect(ronLine.supplierCui).toBe('RO12345678');

    // Valid coherent EUR line with atomic Finance verification metadata
    const eurLine = await client.expenseLine.create({
      data: {
        id: nextId('line'),
        expenseId: expense.id,
        supplier: 'ESA Store GmbH',
        amountMinor: 49750,
        originalCurrency: 'EUR',
        originalAmountMinor: 10000,
        exchangeRateMicros: 4_975_000,
        exchangeRateDate: day('2026-12-10'),
        exchangeRateSource: 'BNR 2026-12-10',
        exchangeRateVerifiedById: FINANCE,
        exchangeRateVerifiedAt: new Date(),
      },
    });
    expect(eurLine.exchangeRateMicros).toBe(4_975_000);

    // Partial foreign currency (missing exchangeRateMicros/Date/Source) -> DB CHECK rejects
    await expect(
      client.expenseLine.create({
        data: {
          id: nextId('line'),
          expenseId: expense.id,
          originalCurrency: 'EUR',
          originalAmountMinor: 10000,
        },
      })
    ).rejects.toThrow(/ExpenseLine_foreign_currency_coherent/);

    // Non-positive originalAmountMinor -> DB CHECK rejects
    await expect(
      client.expenseLine.create({
        data: {
          id: nextId('line'),
          expenseId: expense.id,
          originalCurrency: 'EUR',
          originalAmountMinor: 0,
          exchangeRateMicros: 4_975_000,
          exchangeRateDate: day('2026-12-10'),
          exchangeRateSource: 'BNR 2026-12-10',
        },
      })
    ).rejects.toThrow(/ExpenseLine_foreign_currency_coherent/);

    // Non-positive exchangeRateMicros -> DB CHECK rejects
    await expect(
      client.expenseLine.create({
        data: {
          id: nextId('line'),
          expenseId: expense.id,
          originalCurrency: 'EUR',
          originalAmountMinor: 10000,
          exchangeRateMicros: -1,
          exchangeRateDate: day('2026-12-10'),
          exchangeRateSource: 'BNR 2026-12-10',
        },
      })
    ).rejects.toThrow(/ExpenseLine_foreign_currency_coherent/);

    // Converted RON overflow (10^12 bani > 10^9) -> DB CHECK rejects
    await expect(
      client.expenseLine.create({
        data: {
          id: nextId('line'),
          expenseId: expense.id,
          originalCurrency: 'EUR',
          originalAmountMinor: 1_000_000_000,
          exchangeRateMicros: 1_000_000_000,
          exchangeRateDate: day('2026-12-10'),
          exchangeRateSource: 'BNR 2026-12-10',
        },
      })
    ).rejects.toThrow(/ExpenseLine_foreign_currency_coherent/);

    // Converted RON underflow to 0 bani (1 * 1 / 1e6 -> 0) -> DB CHECK rejects
    await expect(
      client.expenseLine.create({
        data: {
          id: nextId('line'),
          expenseId: expense.id,
          originalCurrency: 'JPY',
          originalAmountMinor: 1,
          exchangeRateMicros: 1,
          exchangeRateDate: day('2026-12-10'),
          exchangeRateSource: 'BNR 2026-12-10',
        },
      })
    ).rejects.toThrow(/ExpenseLine_foreign_currency_coherent/);

    // Foreign metadata on RON row -> DB CHECK rejects
    await expect(
      client.expenseLine.create({
        data: {
          id: nextId('line'),
          expenseId: expense.id,
          originalCurrency: 'RON',
          originalAmountMinor: 10000,
          exchangeRateMicros: 1_000_000,
          exchangeRateDate: day('2026-12-10'),
          exchangeRateSource: 'BNR',
        },
      })
    ).rejects.toThrow(/ExpenseLine_foreign_currency_coherent/);

    // Partial verifier metadata (actor without timestamp) -> DB CHECK rejects
    await expect(
      client.expenseLine.create({
        data: {
          id: nextId('line'),
          expenseId: expense.id,
          originalCurrency: 'EUR',
          originalAmountMinor: 10000,
          exchangeRateMicros: 4_975_000,
          exchangeRateDate: day('2026-12-10'),
          exchangeRateSource: 'BNR 2026-12-10',
          exchangeRateVerifiedById: FINANCE,
        },
      })
    ).rejects.toThrow(/ExpenseLine_exchange_rate_verification_coherent/);
  });

  it('stores AUTO_OCR_REDACTION metadata safely and rejects raw IBAN/CNP strings in autoRedactionDetectedKinds', async () => {
    const expense = await createExpense();
    const line = await client.expenseLine.create({
      data: { id: nextId('line'), expenseId: expense.id, amountMinor: 5000 },
    });

    const validAtt = await client.attachment.create({
      data: {
        id: nextId('att'),
        expenseLineId: line.id,
        storageKey: nextId('key'),
        originalName: 'receipt.png',
        mimeType: 'image/png',
        sizeBytes: 128,
        classificationSource: AttachmentClassificationSource.AUTO_OCR_REDACTION,
        autoRedactionStatus: AttachmentAutoRedactionStatus.REDACTED,
        autoRedactionDetectedKinds: ['IBAN', 'CNP'],
      },
    });
    expect(validAtt.autoRedactionStatus).toBe(AttachmentAutoRedactionStatus.REDACTED);
    expect(validAtt.autoRedactionDetectedKinds).toEqual(['IBAN', 'CNP']);

    // Adversarial payloads that bypass naive regex denylists MUST all be rejected by the allowlist CHECK
    const forbiddenKindsPayloads = [
      ['RO00TEST0000000000001234'],
      ['RO 00 TEST 0000 0000 0000 1234'],
      ['RO00.TEST.0000.0000.0000.1234'],
      ['RO00  TEST  0000  0000  0000  1234'],
      ['1900101123456'],
      ['190 0101 123456'],
      ['1-900101-123456'],
      ['Raw PII note: demo person'],
      [{ iban: 'secret' }, 12345],
      ['IBAN', 'IBAN'],
      ['IBAN', 'CNP', 'IBAN'],
    ];

    for (const badKinds of forbiddenKindsPayloads) {
      await expect(
        client.attachment.create({
          data: {
            id: nextId('att'),
            expenseLineId: line.id,
            storageKey: nextId('key'),
            originalName: 'receipt-bad.png',
            mimeType: 'image/png',
            sizeBytes: 128,
            autoRedactionStatus: AttachmentAutoRedactionStatus.REDACTED,
            autoRedactionDetectedKinds: badKinds as never,
          },
        }),
        JSON.stringify(badKinds)
      ).rejects.toThrow(/Attachment_autoRedactionDetectedKinds_safe/);
    }
  });

  it('allows optional supplierCui, detectedCurrency, and foreignAmountMinor in ReceiptExtraction.suggestions', async () => {
    const expense = await createExpense();
    const line = await client.expenseLine.create({
      data: { id: nextId('line'), expenseId: expense.id, amountMinor: 5000 },
    });
    const att = await client.attachment.create({
      data: {
        id: nextId('att'),
        expenseLineId: line.id,
        storageKey: nextId('key'),
        originalName: 'receipt-ocr.png',
        mimeType: 'image/png',
        sizeBytes: 128,
      },
    });

    const extraction = await client.receiptExtraction.create({
      data: {
        id: nextId('ocr'),
        attachmentId: att.id,
        contentHash: 'c'.repeat(64),
        engineVersion: 'tesseract-7',
        parserVersion: 'parser-2',
        status: 'SUCCEEDED',
        suggestions: {
          supplier: 'Vendor GmbH',
          supplierCui: 'DE123456789',
          documentDate: '2026-12-10',
          documentType: 'INVOICE',
          documentNumber: 'INV-1',
          amountMinor: null,
          beneficiaryCui: '45667935',
          detectedCurrency: 'EUR',
          foreignAmountMinor: 1000,
          warnings: [],
          evidence: {},
        },
      },
    });
    expect(extraction.status).toBe('SUCCEEDED');
  });
});
