import { IBAN_COUNTRY_LENGTHS, hasValidIbanMod97 } from '@/shared/privacy/iban-detector';
import type { TextLine, TextPage } from '../document-text';

/** Uppercase without diacritics, one output character per input character so indexes still match. */
export function fold(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const base = (text[i] as string).normalize('NFD').charAt(0).toUpperCase();
    out += base.length === 1 ? base : text[i];
  }
  return out;
}

export interface Cell {
  readonly text: string;
  readonly folded: string;
  readonly x0: number;
  readonly x1: number;
  readonly confidence: number | null;
}

export interface Row {
  readonly page: number;
  readonly cells: readonly Cell[];
  /** Cells joined by a tab, so a pattern that uses `\s` can cross columns and one using ` ` cannot. */
  readonly text: string;
  readonly folded: string;
}

const MASK = '*';
const CELL_SEPARATOR = '\t';

const countDigits = (text: string) => text.replace(/\D/g, '').length;
const countAlnum = (text: string) => text.replace(/[^A-Z0-9]/g, '').length;

/** Lookalikes are accepted in the two check digits because OCR confuses them. */
const ROMANIAN_IBAN_RE = /\bR[O0Q][\s-]?[0-9OQDISLBZ]{2}[\s-]?[A-Z0-9]{4}(?:[\s-]?[A-Z0-9]){4,16}/g;
const FOREIGN_IBAN_RE = /\b[A-Z]{2}\d{2}(?:[ -]?[A-Z0-9]){11,30}/g;
const ACCOUNT_CUE_RE = /\b(?:IBAN|CONT(?:UL)?(?: BANCAR)?)\b[ .:]*([^\t]*)/g;
const CONTINUATION_CELL_RE = /^(?:[A-Z0-9]{4}[ -]?){1,5}[A-Z0-9]{0,4}$/;
const LONG_DIGIT_RUN_RE = /(?<![\d])\d(?:[ -]?\d){12,18}(?!\d)/g;

function isRomanianIban(candidate: string): boolean {
  const compact = candidate.replace(/[\s-]/g, '');
  // A CUI also starts with RO; only an account has the bank's letters after the check digits.
  return /[A-Z].*[A-Z]/.test(compact.slice(4, 8)) && countDigits(compact.slice(8)) >= 4;
}

/** Length of the valid IBAN at the start of the candidate, or 0. */
function foreignIbanLength(candidate: string): number {
  const expected = IBAN_COUNTRY_LENGTHS[candidate.slice(0, 2)];
  if (expected === undefined) return 0;
  let compact = '';
  for (let i = 0; i < candidate.length; i += 1) {
    if (/[A-Z0-9]/.test(candidate[i] as string)) compact += candidate[i];
    if (compact.length === expected) return hasValidIbanMod97(compact) ? i + 1 : 0;
  }
  return 0;
}

/** Ranges of a folded row that hold (parts of) bank accounts, card numbers or personal codes. */
function sensitiveRanges(folded: string): [number, number][] {
  const ranges: [number, number][] = [];
  for (const match of folded.matchAll(ROMANIAN_IBAN_RE)) {
    if (isRomanianIban(match[0])) ranges.push([match.index, match.index + match[0].length]);
  }
  for (const match of folded.matchAll(FOREIGN_IBAN_RE)) {
    const length = foreignIbanLength(match[0]);
    if (length > 0) ranges.push([match.index, match.index + length]);
  }
  for (const match of folded.matchAll(ACCOUNT_CUE_RE)) {
    const account = match[1] ?? '';
    if (countDigits(account) >= 4) {
      const end = match.index + match[0].length;
      ranges.push([end - account.length, end]);
    }
  }
  for (const match of folded.matchAll(LONG_DIGIT_RUN_RE)) {
    ranges.push([match.index, match.index + match[0].length]);
  }
  return ranges;
}

function maskRanges(text: string, ranges: readonly [number, number][]): string {
  const chars = [...text];
  for (const [start, end] of ranges) {
    for (let i = start; i < end; i += 1) if (chars[i] !== CELL_SEPARATOR) chars[i] = MASK;
  }
  return chars.join('');
}

function toRow(page: number, line: TextLine, text: string): Row {
  const texts = text.split(CELL_SEPARATOR);
  const cells = line.cells.map((cell, i) => {
    const value = texts[i] ?? '';
    return {
      text: value,
      folded: fold(value),
      x0: cell.x0,
      x1: cell.x1,
      confidence: cell.confidence,
    };
  });
  return { page, cells, text, folded: fold(text) };
}

/**
 * Turns engine output into rows, with bank accounts, card numbers and personal codes masked.
 *
 * Masking happens here, before any rule runs, so no field and no evidence snippet can contain them.
 */
export function toScrubbedRows(pages: readonly TextPage[]): Row[] {
  const rows: Row[] = [];
  for (const { page, lines } of pages) {
    let openAccountLength = 0;
    for (const line of lines) {
      const text = line.cells
        // One UTF-16 unit per character keeps the folded and original indexes aligned.
        .map((cell) => cell.text.normalize('NFC').replace(/[^ -￿]|[\ud800-\udfff]/g, ' '))
        .join(CELL_SEPARATOR);
      const folded = fold(text);
      const ranges = sensitiveRanges(folded);

      // An account wrapped or split by a wide gap continues in cells made only of character groups.
      let offset = 0;
      for (const cell of folded.split(CELL_SEPARATOR)) {
        const isMasked = ranges.some(
          ([start, end]) => start < offset + cell.length && end > offset
        );
        if (isMasked) {
          openAccountLength = ranges.reduce(
            (sum, [start, end]) => sum + countAlnum(folded.slice(start, end)),
            0
          );
        } else if (
          openAccountLength > 0 &&
          openAccountLength < 24 &&
          CONTINUATION_CELL_RE.test(cell.trim()) &&
          countDigits(cell) >= 3
        ) {
          ranges.push([offset, offset + cell.length]);
          openAccountLength += countAlnum(cell);
        }
        offset += cell.length + 1;
      }
      if (ranges.length === 0) openAccountLength = 0;
      rows.push(toRow(page, line, maskRanges(text, ranges)));
    }
  }
  return rows;
}

const MAX_SNIPPET_LENGTH = 120;

/** Short piece of a row shown to the user as evidence. */
export function toSnippet(text: string): string {
  const clean = text
    .replace(/\*[\s*-]*\*|\*/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.length > MAX_SNIPPET_LENGTH ? `${clean.slice(0, MAX_SNIPPET_LENGTH - 1)}…` : clean;
}

export function isMasked(text: string): boolean {
  return text.includes(MASK);
}
