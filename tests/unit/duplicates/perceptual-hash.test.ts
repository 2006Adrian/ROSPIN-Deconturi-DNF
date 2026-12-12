import { describe, expect, it } from 'vitest';
import {
  computePageHashes,
  computePerceptualHash,
  MAX_HASHED_PAGES,
  PERCEPTUAL_HASH_BITS,
  PERCEPTUAL_HASH_VERSION,
  PERCEPTUAL_THRESHOLD_BITS,
  perceptualDistance,
  type GrayscaleImage,
  type ReceiptImageDecoder,
} from '@/modules/duplicates';
import {
  blankPage,
  brightness,
  contrast,
  createRandom,
  crop,
  noise,
  onDesk,
  randomNumberAndDate,
  randomShop,
  randomSpec,
  reencode,
  renderReceipt,
  resize,
  rotate,
  shadow,
} from './synthetic-receipts';

const COUNT = 24;

function hashOf(image: GrayscaleImage): string {
  const hash = computePerceptualHash(image);
  if (hash === null) throw new Error('Expected a hash for a page with content.');
  return hash;
}

function distance(a: string, b: string): number {
  const result = perceptualDistance(a, b);
  if (result === null) throw new Error('Expected comparable hashes.');
  return result;
}

function flaggedShare(distances: readonly number[]): number {
  return distances.filter((d) => d <= PERCEPTUAL_THRESHOLD_BITS).length / distances.length;
}

function allPairs(images: readonly GrayscaleImage[]): number[] {
  const hashes = images.map(hashOf);
  return hashes.flatMap((a, i) => hashes.slice(0, i).map((b) => distance(a, b)));
}

// Bounds are looser than the measured rates because COUNT is smaller than in the calibration run.
describe.each([22, 2026])('threshold evidence on synthetic receipts (seed %i)', (seed) => {
  const random = createRandom(seed);
  const specs = Array.from({ length: COUNT }, () => randomSpec(random));
  const images = specs.map(renderReceipt);
  const hashes = images.map(hashOf);
  const shop = randomShop(random);
  const sameShop = (items?: number): GrayscaleImage[] =>
    Array.from({ length: COUNT }, () => renderReceipt(randomSpec(random, shop, items)));
  const distancesAfter = (transform: (image: GrayscaleImage) => GrayscaleImage): number[] =>
    images.map((image, i) => distance(hashes[i]!, hashOf(transform(image))));

  it.each<[string, (image: GrayscaleImage) => GrayscaleImage]>([
    ['re-encoded at quality 75', (i) => reencode(i, 75)],
    ['re-encoded at quality 30', (i) => reencode(i, 30)],
    ['resized to 50%', (i) => resize(i, 0.5)],
    ['resized to 130%', (i) => resize(i, 1.3)],
    ['darkened', (i) => brightness(i, -60)],
    ['brightened', (i) => brightness(i, 60)],
    ['reduced in contrast', (i) => contrast(i, 0.6)],
    ['given a 30% side shadow', (i) => shadow(i, 0.3)],
    ['made noisy', (i) => noise(i, 20, 1)],
    ['rotated 0.5 degrees', (i) => rotate(i, 0.5)],
  ])('flags every copy that was %s', (_label, transform) => {
    expect(flaggedShare(distancesAfter(transform))).toBe(1);
  });

  it('flags at least 85% of copies resized, darkened, rotated 0.5 degrees and re-encoded', () => {
    const combined = distancesAfter((i) =>
      reencode(rotate(brightness(resize(i, 0.6), -20), 0.5), 60)
    );
    expect(flaggedShare(combined)).toBeGreaterThanOrEqual(0.85);
  });

  it('never flags receipts from different shops, with a margin', () => {
    expect(Math.min(...allPairs(images))).toBeGreaterThan(1.5 * PERCEPTUAL_THRESHOLD_BITS);
  });

  it('rarely flags different receipts that share a shop layout', () => {
    expect(flaggedShare(allPairs(sameShop()))).toBeLessThanOrEqual(0.01);
    expect(flaggedShare(allPairs(sameShop(5)))).toBe(0);
    expect(flaggedShare(allPairs(sameShop(10)))).toBe(0);
  });

  describe('documented limitations', () => {
    it('false positives: short receipts from one shop are sometimes flagged', () => {
      const oneItem = flaggedShare(allPairs(sameShop(1)));
      expect(oneItem).toBeGreaterThan(0);
      expect(oneItem).toBeLessThan(0.3);
      expect(flaggedShare(allPairs(sameShop(2)))).toBeLessThan(0.1);
    });

    it('false positives: a receipt that differs only in number and date is always flagged', () => {
      const distances = specs.map((spec, i) =>
        distance(hashes[i]!, hashOf(renderReceipt({ ...spec, ...randomNumberAndDate(random) })))
      );
      expect(flaggedShare(distances)).toBe(1);
    });

    it('false negatives: 1 degree is mostly missed; 2 degrees, 2% crop and a desk border always', () => {
      expect(flaggedShare(distancesAfter((i) => rotate(i, 1)))).toBeLessThan(0.5);
      expect(flaggedShare(distancesAfter((i) => rotate(i, 2)))).toBe(0);
      expect(flaggedShare(distancesAfter((i) => crop(i, 0.02)))).toBe(0);
      expect(flaggedShare(distancesAfter((i) => onDesk(i, 0.05)))).toBe(0);
    });
  });
});

