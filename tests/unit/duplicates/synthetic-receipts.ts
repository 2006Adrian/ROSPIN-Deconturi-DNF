/**
 * Deterministic synthetic receipt images for measuring the perceptual hash (#22 / DUP-01).
 *
 * Everything is fictional and generated in memory: no real document, no binary fixture, no image library.
 * The "re-encoding" below applies the lossy step of baseline JPEG (8x8 DCT + quantisation of luminance);
 * it is NOT a full codec and it does not simulate camera optics, paper folds or perspective.
 */

import type { GrayscaleImage } from '@/modules/duplicates/perceptual-hash';

/** 5x7 bitmap font, one 5-bit row per entry. */
const FONT: Record<string, readonly number[]> = {
  A: [14, 17, 17, 31, 17, 17, 17],
  B: [30, 17, 17, 30, 17, 17, 30],
  C: [14, 17, 16, 16, 16, 17, 14],
  D: [30, 17, 17, 17, 17, 17, 30],
  E: [31, 16, 16, 30, 16, 16, 31],
  F: [31, 16, 16, 30, 16, 16, 16],
  G: [14, 17, 16, 23, 17, 17, 15],
  H: [17, 17, 17, 31, 17, 17, 17],
  I: [14, 4, 4, 4, 4, 4, 14],
  J: [7, 2, 2, 2, 2, 18, 12],
  K: [17, 18, 20, 24, 20, 18, 17],
  L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17],
  N: [17, 17, 25, 21, 19, 17, 17],
  O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16],
  Q: [14, 17, 17, 17, 21, 18, 13],
  R: [30, 17, 17, 30, 20, 18, 17],
  S: [15, 16, 16, 14, 1, 1, 30],
  T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14],
  V: [17, 17, 17, 17, 17, 10, 4],
  W: [17, 17, 17, 21, 21, 21, 10],
  X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 10, 4, 4, 4, 4],
  Z: [31, 1, 2, 4, 8, 16, 31],
  '0': [14, 17, 19, 21, 25, 17, 14],
  '1': [4, 12, 4, 4, 4, 4, 14],
  '2': [14, 17, 1, 2, 4, 8, 31],
  '3': [31, 2, 4, 2, 1, 17, 14],
  '4': [2, 6, 10, 18, 31, 2, 2],
  '5': [31, 16, 30, 1, 1, 17, 14],
  '6': [6, 8, 16, 30, 17, 17, 14],
  '7': [31, 1, 2, 4, 8, 8, 8],
  '8': [14, 17, 17, 14, 17, 17, 14],
  '9': [14, 17, 17, 15, 1, 2, 12],
  '.': [0, 0, 0, 0, 0, 12, 12],
  ':': [0, 12, 12, 0, 12, 12, 0],
  '-': [0, 0, 0, 31, 0, 0, 0],
};

const PAPER = 238;
const INK = 28;

/** mulberry32: small seeded PRNG so every run measures exactly the same corpus. */
export function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

export function mapPixels(
  image: GrayscaleImage,
  fn: (value: number, x: number, y: number) => number
): GrayscaleImage {
  const data = new Uint8Array(image.data.length);
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const i = y * image.width + x;
      data[i] = clampByte(fn(image.data[i]!, x, y));
    }
  }
  return { width: image.width, height: image.height, data };
}

export function blankPage(width = 400, height = 640, value = PAPER): GrayscaleImage {
  return { width, height, data: new Uint8Array(width * height).fill(value) };
}

// ---------------------------------------------------------------------------
// Receipt rendering
// ---------------------------------------------------------------------------

export interface ReceiptSpec {
  readonly header: readonly string[];
  readonly items: ReadonlyArray<{ readonly name: string; readonly price: string }>;
  readonly total: string;
  readonly date: string;
  readonly number: string;
  readonly footer: readonly string[];
}

function drawText(img: GrayscaleImage, text: string, x: number, y: number, scale: number): void {
  let cx = x;
  for (const char of text) {
    const glyph = FONT[char];
    if (glyph) {
      for (let row = 0; row < 7; row++) {
        for (let col = 0; col < 5; col++) {
          if (((glyph[row]! >> (4 - col)) & 1) === 0) continue;
          for (let dy = 0; dy < scale; dy++) {
            for (let dx = 0; dx < scale; dx++) {
              const px = cx + col * scale + dx;
              const py = y + row * scale + dy;
              if (px >= 0 && px < img.width && py >= 0 && py < img.height) {
                (img.data as Uint8Array)[py * img.width + px] = INK;
              }
            }
          }
        }
      }
    }
    cx += 6 * scale;
  }
}

const textWidth = (text: string, scale: number): number => text.length * 6 * scale;

