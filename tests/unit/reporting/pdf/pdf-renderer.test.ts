import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  Branch,
  DocumentGenerationStatus,
  DocumentRevisionKind,
  DocumentType,
} from '@prisma/client';
import { describe, expect, it } from 'vitest';
import {
  BUNDLED_FONT_FILES,
  ROSPIN_LEGAL_IDENTITY,
  ROMANIAN_REQUIRED_CHARS,
  TEMPLATE_VERSION,
  findMissingFontGlyphs,
  formatDocumentNumber,
  formatExchangeRateMicros,
  loadBundledPdfFonts,
  parseDownloadDocumentQuery,
  parseGenerateDocumentInput,
  parseListDocumentsQuery,
  renderExpensePdfPair,
  resolveFontAssetPath,
  sanitizePdfText,
  stampVoidedWatermark,
  type RenderExpensePdfInput,
} from '@/modules/reporting/pdf';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import { extractPdfText } from './pdf-text-extract';

const DEMO_IBAN = 'RO00TEST0000000000001234';
const MASKED_DEMO_IBAN = 'RO00 **** 1234';

function buildSampleRenderInput(
  overrides: Partial<RenderExpensePdfInput> = {}
): RenderExpensePdfInput {
  return {
    expenseId: 'exp-unit-1',
    documentNumber: 'DEC-2026-000001',
    revision: 1,
    kind: DocumentRevisionKind.PRE_PAYMENT,
    statusAtGeneration: DocumentGenerationStatus.VERIFIED,
    expenseRowVersion: 4,
    expenseContentVersion: 1,
    branch: Branch.CLUJ_NAPOCA,
    project: 'ROSDC',
    authorId: 'user-vol-1',
    authorName: 'Ștefan Țăranu Împăratul',
    iban: DEMO_IBAN,
    totalMinor: 15000,
    submittedAt: new Date('2026-12-11T10:00:00.000Z'),
    approvedAt: new Date('2026-12-11T11:00:00.000Z'),
    verifiedAt: new Date('2026-12-11T12:00:00.000Z'),
    paidAt: null,
    generatedAt: new Date('2026-12-11T12:05:00.000Z'),
    generatedByName: 'Demo Financiar Cluj',
    lines: [
      {
        date: new Date('2026-12-10T00:00:00.000Z'),
        supplier: 'Papetărie Românească SRL — Iași',
        documentType: DocumentType.FISCAL_RECEIPT,
        documentNumber: 'BF-001',
        amountMinor: 4550,
      },
      {
        date: new Date('2026-12-10T00:00:00.000Z'),
        supplier: 'Școala și Transportul SA — Pitești / Constanța',
        documentType: DocumentType.INVOICE,
        documentNumber: 'FAC-002',
        amountMinor: 10450,
      },
    ],
    ...overrides,
  };
}

