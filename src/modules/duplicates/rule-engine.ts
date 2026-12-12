/**
 * Pure, versioned and explainable duplicate rules (#22 / DUP-01, V2 §5).
 *
 * - Advisory only: the result never changes `Expense.status` and is not a fraud probability.
 * - No signal never means "unique document": unavailable and insufficient inputs are reported as such.
 * - Signals carry codes, field names and page numbers only, never the compared values, hashes or ids of
 *   the other document, so they are safe to store in `DuplicateReview.signals` and to show.
 * - Evaluation depends only on the current inputs. After an attachment or line changes, evaluate again
 *   instead of reusing the old result.
 */

import {
  differingMetadataFields,
  missingMetadataFields,
  normalizeMetadata,
  type DocumentMetadataInput,
  type MetadataField,
} from './normalization';
import {
  MAX_HASHED_PAGES,
  PERCEPTUAL_HASH_BITS,
  PERCEPTUAL_THRESHOLD_BITS,
  perceptualDistance,
} from './perceptual-hash';

/** Bump when a rule, the normalisation, the hash or its threshold changes. */
export const DUPLICATE_RULES_VERSION = 'dup-rules-v1';

export interface DuplicateDocumentInput {
  readonly attachmentId: string;
  readonly expenseLineId: string;
  readonly sha256: string | null;
  /** From `computePageHashes`; empty when the pages could not be decoded. */
  readonly pageHashes: ReadonlyArray<string | null>;
  readonly metadata: DocumentMetadataInput;
}

export type DuplicateSignal =
  | { readonly code: 'IDENTICAL_FILE' }
  | { readonly code: 'POSSIBLE_SAME_DOCUMENT'; readonly matchedFields: readonly MetadataField[] }
  | {
      readonly code: 'VISUALLY_SIMILAR';
      /** Matching page pairs, closest first; page numbers start at 1 and follow the pair order. */
      readonly pages: ReadonlyArray<{
        readonly firstPage: number;
        readonly secondPage: number;
        readonly differingBits: number;
      }>;
      readonly thresholdBits: number;
      readonly totalBits: number;
    }
  | {
      readonly code: 'INSUFFICIENT_SIGNAL';
      readonly missingFirst: readonly MetadataField[];
      readonly missingSecond: readonly MetadataField[];
    };

export type DuplicateSignalCode = DuplicateSignal['code'];

/** UI labels fixed by V2 §5. */
export const DUPLICATE_SIGNAL_LABELS: Record<
  DuplicateSignalCode,
  { readonly ro: string; readonly en: string }
> = {
  IDENTICAL_FILE: { ro: 'Fișier identic', en: 'Identical file' },
  POSSIBLE_SAME_DOCUMENT: { ro: 'Posibil același document', en: 'Possible same document' },
  VISUALLY_SIMILAR: { ro: 'Document vizual similar', en: 'Visually similar document' },
  INSUFFICIENT_SIGNAL: { ro: 'Semnal insuficient', en: 'Insufficient signal' },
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
      /** True when at least one signal other than INSUFFICIENT_SIGNAL is present. */
      readonly hasWarning: boolean;
      readonly signals: readonly DuplicateSignal[];
      /** Context for the reviewer: fields filled in on both sides that disagree. */
      readonly differingFields: readonly MetadataField[];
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
): { compared: boolean; matches: Extract<DuplicateSignal, { code: 'VISUALLY_SIMILAR' }>['pages'] } {
  let compared = false;
  const matches: Array<{ firstPage: number; secondPage: number; differingBits: number }> = [];
  first.pageHashes.slice(0, MAX_HASHED_PAGES).forEach((a, i) => {
    second.pageHashes.slice(0, MAX_HASHED_PAGES).forEach((b, j) => {
      const differingBits = a === null || b === null ? null : perceptualDistance(a, b);
      if (differingBits === null) return;
      compared = true;
      if (differingBits <= PERCEPTUAL_THRESHOLD_BITS) {
        matches.push({ firstPage: i + 1, secondPage: j + 1, differingBits });
      }
    });
  });
  matches.sort(
    (a, b) =>
      a.differingBits - b.differingBits || a.firstPage - b.firstPage || a.secondPage - b.secondPage
  );
  return { compared, matches };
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
  if (identical) signals.push({ code: 'IDENTICAL_FILE' });

  const firstMetadata = normalizeMetadata(first.metadata);
  const secondMetadata = normalizeMetadata(second.metadata);
  const missingFirst = missingMetadataFields(firstMetadata);
  const missingSecond = missingMetadataFields(secondMetadata);
  const differingFields = differingMetadataFields(firstMetadata, secondMetadata);
  const complete = missingFirst.length === 0 && missingSecond.length === 0;
  if (complete && differingFields.length === 0) {
    signals.push({
      code: 'POSSIBLE_SAME_DOCUMENT',
      matchedFields: ['supplier', 'date', 'documentType', 'documentNumber', 'amountMinor'],
    });
  }

  // Identical bytes are trivially similar: a second warning would add nothing.
  let visualComparison: ComparableEvaluation['visualComparison'] = 'NOT_NEEDED';
  if (!identical) {
    const { compared, matches } = comparePages(first, second);
    visualComparison = matches.length > 0 ? 'SIMILAR' : compared ? 'DIFFERENT' : 'NOT_AVAILABLE';
    if (matches.length > 0) {
      signals.push({
        code: 'VISUALLY_SIMILAR',
        pages: matches,
        thresholdBits: PERCEPTUAL_THRESHOLD_BITS,
        totalBits: PERCEPTUAL_HASH_BITS,
      });
    }
  }

  const hasWarning = signals.length > 0;
  if (!complete) signals.push({ code: 'INSUFFICIENT_SIGNAL', missingFirst, missingSecond });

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
