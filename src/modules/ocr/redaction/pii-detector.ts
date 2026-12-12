/**
 * Local sensitive-data (IBAN & Romanian CNP) detector with page bounding boxes (#70 / BP-03).
 *
 * Rules:
 * - Reuses E06 IBAN detection (`detectForbiddenIbanInText`, ISO-13616 lengths + MOD-97,
 *   Romanian 24-char BBAN structure, and synthetic TEST fixtures) across single tokens,
 *   multi-word/spaced tokens on a line, and line-wrapped continuations.
 * - Validates Romanian 13-digit CNPs structurally (S, calendar date, county code, NNN != 000)
 *   and against the official mod-11 checksum.
 * - Returns ONLY category codes (`'IBAN' | 'CNP'`) and normalized page bounding boxes — never logs
 *   or returns raw IBAN/CNP values.
 */

import { detectForbiddenIbanInText } from '@/shared/privacy/iban-detector';
import type { AutoRedactionDetectedKind } from '@/shared/validation/g1-schemas';
import type { PositionedWord, PiiDetectionResult, RedactionBox } from './types';

const CNP_WEIGHTS = [2, 7, 9, 1, 4, 6, 3, 5, 8, 2, 7, 9] as const;
const VALID_CNP_COUNTIES = new Set<number>([
  ...Array.from({ length: 48 }, (_, i) => i + 1), // 01..48 (historical Bucharest 47/48 included)
  51, // Călărași
  52, // Giurgiu
  70, // Unique county code (MAI 2024+)
]);

const ALNUM_TOKEN_RE = /[A-Za-z0-9]+/g;
const ATTACHED_IBAN_LABEL_RE = /^IBAN(?=[A-Za-z]{2}(?:\d{2}|$))/i;
const ATTACHED_CNP_LABEL_RE = /^CNP(?=\d+$)/i;
const COUNTRY_TOKEN_RE = /^[A-Za-z]{2}$/;
const IBAN_TOKEN_START_RE = /^[A-Za-z]{2}\d{2}[A-Za-z0-9]*$/;
const GROUP_SEPARATOR_RE = /^[\s.-]+$/;
const CNP_SEPARATOR_RE = /^[\s-]+$/;

const MAX_IBAN_WORD_GAP_IN_HEIGHTS = 8;
const MAX_CNP_WORD_GAP_IN_HEIGHTS = 2.5;
const MERGE_BOX_MAX_GAP_NORMALIZED = 0.15;

export function isValidRomanianCnp(raw: string): boolean {
  if (!/^\d{13}$/.test(raw)) return false;
  const s = Number(raw[0]);
  if (s < 1 || s > 9) return false;
  const yy = Number(raw.slice(1, 3));
  const mm = Number(raw.slice(3, 5));
  const dd = Number(raw.slice(5, 7));
  const jj = Number(raw.slice(7, 9));
  const nnn = raw.slice(9, 12);

  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return false;
  if (!VALID_CNP_COUNTIES.has(jj)) return false;
  if (nnn === '000') return false;

  const candidateCenturies =
    s === 1 || s === 2
      ? [1900]
      : s === 3 || s === 4
        ? [1800]
        : s === 5 || s === 6
          ? [2000]
          : [1900, 2000];

  const validDate = candidateCenturies.some((century) => {
    const year = century + yy;
    const dt = new Date(Date.UTC(year, mm - 1, dd));
    return dt.getUTCFullYear() === year && dt.getUTCMonth() === mm - 1 && dt.getUTCDate() === dd;
  });
  if (!validDate) return false;

  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    sum += Number(raw[i]) * CNP_WEIGHTS[i]!;
  }
  const rem = sum % 11;
  const expectedCheck = rem === 10 ? 1 : rem;
  return Number(raw[12]) === expectedCheck;
}