export function renderReceipt(spec: ReceiptSpec): GrayscaleImage {
  const img = blankPage();
  const margin = 24;
  const centre = (text: string, y: number, scale: number): void =>
    drawText(img, text, Math.round((img.width - textWidth(text, scale)) / 2), y, scale);
  const right = (text: string, y: number, scale: number): void =>
    drawText(img, text, img.width - margin - textWidth(text, scale), y, scale);

  let y = 20;
  spec.header.forEach((line, i) => {
    centre(line, y, i === 0 ? 3 : 2);
    y += i === 0 ? 30 : 20;
  });
  drawText(img, '-'.repeat(29), margin, y, 2);
  y += 20;
  for (const item of spec.items) {
    drawText(img, item.name, margin, y, 2);
    right(item.price, y, 2);
    y += 22;
  }
  drawText(img, '-'.repeat(29), margin, y, 2);
  y += 20;
  drawText(img, 'TOTAL LEI', margin, y, 3);
  right(spec.total, y, 3);
  y += 34;
  drawText(img, `BF ${spec.number}`, margin, y, 2);
  right(spec.date, y, 2);
  y += 26;
  for (const line of spec.footer) {
    centre(line, y, 2);
    y += 20;
  }
  return img;
}

const WORDS = [
  'PAINE',
  'LAPTE',
  'CAFEA',
  'HARTIE A4',
  'PIX ALBASTRU',
  'MARKER',
  'CARTON COLORAT',
  'BANDA ADEZIVA',
  'APA PLATA',
  'BISCUITI',
  'CABLU USB',
  'BATERII AA',
  'DOSAR PLASTIC',
  'SUC MERE',
  'COVRIGI',
  'ECUSON',
  'TRICOU',
  'BILET TREN',
  'PRELUNGITOR',
  'SERVETELE',
];
const SHOPS = [
  'MAGAZIN DEMO',
  'PAPETARIE',
  'COFETARIA',
  'TRANSPORT X',
  'LIBRARIA 5',
  'ALIMENTARA',
  'ELECTRO 24',
  'FARMACIE',
];
const STREETS = ['STR FICTIVA', 'BD EXEMPLU', 'CALEA TEST', 'PIATA DEMO', 'ALEEA PROBA'];

export interface ShopTemplate {
  readonly header: readonly string[];
  readonly footer: readonly string[];
}

function pick<T>(random: () => number, values: readonly T[]): T {
  return values[Math.floor(random() * values.length)]!;
}

const digits = (random: () => number, count: number): string =>
  Array.from({ length: count }, () => Math.floor(random() * 10)).join('');

export function randomShop(random: () => number): ShopTemplate {
  const header = [pick(random, SHOPS), `${pick(random, STREETS)} ${digits(random, 2)}`];
  if (random() > 0.3) header.push(`CUI DEMO ${digits(random, 6)}`);
  if (random() > 0.6) header.push('PUNCT DE LUCRU 3');
  const footer = ['BON FISCAL'];
  if (random() > 0.4) footer.push('VA MULTUMIM');
  if (random() > 0.7) footer.push(`CASIER ${digits(random, 2)}`);
  return { header, footer };
}

export function randomNumberAndDate(random: () => number): { number: string; date: string } {
  const day = String(1 + Math.floor(random() * 28)).padStart(2, '0');
  const month = String(1 + Math.floor(random() * 12)).padStart(2, '0');
  return { number: digits(random, 6), date: `${day}.${month}.2026` };
}

export function randomSpec(
  random: () => number,
  shop: ShopTemplate = randomShop(random),
  itemCount = 2 + Math.floor(random() * 10)
): ReceiptSpec {
  const items = Array.from({ length: itemCount }, () => ({
    name: pick(random, WORDS),
    price: `${1 + Math.floor(random() * 150)}.${digits(random, 2)}`,
  }));
  return {
    ...shop,
    items,
    total: `${10 + Math.floor(random() * 900)}.${digits(random, 2)}`,
    ...randomNumberAndDate(random),
  };
}

// ---------------------------------------------------------------------------
// Transformations of the SAME document
// ---------------------------------------------------------------------------

function pixelOr(img: GrayscaleImage, x: number, y: number, outside: number): number {
  return x < 0 || y < 0 || x >= img.width || y >= img.height
    ? outside
    : img.data[y * img.width + x]!;
}

/** Bilinear interpolation. */
function sample(img: GrayscaleImage, x: number, y: number, outside: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  return (
    (1 - fy) * ((1 - fx) * pixelOr(img, x0, y0, outside) + fx * pixelOr(img, x0 + 1, y0, outside)) +
    fy * ((1 - fx) * pixelOr(img, x0, y0 + 1, outside) + fx * pixelOr(img, x0 + 1, y0 + 1, outside))
  );
}

export function resize(img: GrayscaleImage, factor: number): GrayscaleImage {
  const width = Math.round(img.width * factor);
  const height = Math.round(img.height * factor);
  return mapPixels(blankPage(width, height), (_v, x, y) => {
    // 2x2 supersampling is enough to avoid gross aliasing at the factors used here.
    let sum = 0;
    for (const oy of [0.25, 0.75]) {
      for (const ox of [0.25, 0.75]) {
        sum += sample(img, (x + ox) / factor - 0.5, (y + oy) / factor - 0.5, PAPER);
      }
    }
    return sum / 4;
  });
}