describe('G0-06 PDF Fonts, Numbering, Renderer, Redaction & Watermark (E05, E07, E12, E16)', () => {
  it('bundles local OFL-1.1 Noto Sans fonts + LICENSE and covers all Romanian diacritics ă â î ș ț Ș Ț', async () => {
    for (const file of Object.values(BUNDLED_FONT_FILES)) {
      expect(existsSync(resolveFontAssetPath(file))).toBe(true);
    }

    const licenseText = readFileSync(resolveFontAssetPath(BUNDLED_FONT_FILES.license), 'utf8');
    expect(licenseText).toContain('SIL OPEN FONT LICENSE Version 1.1');
    expect(existsSync(join(process.cwd(), 'assets', 'fonts', 'README.md'))).toBe(true);

    const fonts = await loadBundledPdfFonts();
    expect(
      findMissingFontGlyphs(fonts.regularFontkit, [...ROMANIAN_REQUIRED_CHARS, 'Ă', 'Â', 'Î'])
    ).toEqual([]);
    expect(
      findMissingFontGlyphs(fonts.boldFontkit, [...ROMANIAN_REQUIRED_CHARS, 'Ă', 'Â', 'Î'])
    ).toEqual([]);

    const cleaned = sanitizePdfText('Test\nlinie\tcu\x00emoji🚀și ăâîșțȘȚ', fonts.regularFontkit);
    expect(cleaned).toBe('Test linie cuemoji?și ăâîșțȘȚ');
  });

  it('formats DB-sequence document numbers deterministically as DEC-YYYY-NNNNNN', () => {
    const ts = new Date('2026-12-12T10:00:00.000Z');
    expect(formatDocumentNumber(1n, ts)).toBe('DEC-2026-000001');
    expect(formatDocumentNumber(42, ts)).toBe('DEC-2026-000042');
    expect(formatDocumentNumber(1234567n, ts)).toBe('DEC-2026-1234567');
    expect(() => formatDocumentNumber(0n, ts)).toThrow();
    expect(() => formatDocumentNumber(-5, ts)).toThrow();
  });

  it('renders full & redacted PDFs with extracted Romanian diacritics, AC-1 amounts, ROSPIN legal identity, v1 template, and strict IBAN isolation', async () => {
    const rendered = await renderExpensePdfPair(buildSampleRenderInput());

    expect(rendered.templateVersion).toBe(TEMPLATE_VERSION);
    expect(rendered.templateVersion).toBe('v1-rospin-hackathon');
    expect(rendered.fullPdfBytes.byteLength).toBeGreaterThan(1000);
    expect(rendered.redactedPdfBytes.byteLength).toBeGreaterThan(1000);
    expect(rendered.fullSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(rendered.redactedSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(rendered.fullSha256).not.toBe(rendered.redactedSha256);

    const fullExtracted = await extractPdfText(rendered.fullPdfBytes);
    const redactedExtracted = await extractPdfText(rendered.redactedPdfBytes);

    // Every required Romanian diacritic (E12) must survive embedding + ToUnicode CMap extraction
    for (const ch of ROMANIAN_REQUIRED_CHARS) {
      expect(fullExtracted.text).toContain(ch);
      expect(redactedExtracted.text).toContain(ch);
    }

    // Official ROSPIN legal identity (BP-01 / BP-06), clean v1 template, numbering, signatures, and integer RON amounts
    for (const text of [fullExtracted.text, redactedExtracted.text]) {
      expect(text).toContain(ROSPIN_LEGAL_IDENTITY);
      expect(text).toContain('Asociația Romanian Space Initiative');
      expect(text).toContain('CIF/CUI 45667935');
      expect(text).toContain('v1-rospin-hackathon');
      expect(text).not.toContain('ȘABLON PROVIZORIU');
      expect(text).not.toContain('v0-provisional-bp01');
      expect(text).not.toContain('BP-01');
      expect(text).toContain('DEC-2026-000001');
      expect(text).toContain('PRE_PAYMENT');
      expect(text).toContain('45.50 RON');
      expect(text).toContain('104.50 RON');
      expect(text).toContain('150.00 RON');
      expect(text).toContain('Papetărie Românească SRL — Iași');
      expect(text).toContain('Solicitant (Voluntar)');
      expect(text).toContain('Aprobat (Coordonator Filială)');
      expect(text).toContain('Verificat / Plată (Financiar)');
    }

    // Full variant contains full IBAN; Redacted variant contains ONLY masked IBAN and ZERO raw IBAN
    expect(fullExtracted.text).toContain(DEMO_IBAN);
    expect(redactedExtracted.text).toContain(MASKED_DEMO_IBAN);
    expect(redactedExtracted.text).not.toContain(DEMO_IBAN);
    expect(redactedExtracted.decodedStreams).not.toContain(DEMO_IBAN);
    expect(Buffer.from(rendered.redactedPdfBytes).toString('latin1')).not.toContain(DEMO_IBAN);
  });

  it('formats exchangeRateMicros deterministically and renders additive Google Form & foreign-currency fields cleanly', async () => {
    expect(formatExchangeRateMicros(4_975_000)).toBe('4.9750');
    expect(formatExchangeRateMicros(4_975_321)).toBe('4.975321');
    expect(formatExchangeRateMicros(5_000_000)).toBe('5.0000');
    expect(() => formatExchangeRateMicros(0)).toThrow();
    expect(() => formatExchangeRateMicros(-100)).toThrow();
    expect(() => formatExchangeRateMicros(4.975)).toThrow();

    const rendered = await renderExpensePdfPair(
      buildSampleRenderInput({
        project: 'ROSPIN_SAT_1',
        totalMinor: 59750,
        lines: [
          {
            date: new Date('2026-12-10T00:00:00.000Z'),
            supplier: 'ESA Store GmbH',
            supplierCui: 'DE123456789',
            description: 'Componente telemetrie ROSPIN-SAT-1 — șuruburi și cabluri',
            documentType: DocumentType.INVOICE,
            documentNumber: 'INV-2026-42',
            amountMinor: 49750,
            originalCurrency: 'EUR',
            originalAmountMinor: 10000,
            exchangeRateMicros: 4_975_000,
            exchangeRateDate: new Date('2026-12-10T00:00:00.000Z'),
            exchangeRateSource: 'BNR',
          },
          {
            date: new Date('2026-12-11T00:00:00.000Z'),
            supplier: `Papetărie ${DEMO_IBAN} SRL`,
            supplierCui: 'RO12345678',
            description: `Detaliu cu IBAN accidental ${DEMO_IBAN} în text`,
            documentType: DocumentType.FISCAL_RECEIPT,
            documentNumber: `BF-${DEMO_IBAN}`,
            amountMinor: 10000,
          },
        ],
      })
    );

    const fullCompact = (await extractPdfText(rendered.fullPdfBytes)).text.replace(/\s+/g, ' ');
    const redactedExtracted = await extractPdfText(rendered.redactedPdfBytes);
    const redactedCompact = redactedExtracted.text.replace(/\s+/g, ' ');

    for (const compact of [fullCompact, redactedCompact]) {
      expect(compact).toContain('ROSPIN-SAT-1 (ROSPIN_SAT_1)');
      expect(compact).toContain('CUI/CIF: DE123456789');
      expect(compact).toContain('CUI/CIF: RO12345678');
      expect(compact).toContain(
        'Descriere: Componente telemetrie ROSPIN-SAT-1 — șuruburi și cabluri'
      );
      expect(compact).toContain('Sumă valută: 100.00 EUR');
      expect(compact).toContain('Curs: 4.9750 RON/EUR');
      expect(compact).toContain('Data curs: 2026-12-10');
      expect(compact).toContain('Sursă: BNR');
      expect(compact).toContain('497.50 RON');
      expect(compact).toContain('597.50 RON');
    }

    expect(redactedCompact).not.toContain(DEMO_IBAN);
    expect(redactedExtracted.decodedStreams).not.toContain(DEMO_IBAN);
  });

  it('handles multi-page pagination cleanly for expenses with many lines', async () => {
    const manyLines = Array.from({ length: 42 }, (_, idx) => ({
      date: new Date('2026-12-10T00:00:00.000Z'),
      supplier: `Furnizor Lung cu Diacritice ${idx + 1} — Ștefan cel Mare și Împăratul Țării`,
      supplierCui: idx % 2 === 0 ? `RO10000${idx}` : null,
      description:
        idx % 3 === 0 ? `Descriere detaliată linie ${idx + 1} pentru proiect ROSPIN-SAT-1` : null,
      documentType: DocumentType.RECEIPT,
      documentNumber: `CH-${idx + 1}`,
      amountMinor: 1000,
    }));

    const rendered = await renderExpensePdfPair(
      buildSampleRenderInput({
        lines: manyLines,
        totalMinor: 42000,
        kind: DocumentRevisionKind.FINAL,
        statusAtGeneration: DocumentGenerationStatus.PAID,
        revision: 2,
        paidAt: new Date('2026-12-12T08:00:00.000Z'),
      })
    );

    const extracted = await extractPdfText(rendered.redactedPdfBytes);
    expect(extracted.pageCount).toBeGreaterThan(1);
    expect(extracted.text).toContain('420.00 RON');
    expect(extracted.text).toContain('FINAL');
    expect(extracted.text).toContain('Pagina 2 /');
  });

  it('stamps visible VOIDED watermark onto a copy without mutating original archived bytes', async () => {
    const rendered = await renderExpensePdfPair(buildSampleRenderInput());
    const originalCopy = new Uint8Array(rendered.fullPdfBytes);

    const voidedBytes = await stampVoidedWatermark(rendered.fullPdfBytes, {
      documentNumber: 'DEC-2026-000001',
      voidedAt: new Date('2026-12-12T09:00:00.000Z'),
      voidReason: 'EXPENSE_REJECTED_FROM_VERIFIED',
    });

    expect(rendered.fullPdfBytes).toEqual(originalCopy);
    const extracted = await extractPdfText(voidedBytes);
    expect(extracted.text).toContain('VOIDED');
    expect(extracted.text).toContain('DOCUMENT ANULAT');
    expect(extracted.text).toContain('DEC-2026-000001');
  });

  it('formats Bucharest midnight as 00:xx (never 24:xx)', async () => {
    const rendered = await renderExpensePdfPair(
      buildSampleRenderInput({
        // 22:05 UTC = 00:05 EET (Europe/Bucharest, winter) on the next calendar day
        generatedAt: new Date('2026-01-15T22:05:00.000Z'),
      })
    );

    const extracted = await extractPdfText(rendered.fullPdfBytes);
    expect(extracted.text).toContain('00:05');
    expect(extracted.text).not.toContain('24:05');
  });

  it('wraps long metadata values and VOIDED reasons instead of overflowing the page columns', async () => {
    const longUuid = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';
    const longAuthorName =
      'Demo Coordonator-Voluntar Cluj (AC-3) (seed-user-dual-cluj) — responsabil regional pentru validarea deconturilor';
    const longVoidReason = 'EXPENSE_REJECTED_FROM_VERIFIED_' + 'motiv'.repeat(40) + '_sfarsit';

    const rendered = await renderExpensePdfPair(
      buildSampleRenderInput({
        expenseId: longUuid,
        authorName: longAuthorName,
        authorId: 'seed-user-dual-cluj',
      })
    );
    const extracted = await extractPdfText(rendered.fullPdfBytes);
    const compact = extracted.text.replace(/\s+/g, ' ');

    expect(compact).toContain(longUuid);
    expect(compact).toContain(longAuthorName);
    // The full-width Solicitant row wraps at word boundaries: the tail is a separate drawn line.
    expect(
      extracted.text.split('\n').some((line) => line.includes('Demo Coordonator-Voluntar Cluj'))
    ).toBe(true);
    expect(extracted.text.split('\n').some((line) => line.includes('validarea deconturilor'))).toBe(
      true
    );

    const voided = await stampVoidedWatermark(rendered.fullPdfBytes, {
      documentNumber: 'DEC-2026-000001',
      voidedAt: new Date('2026-12-12T09:00:00.000Z'),
      voidReason: longVoidReason,
    });
    const voidedText = (await extractPdfText(voided)).text.replace(/\s+/g, ' ');
    expect(voidedText).toContain('Motiv invalidare:');
    expect(voidedText.replace(/\s+/g, '')).toContain(longVoidReason.replace(/\s+/g, ''));
  });

  it('validates request body and query parameters strictly with Zod', () => {
    expect(parseGenerateDocumentInput({ version: 3 })).toEqual({ version: 3 });

    for (const badBody of [
      {},
      { version: 0 },
      { version: -1 },
      { version: 1.5 },
      { version: 1, extra: true },
    ]) {
      expect(() => parseGenerateDocumentInput(badBody)).toThrow(AppError);
    }

    expect(parseListDocumentsQuery(new URLSearchParams())).toEqual({ current: false });
    expect(parseListDocumentsQuery(new URLSearchParams('current=true'))).toEqual({ current: true });
    expect(() => parseListDocumentsQuery(new URLSearchParams('current=yes'))).toThrow(AppError);
    expect(() => parseListDocumentsQuery(new URLSearchParams('unknown=1'))).toThrow(AppError);

    expect(parseDownloadDocumentQuery(new URLSearchParams())).toEqual({
      variant: 'redacted',
      current: false,
    });
    expect(parseDownloadDocumentQuery(new URLSearchParams('variant=full&revision=2'))).toEqual({
      variant: 'full',
      revision: 2,
      current: false,
    });

    for (const badQs of [
      'variant=raw',
      'revision=0',
      'revision=-2',
      'revision=abc',
      'revision=1.5',
      'current=1',
      'variant=full&variant=redacted',
      'variant=full&revision=2&current=true',
      'extra=foo',
    ]) {
      try {
        parseDownloadDocumentQuery(new URLSearchParams(badQs));
        expect.unreachable(`Expected query "${badQs}" to fail`);
      } catch (err) {
        expect(err).toBeInstanceOf(AppError);
        expect((err as AppError).status).toBe(400);
        expect((err as AppError).code).toBe(ERROR_CODES.INVALID_QUERY);
      }
    }
  });
});
