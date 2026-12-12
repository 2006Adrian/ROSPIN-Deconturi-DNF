/**
 * Conservative normalisation of receipt metadata for duplicate detection (#22, V2 §5).
 *
 * Goal: the same document typed twice compares equal, while different suppliers or numbers never merge.
 * When the two goals conflict we prefer a missed warning over a wrong one, so distinctions that can be
 * meaningful are kept:
 * - the legal form is compared, not discarded: "Alfa SRL" and "Alfa SA" are different companies, but
 *   "Alfa" (form not typed) is compatible with either;
 * - separators between digits are kept: "12-3" and "1-23" are different numbers.
 */

import type { DocumentType } from '@prisma/client';
import {
  DUPLICATE_METADATA_FIELDS,
  type DuplicateMetadataField,
} from '@/shared/contracts/duplicates';
import { isValidIsoCalendarDate } from '@/shared/validation/expense-schemas';

export interface DocumentMetadataInput {
  readonly supplier: string | null;
  /** `YYYY-MM-DD`, or the UTC-midnight `Date` Prisma returns for a `@db.Date` column. */
  readonly date: Date | string | null;
  readonly documentType: DocumentType | null;
  readonly documentNumber: string | null;
  readonly amountMinor: number | null;
}

export type LegalForm = 'srl' | 'sa' | 'snc' | 'scs' | 'sca' | 'pfa';

export interface NormalizedSupplier {
  readonly name: string;
  /** `null` when no legal form was written. */
  readonly legalForm: LegalForm | null;
}

export interface NormalizedMetadata {
  readonly supplier: NormalizedSupplier | null;
  readonly date: string | null;
  readonly documentType: DocumentType | null;
  readonly documentNumber: string | null;
  readonly amountMinor: number | null;
}

export const METADATA_FIELDS: readonly DuplicateMetadataField[] = DUPLICATE_METADATA_FIELDS;

/**
 * Trailing legal forms, longest first. "II" and "IF" are deliberately absent: they cannot be told apart
 * from ordinary names such as "Hotel Carol II", and dropping them would merge different suppliers.
 */
const LEGAL_FORM_SUFFIXES: ReadonlyArray<readonly [readonly string[], LegalForm]> = [
  [['societate', 'cu', 'raspundere', 'limitata'], 'srl'],
  [['persoana', 'fizica', 'autorizata'], 'pfa'],
  [['societate', 'pe', 'actiuni'], 'sa'],
  [['s', 'r', 'l', 'd'], 'srl'],
  [['s', 'r', 'l'], 'srl'],
  [['srl', 'd'], 'srl'],
  [['s', 'a'], 'sa'],
  [['srl'], 'srl'],
  [['srld'], 'srl'],
  [['snc'], 'snc'],
  [['scs'], 'scs'],
  [['sca'], 'sca'],
  [['pfa'], 'pfa'],
  [['sa'], 'sa'],
];

/** Words that label a document number without being part of it. */
const NUMBER_LABELS = new Set(['nr', 'numar', 'numarul', 'seria', 'serie']);

/** Values people type when a document has no number: treated as missing, never as equal numbers. */
const NUMBER_PLACEHOLDERS = new Set([
  '0',
  'na',
  'n-a',
  'fn',
  'f-n',
  'fara',
  'nu',
  'x',
  'necunoscut',
]);

/**
 * Lowercases and removes diacritics. NFKD splits both the comma (ș U+0219, ț U+021B) and the cedilla
 * (ş U+015F, ţ U+0163) forms into base letter + combining mark, so both become plain "s" / "t".
 */
export function foldText(value: string): string {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

/** Folds, joins dotted abbreviations ("S.R.L." -> "srl") and splits on everything else. */
function tokenize(value: string, pattern: RegExp): string[] {
  const joined = foldText(value).replace(
    /(?<![\p{L}\p{N}])(?:\p{L}\.\s?)+\p{L}(?![\p{L}\p{N}])/gu,
    (abbreviation) => abbreviation.replace(/[.\s]/g, '')
  );
  return joined.match(pattern) ?? [];
}

export function normalizeSupplier(value: string | null): NormalizedSupplier | null {
  if (value === null) return null;
  let tokens = tokenize(value, /[\p{L}\p{N}]+/gu);
  let legalForm: LegalForm | null = null;

  for (const [suffix, form] of LEGAL_FORM_SUFFIXES) {
    const start = tokens.length - suffix.length;
    if (start >= 0 && suffix.every((token, i) => tokens[start + i] === token)) {
      tokens = tokens.slice(0, start);
      legalForm = form;
      break;
    }
  }
  // "SC Alfa SRL": the prefix only means "societate comercială" when a legal form closes the name.
  // "SC Bacău" (a sports club) keeps it.
  if (legalForm !== null && tokens.length > 1 && tokens[0] === 'sc') {
    tokens = tokens.slice(1);
  }
  return tokens.length === 0 ? null : { name: tokens.join(' '), legalForm };
}

export function suppliersMatch(a: NormalizedSupplier, b: NormalizedSupplier): boolean {
  return (
    a.name === b.name &&
    (a.legalForm === b.legalForm || a.legalForm === null || b.legalForm === null)
  );
}

/**
 * "FCT 00123", "fct-123" and "FCT123" are equal; "12-3", "1-23" and "123" stay different.
 * Leading zeros are padding on fiscal receipts, so they are dropped from each digit group.
 */
export function normalizeDocumentNumber(value: string | null): string | null {
  if (value === null) return null;
  const groups = tokenize(value, /\p{L}+|\p{N}+/gu)
    .filter((token) => !NUMBER_LABELS.has(token))
    .map((token) => token.replace(/^0+(?=\p{N})/u, ''));
  const normalized = groups.join('-');
  return normalized === '' || NUMBER_PLACEHOLDERS.has(normalized) ? null : normalized;
}

export function normalizeDate(value: Date | string | null): string | null {
  if (value === null) return null;
  if (typeof value === 'string') return isValidIsoCalendarDate(value) ? value : null;
  return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
}

export function normalizeMetadata(input: DocumentMetadataInput): NormalizedMetadata {
  const { amountMinor } = input;
  return {
    supplier: normalizeSupplier(input.supplier),
    date: normalizeDate(input.date),
    documentType: input.documentType,
    documentNumber: normalizeDocumentNumber(input.documentNumber),
    amountMinor:
      amountMinor !== null && Number.isSafeInteger(amountMinor) && amountMinor > 0
        ? amountMinor
        : null,
  };
}

export function missingMetadataFields(metadata: NormalizedMetadata): DuplicateMetadataField[] {
  return METADATA_FIELDS.filter((field) => metadata[field] === null);
}

/** Fields filled in on both sides whose normalised values differ. */
export function differingMetadataFields(
  a: NormalizedMetadata,
  b: NormalizedMetadata
): DuplicateMetadataField[] {
  return METADATA_FIELDS.filter((field) => {
    if (a[field] === null || b[field] === null) return false;
    if (field === 'supplier') return !suppliersMatch(a.supplier!, b.supplier!);
    return a[field] !== b[field];
  });
}
