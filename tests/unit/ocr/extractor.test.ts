import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { degrees, PDFDocument, StandardFonts, setCharacterSpacing } from 'pdf-lib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LocalReceiptExtractor,
  type LocalReceiptExtractorOptions,
  OCR_LIMITS,
  receiptExtractionV2Schema,
} from '@/modules/ocr';
import { getEngineLoad } from '@/modules/ocr/engine';

vi.setConfig({ testTimeout: 60_000 });

const FIXTURES = join(process.cwd(), 'tests', 'fixtures', 'ocr-benchmark');
const fixture = (file: string) => readFileSync(join(FIXTURES, 'files', file));
const labels = JSON.parse(readFileSync(join(FIXTURES, 'labels.json'), 'utf8')) as {
  id: string;
  file: string;
  mimeType: string;
  truth: Record<string, unknown>;
}[];

function extractor(options: Partial<LocalReceiptExtractorOptions> = {}) {
  return new LocalReceiptExtractor({
    flags: { OCR_ENABLED: true, PDF_EXTRACTION_ENABLED: true },
    now: () => new Date('2026-12-12T12:00:00Z'),
    ...options,
  });
}

async function pdfWithPages(texts: string[]): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const text of texts)
    pdf.addPage([595, 842]).drawText(text, { x: 50, y: 700, size: 12, font });
  return Buffer.from(await pdf.save());
}

/** A real PNG whose header claims another size; it must be refused before decoding. */
function pngClaiming(width: number, height: number): Buffer {
  const bytes = Buffer.from(fixture('dev-01-clear.png'));
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

afterEach(() => {
  expect(getEngineLoad()).toEqual({ active: 0, queued: 0 });
});

describe('documents', () => {
  it.each([
    ['a PNG receipt', 'dev-01'],
    ['a JPEG photographed sideways', 'dev-06'],
    ['a digital PDF invoice', 'dev-14'],
    ['a scanned PDF invoice', 'dev-17'],
  ])('reads %s', async (_case, id) => {
    const label = labels.find((l) => l.id === id);
    if (!label) throw new Error(`Missing fixture ${id}`);
    const result = await extractor().extract(fixture(label.file), label.mimeType);
    expect({ ...result, supplier: null }).toMatchObject({ ...label.truth, supplier: null });
    expect(result.evidence.amountMinor?.[0]).toMatchObject({ page: 1 });
    expect(receiptExtractionV2Schema.parse(result)).toEqual(result);
    // The invoices carry a synthetic IBAN.
    expect(JSON.stringify(result)).not.toMatch(/TEST|0000 0000/);
  });

  it('keeps numbers whole when characters are widely spaced, as in monospaced fonts', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const sheet = pdf.addPage([595, 842]);
    sheet.pushOperators(setCharacterSpacing(4));
    ['FACTURA nr. 7', 'Data: 05.11.2026', 'Total de plata 1.111,11 lei'].forEach((line, row) => {
      sheet.drawText(line, { x: 50, y: 700 - row * 20, size: 11, font });
    });
    const result = await extractor().extract(Buffer.from(await pdf.save()), 'application/pdf');
    expect(result).toMatchObject({ documentDate: '2026-11-05', amountMinor: 111111 });
  });

  it('returns empty fields for a page with nothing on it', async () => {
    const result = await extractor().extract(await pdfWithPages(['']), 'application/pdf');
    expect(result).toMatchObject({ amountMinor: null, warnings: ['NO_TEXT_FOUND'] });
  });

  it('extracts advisory supplierCui, detectedCurrency, and foreignAmountMinor from foreign-currency PDFs without filling amountMinor', async () => {
    const dev20 = await extractor().extract(
      fixture('dev-20-foreign-currency.pdf'),
      'application/pdf'
    );
    expect(dev20).toMatchObject({
      amountMinor: null,
      detectedCurrency: 'EUR',
      foreignAmountMinor: 10000,
      supplierCui: 'RO9999901041',
    });
    expect(dev20.warnings).toContain('AMOUNT_FOREIGN_CURRENCY');
  });

  it.each([90, 270])(
    'extracts text cleanly from a %d-degree rotated non-square digital PDF',
    async (angle) => {
      const pdf = await PDFDocument.create();
      const font = await pdf.embedFont(StandardFonts.Helvetica);
      const sheet = pdf.addPage([400, 800]);
      sheet.setRotation(degrees(angle));
      const lines = [
        'FACTURA nr. 99',
        'Furnizor: PAPETARIE DEMO SRL',
        'Data: 05.11.2026',
        'Total de plata 125,00 lei',
      ];
      lines.forEach((line, row) => {
        if (angle === 90) {
          // 90° CW: visual top-to-bottom runs along +x; visual left-to-right runs along +y.
          sheet.drawText(line, {
            x: 60 + row * 24,
            y: 80,
            size: 12,
            font,
            rotate: degrees(90),
          });
        } else {
          // 270° CW (90° CCW): visual top-to-bottom runs along -x; visual left-to-right runs along -y.
          sheet.drawText(line, {
            x: 340 - row * 24,
            y: 720,
            size: 12,
            font,
            rotate: degrees(-90),
          });
        }
      });
      const result = await extractor().extract(Buffer.from(await pdf.save()), 'application/pdf');
      expect(result).toMatchObject({
        documentType: 'INVOICE',
        documentNumber: '99',
        documentDate: '2026-11-05',
        amountMinor: 12500,
      });
    }
  );

  it('rejects impossible calendar dates in receiptExtractionV2Schema', () => {
    expect(
      receiptExtractionV2Schema.safeParse({
        supplier: null,
        documentDate: '2026-02-30',
        documentType: null,
        documentNumber: null,
        amountMinor: null,
        beneficiaryCui: null,
        warnings: [],
        evidence: {},
        engineVersion: 'e1',
        parserVersion: 'p1',
      }).success
    ).toBe(false);
  });
});

