import { DocumentType } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import {
  canonicalPair,
  computePerceptualHash,
  DUPLICATE_RULES_VERSION,
  DUPLICATE_SIGNAL_LABELS,
  evaluateDuplicatePair,
  PERCEPTUAL_THRESHOLD_BITS,
  type ComparableEvaluation,
  type DocumentMetadataInput,
  type DuplicateDocumentInput,
} from '@/modules/duplicates';
import { createRandom, randomSpec, reencode, renderReceipt } from './synthetic-receipts';

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const random = createRandom(5);
const IMAGE = renderReceipt(randomSpec(random));
const HASH = computePerceptualHash(IMAGE)!;
const HASH_REENCODED = computePerceptualHash(reencode(IMAGE, 20))!;
const HASH_OTHER = computePerceptualHash(renderReceipt(randomSpec(random)))!;

const METADATA: DocumentMetadataInput = {
  supplier: 'Papetărie Demo SRL',
  date: '2026-03-14',
  documentType: DocumentType.FISCAL_RECEIPT,
  documentNumber: 'BF 0042',
  amountMinor: 12_345,
};

/** Two unrelated documents by default: different line, bytes, number and image. */
function doc(id: 'a' | 'b', overrides: Partial<DuplicateDocumentInput> = {}) {
  const input: DuplicateDocumentInput = {
    attachmentId: id,
    expenseLineId: `line-${id}`,
    sha256: id === 'a' ? SHA_A : SHA_B,
    pageHashes: [id === 'a' ? HASH : HASH_OTHER],
    metadata: { ...METADATA, documentNumber: `BF ${id}` },
    ...overrides,
  };
  return input;
}

function evaluate(a: DuplicateDocumentInput, b: DuplicateDocumentInput): ComparableEvaluation {
  const result = evaluateDuplicatePair(a, b);
  // Every evaluated pair also checks that A-B and B-A are the same pair with the same explanation.
  expect(evaluateDuplicatePair(b, a)).toEqual(result);
  if (!result.comparable) throw new Error(`Unexpected ${result.reason}`);
  return result;
}

const codes = (evaluation: ComparableEvaluation): string[] => evaluation.signals.map((s) => s.code);

describe('exact SHA-256', () => {
  it('reports an identical file, ignoring hex case, without a redundant visual signal', () => {
    const result = evaluate(
      doc('a'),
      doc('b', { sha256: SHA_A.toUpperCase(), pageHashes: [HASH] })
    );
    expect(codes(result)).toEqual(['IDENTICAL_FILE']);
    expect(result.visualComparison).toBe('NOT_NEEDED');
    expect(result.hasWarning).toBe(true);
    expect(result.rulesVersion).toBe(DUPLICATE_RULES_VERSION);
  });

  it.each([null, '', 'not-a-hash'])('never matches two unusable hashes (%j)', (sha256) => {
    expect(codes(evaluate(doc('a', { sha256 }), doc('b', { sha256 })))).toEqual([]);
  });
});

describe('metadata', () => {
  it('reports a possible same document for equal normalised metadata and different files', () => {
    const result = evaluate(
      doc('a', { metadata: METADATA }),
      doc('b', {
        metadata: {
          supplier: 'S.C. PAPETARIE DEMO S.R.L.',
          date: new Date('2026-03-14T00:00:00.000Z'),
          documentType: DocumentType.FISCAL_RECEIPT,
          documentNumber: 'bf-42',
          amountMinor: 12_345,
        },
      })
    );
    expect(result.signals).toEqual([
      {
        code: 'POSSIBLE_SAME_DOCUMENT',
        matchedFields: ['supplier', 'date', 'documentType', 'documentNumber', 'amountMinor'],
      },
    ]);
    expect(result.differingFields).toEqual([]);
  });

  it('does not flag a different receipt that only has an equal amount (DUP-01)', () => {
    const result = evaluate(
      doc('a', { metadata: METADATA }),
      doc('b', {
        metadata: {
          ...METADATA,
          supplier: 'Transport Demo SA',
          date: '2026-04-01',
          documentNumber: '7',
        },
      })
    );
    expect(result.signals).toEqual([]);
    expect(result.hasWarning).toBe(false);
    expect(result.differingFields).toEqual(['supplier', 'date', 'documentNumber']);
  });

  it.each<Partial<DocumentMetadataInput>>([
    { supplier: 'Alt Demo SRL' },
    { date: '2026-03-15' },
    { documentType: DocumentType.INVOICE },
    { documentNumber: 'BF 43' },
    { amountMinor: 12_346 },
  ])('needs all five fields to be equal: %j', (change) => {
    const result = evaluate(
      doc('a', { metadata: METADATA }),
      doc('b', { metadata: { ...METADATA, ...change } })
    );
    expect(result.hasWarning).toBe(false);
    expect(result.differingFields).toEqual(Object.keys(change));
  });

  it('reports incomplete metadata as insufficient, on the right side, and not as a warning', () => {
    const result = evaluate(
      doc('b', { metadata: { ...METADATA, documentNumber: 'fără număr', amountMinor: null } }),
      doc('a', { metadata: METADATA })
    );
    expect(result.signals).toEqual([
      {
        code: 'INSUFFICIENT_SIGNAL',
        missingFirst: [],
        missingSecond: ['documentNumber', 'amountMinor'],
      },
    ]);
    expect(result.hasWarning).toBe(false);
  });

  it('still warns about an identical file when metadata is incomplete', () => {
    const empty: DocumentMetadataInput = {
      supplier: null,
      date: null,
      documentType: null,
      documentNumber: null,
      amountMinor: null,
    };
    const result = evaluate(
      doc('a', { metadata: empty }),
      doc('b', { sha256: SHA_A, metadata: empty })
    );
    expect(codes(result)).toEqual(['IDENTICAL_FILE', 'INSUFFICIENT_SIGNAL']);
    expect(result.hasWarning).toBe(true);
  });
});

