import type { ReceiptExtractionResult } from '@/shared/contracts/ocr';
import { Findings, isUnreliable } from './findings';
import { type Row, isMasked } from './text';
import { type DateMatch, findDates } from './values';

type DocumentType = NonNullable<ReceiptExtractionResult['documentType']>;

/** Titles are matched at the start of a cell: in running text they refer to another document. */
const TYPE_RULES: readonly [DocumentType, RegExp][] = [
  ['FISCAL_RECEIPT', /^(?:[^A-Z]*|NR\.? ?)[B8][O0]N FISCAL\b/],
  ['INVOICE', /^(?:E-?)?FACTURA\b|^(?:NR|NUMAR)\.? FACTURA\b/],
  ['RECEIPT', /^CHITANTA\b/],
];
const NOT_FISCAL_RE =
  /^[^A-Z]*(?:(?:FACTURA )?PROFORMA|[B8][O0]N NEFISCAL|AVIZ DE INSOTIRE|DEVIZ|OFERTA|NOTA DE PLATA|BON DE COMANDA)\b/;

export function parseDocumentType(rows: readonly Row[], out: Findings): void {
  const hits = new Map<DocumentType, Row[]>();
  for (const row of rows) {
    for (const cell of row.cells) {
      const folded = cell.folded.trim();
      if (NOT_FISCAL_RE.test(folded)) {
        out.warn('NOT_A_FISCAL_DOCUMENT');
        out.addEvidence('documentType', row, 'type.not-fiscal', 'HIGH', cell.text);
        return;
      }
      for (const [type, rule] of TYPE_RULES) {
        if (rule.test(folded)) hits.set(type, [...(hits.get(type) ?? []), row]);
      }
    }
  }
  if (hits.size === 0) return out.warn('DOCUMENT_TYPE_NOT_FOUND');
  if (hits.size > 1) {
    out.warn('DOCUMENT_TYPE_AMBIGUOUS');
    for (const [row] of hits.values()) {
      if (row) out.addEvidence('documentType', row, 'type.candidate', 'LOW');
    }
    return;
  }
  const [[type, [row]]] = [...hits] as [[DocumentType, [Row]]];
  out.set('documentType', type);
  out.addEvidence('documentType', row, 'type.title', 'HIGH');
}

const NUMBER_WORD = '(?:NR|NUMAR(?:UL)?|NO)\\.?';
/** Further parts of a number such as 12/A or 2026-118, but not the date in "123/05.11.2026". */
const NUMBER_TAIL = '(?:[/-](?!\\d{1,2}[./-]\\d{1,2}[./-]\\d{2})[A-Z0-9]+)*';
/** A number, optionally with a short series in front; it must contain a digit. */
const NUMBER_VALUE = `((?:[A-Z]{1,6} )?(?=[A-Z/-]*\\d)[A-Z0-9]+${NUMBER_TAIL})`;
const SERIES_RE = new RegExp(
  `\\bSERIA[ :]*([A-Z][A-Z0-9-]{0,11})[ ,/-]*${NUMBER_WORD}[ :]*((?=[A-Z/-]*\\d)[A-Z0-9]+${NUMBER_TAIL})`
);
const NUMBER_RULES: Record<DocumentType, readonly RegExp[]> = {
  INVOICE: [
    new RegExp(`\\b${NUMBER_WORD} FACTURA[ :]+${NUMBER_VALUE}`),
    new RegExp(`^FACTURA(?: FISCALA| PROFORMA)?[ :]*${NUMBER_WORD}[ :]*${NUMBER_VALUE}`),
  ],
  RECEIPT: [new RegExp(`^CHITANTA[ :]*${NUMBER_WORD}[ :]*${NUMBER_VALUE}`)],
  FISCAL_RECEIPT: [
    /\b(?:NR|NUMAR)\.? ?(?:[B8][O0]N(?: FISCAL)?|BF)\b[ .:]*(\d{1,12})(?![\d.,/-])/,
    /\b(?:[B8][O0]N(?: FISCAL)?) ?NR\.?[ :]*(\d{1,12})(?![\d.,/-])/,
    /\bB\.?F\.?(?: NR)?[ .:]+(\d{1,12})(?![\d.,/-])/,
  ],
};
const OTHER_DOCUMENT_RE: Partial<Record<DocumentType, RegExp>> = { RECEIPT: /FACTUR/ };