describe('perceptual hash contract', () => {
  const image = renderReceipt(randomSpec(createRandom(7)));

  it('is deterministic, versioned and has distance 0 to itself', () => {
    const hash = hashOf(image);
    expect(hash).toBe(hashOf({ ...image, data: Uint8Array.from(image.data) }));
    expect(hash).toMatch(new RegExp(`^${PERCEPTUAL_HASH_VERSION}:[0-9a-f]{144}$`));
    expect(distance(hash, hash)).toBe(0);
    expect(PERCEPTUAL_HASH_BITS).toBe(575);
  });

  it('gives no hash to blank pages, even with noise or a shadow, so they cannot match', () => {
    for (const page of [
      blankPage(),
      noise(blankPage(), 20, 1),
      shadow(blankPage(), 0.3),
      reencode(noise(blankPage(), 30, 1), 50),
    ]) {
      expect(computePerceptualHash(page)).toBeNull();
    }
  });

  it('gives no hash to images smaller than its sampling grid', () => {
    expect(computePerceptualHash(resize(image, 0.2))).toBeNull();
  });

  it('rejects a buffer that does not match its dimensions', () => {
    const data = new Uint8Array(10);
    for (const [width, height] of [
      [3, 3],
      [0, 10],
      [-2, -5],
      [2.5, 4],
      [Number.NaN, 10],
    ] as const) {
      expect(() => computePerceptualHash({ width, height, data })).toThrow(RangeError);
    }
  });

  it('never compares malformed hashes or hashes of another version', () => {
    const hash = hashOf(image);
    expect(perceptualDistance(hash, hash.replace('-v1:', '-v0:'))).toBeNull();
    expect(perceptualDistance(hash, hash.slice(0, -1))).toBeNull();
    expect(perceptualDistance('', hash)).toBeNull();
  });
});

describe('computePageHashes with an injected decoder', () => {
  const page = renderReceipt(randomSpec(createRandom(8)));
  const file = new Uint8Array([1]);
  const decoderOf = (pages: readonly GrayscaleImage[]): ReceiptImageDecoder => ({
    version: 'fake',
    decode: async () => pages,
  });

  it('returns one entry per page and keeps the position of blank pages', async () => {
    const hashes = await computePageHashes(decoderOf([blankPage(), page]), file, 'application/pdf');
    expect(hashes).toEqual([null, hashOf(page)]);
  });

  it('bounds the number of hashed pages', async () => {
    const pages = Array.from({ length: MAX_HASHED_PAGES + 3 }, () => page);
    expect(await computePageHashes(decoderOf(pages), file, 'application/pdf')).toHaveLength(
      MAX_HASHED_PAGES
    );
  });

  it('propagates decoder failures instead of hiding them', async () => {
    const broken: ReceiptImageDecoder = {
      version: 'fake',
      decode: () => Promise.reject(new Error('corrupt')),
    };
    await expect(computePageHashes(broken, file, 'image/png')).rejects.toThrow('corrupt');
  });
});
