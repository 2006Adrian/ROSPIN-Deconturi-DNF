/**
 * Perceptual hash over an already decoded grayscale page (#22, V2 §5). Pure, no image library.
 *
 * Method: area-average the page to 96x96, take the 24x24 lowest frequencies of its 2D DCT, drop the DC
 * term, and store one bit per coefficient (above / below the median). 575 bits instead of the usual 63
 * because receipts share a layout: a 63-bit hash sees only that layout and cannot separate them.
 *
 * What it CANNOT do (measured in tests/unit/duplicates/perceptual-hash.test.ts):
 * - It does not read text. Two receipts that differ only in number, date or amount look identical to it,
 *   so a match means "looks alike", never "is the same document" and never fraud.
 * - Short receipts from the same shop (one or two items) are mostly shared layout: some different ones
 *   are reported as similar.
 * - It is tuned for copies of the same image file. Rotations of one degree or crops of one percent are
 *   already mostly missed, and so are a visible desk background, 90/180 degree turns, perspective and
 *   folds. A second photo of the same paper will usually NOT match: the metadata rule covers that case.
 * - The evidence is synthetic. No real photographs or real JPEG codec were measured.
 * - Pages with almost no content get no hash (`null`) instead of matching every other blank page.
 */

export interface GrayscaleImage {
  readonly width: number;
  readonly height: number;
  /** Row-major luminance, one byte per pixel, 0 = black, 255 = white. */
  readonly data: Uint8Array;
}

/** Changes whenever the bits change meaning; hashes of different versions are never compared. */
export const PERCEPTUAL_HASH_VERSION = 'dct24-v1';

const GRID = 96;
const FREQUENCIES = 24;
export const PERCEPTUAL_HASH_BITS = FREQUENCIES * FREQUENCIES - 1;

/**
 * Maximum number of differing bits (of 575) for "visually similar". Distances are always even, because
 * every hash has the same number of set bits.
 *
 * Measured on 2 x 60 synthetic receipts (seeds 22 and 2026; the unit test repeats a smaller run):
 * - same image re-encoded, resized, brightened or with noise: at most 20 bits; 30% side shadow: 34;
 *   0.5 degree rotation and 0.5% crop: at most 44;
 * - different shops: at least 78; same shop with 10 items each: at least 90;
 * - same shop, 1 item each: 12-15% of different pairs fall below 45, 3% with 2 items, 0% with 5.
 * Raising it to 60 would catch most 1 degree rotations but flag about half of the 1-item pairs.
 */
export const PERCEPTUAL_THRESHOLD_BITS = 44;

/** Minimum RMS of mid-frequency detail, in grey levels, below which a page has nothing to compare. */
const MIN_DETAIL_RMS = 1.5;

const HASH_PATTERN = new RegExp(`^${PERCEPTUAL_HASH_VERSION}:[0-9a-f]{${FREQUENCIES ** 2 / 4}}$`);

/** Orthonormal DCT-II basis, `COSINES[frequency * GRID + position]`. */
const COSINES = Float64Array.from({ length: FREQUENCIES * GRID }, (_, i) => {
  const frequency = Math.floor(i / GRID);
  const position = i % GRID;
  const norm = Math.sqrt((frequency === 0 ? 1 : 2) / GRID);
  return norm * Math.cos(((2 * position + 1) * frequency * Math.PI) / (2 * GRID));
});

function assertValidImage(image: GrayscaleImage): void {
  const { width, height, data } = image;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    data.length !== width * height
  ) {
    throw new RangeError('Grayscale image dimensions do not match its pixel buffer.');
  }
}

/** Averages `size` source samples into GRID cells along one axis, weighting partial overlaps. */
function axisWeights(size: number): Array<{ start: number; weights: number[] }> {
  return Array.from({ length: GRID }, (_, cell) => {
    const from = (cell * size) / GRID;
    const to = ((cell + 1) * size) / GRID;
    const start = Math.floor(from);
    const weights: number[] = [];
    for (let i = start; i < Math.min(size, Math.ceil(to)); i++) {
      weights.push((Math.min(to, i + 1) - Math.max(from, i)) / (to - from));
    }
    return { start, weights };
  });
}

function toGrid(image: GrayscaleImage): Float64Array {
  const columns = axisWeights(image.width);
  const rows = axisWeights(image.height);
  const grid = new Float64Array(GRID * GRID);
  rows.forEach((row, gy) => {
    row.weights.forEach((rowWeight, dy) => {
      const offset = (row.start + dy) * image.width;
      columns.forEach((column, gx) => {
        let sum = 0;
        column.weights.forEach((weight, dx) => {
          sum += weight * image.data[offset + column.start + dx]!;
        });
        grid[gy * GRID + gx]! += rowWeight * sum;
      });
    });
  });
  return grid;
}