export function rotate(img: GrayscaleImage, degrees: number, outside = PAPER): GrayscaleImage {
  const angle = (degrees * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const cx = (img.width - 1) / 2;
  const cy = (img.height - 1) / 2;
  return mapPixels(img, (_v, x, y) =>
    sample(img, cx + (x - cx) * cos + (y - cy) * sin, cy - (x - cx) * sin + (y - cy) * cos, outside)
  );
}

export function crop(img: GrayscaleImage, fraction: number): GrayscaleImage {
  const dx = Math.round(img.width * fraction);
  const dy = Math.round(img.height * fraction);
  const out = blankPage(img.width - 2 * dx, img.height - 2 * dy);
  return mapPixels(out, (_v, x, y) => img.data[(y + dy) * img.width + x + dx]!);
}

/** Puts the page on a dark "desk", as in a photo that was not cropped. */
export function onDesk(img: GrayscaleImage, border: number): GrayscaleImage {
  const bx = Math.round(img.width * border);
  const by = Math.round(img.height * border);
  return mapPixels(blankPage(img.width + 2 * bx, img.height + 2 * by), (_v, x, y) => {
    const sx = x - bx;
    const sy = y - by;
    return sx < 0 || sy < 0 || sx >= img.width || sy >= img.height
      ? 70
      : img.data[sy * img.width + sx]!;
  });
}

export const brightness = (img: GrayscaleImage, delta: number): GrayscaleImage =>
  mapPixels(img, (v) => v + delta);

export const contrast = (img: GrayscaleImage, factor: number): GrayscaleImage =>
  mapPixels(img, (v) => 128 + (v - 128) * factor);

/** Linear shadow: the right edge is darker than the left edge. */
export const shadow = (img: GrayscaleImage, strength: number): GrayscaleImage =>
  mapPixels(img, (v, x) => v * (1 - (strength * x) / img.width));

export function noise(img: GrayscaleImage, amplitude: number, seed: number): GrayscaleImage {
  const random = createRandom(seed);
  return mapPixels(img, (v) => v + (random() * 2 - 1) * amplitude);
}

// Standard JPEG Annex K luminance table.
// prettier-ignore
const LUMINANCE_QUANTISATION = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55,
  14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92,
  49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];

const BASIS = Array.from({ length: 64 }, (_, i) => {
  const u = i >> 3;
  const x = i & 7;
  return (u === 0 ? Math.SQRT1_2 : 1) * 0.5 * Math.cos(((2 * x + 1) * u * Math.PI) / 16);
});

/** Lossy re-encoding: the 8x8 DCT quantisation of baseline JPEG at the given quality (1-100). */
export function reencode(img: GrayscaleImage, quality: number): GrayscaleImage {
  const scale = quality < 50 ? 5000 / quality : 200 - 2 * quality;
  const table = LUMINANCE_QUANTISATION.map((q) =>
    Math.max(1, Math.min(255, Math.floor((q * scale + 50) / 100)))
  );
  const out = new Uint8Array(img.data.length);
  const block = new Float64Array(64);
  const temp = new Float64Array(64);
  for (let by = 0; by < img.height; by += 8) {
    for (let bx = 0; bx < img.width; bx += 8) {
      for (let i = 0; i < 64; i++) {
        const px = Math.min(img.width - 1, bx + (i & 7));
        const py = Math.min(img.height - 1, by + (i >> 3));
        block[i] = img.data[py * img.width + px]! - 128;
      }
      // Forward: rows, then columns; quantise; inverse: columns, then rows.
      for (let y = 0; y < 8; y++) {
        for (let u = 0; u < 8; u++) {
          let s = 0;
          for (let x = 0; x < 8; x++) s += block[y * 8 + x]! * BASIS[u * 8 + x]!;
          temp[y * 8 + u] = s;
        }
      }
      for (let v = 0; v < 8; v++) {
        for (let u = 0; u < 8; u++) {
          let s = 0;
          for (let y = 0; y < 8; y++) s += temp[y * 8 + u]! * BASIS[v * 8 + y]!;
          const q = table[v * 8 + u]!;
          block[v * 8 + u] = Math.round(s / q) * q;
        }
      }
      for (let y = 0; y < 8; y++) {
        for (let u = 0; u < 8; u++) {
          let s = 0;
          for (let v = 0; v < 8; v++) s += block[v * 8 + u]! * BASIS[v * 8 + y]!;
          temp[y * 8 + u] = s;
        }
      }
      for (let y = 0; y < 8 && by + y < img.height; y++) {
        for (let x = 0; x < 8 && bx + x < img.width; x++) {
          let s = 0;
          for (let u = 0; u < 8; u++) s += temp[y * 8 + u]! * BASIS[u * 8 + x]!;
          out[(by + y) * img.width + bx + x] = clampByte(s + 128);
        }
      }
    }
  }
  return { width: img.width, height: img.height, data: out };
}