interface VisualRow {
  centre: number;
  height: number;
  words: PositionedWord[];
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

function groupWordsIntoRows(words: readonly PositionedWord[]): VisualRow[] {
  const usable = words.filter((w) => w.text.trim().length > 0 && w.x1 > w.x0 && w.y1 > w.y0);
  const typicalHeight = median(usable.map((w) => w.y1 - w.y0));
  if (typicalHeight <= 0) return [];

  const rows: VisualRow[] = [];
  const sortedByY = [...usable].sort((a, b) => a.y0 + a.y1 - (b.y0 + b.y1));

  for (const word of sortedByY) {
    const centre = (word.y0 + word.y1) / 2;
    const row = rows
      .slice(-4)
      .filter((r) => Math.abs(r.centre - centre) < Math.max(r.height, typicalHeight) * 0.45)
      .sort((a, b) => Math.abs(a.centre - centre) - Math.abs(b.centre - centre))[0];
    if (row) {
      row.words.push(word);
      row.centre += (centre - row.centre) / row.words.length;
      row.height = Math.max(row.height, Math.min(word.y1 - word.y0, typicalHeight * 2));
    } else {
      rows.push({
        centre,
        height: Math.min(word.y1 - word.y0, typicalHeight * 2),
        words: [word],
      });
    }
  }

  for (const row of rows) {
    row.words.sort((a, b) => a.x0 - b.x0);
  }
  rows.sort((a, b) => a.centre - b.centre);
  return rows;
}

interface LineAlnumToken {
  readonly rowIndex: number;
  readonly wordIndex: number;
  readonly value: string;
  readonly charStart: number;
  readonly charEnd: number;
  /** Separator between the previous token in the SAME line and this token (null if first in line). */
  readonly separatorFromPrev: string | null;
  readonly gapRatioFromPrev: number;
}

function tokenizeRow(row: VisualRow, rowIndex: number): LineAlnumToken[] {
  const tokens: LineAlnumToken[] = [];
  const rowHeight = Math.max(row.height, 0.005);

  for (let wordIndex = 0; wordIndex < row.words.length; wordIndex += 1) {
    const word = row.words[wordIndex]!;
    ALNUM_TOKEN_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    let wordTokenCount = 0;
    let prevMatchEndInWord = 0;

    while ((match = ALNUM_TOKEN_RE.exec(word.text)) !== null) {
      const charStart = match.index;
      const charEnd = match.index + match[0].length;

      let separatorFromPrev: string | null = null;
      let gapRatioFromPrev = 0;

      if (wordTokenCount > 0) {
        separatorFromPrev = word.text.slice(prevMatchEndInWord, charStart);
      } else if (tokens.length > 0) {
        const prevTok = tokens[tokens.length - 1]!;
        const prevWord = row.words[prevTok.wordIndex]!;
        const trailing = prevWord.text.slice(prevTok.charEnd);
        const leading = word.text.slice(0, charStart);
        separatorFromPrev = `${trailing} ${leading}`;
        gapRatioFromPrev = Math.max(0, word.x0 - prevWord.x1) / rowHeight;
      }

      tokens.push({
        rowIndex,
        wordIndex,
        value: match[0],
        charStart,
        charEnd,
        separatorFromPrev,
        gapRatioFromPrev,
      });

      wordTokenCount += 1;
      prevMatchEndInWord = charEnd;
    }
  }

  return tokens;
}

interface RawNormalizedBox {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

function wordSliceBox(word: PositionedWord, charStart: number, charEnd: number): RawNormalizedBox {
  if (word.chars && word.chars.length === word.text.length) {
    const start = Math.max(0, Math.min(charStart, word.chars.length - 1));
    const end = Math.max(start + 1, Math.min(charEnd, word.chars.length));
    let x0 = 1;
    let y0 = 1;
    let x1 = 0;
    let y1 = 0;
    for (let i = start; i < end; i += 1) {
      const ch = word.chars[i]!;
      x0 = Math.min(x0, ch.x0);
      y0 = Math.min(y0, ch.y0);
      x1 = Math.max(x1, ch.x1);
      y1 = Math.max(y1, ch.y1);
    }
    if (x1 > x0 && y1 > y0) {
      return { x0, y0, x1, y1 };
    }
  }
  return { x0: word.x0, y0: word.y0, x1: word.x1, y1: word.y1 };
}

function spanToBoxes(
  rows: readonly VisualRow[],
  matchedTokens: readonly LineAlnumToken[],
  firstCharOffsetOverride: number,
  page: number,
  kind: AutoRedactionDetectedKind
): RedactionBox[] {
  const byRow = new Map<number, LineAlnumToken[]>();
  for (const tok of matchedTokens) {
    const list = byRow.get(tok.rowIndex) ?? [];
    list.push(tok);
    byRow.set(tok.rowIndex, list);
  }

  const out: RedactionBox[] = [];
  for (const [rowIndex, rowTokens] of byRow.entries()) {
    const row = rows[rowIndex]!;
    const perWordRanges = new Map<number, { start: number; end: number }>();

    rowTokens.forEach((tok, idx) => {
      const tokStart =
        idx === 0 && tok.rowIndex === matchedTokens[0]!.rowIndex
          ? tok.charStart + firstCharOffsetOverride
          : tok.charStart;
      const existing = perWordRanges.get(tok.wordIndex);
      if (existing) {
        existing.start = Math.min(existing.start, tokStart);
        existing.end = Math.max(existing.end, tok.charEnd);
      } else {
        perWordRanges.set(tok.wordIndex, { start: tokStart, end: tok.charEnd });
      }
    });

    const wordBoxes = [...perWordRanges.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([wordIndex, range]) => wordSliceBox(row.words[wordIndex]!, range.start, range.end));

    // Merge contiguous boxes on the same line so inter-word spaces are blacked out too.
    let current: RawNormalizedBox | null = null;
    for (const box of wordBoxes) {
      if (!current) {
        current = box;
      } else if (box.x0 - current.x1 <= MERGE_BOX_MAX_GAP_NORMALIZED) {
        current = {
          x0: Math.min(current.x0, box.x0),
          y0: Math.min(current.y0, box.y0),
          x1: Math.max(current.x1, box.x1),
          y1: Math.max(current.y1, box.y1),
        };
      } else {
        out.push({ page, kind, ...current });
        current = box;
      }
    }
    if (current) {
      out.push({ page, kind, ...current });
    }
  }

  return out;
}

function unrotateBox(box: RedactionBox, degrees: 0 | 90 | 180 | 270): RedactionBox {
  const { x0, y0, x1, y1 } = box;
  switch (degrees) {
    case 0:
      return box;
    case 90:
      return { ...box, x0: y0, y0: 1 - x1, x1: y1, y1: 1 - x0 };
    case 180:
      return { ...box, x0: 1 - x1, y0: 1 - y1, x1: 1 - x0, y1: 1 - y0 };
    case 270:
      return { ...box, x0: 1 - y1, y0: x0, x1: 1 - y0, y1: x1 };
  }
}

function detectInLayer(
  words: readonly PositionedWord[],
  page: number,
  ocrRotationDegrees: 0 | 90 | 180 | 270
): RedactionBox[] {
  const rows = groupWordsIntoRows(words);
  if (rows.length === 0) return [];

  const rowTokens = rows.map((row, idx) => tokenizeRow(row, idx));
  const boxes: RedactionBox[] = [];
  const consumedTokenKeys = new Set<string>();
  const keyOf = (t: LineAlnumToken) => `${t.rowIndex}:${t.wordIndex}:${t.charStart}`;

  // 1. Detect IBANs (same-line + wrapped-to-next-line continuation)
  for (let r = 0; r < rowTokens.length; r += 1) {
    const tokens = rowTokens[r]!;
    for (let i = 0; i < tokens.length; i += 1) {
      const first = tokens[i]!;
      if (consumedTokenKeys.has(keyOf(first))) continue;

      const stripped = first.value.replace(ATTACHED_IBAN_LABEL_RE, '');
      const labelTrimLength = first.value.length - stripped.length;
      const splitCountry = COUNTRY_TOKEN_RE.test(stripped);
      if (!splitCountry && !IBAN_TOKEN_START_RE.test(stripped)) continue;

      const matched: LineAlnumToken[] = [first];
      let combined = stripped.toUpperCase();
      let hit = detectForbiddenIbanInText(stripped).detected;

      if (!hit) {
        // Walk forward across tokens on the same line, and optionally into the start of the next line.
        let curRow = r;
        let curIdx = i;
        while (combined.length < 34) {
          const curRowTokens = rowTokens[curRow]!;
          let nextTok: LineAlnumToken | undefined;
          let wrapped = false;

          if (curIdx + 1 < curRowTokens.length) {
            nextTok = curRowTokens[curIdx + 1];
            curIdx += 1;
          } else if (curRow === r && r + 1 < rowTokens.length && combined.length >= 4) {
            // Check wrapped continuation on the immediate next visual row.
            const nextRow = rows[r + 1]!;
            const currRow = rows[r]!;
            const verticalGap = nextRow.centre - currRow.centre;
            if (verticalGap <= Math.max(currRow.height, nextRow.height) * 3.0) {
              const nextRowTokens = rowTokens[r + 1]!;
              if (nextRowTokens.length > 0) {
                curRow = r + 1;
                curIdx = 0;
                nextTok = nextRowTokens[0];
                wrapped = true;
              }
            }
          }

          if (!nextTok || consumedTokenKeys.has(keyOf(nextTok))) break;
          if (!wrapped) {
            if (
              !nextTok.separatorFromPrev ||
              !GROUP_SEPARATOR_RE.test(nextTok.separatorFromPrev) ||
              nextTok.gapRatioFromPrev > MAX_IBAN_WORD_GAP_IN_HEIGHTS
            ) {
              break;
            }
          } else {
            // Wrapped IBAN continuation lines start with alnum group tokens (not a new IBAN/prose label)
            if (!/^[A-Za-z0-9]{2,16}$/.test(nextTok.value)) break;
          }

          if (splitCountry && matched.length === 1 && !/^\d{2}/.test(nextTok.value)) {
            break;
          }

          combined += nextTok.value.toUpperCase();
          if (combined.length > 34) break;
          matched.push(nextTok);

          if (detectForbiddenIbanInText(combined).detected) {
            hit = true;
            break;
          }
        }
      }

      if (hit) {
        for (const tok of matched) consumedTokenKeys.add(keyOf(tok));
        const rawBoxes = spanToBoxes(rows, matched, labelTrimLength, page, 'IBAN');
        for (const b of rawBoxes) {
          boxes.push(unrotateBox(b, ocrRotationDegrees));
        }
      }
    }
  }

  // 2. Detect Romanian 13-digit CNPs (compact, label-prefixed, or space/hyphen grouped on a line)
  for (let r = 0; r < rowTokens.length; r += 1) {
    const tokens = rowTokens[r]!;
    for (let i = 0; i < tokens.length; i += 1) {
      const first = tokens[i]!;
      if (consumedTokenKeys.has(keyOf(first))) continue;

      const stripped = first.value.replace(ATTACHED_CNP_LABEL_RE, '');
      const labelTrimLength = first.value.length - stripped.length;
      if (!/^\d+$/.test(stripped)) continue;
      if (stripped.length > 13) continue;

      if (stripped.length === 13) {
        if (isValidRomanianCnp(stripped)) {
          consumedTokenKeys.add(keyOf(first));
          const rawBoxes = spanToBoxes(rows, [first], labelTrimLength, page, 'CNP');
          for (const b of rawBoxes) boxes.push(unrotateBox(b, ocrRotationDegrees));
        }
        continue;
      }

      // Only merge adjacent short digit groups if not immediately preceded by another glued digit group
      const prev = tokens[i - 1];
      if (
        prev &&
        /^\d+$/.test(prev.value) &&
        first.separatorFromPrev !== null &&
        CNP_SEPARATOR_RE.test(first.separatorFromPrev) &&
        first.gapRatioFromPrev <= MAX_CNP_WORD_GAP_IN_HEIGHTS
      ) {
        continue;
      }

      const matched: LineAlnumToken[] = [first];
      let digits = stripped;
      let hit = false;

      for (let j = i + 1; j < tokens.length && digits.length < 13; j += 1) {
        const nextTok = tokens[j]!;
        if (consumedTokenKeys.has(keyOf(nextTok))) break;
        if (
          !nextTok.separatorFromPrev ||
          !CNP_SEPARATOR_RE.test(nextTok.separatorFromPrev) ||
          nextTok.gapRatioFromPrev > MAX_CNP_WORD_GAP_IN_HEIGHTS
        ) {
          break;
        }
        if (!/^\d+$/.test(nextTok.value)) break;
        digits += nextTok.value;
        if (digits.length > 13) break;
        matched.push(nextTok);
        if (digits.length === 13) {
          // Ensure the next token is not another glued digit extending a longer number
          const after = tokens[j + 1];
          const gluedAfter =
            after &&
            /^\d+$/.test(after.value) &&
            after.separatorFromPrev !== null &&
            CNP_SEPARATOR_RE.test(after.separatorFromPrev) &&
            after.gapRatioFromPrev <= MAX_CNP_WORD_GAP_IN_HEIGHTS;
          if (!gluedAfter && isValidRomanianCnp(digits)) {
            hit = true;
          }
          break;
        }
      }

      if (hit) {
        for (const tok of matched) consumedTokenKeys.add(keyOf(tok));
        const rawBoxes = spanToBoxes(rows, matched, labelTrimLength, page, 'CNP');
        for (const b of rawBoxes) boxes.push(unrotateBox(b, ocrRotationDegrees));
      }
    }
  }

  return boxes;
}

export interface PageWordInput {
  readonly page: number;
  readonly pdfWords: readonly PositionedWord[];
  readonly ocrWords: readonly PositionedWord[];
  readonly ocrRotationDegrees?: 0 | 90 | 180 | 270;
}

export function detectPiiOnPages(pages: readonly PageWordInput[]): PiiDetectionResult {
  const boxes: RedactionBox[] = [];
  const kindSet = new Set<AutoRedactionDetectedKind>();

  for (const page of pages) {
    const pdfBoxes = detectInLayer(page.pdfWords, page.page, 0);
    const ocrBoxes = detectInLayer(page.ocrWords, page.page, page.ocrRotationDegrees ?? 0);
    for (const box of [...pdfBoxes, ...ocrBoxes]) {
      boxes.push(box);
      kindSet.add(box.kind);
    }
  }

  const orderedKinds: AutoRedactionDetectedKind[] = [];
  if (kindSet.has('IBAN')) orderedKinds.push('IBAN');
  if (kindSet.has('CNP')) orderedKinds.push('CNP');

  return {
    detectedKinds: orderedKinds,
    boxes,
  };
}