export function parseDocumentNumber(rows: readonly Row[], out: Findings): void {
  const type = out.fields.documentType;
  const rules = type ? NUMBER_RULES[type] : Object.values(NUMBER_RULES).flat();
  const found: { value: string; row: Row; ruleId: string }[] = [];

  for (const row of rows) {
    for (const cell of row.cells) {
      const { text, folded } = cell;
      if (type && OTHER_DOCUMENT_RE[type]?.test(folded)) continue;
      const series = type === 'FISCAL_RECEIPT' ? null : SERIES_RE.exec(folded);
      if (series) {
        // Indexes in the folded text match the original, so the value keeps its printed form.
        const end = series.index + series[0].length;
        const seriesStart = folded.indexOf(series[1] as string, series.index + 'SERIA'.length);
        const seriesText = text.slice(seriesStart, seriesStart + (series[1] as string).length);
        const number = text.slice(end - (series[2] as string).length, end);
        found.push({ value: `${seriesText} ${number}`, row, ruleId: 'number.series' });
        continue;
      }
      for (const rule of rules) {
        const match = rule.exec(folded.trimStart());
        if (!match?.[1]) continue;
        const end = match.index + match[0].length;
        const value = text.trimStart().slice(end - match[1].length, end);
        found.push({ value, row, ruleId: 'number.label' });
        break;
      }
    }
  }

  const clean = found.filter((f) => !isMasked(f.value));
  const first = clean[0];
  if (!first) return out.warn('DOCUMENT_NUMBER_NOT_FOUND');
  if (new Set(clean.map((f) => f.value.toUpperCase())).size > 1) {
    out.warn('DOCUMENT_NUMBER_AMBIGUOUS');
    for (const f of clean) out.addEvidence('documentNumber', f.row, 'number.candidate', 'LOW');
    return;
  }
  if (clean.length === 1 && isUnreliable(first.row)) {
    out.warn('DOCUMENT_NUMBER_LOW_CONFIDENCE');
    out.addEvidence('documentNumber', first.row, 'number.candidate', 'LOW');
    return;
  }
  out.set('documentNumber', first.value);
  out.addEvidence('documentNumber', first.row, first.ruleId, type ? 'HIGH' : 'MEDIUM');
}

const ISSUE_DATE_RE =
  /(?:\bDATA(?: EMITERII| FACTURII| EMITERE| DOCUMENTULUI| BONULUI| CHITANTEI| SI ORA)?|\bEMISA?(?: LA| IN DATA DE)?)[\s:.]*$/;
const OTHER_DATE_RE =
  /SCADEN|TERMEN|LIVRAR|EXPED|EXPIR|VALABIL|PERIOAD|PANA LA|NASTER|COMAND|CONTRACT|\bAVIZ|\bPLATII\b|\bCONFORM\b/;

interface DateCandidate extends DateMatch {
  readonly row: Row;
  readonly isIssueDate: boolean;
}

/** Text printed above a date in the same column, when it is a label without a value. */
function labelAbove(rows: readonly Row[], rowIndex: number, x0: number, x1: number): string {
  const above = rows[rowIndex - 1];
  if (!above || above.page !== rows[rowIndex]?.page) return '';
  const cell = above.cells.find((c) => c.x0 < x1 && c.x1 > x0);
  return cell && !/\d/.test(cell.folded) ? cell.folded.trim() : '';
}

export function parseDocumentDate(rows: readonly Row[], now: Date, out: Findings): void {
  const candidates: DateCandidate[] = [];
  rows.forEach((row, rowIndex) => {
    let labelStart = 0;
    for (const date of findDates(row.folded)) {
      let label = row.folded.slice(labelStart, date.index).trim();
      labelStart = date.index + date.length;
      if (label === '' || label === ':') {
        const cellIndex = row.folded.slice(0, date.index).split('\t').length - 1;
        const cell = row.cells[cellIndex];
        if (cell) label = labelAbove(rows, rowIndex, cell.x0, cell.x1);
      }
      if (OTHER_DATE_RE.test(label)) continue;
      // A chitanță names the invoice it pays, with that invoice's date.
      if (out.fields.documentType === 'RECEIPT' && /FACTUR/.test(label)) continue;
      candidates.push({ ...date, row, isIssueDate: ISSUE_DATE_RE.test(label) });
    }
  });

  const labelled = candidates.filter((c) => c.isIssueDate);
  const usable = labelled.length > 0 ? labelled : candidates;
  const first = usable[0];
  if (!first) return out.warn('DATE_NOT_FOUND');

  const reject = (warning: Parameters<Findings['warn']>[0]) => {
    out.warn(warning);
    for (const c of usable) out.addEvidence('documentDate', c.row, 'date.candidate', 'LOW');
  };
  if (new Set(usable.map((c) => c.iso)).size > 1) return reject('DATE_AMBIGUOUS');
  if (first.iso === null) {
    return reject(first.problem === 'TWO_DIGIT_YEAR' ? 'DATE_TWO_DIGIT_YEAR' : 'DATE_INVALID');
  }
  // One day of tolerance covers the time zone difference between the server and Romania.
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  if (first.iso > tomorrow) return reject('DATE_IN_FUTURE');
  if (usable.length === 1 && isUnreliable(first.row)) return reject('DATE_LOW_CONFIDENCE');

  out.set('documentDate', first.iso);
  out.addEvidence(
    'documentDate',
    first.row,
    first.isIssueDate ? 'date.label' : 'date.only',
    first.isIssueDate ? 'HIGH' : 'MEDIUM'
  );
}
