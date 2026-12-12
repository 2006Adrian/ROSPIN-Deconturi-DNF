/**
 * Duplicate-signal contract persisted in `DuplicateReview.signals` (V2 §5, #18; engine in #22).
 *
 * Signals explain WHY a pair was flagged using codes, field names and distances only. They never
 * contain the supplier, document number, amount, file name or any other value of a document.
 * A signal is a warning for a human: it is not a fraud probability and never changes an expense.
 */

export const DUPLICATE_METADATA_FIELDS = [
  'supplier',
  'date',
  'documentType',
  'documentNumber',
  'amountMinor',
] as const;

export type DuplicateMetadataField = (typeof DUPLICATE_METADATA_FIELDS)[number];

/** Identical original bytes ("Fișier identic"). */
export interface ExactHashSignal {
  readonly type: 'EXACT_SHA256';
}

/** All normalized metadata fields are present and equal ("Posibil același document"). */
export interface MetadataMatchSignal {
  readonly type: 'METADATA_MATCH';
  readonly matchedFields: readonly DuplicateMetadataField[];
}

/** One similar page pair ("Document vizual similar"); images use page 1. */
export interface PerceptualSignal {
  readonly type: 'PERCEPTUAL_SIMILARITY';
  readonly algorithm: string;
  readonly page: number;
  readonly candidatePage: number;
  readonly distance: number;
  readonly threshold: number;
}

/** Metadata is incomplete ("Semnal insuficient"); does not mean the document is unique. */
export interface InsufficientMetadataSignal {
  readonly type: 'INSUFFICIENT_METADATA';
  readonly missingFields: readonly DuplicateMetadataField[];
}

/** Pages stored per document in `AttachmentPerceptualHash.pageHashes`. */
export const MAX_STORED_PAGE_HASHES = 10;

/**
 * Value of `AttachmentPerceptualHash.pageHashes`: one `<version>:<hex>` hash per page, in order.
 * `null` is a page without usable content. An empty or all-null list is valid and means the document
 * was processed but offers nothing to compare; a missing row means it was not processed yet.
 */
export type PageHashes = Array<string | null>;

export type DuplicateSignal =
  | ExactHashSignal
  | MetadataMatchSignal
  | PerceptualSignal
  | InsufficientMetadataSignal;
