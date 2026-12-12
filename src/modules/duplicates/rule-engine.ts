/**
 * Pure, versioned and explainable duplicate rules (#22 / DUP-01, V2 §5).
 *
 * - Advisory only: the result never changes `Expense.status` and is not a fraud probability.
 * - No signal never means "unique document": unavailable and insufficient inputs are reported as such.
 * - Signals use the shared #18 contract: codes, field names, pages and distances, never document values.
 * - Evaluation depends only on the current inputs. After an attachment or line changes, evaluate again
 *   instead of reusing the old result.
 */

import { createHash } from 'node:crypto';
import type {
  DuplicateMetadataField,
  DuplicateSignal,
  PerceptualSignal,
} from '@/shared/contracts/duplicates';
import {
  differingMetadataFields,
  missingMetadataFields,
  normalizeMetadata,
  METADATA_FIELDS,
  type DocumentMetadataInput,
} from './normalization';
import {
  MAX_HASHED_PAGES,
  PERCEPTUAL_HASH_VERSION,
  PERCEPTUAL_THRESHOLD_BITS,
  perceptualDistance,
} from './perceptual-hash';

/** Bump when a rule, the normalisation, the hash or its threshold changes. */
export const DUPLICATE_RULES_VERSION = 'dup-rules-v1';

/** Closest page pairs reported per document pair; keeps `signals` small for repetitive PDFs. */
const MAX_REPORTED_PAGE_PAIRS = 10;

export interface DuplicateDocumentInput {
  readonly attachmentId: string;
  readonly expenseLineId: string;
  readonly sha256: string | null;
  /** From `computePageHashes`; empty when the pages could not be decoded. */
  readonly pageHashes: ReadonlyArray<string | null>;
  readonly metadata: DocumentMetadataInput;
}

/** UI labels fixed by V2 §5. */
export const DUPLICATE_SIGNAL_LABELS: Record<
  DuplicateSignal['type'],
  { readonly ro: string; readonly en: string }
> = {
  EXACT_SHA256: { ro: 'Fișier identic', en: 'Identical file' },
  METADATA_MATCH: { ro: 'Posibil același document', en: 'Possible same document' },
  PERCEPTUAL_SIMILARITY: { ro: 'Document vizual similar', en: 'Visually similar document' },
  INSUFFICIENT_METADATA: { ro: 'Semnal insuficient', en: 'Insufficient signal' },
};

export interface AttachmentPair {
  readonly firstAttachmentId: string;
  readonly secondAttachmentId: string;
}

export type DuplicateEvaluation =
  | {
      readonly comparable: false;
      /**
       * SAME_LINE: several files on one expense line (front/back, a re-upload) justify one amount, so
       * they cannot be a double claim, and they share the line metadata by construction.
       */
      readonly reason: 'SAME_ATTACHMENT' | 'SAME_LINE';
    }
  | {
      readonly comparable: true;
      readonly rulesVersion: string;
      readonly pair: AttachmentPair;
      /** True when at least one signal other than INSUFFICIENT_METADATA is present. */
      readonly hasWarning: boolean;
      /** `page` belongs to the first attachment of `pair`, `candidatePage` to the second. */
      readonly signals: readonly DuplicateSignal[];
      /** Context for the reviewer: fields filled in on both sides that disagree. */
      readonly differingFields: readonly DuplicateMetadataField[];
      readonly visualComparison: 'SIMILAR' | 'DIFFERENT' | 'NOT_AVAILABLE' | 'NOT_NEEDED';
    };

export type ComparableEvaluation = Extract<DuplicateEvaluation, { comparable: true }>;

/** Canonical order by code unit (not locale), so A-B and B-A are the same pair on every machine. */
export function canonicalPair(attachmentIdA: string, attachmentIdB: string): AttachmentPair {
  if (attachmentIdA === attachmentIdB) {
    throw new RangeError('An attachment cannot be paired with itself.');
  }
  return attachmentIdA < attachmentIdB
    ? { firstAttachmentId: attachmentIdA, secondAttachmentId: attachmentIdB }
    : { firstAttachmentId: attachmentIdB, secondAttachmentId: attachmentIdA };
}

function normalizeSha256(value: string | null): string | null {
  const hash = value?.trim().toLowerCase() ?? '';
  return /^[0-9a-f]{64}$/.test(hash) ? hash : null;
}