describe('perceptual similarity', () => {
  it('reports a re-encoded photo and keeps the disagreeing metadata visible', () => {
    const result = evaluate(doc('a'), doc('b', { pageHashes: [HASH_REENCODED] }));
    expect(codes(result)).toEqual(['VISUALLY_SIMILAR']);
    expect(result.visualComparison).toBe('SIMILAR');
    expect(result.differingFields).toEqual(['documentNumber']);
  });

  it('names the matching pages, closest first, in pair order', () => {
    expect(HASH_REENCODED).not.toBe(HASH);
    const result = evaluate(
      doc('b', { pageHashes: [null, HASH_REENCODED, HASH] }),
      doc('a', { pageHashes: [HASH] })
    );
    const signal = result.signals.find((s) => s.code === 'VISUALLY_SIMILAR')!;
    expect(signal.pages.map((p) => [p.firstPage, p.secondPage])).toEqual([
      [1, 3],
      [1, 2],
    ]);
    expect(signal.pages[0]!.differingBits).toBe(0);
    expect(signal.pages[1]!.differingBits).toBeLessThanOrEqual(PERCEPTUAL_THRESHOLD_BITS);
  });

  it('distinguishes "different" from "could not compare"', () => {
    expect(evaluate(doc('a'), doc('b')).visualComparison).toBe('DIFFERENT');
    for (const pageHashes of [[], [null], ['other-version:00']]) {
      const result = evaluate(doc('a'), doc('b', { pageHashes }));
      expect(result.visualComparison).toBe('NOT_AVAILABLE');
      expect(result.hasWarning).toBe(false);
    }
  });
});

describe('pairs', () => {
  it('never compares an attachment with itself', () => {
    expect(evaluateDuplicatePair(doc('a'), doc('a'))).toEqual({
      comparable: false,
      reason: 'SAME_ATTACHMENT',
    });
    expect(() => canonicalPair('a', 'a')).toThrow(RangeError);
  });

  it('does not flag several files or a re-upload on the same expense line', () => {
    const a = doc('a', { expenseLineId: 'line', metadata: METADATA });
    const b = doc('b', { expenseLineId: 'line', metadata: METADATA, sha256: SHA_A });
    expect(evaluateDuplicatePair(a, b)).toEqual({ comparable: false, reason: 'SAME_LINE' });
  });

  it('orders ids by code unit, independent of argument order', () => {
    expect(canonicalPair('b', 'B')).toEqual({ firstAttachmentId: 'B', secondAttachmentId: 'b' });
    expect(canonicalPair('B', 'b')).toEqual(canonicalPair('b', 'B'));
  });

  it('drops a stale warning when the current document no longer matches', () => {
    const other = doc('b', { metadata: METADATA });
    expect(evaluate(doc('a', { metadata: METADATA }), other).hasWarning).toBe(true);
    const edited = doc('a', { metadata: { ...METADATA, documentNumber: '99' } });
    expect(evaluate(edited, other).hasWarning).toBe(false);
  });

  it('exposes no compared values, hashes or ids inside the signals', () => {
    const result = evaluate(
      doc('a', { metadata: METADATA }),
      doc('b', { metadata: METADATA, pageHashes: [HASH_REENCODED] })
    );
    expect(codes(result)).toEqual(['POSSIBLE_SAME_DOCUMENT', 'VISUALLY_SIMILAR']);
    const json = JSON.stringify(result.signals);
    for (const secret of ['Papet', '12345', '0042', SHA_A, SHA_B, HASH, HASH_REENCODED, 'line-']) {
      expect(json).not.toContain(secret);
    }
  });

  it('uses the labels of V2 section 5', () => {
    expect(Object.values(DUPLICATE_SIGNAL_LABELS).map((l) => l.ro)).toEqual([
      'Fișier identic',
      'Posibil același document',
      'Document vizual similar',
      'Semnal insuficient',
    ]);
  });
});
