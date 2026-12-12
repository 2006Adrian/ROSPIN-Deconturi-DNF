import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { degrees, PDFDocument, rgb } from 'pdf-lib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DECODER_LIMITS, LocalReceiptImageDecoder } from '@/modules/ocr';
import { getEngineLoad, type GrayscalePage } from '@/modules/ocr/engine';

vi.setConfig({ testTimeout: 60_000 });

/** The port of #22 (src/modules/duplicates/perceptual-hash.ts), copied until both are merged. */
interface ReceiptImageDecoder {
  readonly version: string;
  decode(
    file: Uint8Array,
    mimeType: string
  ): Promise<
    readonly { readonly width: number; readonly height: number; readonly data: Uint8Array }[]
  >;
}
const decoder: ReceiptImageDecoder = new LocalReceiptImageDecoder();

const fixture = (file: string) =>
  readFileSync(join(process.cwd(), 'tests', 'fixtures', 'ocr-benchmark', 'files', file));

type Area = readonly [x0: number, y0: number, x1: number, y1: number];
const TOP_LEFT: Area = [0.05, 0.05, 0.4, 0.4];
const TOP_RIGHT: Area = [0.6, 0.05, 0.95, 0.4];
const BOTTOM_RIGHT: Area = [0.6, 0.6, 0.95, 0.95];

/** Average brightness of a part of the page, given in fractions of its size. */
function brightness({ width, height, data }: GrayscalePage, [x0, y0, x1, y1]: Area): number {
  let sum = 0;
  let count = 0;
  for (let y = Math.floor(y0 * height); y < y1 * height; y += 1) {
    for (let x = Math.floor(x0 * width); x < x1 * width; x += 1) {
      sum += data[y * width + x]!;
      count += 1;
    }
  }
  return sum / count;
}

function expectValid(page: GrayscalePage): void {
  expect(page.data).toBeInstanceOf(Uint8Array);
  expect(page.data.length).toBe(page.width * page.height);
  // One percent of tolerance for rounding each side.
  expect(page.width * page.height).toBeLessThanOrEqual(DECODER_LIMITS.maxOutputPixels * 1.01);
}

/** Pages whose upper left quarter is black, seen without rotation. */
async function markedPdf(pageCount: number, rotation = 0): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  for (let i = 0; i < pageCount; i += 1) {
    const page = pdf.addPage([200, 400]);
    page.drawRectangle({ x: 0, y: 200, width: 100, height: 200, color: rgb(0, 0, 0) });
    page.setRotation(degrees(rotation));
  }
  return Buffer.from(await pdf.save());
}

/** Adds an EXIF block with only the orientation tag. */
function withOrientation(jpeg: Buffer, orientation: number): Buffer {
  const tag = `1201030001000000${orientation.toString(16).padStart(2, '0')}000000`;
  const exif = Buffer.from(`45786966000049492a00080000000100${tag}00000000`, 'hex');
  const header = Buffer.from([0xff, 0xe1, 0, exif.length + 2]);
  return Buffer.concat([jpeg.subarray(0, 2), header, exif, jpeg.subarray(2)]);
}