function comparePages(
  first: DuplicateDocumentInput,
  second: DuplicateDocumentInput
): { compared: boolean; matches: PerceptualSignal[] } {
  let compared = false;
  const matches: PerceptualSignal[] = [];
  first.pageHashes.slice(0, MAX_HASHED_PAGES).forEach((a, i) => {
    second.pageHashes.slice(0, MAX_HASHED_PAGES).forEach((b, j) => {
      const distance = a === null || b === null ? null : perceptualDistance(a, b);
      if (distance === null) return;
      compared = true;
      if (distance <= PERCEPTUAL_THRESHOLD_BITS) {
        matches.push({
          type: 'PERCEPTUAL_SIMILARITY',
          algorithm: PERCEPTUAL_HASH_VERSION,
          page: i + 1,
          candidatePage: j + 1,
          distance,
          threshold: PERCEPTUAL_THRESHOLD_BITS,
        });
      }
    });
  });
  matches.sort(
    (a, b) => a.distance - b.distance || a.page - b.page || a.candidatePage - b.candidatePage
  );
  return { compared, matches: matches.slice(0, MAX_REPORTED_PAGE_PAIRS) };
}

/** Symmetric: swapping the arguments gives a deeply equal result. */
export function evaluateDuplicatePair(
  a: DuplicateDocumentInput,
  b: DuplicateDocumentInput
): DuplicateEvaluation {
  if (a.attachmentId === b.attachmentId) return { comparable: false, reason: 'SAME_ATTACHMENT' };
  if (a.expenseLineId === b.expenseLineId) return { comparable: false, reason: 'SAME_LINE' };

  const pair = canonicalPair(a.attachmentId, b.attachmentId);
  const [first, second] = pair.firstAttachmentId === a.attachmentId ? [a, b] : [b, a];
  const signals: DuplicateSignal[] = [];

  const firstHash = normalizeSha256(first.sha256);
  const identical = firstHash !== null && firstHash === normalizeSha256(second.sha256);
  if (identical) signals.push({ type: 'EXACT_SHA256' });

  const firstMetadata = normalizeMetadata(first.metadata);
  const secondMetadata = normalizeMetadata(second.metadata);
  const missingOnEitherSide = new Set([
    ...missingMetadataFields(firstMetadata),
    ...missingMetadataFields(secondMetadata),
  ]);
  const missingFields = METADATA_FIELDS.filter((field) => missingOnEitherSide.has(field));
  const differingFields = differingMetadataFields(firstMetadata, secondMetadata);
  const complete = missingFields.length === 0;
  if (complete && differingFields.length === 0) {
    signals.push({ type: 'METADATA_MATCH', matchedFields: METADATA_FIELDS });
  }

  // Identical bytes are trivially similar: a second warning would add nothing.
  let visualComparison: ComparableEvaluation['visualComparison'] = 'NOT_NEEDED';
  if (!identical) {
    const { compared, matches } = comparePages(first, second);
    visualComparison = matches.length > 0 ? 'SIMILAR' : compared ? 'DIFFERENT' : 'NOT_AVAILABLE';
    signals.push(...matches);
  }

  const hasWarning = signals.length > 0;
  if (!complete) signals.push({ type: 'INSUFFICIENT_METADATA', missingFields });

  return {
    comparable: true,
    rulesVersion: DUPLICATE_RULES_VERSION,
    pair,
    hasWarning,
    signals,
    differingFields,
    visualComparison,
  };
}

/**
 * SHA-256 of what a stored result depends on, in canonical order: content hash and normalised metadata
 * of both documents, and whether they look similar. Together with `DUPLICATE_RULES_VERSION` it tells
 * whether the result is still valid.
 *
 * The page hashes themselves are left out on purpose. They are derived from content that is already
 * covered, and they may be computed later than the first review: if they bring no new evidence, an
 * existing human decision must remain valid.
 *
 * Never expose the value: the inputs are guessable, so it could confirm the content of a document.
 */
export function computeInputFingerprint(
  a: DuplicateDocumentInput,
  b: DuplicateDocumentInput
): string {
  const { firstAttachmentId } = canonicalPair(a.attachmentId, b.attachmentId);
  const evaluation = evaluateDuplicatePair(a, b);
  const documents = (firstAttachmentId === a.attachmentId ? [a, b] : [b, a]).map((document) => {
    const metadata = normalizeMetadata(document.metadata);
    return [
      document.attachmentId,
      normalizeSha256(document.sha256),
      METADATA_FIELDS.map((field) => metadata[field]),
    ];
  });
  const looksSimilar = evaluation.comparable && evaluation.visualComparison === 'SIMILAR';
  return createHash('sha256')
    .update(JSON.stringify([documents, looksSimilar]))
    .digest('hex');
}