/** Lowest FREQUENCIES x FREQUENCIES coefficients of the separable 2D DCT. */
function lowFrequencies(grid: Float64Array): Float64Array {
  const partial = new Float64Array(GRID * FREQUENCIES);
  for (let y = 0; y < GRID; y++) {
    for (let u = 0; u < FREQUENCIES; u++) {
      let sum = 0;
      for (let x = 0; x < GRID; x++) sum += grid[y * GRID + x]! * COSINES[u * GRID + x]!;
      partial[y * FREQUENCIES + u] = sum;
    }
  }
  const coefficients = new Float64Array(FREQUENCIES * FREQUENCIES);
  for (let v = 0; v < FREQUENCIES; v++) {
    for (let u = 0; u < FREQUENCIES; u++) {
      let sum = 0;
      for (let y = 0; y < GRID; y++) sum += partial[y * FREQUENCIES + u]! * COSINES[v * GRID + y]!;
      coefficients[v * FREQUENCIES + u] = sum;
    }
  }
  return coefficients;
}

/**
 * Returns `null` when the page is too small or too empty to say anything about it.
 * Throws `RangeError` when the buffer does not match the declared dimensions (a decoder bug).
 */
export function computePerceptualHash(image: GrayscaleImage): string | null {
  assertValidImage(image);
  if (image.width < GRID || image.height < GRID) return null;

  const coefficients = lowFrequencies(toGrid(image));

  // Slow gradients (shadows) live in the first few frequencies and do not count as content.
  let energy = 0;
  coefficients.forEach((value, i) => {
    if (Math.floor(i / FREQUENCIES) + (i % FREQUENCIES) >= 4) energy += value * value;
  });
  if (Math.sqrt(energy) / GRID < MIN_DETAIL_RMS) return null;

  const ac = coefficients.slice(1);
  const median = Float64Array.from(ac).sort()[(ac.length - 1) / 2]!;
  // The DC position stays 0, which keeps the hash a whole number of hex digits.
  let hex = '';
  for (let i = 0; i < coefficients.length; i += 4) {
    let nibble = 0;
    for (let j = 0; j < 4; j++) {
      const bit = i + j > 0 && coefficients[i + j]! > median ? 1 : 0;
      nibble = (nibble << 1) | bit;
    }
    hex += nibble.toString(16);
  }
  return `${PERCEPTUAL_HASH_VERSION}:${hex}`;
}

/** Number of differing bits, or `null` if either hash is malformed or from another version. */
export function perceptualDistance(a: string, b: string): number | null {
  if (!HASH_PATTERN.test(a) || !HASH_PATTERN.test(b)) return null;
  let distance = 0;
  for (let i = PERCEPTUAL_HASH_VERSION.length + 1; i < a.length; i++) {
    let xor = parseInt(a[i]!, 16) ^ parseInt(b[i]!, 16);
    while (xor !== 0) {
      distance += xor & 1;
      xor >>= 1;
    }
  }
  return distance;
}

/**
 * Port implemented in stage 2 with the image library chosen by #21.
 *
 * Contract: returns one grayscale image per page in order (one for JPEG/PNG), with the EXIF orientation
 * already applied and transparency flattened on white; rejects if the file cannot be decoded.
 * The implementation must bound decoded dimensions (decompression bombs) and page count.
 */
export interface ReceiptImageDecoder {
  /**
   * Library and settings that influence the pixels, such as "sharp-0.34.1-w1600"; at most 40 characters
   * from [A-Za-z0-9._:+-]. Change it whenever the decoded output can change: stored hashes are then
   * ignored and computed again.
   */
  readonly version: string;
  decode(file: Uint8Array, mimeType: string): Promise<readonly GrayscaleImage[]>;
}

/** Pages hashed per document; also bounds a pair comparison to MAX_HASHED_PAGES^2 distances. */
export const MAX_HASHED_PAGES = 10;

/**
 * One entry per page (`null` = page without usable content). Decoder errors propagate: the caller decides
 * whether to log or retry, and records the document as having no page hashes (signal unavailable).
 */
export async function computePageHashes(
  decoder: ReceiptImageDecoder,
  file: Uint8Array,
  mimeType: string
): Promise<Array<string | null>> {
  const pages = await decoder.decode(file, mimeType);
  return pages.slice(0, MAX_HASHED_PAGES).map(computePerceptualHash);
}
