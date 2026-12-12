import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFiumLibrary } from '@hyzyla/pdfium';
import jpeg from 'jpeg-js';
import { degrees, PDFDocument, StandardFonts } from 'pdf-lib';
import { PNG } from 'pngjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LocalDocumentRedactor,
  LocalReceiptExtractor,
  OCR_LIMITS,
  detectPiiOnPages,
  isValidRomanianCnp,
  type PositionedWord,
} from '@/modules/ocr';
import { getEngineLoad, inspectForRedaction } from '@/modules/ocr/engine';

vi.setConfig({ testTimeout: 60_000 });

const SYNTHETIC_IBAN_GROUPED = 'RO49 TEST 0000 0000 0000 1234';
const SYNTHETIC_IBAN_COMPACT = 'RO49TEST0000000000001234';
// Fictional synthetic CNP: S=1, YY=90, MM=01, DD=01, JJ=12 (Cluj), NNN=345, check digit=7
const SYNTHETIC_CNP = '1900101123457';

const FIXTURES = join(process.cwd(), 'tests', 'fixtures', 'ocr-benchmark', 'files');
const benchmarkFixture = (name: string) => readFileSync(join(FIXTURES, name));

function word(
  text: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  source: 'PDF_TEXT' | 'OCR' = 'OCR'
): PositionedWord {
  return { text, x0, y0, x1, y1, source, confidence: source === 'OCR' ? 95 : null };
}

async function createDigitalPdfWithPii(
  options: {
    rotateDeg?: 0 | 90 | 270;
    includeMetadata?: boolean;
  } = {}
): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  if (options.includeMetadata) {
    pdf.setTitle('Secret Invoice Title RO49TEST0000000000001234');
    pdf.setAuthor('Ion Demo Author 1900101123457');
    pdf.setSubject('Confidential Receipt Metadata');
    pdf.setCreator('Custom Creator App');
    pdf.setProducer('Custom Producer Engine');
    pdf.setKeywords(['secret', 'iban', 'cnp']);
  }
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  const lines = [
    'FACTURA FISCALA',
    'Seria DEMO nr. 2026',
    'Furnizor: PAPETARIE DEMO SRL',
    'CUI: RO9999901017',
    'Data emiterii: 05.11.2026',
    `IBAN: ${SYNTHETIC_IBAN_GROUPED}`,
    `CNP delegat: ${SYNTHETIC_CNP}`,
    'Total de plata 125,00 lei',
  ];
  if (options.rotateDeg === 90) {
    page.setRotation(degrees(90));
    lines.forEach((line, idx) => {
      page.drawText(line, {
        x: 90 + idx * 28,
        y: 80,
        size: 14,
        font,
        rotate: degrees(90),
      });
    });
  } else {
    lines.forEach((line, idx) => {
      page.drawText(line, { x: 60, y: 740 - idx * 32, size: 14, font });
    });
  }
  return Buffer.from(await pdf.save());
}

async function rasterizePdfToPng(pdfBytes: Buffer): Promise<{
  png: Buffer;
  width: number;
  height: number;
  rgba: Uint8Array;
}> {
  const lib = await PDFiumLibrary.init();
  const doc = await lib.loadDocument(pdfBytes);
  try {
    const page = doc.getPage(0);
    const render = await page.render({ scale: 2.2, colorSpace: 'RGBA', render: 'bitmap' });
    page.close();
    const png = new PNG({ width: render.width, height: render.height });
    png.data = Buffer.from(render.data.buffer, render.data.byteOffset, render.data.byteLength);
    return {
      png: PNG.sync.write(png, { colorType: 2 }),
      width: render.width,
      height: render.height,
      rgba: new Uint8Array(render.data),
    };
  } finally {
    doc.destroy();
  }
}