/** A PNG with one row of RGBA pixels. */
function pngRow(pixels: readonly number[]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    let crc = 0xffffffff;
    for (const byte of body) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
    const frame = Buffer.alloc(8);
    frame.writeUInt32BE(data.length, 0);
    frame.writeUInt32BE(~crc >>> 0, 4);
    return Buffer.concat([frame.subarray(0, 4), body, frame.subarray(4)]);
  };
  const header = Buffer.from([0, 0, 0, pixels.length / 4, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.from([0, ...pixels]))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

afterEach(() => {
  expect(getEngineLoad()).toEqual({ active: 0, queued: 0 });
});

describe('LocalReceiptImageDecoder', () => {
  it('has a version that fits the stored hash key', () => {
    expect(decoder.version).toMatch(/^[A-Za-z0-9._:+-]{1,40}$/);
  });

  it.each([
    ['PNG', 'dev-01-clear.png', 'image/png'],
    ['JPEG', 'dev-02-clear.jpg', 'image/jpeg'],
    ['scanned PDF', 'dev-17-scanned-pdf.pdf', 'application/pdf'],
  ])('decodes a %s to one page, always in the same way', async (_case, file, mimeType) => {
    const pages = await decoder.decode(fixture(file), mimeType);
    expect(pages).toHaveLength(1);
    expectValid(pages[0]!);
    const average = brightness(pages[0]!, [0, 0, 1, 1]);
    expect(average).toBeGreaterThan(100);
    expect(average).toBeLessThan(254);
    const again = await decoder.decode(fixture(file), mimeType);
    expect(Buffer.compare(again[0]!.data, pages[0]!.data)).toBe(0);
  });

  it('returns PDF pages on a white background, with their rotation applied', async () => {
    const [upright] = await decoder.decode(await markedPdf(1), 'application/pdf');
    expectValid(upright!);
    expect(upright!.height).toBeGreaterThan(upright!.width);
    expect(brightness(upright!, TOP_LEFT)).toBeLessThan(5);
    expect(brightness(upright!, BOTTOM_RIGHT)).toBe(255);

    const [turned] = await decoder.decode(await markedPdf(1, 90), 'application/pdf');
    expect(turned!.width).toBeGreaterThan(turned!.height);
    expect(brightness(turned!, TOP_RIGHT)).toBeLessThan(5);
    expect(brightness(turned!, TOP_LEFT)).toBe(255);
  });

  it('stops after the maximum number of pages', async () => {
    const pdf = await markedPdf(DECODER_LIMITS.maxPages + 3);
    expect(await decoder.decode(pdf, 'application/pdf')).toHaveLength(DECODER_LIMITS.maxPages);
  });

  it('applies the EXIF orientation of a JPEG', async () => {
    const decode = async (orientation: number) => {
      const jpeg = withOrientation(fixture('dev-02-clear.jpg'), orientation);
      return (await decoder.decode(jpeg, 'image/jpeg'))[0]!;
    };
    const plain = await decode(1);
    const half = await decode(3);
    const quarter = await decode(6);
    expect([half.width, half.height]).toEqual([plain.width, plain.height]);
    expect([quarter.width, quarter.height]).toEqual([plain.height, plain.width]);

    const last = { x: plain.width - 1, y: plain.height - 1 };
    // Average difference from the upright page, given where each upright pixel should have moved to.
    const difference = (
      page: GrayscalePage,
      target: (x: number, y: number) => [number, number]
    ) => {
      let sum = 0;
      for (let y = 0; y <= last.y; y += 1) {
        for (let x = 0; x <= last.x; x += 1) {
          const [tx, ty] = target(x, y);
          sum += Math.abs(page.data[ty * page.width + tx]! - plain.data[y * plain.width + x]!);
        }
      }
      return sum / plain.data.length;
    };
    const clockwise = difference(quarter, (x, y) => [last.y - y, x]);
    const counterclockwise = difference(quarter, (x, y) => [y, last.x - x]);
    expect(clockwise).toBeLessThan(counterclockwise / 3);
    expect(difference(half, (x, y) => [last.x - x, last.y - y])).toBeLessThan(
      difference(half, (x, y) => [x, y]) / 3
    );
  });

  it('shows transparent pixels as white', async () => {
    const [page] = await decoder.decode(pngRow([0, 0, 0, 0, 0, 0, 0, 255]), 'image/png');
    expect([...page!.data]).toEqual([255, 0]);
  });

  it.each([
    ['an unsupported type', Buffer.from('GIF89a'), 'image/gif', 'UNSUPPORTED_FILE_TYPE'],
    [
      'a truncated image',
      fixture('dev-01-clear.png').subarray(0, 2000),
      'image/png',
      'CORRUPT_FILE',
    ],
    ['a damaged PDF', Buffer.from('%PDF-1.7 not really'), 'application/pdf', 'CORRUPT_FILE'],
  ])('refuses %s', async (_case, file, mimeType, code) => {
    await expect(decoder.decode(file, mimeType)).rejects.toMatchObject({ name: 'OcrError', code });
  });

  it('refuses an image over the decoded size limit', async () => {
    const png = Buffer.from(fixture('dev-01-clear.png'));
    png.writeUInt32BE(5000, 16);
    png.writeUInt32BE(5000, 20);
    await expect(decoder.decode(png, 'image/png')).rejects.toMatchObject({
      code: 'IMAGE_TOO_LARGE',
    });
  });

  it('stops when the time is up', async () => {
    const hurried = new LocalReceiptImageDecoder({ timeoutMs: 1 });
    const attempt = hurried.decode(fixture('dev-01-clear.png'), 'image/png');
    await expect(attempt).rejects.toMatchObject({ code: 'OCR_TIMEOUT' });
  });
});
