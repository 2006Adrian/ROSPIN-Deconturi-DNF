import { MAX_LINE_AMOUNT_MINOR } from '@/shared/validation/expense-schemas';

/** Exact readers for amounts, dates and tax codes. All of them expect folded (ASCII) text. */

export interface AmountMatch {
  /** Integer bani; negative when a minus sign precedes the number. */
  readonly minor: number;
  readonly index: number;
}

// 1.234,56 | 1,234.56 | 1 234,56 | 45,50 | 45.50 — two decimals are mandatory, so that "1.234" is
// never read as either 1234 or 1.23. Percentages and parts of dates are not amounts.
const DECIMAL_AMOUNT_RE =
  /(?<![\d.,/])(-\s?)?(\d{1,3}(?:[. ]\d{3})+,\d{2}|\d{1,3}(?:[, ]\d{3})+\.\d{2}|\d{1,9}[.,]\d{2})(?![\d/]|[.,]\d| ?%)/g;
const LEI_AND_BANI_RE = /(?<![\d.,]\s?)(\d{1,7}) ?LEI,?(?: SI)? (\d{2}) ?BANI\b/g;
const WHOLE_LEI_RE = /(?<![\d.,]\s?)(\d{1,7}) ?(?:LEI|RON)\b(?!,?(?: SI)? \d{1,2} ?BANI)/g;

/** Joins the digits of lei and bani: the amount never exists as a fractional number. */
function digitsToMinor(lei: string, bani: string): number {
  return Number(`${lei.replace(/\D/g, '')}${bani}`);
}

export function findAmounts(folded: string): AmountMatch[] {
  const found: AmountMatch[] = [];
  for (const match of folded.matchAll(DECIMAL_AMOUNT_RE)) {
    const text = match[2] as string;
    const minor = digitsToMinor(text.slice(0, -3), text.slice(-2));
    found.push({ minor: match[1] ? -minor : minor, index: match.index });
  }
  if (found.length > 0) return found;
  for (const match of folded.matchAll(LEI_AND_BANI_RE)) {
    found.push({
      minor: digitsToMinor(match[1] as string, match[2] as string),
      index: match.index,
    });
  }
  for (const match of folded.matchAll(WHOLE_LEI_RE)) {
    found.push({ minor: digitsToMinor(match[1] as string, '00'), index: match.index });
  }
  return found;
}

export function isAcceptableAmount(minor: number): boolean {
  return Number.isSafeInteger(minor) && minor > 0 && minor <= MAX_LINE_AMOUNT_MINOR;
}

export interface DateMatch {
  /** `YYYY-MM-DD`, or null when the text looks like a date but is not a usable one. */
  readonly iso: string | null;
  readonly problem: 'INVALID' | 'TWO_DIGIT_YEAR' | null;
  readonly index: number;
  readonly length: number;
}

const MONTHS = [
  'IANUARIE',
  'FEBRUARIE',
  'MARTIE',
  'APRILIE',
  'MAI',
  'IUNIE',
  'IULIE',
  'AUGUST',
  'SEPTEMBRIE',
  'OCTOMBRIE',
  'NOIEMBRIE',
  'DECEMBRIE',
];
// Romanian documents write the day first; the year-first form is ISO. A slash may come before the
// date, as in "nr. 123/05.11.2026", unless slashes also separate its parts.
const DAY_FIRST_RE =
  /(?<![\d.-])(?<!\/(?=\d{1,2}\/))(\d{1,2})([./-])(\d{1,2})\2(\d{4}|\d{2})(?![\d/-]|\.\d)/g;
const YEAR_FIRST_RE = /(?<![\d./-])(\d{4})([./-])(\d{1,2})\2(\d{1,2})(?![\d/-]|\.\d)/g;
const NAMED_MONTH_RE = new RegExp(
  `(?<!\\d)(\\d{1,2})[ -](${MONTHS.join('|')})[ -](\\d{4})(?!\\d)`,
  'g'
);

function toIso(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  const isRealDay =
    year >= 2000 && date.getUTCMonth() === month - 1 && date.getUTCDate() === day && month >= 1;
  return isRealDay ? date.toISOString().slice(0, 10) : null;
}

export function findDates(folded: string): DateMatch[] {
  const found: DateMatch[] = [];
  const add = (match: RegExpExecArray, iso: string | null, problem: DateMatch['problem']) =>
    found.push({
      iso,
      problem: problem ?? (iso === null ? 'INVALID' : null),
      index: match.index,
      length: match[0].length,
    });

  for (const match of folded.matchAll(DAY_FIRST_RE)) {
    // 05-11-26 could be read in two centuries and in two orders, so it is not used.
    if (match[4]?.length === 2) add(match, null, 'TWO_DIGIT_YEAR');
    else add(match, toIso(Number(match[4]), Number(match[3]), Number(match[1])), null);
  }
  for (const match of folded.matchAll(YEAR_FIRST_RE)) {
    add(match, toIso(Number(match[1]), Number(match[3]), Number(match[4])), null);
  }
  for (const match of folded.matchAll(NAMED_MONTH_RE)) {
    const month = MONTHS.indexOf(match[2] as string) + 1;
    add(match, toIso(Number(match[3]), month, Number(match[1])), null);
  }
  return found.sort((a, b) => a.index - b.index);
}

const CUI_CONTROL_KEY = [7, 5, 3, 2, 1, 7, 5, 3, 2];

/** Checks the control digit of a Romanian CUI/CIF given without the RO prefix. */
export function isValidCui(digits: string): boolean {
  if (!/^[1-9]\d{1,9}$/.test(digits)) return false;
  const body = digits.slice(0, -1).padStart(9, '0');
  const sum = CUI_CONTROL_KEY.reduce((acc, weight, i) => acc + weight * Number(body[i]), 0);
  return ((sum * 10) % 11) % 10 === Number(digits.slice(-1));
}