function addPngTextChunk(pngBytes: Buffer, key: string, value: string): Buffer {
  const payload = Buffer.concat([
    Buffer.from(key, 'latin1'),
    Buffer.from([0]),
    Buffer.from(value, 'latin1'),
  ]);
  const typeAndData = Buffer.concat([Buffer.from('tEXt', 'latin1'), payload]);
  let crc = 0xffffffff;
  for (const byte of typeAndData) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(payload.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(~crc >>> 0, 0);
  const chunk = Buffer.concat([lenBuf, typeAndData, crcBuf]);
  // Insert right before IEND (last 12 bytes)
  return Buffer.concat([
    pngBytes.subarray(0, pngBytes.length - 12),
    chunk,
    pngBytes.subarray(pngBytes.length - 12),
  ]);
}

function addJpegExifHeader(jpegBytes: Buffer, orientation = 1): Buffer {
  const tag = `1201030001000000${orientation.toString(16).padStart(2, '0')}000000`;
  const exif = Buffer.from(`45786966000049492a00080000000100${tag}00000000`, 'hex');
  const app1 = Buffer.from([0xff, 0xe1, 0, exif.length + 2]);
  return Buffer.concat([jpegBytes.subarray(0, 2), app1, exif, jpegBytes.subarray(2)]);
}

async function assertZeroPdfTextLayer(pdfBytes: Buffer): Promise<void> {
  const lib = await PDFiumLibrary.init();
  const doc = await lib.loadDocument(pdfBytes);
  try {
    for (let i = 0; i < doc.getPageCount(); i += 1) {
      const page = doc.getPage(i);
      expect(page.getText().trim()).toBe('');
      for (const obj of page.objects()) {
        expect(obj.type).not.toBe('text');
      }
      page.close();
    }
  } finally {
    doc.destroy();
  }
}

async function assertZeroPiiRecovered(
  buffer: Buffer,
  mimeType: 'image/png' | 'image/jpeg' | 'application/pdf'
) {
  const rawLatin1 = buffer.toString('latin1');
  expect(rawLatin1).not.toContain(SYNTHETIC_IBAN_COMPACT);
  expect(rawLatin1).not.toContain('RO49 TEST');
  expect(rawLatin1).not.toContain(SYNTHETIC_CNP);

  if (mimeType === 'application/pdf') {
    await assertZeroPdfTextLayer(buffer);
    const reloaded = await PDFDocument.load(buffer, { updateMetadata: false });
    expect(reloaded.getTitle()).toBeUndefined();
    expect(reloaded.getAuthor()).toBeUndefined();
    expect(reloaded.getSubject()).toBeUndefined();
    expect(reloaded.getCreator()).toBeUndefined();
    expect(reloaded.getProducer()).toBeUndefined();
    expect(reloaded.getKeywords()).toBeUndefined();
    expect(rawLatin1).not.toContain('/Info');
  }

  const reRead = await inspectForRedaction(buffer, mimeType);
  const reDetected = detectPiiOnPages(
    reRead.map((p) => ({
      page: p.page,
      pdfWords: p.pdfWords,
      ocrWords: p.ocrWords,
      ocrRotationDegrees: p.ocrRotationDegrees,
    }))
  );
  expect(reDetected.detectedKinds).toEqual([]);
  expect(reDetected.boxes).toEqual([]);

  const allOcrText = reRead
    .flatMap((p) => [...p.pdfWords, ...p.ocrWords])
    .map((w) => w.text)
    .join(' ')
    .replace(/\s+/g, '');
  expect(allOcrText).not.toContain('RO49TEST');
  expect(allOcrText).not.toContain('00001234');
  expect(allOcrText).not.toContain(SYNTHETIC_CNP);
  expect(allOcrText).not.toContain('1900101');
}

afterEach(() => {
  expect(getEngineLoad()).toEqual({ active: 0, queued: 0 });
});

describe('Romanian CNP structural & checksum validation', () => {
  it('accepts valid Romanian CNPs across centuries, counties (including 70), and leap dates', () => {
    expect(isValidRomanianCnp('1900101123457')).toBe(true); // S=1, Cluj=12, check=7
    expect(isValidRomanianCnp('5000229400019')).toBe(true); // S=5, 2000-02-29 leap year, check=9
    expect(isValidRomanianCnp('2850515700013')).toBe(true); // S=2, JJ=70 (2024 code), check=3
    expect(isValidRomanianCnp('6010101401251')).toBe(true); // remainder=10 -> check digit 1
  });

  it('rejects invalid checksums, invalid dates, S=0, county 00/99, and NNN=000', () => {
    expect(isValidRomanianCnp('1900101123456')).toBe(false); // wrong checksum
    expect(isValidRomanianCnp('0900101123457')).toBe(false); // S=0 invalid
    expect(isValidRomanianCnp('1900230123454')).toBe(false); // Feb 30 invalid
    expect(isValidRomanianCnp('1000229400011')).toBe(false); // 1900 not a leap year
    expect(isValidRomanianCnp('1900101993450')).toBe(false); // county 99 invalid
    expect(isValidRomanianCnp('1900101120001')).toBe(false); // NNN=000 invalid
    expect(isValidRomanianCnp('190010112345')).toBe(false); // 12 digits
  });
});

describe('detectPiiOnPages bounding-box detector', () => {
  it('detects compact, prefixed, spaced, hyphenated, and wrapped IBANs plus CNPs with accurate boxes', () => {
    const words: PositionedWord[] = [
      word('IBAN:', 0.05, 0.1, 0.12, 0.13),
      word('RO49', 0.13, 0.1, 0.2, 0.13),
      word('TEST', 0.21, 0.1, 0.27, 0.13),
      word('0000', 0.28, 0.1, 0.34, 0.13),
      word('0000', 0.35, 0.1, 0.41, 0.13),
      word('0000', 0.42, 0.1, 0.48, 0.13),
      word('1234', 0.49, 0.1, 0.55, 0.13),
      word('CNP:', 0.05, 0.2, 0.11, 0.23),
      word('190', 0.12, 0.2, 0.17, 0.23),
      word('0101', 0.18, 0.2, 0.24, 0.23),
      word('123457', 0.25, 0.2, 0.34, 0.23),
      // Line-wrapped foreign valid MOD-97 IBAN
      word('DE75', 0.05, 0.3, 0.11, 0.33),
      word('5121', 0.12, 0.3, 0.18, 0.33),
      word('0800', 0.19, 0.3, 0.25, 0.33),
      word('1245', 0.05, 0.34, 0.11, 0.37),
      word('1261', 0.12, 0.34, 0.18, 0.37),
      word('99', 0.19, 0.34, 0.22, 0.37),
    ];
    const result = detectPiiOnPages([{ page: 1, pdfWords: [], ocrWords: words }]);
    expect(result.detectedKinds).toEqual(['IBAN', 'CNP']);
    expect(result.boxes).toHaveLength(4);
    expect(result.boxes[0]).toMatchObject({ kind: 'IBAN', x0: 0.13, x1: 0.55 });
    expect(result.boxes[3]).toMatchObject({ kind: 'CNP', x0: 0.12, x1: 0.34 });
  });

  it('ignores non-PII tax codes, invoice numbers, barcodes, and invalid checksums (E06)', () => {
    const words: PositionedWord[] = [
      word('CUI:', 0.05, 0.1, 0.1, 0.13),
      word('RO9999901017', 0.11, 0.1, 0.25, 0.13),
      word('VAT:', 0.05, 0.15, 0.1, 0.18),
      word('DE123456789', 0.11, 0.15, 0.25, 0.18),
      word('BARCODE:', 0.05, 0.2, 0.14, 0.23),
      word('5940001000001', 0.15, 0.2, 0.3, 0.23),
      word('CARD:', 0.05, 0.25, 0.11, 0.28),
      word('1234567890123456', 0.12, 0.25, 0.32, 0.28),
      word('BADCNP:', 0.05, 0.3, 0.14, 0.33),
      word('1900101123456', 0.15, 0.3, 0.3, 0.33),
    ];
    const result = detectPiiOnPages([{ page: 1, pdfWords: [], ocrWords: words }]);
    expect(result.detectedKinds).toEqual([]);
    expect(result.boxes).toEqual([]);
  });

  it('unrotates OCR bounding boxes from 90-degree sideways recognition frames', () => {
    const words: PositionedWord[] = [word(SYNTHETIC_CNP, 0.1, 0.8, 0.4, 0.9)];
    const result = detectPiiOnPages([
      { page: 1, pdfWords: [], ocrWords: words, ocrRotationDegrees: 90 },
    ]);
    expect(result.detectedKinds).toEqual(['CNP']);
    expect(result.boxes[0]!.x0).toBeCloseTo(0.8, 5);
    expect(result.boxes[0]!.x1).toBeCloseTo(0.9, 5);
    expect(result.boxes[0]!.y0).toBeCloseTo(0.6, 5);
    expect(result.boxes[0]!.y1).toBeCloseTo(0.9, 5);
  });
});

describe('LocalDocumentRedactor irreversible redaction across PNG, JPEG, digital PDF & scanned PDF', () => {
  const redactor = new LocalDocumentRedactor();
  const extractor = new LocalReceiptExtractor({
    flags: { OCR_ENABLED: true, PDF_EXTRACTION_ENABLED: true },
    now: () => new Date('2026-12-12T12:00:00Z'),
  });

  it('irreversibly redacts IBAN + CNP from PNG, strips tEXt metadata, and preserves receipt fields', async () => {
    const basePdf = await createDigitalPdfWithPii();
    const { png } = await rasterizePdfToPng(basePdf);
    const dirtyPng = addPngTextChunk(png, 'Author', `Leaked ${SYNTHETIC_IBAN_COMPACT}`);

    const result = await redactor.redact(dirtyPng, 'image/png');
    expect(result.status).toBe('REDACTED');
    if (result.status !== 'REDACTED') throw new Error('Expected REDACTED');
    expect(result.detectedKinds).toEqual(['IBAN', 'CNP']);
    expect(result.pageCount).toBe(1);
    expect(result.mimeType).toBe('image/png');

    await assertZeroPiiRecovered(result.redactedBuffer, 'image/png');

    const extracted = await extractor.extract(result.redactedBuffer, 'image/png');
    expect(extracted.amountMinor).toBe(12500);
    expect(extracted.documentDate).toBe('2026-11-05');
  });

  it('irreversibly redacts IBAN + CNP from JPEG and strips EXIF metadata', async () => {
    const basePdf = await createDigitalPdfWithPii();
    const { width, height, rgba } = await rasterizePdfToPng(basePdf);
    const rawJpeg = Buffer.from(jpeg.encode({ width, height, data: rgba }, 92).data);
    const dirtyJpeg = addJpegExifHeader(rawJpeg, 1);

    const result = await redactor.redact(dirtyJpeg, 'image/jpeg');
    expect(result.status).toBe('REDACTED');
    if (result.status !== 'REDACTED') throw new Error('Expected REDACTED');
    expect(result.detectedKinds).toEqual(['IBAN', 'CNP']);
    expect(result.redactedBuffer.toString('latin1')).not.toContain('Exif');

    await assertZeroPiiRecovered(result.redactedBuffer, 'image/jpeg');

    const extracted = await extractor.extract(result.redactedBuffer, 'image/jpeg');
    expect(extracted.amountMinor).toBe(12500);
  });

  it('correctly handles EXIF-rotated (orientation 6) JPEG and pixel-rotated (90 deg) PNG', async () => {
    const basePdf = await createDigitalPdfWithPii();
    const { width, height, rgba } = await rasterizePdfToPng(basePdf);
    // Rotate RGBA 270 deg CW (90 deg CCW) so EXIF orientation=6 (90 deg CW) brings it upright.
    const rotated = new Uint8Array(rgba.length);
    const rW = height;
    const rH = width;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const tx = y;
        const ty = width - 1 - x;
        const src = (y * width + x) * 4;
        const dst = (ty * rW + tx) * 4;
        rotated[dst] = rgba[src]!;
        rotated[dst + 1] = rgba[src + 1]!;
        rotated[dst + 2] = rgba[src + 2]!;
        rotated[dst + 3] = rgba[src + 3]!;
      }
    }

    // 1. EXIF orientation=6 JPEG
    const rawRotJpeg = Buffer.from(jpeg.encode({ width: rW, height: rH, data: rotated }, 92).data);
    const exif6Jpeg = addJpegExifHeader(rawRotJpeg, 6);
    const jpegRes = await redactor.redact(exif6Jpeg, 'image/jpeg');
    expect(jpegRes.status).toBe('REDACTED');
    if (jpegRes.status !== 'REDACTED') throw new Error('Expected REDACTED');
    expect(jpegRes.detectedKinds).toEqual(['IBAN', 'CNP']);
    expect(jpegRes.redactedBuffer.toString('latin1')).not.toContain('Exif');
    await assertZeroPiiRecovered(jpegRes.redactedBuffer, 'image/jpeg');

    // 2. Sideways pixel-rotated PNG (no EXIF)
    const rotPngObj = new PNG({ width: rW, height: rH });
    rotPngObj.data = Buffer.from(rotated.buffer, rotated.byteOffset, rotated.byteLength);
    const rotPng = PNG.sync.write(rotPngObj, { colorType: 2 });
    const pngRes = await redactor.redact(rotPng, 'image/png');
    expect(pngRes.status).toBe('REDACTED');
    if (pngRes.status !== 'REDACTED') throw new Error('Expected REDACTED');
    expect(pngRes.detectedKinds).toEqual(['IBAN', 'CNP']);
    await assertZeroPiiRecovered(pngRes.redactedBuffer, 'image/png');
  });

  it('irreversibly redacts rotated digital PDF, removes ALL selectable text layer, and scrubs metadata', async () => {
    const digitalPdf = await createDigitalPdfWithPii({ rotateDeg: 90, includeMetadata: true });
    const result = await redactor.redact(digitalPdf, 'application/pdf');
    expect(result.status).toBe('REDACTED');
    if (result.status !== 'REDACTED') throw new Error('Expected REDACTED');
    expect(result.detectedKinds).toEqual(['IBAN', 'CNP']);
    expect(result.mimeType).toBe('application/pdf');

    await assertZeroPiiRecovered(result.redactedBuffer, 'application/pdf');

    const extracted = await extractor.extract(result.redactedBuffer, 'application/pdf');
    expect(extracted.amountMinor).toBe(12500);
  });

  it('irreversibly redacts scanned PDF (image-only PDF) with zero recoverable IBAN/CNP', async () => {
    const basePdf = await createDigitalPdfWithPii({ includeMetadata: true });
    const { png, width, height } = await rasterizePdfToPng(basePdf);
    const scannedPdf = await PDFDocument.create();
    scannedPdf.setTitle('Scan Title');
    scannedPdf.setAuthor('Scan Author');
    const embedded = await scannedPdf.embedPng(png);
    const page = scannedPdf.addPage([width * 0.5, height * 0.5]);
    page.drawImage(embedded, { x: 0, y: 0, width: width * 0.5, height: height * 0.5 });
    const scanBytes = Buffer.from(await scannedPdf.save());

    const result = await redactor.redact(scanBytes, 'application/pdf');
    expect(result.status).toBe('REDACTED');
    if (result.status !== 'REDACTED') throw new Error('Expected REDACTED');
    expect(result.detectedKinds).toEqual(['IBAN', 'CNP']);

    await assertZeroPiiRecovered(result.redactedBuffer, 'application/pdf');
  });

  it('redacts benchmark receipts containing synthetic IBANs without leaking IBAN chars', async () => {
    const dev19 = benchmarkFixture('dev-19-clear.jpg');
    const res = await redactor.redact(dev19, 'image/jpeg');
    expect(res.status).toBe('REDACTED');
    if (res.status !== 'REDACTED') throw new Error('Expected REDACTED');
    expect(res.detectedKinds).toEqual(['IBAN']);
    await assertZeroPiiRecovered(res.redactedBuffer, 'image/jpeg');
    const extracted = await extractor.extract(res.redactedBuffer, 'image/jpeg');
    expect(extracted.amountMinor).toBe(14520);
  });

  it('returns NONE when a document contains zero IBANs or CNPs', async () => {
    const cleanPng = benchmarkFixture('dev-01-clear.png');
    const res = await redactor.redact(cleanPng, 'image/png');
    expect(res).toEqual({ status: 'NONE', detectedKinds: [], pageCount: 1 });
  });

  it('fails closed on corrupt files, encrypted PDFs, page-limit overflow, and timeouts', async () => {
    const corruptPng = Buffer.from(benchmarkFixture('dev-01-clear.png').subarray(0, 500));
    await expect(redactor.redact(corruptPng, 'image/png')).rejects.toMatchObject({
      code: 'CORRUPT_FILE',
    });

    const encryptedPdf = Buffer.from(
      `%PDF-1.4
1 0 obj <</Type/Catalog/Pages 2 0 R>> endobj
2 0 obj <</Type/Pages/Kids[3 0 R]/Count 1>> endobj
3 0 obj <</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>> endobj
4 0 obj <</Filter/Standard/V 2/R 3/Length 128/P -44/O<${'11'.repeat(32)}>/U<${'22'.repeat(32)}>>> endobj
trailer <</Root 1 0 R/Encrypt 4 0 R/ID[<${'33'.repeat(16)}><${'33'.repeat(16)}>]/Size 5>>
%%EOF`
    );
    await expect(redactor.redact(encryptedPdf, 'application/pdf')).rejects.toMatchObject({
      code: 'ENCRYPTED_PDF',
    });

    const overflowPdf = await PDFDocument.create();
    for (let i = 0; i <= OCR_LIMITS.maxOcrPages; i += 1) overflowPdf.addPage([200, 200]);
    await expect(
      redactor.redact(Buffer.from(await overflowPdf.save()), 'application/pdf')
    ).rejects.toMatchObject({ code: 'TOO_MANY_PAGES' });

    await expect(
      redactor.redact(benchmarkFixture('dev-19-clear.jpg'), 'image/jpeg', { timeoutMs: 250 })
    ).rejects.toMatchObject({ code: 'OCR_TIMEOUT' });
  });
});