describe('feature flags', () => {
  it.each([
    ['an image without OCR_ENABLED', 'dev-01-clear.png', 'image/png', false, true],
    [
      'a PDF without PDF_EXTRACTION_ENABLED',
      'dev-14-digital-pdf.pdf',
      'application/pdf',
      true,
      false,
    ],
    ['a scanned PDF without OCR_ENABLED', 'dev-17-scanned-pdf.pdf', 'application/pdf', false, true],
  ])('refuses %s', async (_case, file, mimeType, OCR_ENABLED, PDF_EXTRACTION_ENABLED) => {
    const disabled = extractor({ flags: { OCR_ENABLED, PDF_EXTRACTION_ENABLED } });
    await expect(disabled.extract(fixture(file), mimeType)).rejects.toMatchObject({
      code: 'OCR_DISABLED',
      httpStatus: 403,
    });
  });

  it('reads a digital PDF without OCR_ENABLED', async () => {
    const textOnly = extractor({ flags: { OCR_ENABLED: false, PDF_EXTRACTION_ENABLED: true } });
    const result = await textOnly.extract(fixture('dev-14-digital-pdf.pdf'), 'application/pdf');
    expect(result.amountMinor).toBe(127050);
  });
});

describe('files that cannot be processed', () => {
  const jpeg = fixture('dev-02-clear.jpg');
  const png = fixture('dev-01-clear.png');
  const encryptedPdf = Buffer.from(
    `%PDF-1.4
1 0 obj <</Type/Catalog/Pages 2 0 R>> endobj
2 0 obj <</Type/Pages/Kids[3 0 R]/Count 1>> endobj
3 0 obj <</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>> endobj
4 0 obj <</Filter/Standard/V 2/R 3/Length 128/P -44/O<${'11'.repeat(32)}>/U<${'22'.repeat(32)}>>> endobj
trailer <</Root 1 0 R/Encrypt 4 0 R/ID[<${'33'.repeat(16)}><${'33'.repeat(16)}>]/Size 5>>
%%EOF`
  );

  it.each([
    ['another file type', Buffer.from('GIF89a'), 'image/gif', 'UNSUPPORTED_FILE_TYPE'],
    ['content that is not of the declared type', png, 'image/jpeg', 'CORRUPT_FILE'],
    ['an empty file', Buffer.alloc(0), 'image/png', 'CORRUPT_FILE'],
    ['a file over 10 MB', Buffer.alloc(OCR_LIMITS.maxFileBytes + 1), 'image/png', 'FILE_TOO_LARGE'],
    ['a truncated PNG', png.subarray(0, 2000), 'image/png', 'CORRUPT_FILE'],
    ['a truncated JPEG header', jpeg.subarray(0, 100), 'image/jpeg', 'CORRUPT_FILE'],
    [
      'a JPEG with an invalid zero segment length',
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
      'image/jpeg',
      'CORRUPT_FILE',
    ],
    ['a damaged PDF', Buffer.from('%PDF-1.7 not really'), 'application/pdf', 'CORRUPT_FILE'],
    ['a password-protected PDF', encryptedPdf, 'application/pdf', 'ENCRYPTED_PDF'],
    ['an image over 12 MP', pngClaiming(5000, 5000), 'image/png', 'IMAGE_TOO_LARGE'],
  ])('refuses %s', async (_case, file, mimeType, code) => {
    await expect(extractor().extract(file, mimeType)).rejects.toMatchObject({
      name: 'OcrError',
      code,
      message: `Receipt extraction failed: ${code}`,
    });
  });

  it('refuses more scanned pages than the OCR limit', async () => {
    const scan = await pdfWithPages(Array(OCR_LIMITS.maxOcrPages + 1).fill(''));
    await expect(extractor().extract(scan, 'application/pdf')).rejects.toMatchObject({
      code: 'TOO_MANY_PAGES',
      httpStatus: 422,
    });
  });

  it('allows more digital pages than scanned ones, up to their own limit', async () => {
    const pages = (count: number) =>
      pdfWithPages(Array(count).fill('Pagina demonstrativa fictiva'));
    const longPdf = await pages(OCR_LIMITS.maxOcrPages + 1);
    await expect(extractor().extract(longPdf, 'application/pdf')).resolves.toBeDefined();
    const tooLong = await pages(OCR_LIMITS.maxTextPages + 1);
    await expect(extractor().extract(tooLong, 'application/pdf')).rejects.toMatchObject({
      code: 'TOO_MANY_PAGES',
    });
  });
});

describe('time and load limits', () => {
  it('stops all work when the time is up', async () => {
    const start = Date.now();
    const slow = extractor({ timeoutMs: 700 });
    await expect(slow.extract(fixture('dev-19-clear.jpg'), 'image/jpeg')).rejects.toMatchObject({
      code: 'OCR_TIMEOUT',
      httpStatus: 504,
    });
    expect(Date.now() - start).toBeLessThan(3000);

    // Both the engine thread and the Tesseract thread it started must be gone, not just abandoned.
    const before = process.cpuUsage();
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const { user, system } = process.cpuUsage(before);
    expect((user + system) / 1000).toBeLessThan(400);
  });

  it('works again after a timeout', async () => {
    const result = await extractor().extract(fixture('dev-01-clear.png'), 'image/png');
    expect(result.amountMinor).toBe(4550);
  });

  it('runs at most two documents at a time and refuses when the queue is full', async () => {
    const file = fixture('dev-14-digital-pdf.pdf');
    const capacity = OCR_LIMITS.maxWorkers + OCR_LIMITS.maxQueued;
    const jobs = Array.from({ length: capacity }, () =>
      extractor().extract(file, 'application/pdf')
    );
    expect(getEngineLoad()).toEqual({
      active: OCR_LIMITS.maxWorkers,
      queued: OCR_LIMITS.maxQueued,
    });
    await expect(extractor().extract(file, 'application/pdf')).rejects.toMatchObject({
      code: 'OCR_BUSY',
      httpStatus: 503,
    });
    const results = await Promise.all(jobs);
    expect(results.map((r) => r.amountMinor)).toEqual(Array(capacity).fill(127050));
  });

  it('counts the time spent in the queue', async () => {
    const scan = fixture('dev-19-clear.jpg');
    const running = [1, 2].map(() => extractor().extract(scan, 'image/jpeg'));
    const waiting = extractor({ timeoutMs: 50 }).extract(scan, 'image/jpeg');
    await expect(waiting).rejects.toMatchObject({ code: 'OCR_TIMEOUT' });
    await Promise.all(running);
  });
});
