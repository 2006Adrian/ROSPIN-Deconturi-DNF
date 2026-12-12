import { type Row } from './text';
import { findAmounts, isAcceptableAmount } from './values';
import { Findings, isUnreliable } from './findings';

/** How the amount is picked, from the strongest label to the weakest. */
type TotalKind =
  /** "Total de plată", "Total general", "Suma de ... lei" on a chitanță. */
  | 'PAYABLE'
  /** A bare "TOTAL", which on an invoice may also be the sum without TVA. */
  | 'PLAIN';

interface Candidate {
  readonly kind: TotalKind;
  readonly minor: number;
  readonly row: Row;
  readonly isForeign: boolean;
  readonly isExplicitRon: boolean;
  readonly currencyCode: string | null;
}

const TOTAL_RE = /\bT[O0]TA[L1I]A?\b/;
const PAYABLE_RE =
  /\b(?:T[O0]TA[L1I]A?|SUMA|VALOARE)\b.{0,20}\b(?:DE PLATA|DE ACHITAT|PLATA)\b|\bT[O0]TA[L1I] (?:GENERAL|FACTURA|BON)\b|^DE PLATA\b/;
const CHITANTA_SUM_RE = /\bSUMA\b|\bIN VALOARE DE\b/;
const VAT_INCLUDED_RE = /\(?\b(?:CU|INCLUSIV|INCL\.?) T\.?V\.?A\.?\)?|\(T\.?V\.?A\.? INCLUS[A]?\)/g;
const VAT_RE = /\bT\.?V\.?A\b/;
const WITHOUT_VAT_RE = /\bFARA T\.?V\.?A\b|\bNET[AO]?\b|\bBAZA\b/;
/** Words that turn a "total" into the total of something else. */
const OTHER_TOTAL_RE =
  /\b(?:REDUCER\w*|DISCOUNT\w*|ARTICOLE|PRODUSE|BUC|CANTITATE|PUNCTE|ECONOMI\w*|NUMERAR|CARD\w*|CASH|REST|PLATI|INCASAT|ACHITAT|AVANS|SOLD|PARTIAL|TICHETE?|ZILNIC|BONUS|GARANTI\w*)\b/;
const SUBTOTAL_RE = /\bSUB ?-?T[O0]TA[L1I]/;

const PAYMENT_RE =
  /^(?:PLATA |ACHITAT |INCASAT )?(?:CU |PRIN )?(?:NUMERAR|CASH|CARD\w*|TICHETE?|VOUCHER)\b/;
const CASH_RE = /NUMERAR|CASH/;
const CHANGE_RE = /^REST\b(?! DE PLATA)/;

const RON_RE = /\b(?:LEI|RON)\b/;
const FOREIGN = '(?:EUR|EURO|USD|GBP|CHF|HUF|MDL|PLN|CZK|BGN|[€$£])';
const FOREIGN_AMOUNT_RE = new RegExp(
  `\\d[.,]\\d{2}\\s?${FOREIGN}(?![A-Z])|(?<![A-Z])${FOREIGN}\\s?-?\\d|\\b(?:MONEDA|VALUTA)\\b[\\s:]*${FOREIGN}`
);
const FOREIGN_WORD_RE = new RegExp(`(?<![A-Z])(${FOREIGN})(?![A-Z])`);

function normalizeForeignCurrency(raw: string): string {
  switch (raw) {
    case 'EURO':
    case '€':
      return 'EUR';
    case '$':
      return 'USD';
    case '£':
      return 'GBP';
    case 'LEI':
      return 'RON';
    default:
      return raw;
  }
}

function detectCurrencyInText(text: string): string | null {
  const foreign = FOREIGN_WORD_RE.exec(text)?.[1];
  if (foreign) return normalizeForeignCurrency(foreign);
  if (RON_RE.test(text)) return 'RON';
  return null;
}

const unique = (values: readonly number[]) => [...new Set(values)];

function extractForeignHints(
  candidates: readonly Candidate[],
  rows: readonly Row[],
  hasUnreadableTotal: boolean,
  out: Findings
): void {
  const foreignCandidates = candidates.filter((c) => c.isForeign && c.currencyCode !== null);
  if (foreignCandidates.length > 0) {
    const currencies = new Set(foreignCandidates.map((c) => c.currencyCode as string));
    if (currencies.size !== 1) return;
    const currency = foreignCandidates[0]!.currencyCode as string;
    out.set('detectedCurrency', currency);
    out.addEvidence('detectedCurrency', foreignCandidates[0]!.row, 'currency.foreign', 'HIGH');

    const payable = foreignCandidates.filter((c) => c.kind === 'PAYABLE');
    const chosen = payable.length > 0 ? payable : foreignCandidates;
    const chosenTotal = chosen[0]!;
    if (
      unique(chosen.map((c) => c.minor)).length === 1 &&
      !hasUnreadableTotal &&
      isAcceptableAmount(chosenTotal.minor) &&
      !rows.some((row) => /\bSTORN/.test(row.folded)) &&
      !(chosen.length === 1 && isUnreliable(chosenTotal.row))
    ) {
      out.set('foreignAmountMinor', chosenTotal.minor);
      out.addEvidence(
        'foreignAmountMinor',
        chosenTotal.row,
        chosenTotal.kind === 'PAYABLE' ? 'foreign.payable' : 'foreign.plain',
        'HIGH'
      );
    }
    return;
  }

  // Fallback: explicit MONEDA / VALUTA cue even if total row lacked currency token
  const CURRENCY_CUE_RE = new RegExp(`\\b(?:MONEDA|VALUTA)\\b[\\s:]*(${FOREIGN}|RON|LEI)(?![A-Z])`);
  for (const row of rows) {
    const m = CURRENCY_CUE_RE.exec(row.folded);
    if (m && m[1]) {
      out.set('detectedCurrency', normalizeForeignCurrency(m[1]));
      out.addEvidence('detectedCurrency', row, 'currency.cue', 'MEDIUM');
      return;
    }
  }
}

export function parseAmount(
  rows: readonly Row[],
  documentType: string | null,
  out: Findings
): void {
  const candidates: Candidate[] = [];
  const vatAmounts: number[] = [];
  const netAmounts: number[] = [];
  const netAndVatSums: number[] = [];
  const payments: { minor: number; isCash: boolean }[] = [];
  let change: number | null = null;
  let hasChangeRow = false;
  let hasUnreadableTotal = false;

  rows.forEach((row, index) => {
    const { folded } = row;
    const label = folded.replace(VAT_INCLUDED_RE, ' ').replace(/\s+/g, ' ').trim();
    const amounts = findAmounts(folded);
    const single = amounts.length === 1 ? (amounts[0]?.minor ?? null) : null;

    if (PAYMENT_RE.test(label)) {
      if (single !== null) payments.push({ minor: single, isCash: CASH_RE.test(label) });
      return;
    }
    if (CHANGE_RE.test(label)) {
      hasChangeRow = true;
      change = single;
      return;
    }
    if (SUBTOTAL_RE.test(label)) return;
    if (WITHOUT_VAT_RE.test(label)) {
      if (single !== null) netAmounts.push(single);
      return;
    }
    if (VAT_RE.test(label)) {
      if (single !== null) vatAmounts.push(single);
      return;
    }

    const isChitantaSum = documentType === 'RECEIPT' && CHITANTA_SUM_RE.test(label);
    if (!TOTAL_RE.test(label) && !PAYABLE_RE.test(label) && !isChitantaSum) return;
    if (!isChitantaSum && OTHER_TOTAL_RE.test(label)) return;

    const add = (minor: number, kind: TotalKind, source: Row) => {
      const combined = `${folded} ${source.folded}`;
      const foreignMatch = FOREIGN_WORD_RE.exec(combined)?.[1];
      candidates.push({
        kind,
        minor,
        row: source,
        isForeign: Boolean(foreignMatch),
        isExplicitRon: RON_RE.test(combined),
        currencyCode: foreignMatch
          ? normalizeForeignCurrency(foreignMatch)
          : detectCurrencyInText(combined),
      });
    };
    const kind = PAYABLE_RE.test(label) || isChitantaSum ? 'PAYABLE' : 'PLAIN';

    if (single !== null) {
      add(single, kind, row);
    } else if (amounts.length === 2) {
      // Invoice table footer: "Total  1.050,00  220,50" is net and TVA, not the amount to pay.
      netAndVatSums.push((amounts[0]?.minor ?? 0) + (amounts[1]?.minor ?? 0));
    } else if (amounts.length === 3) {
      const [net, vat, gross] = amounts.map((a) => a.minor) as [number, number, number];
      if (net + vat === gross) add(gross, 'PAYABLE', row);
      else hasUnreadableTotal = true;
    } else if (amounts.length === 0 && row.cells.length === 1) {
      const next = amountAlone(rows[index + 1]);
      const isStackedLabels = /^[A-Z ]+:?$/.test(rows[index - 1]?.folded ?? '') && index > 0;
      const isStackedAmounts = amountAlone(rows[index + 2]) !== null;
      if (next !== null && !isStackedLabels && !isStackedAmounts) {
        add(next, kind, rows[index + 1] as Row);
      } else if (/\d/.test(label)) {
        hasUnreadableTotal = true;
      }
    } else if (amounts.length === 0 && /\d/.test(label)) {
      hasUnreadableTotal = true;
    }
  });

  const suggest = (shown: readonly Candidate[]) => {
    for (const c of shown.slice(0, 5))
      out.addEvidence('amountMinor', c.row, 'total.candidate', 'LOW');
  };
  const reject = (warning: Parameters<Findings['warn']>[0], shown: readonly Candidate[]) => {
    out.warn(warning);
    suggest(shown);
  };

  if (candidates.length === 0) {
    out.warn(
      hasUnreadableTotal || netAndVatSums.length > 0 ? 'AMOUNT_AMBIGUOUS' : 'AMOUNT_NOT_FOUND'
    );
    extractForeignHints(candidates, rows, hasUnreadableTotal, out);
    return;
  }

  const hasForeignAmounts = rows.some((row) => FOREIGN_AMOUNT_RE.test(row.folded));
  const usable = candidates.filter((c) => !c.isForeign && (c.isExplicitRon || !hasForeignAmounts));
  if (usable.length === 0) {
    extractForeignHints(candidates, rows, hasUnreadableTotal, out);
    return reject('AMOUNT_FOREIGN_CURRENCY', candidates);
  }

  const payable = usable.filter((c) => c.kind === 'PAYABLE');
  const chosen = payable.length > 0 ? payable : usable;
  const total = chosen[0] as Candidate;
  if (unique(chosen.map((c) => c.minor)).length > 1 || hasUnreadableTotal) {
    extractForeignHints(candidates, rows, hasUnreadableTotal, out);
    return reject('AMOUNT_AMBIGUOUS', usable);
  }
  if (!isAcceptableAmount(total.minor) || rows.some((row) => /\bSTORN/.test(row.folded))) {
    extractForeignHints(candidates, rows, hasUnreadableTotal, out);
    return reject('AMOUNT_NOT_POSITIVE', usable);
  }

  // Every other figure on the document has to agree with the chosen total.
  const isNetPlusVat = (net: number) => vatAmounts.some((vat) => net + vat === total.minor);
  const otherTotals = usable.filter((c) => c.minor !== total.minor).map((c) => c.minor);
  const hasConflict =
    otherTotals.some((minor) => !isNetPlusVat(minor)) ||
    netAndVatSums.some((sum) => sum !== total.minor);
  if (hasConflict) {
    extractForeignHints(candidates, rows, hasUnreadableTotal, out);
    return reject('AMOUNT_AMBIGUOUS', usable);
  }

  let isConfirmed =
    netAndVatSums.includes(total.minor) || [...netAmounts, ...otherTotals].some(isNetPlusVat);
  if (
    documentType === 'INVOICE' &&
    total.kind === 'PLAIN' &&
    vatAmounts.length > 0 &&
    !isConfirmed
  ) {
    extractForeignHints(candidates, rows, hasUnreadableTotal, out);
    return reject('AMOUNT_AMBIGUOUS', usable);
  }

  if (payments.length > 0) {
    const paid = payments.reduce((sum, payment) => sum + payment.minor, 0);
    const returned = change ?? 0;
    const isSettled =
      paid - returned === total.minor || payments.some((p) => p.minor - returned === total.minor);
    const isChangeUnknown =
      change === null && (hasChangeRow || payments.some((p) => p.isCash)) && paid > total.minor;
    if (!isSettled && !isChangeUnknown) {
      extractForeignHints(candidates, rows, hasUnreadableTotal, out);
      return reject('AMOUNT_PAYMENT_MISMATCH', usable);
    }
    isConfirmed ||= isSettled;
  }

  if (!isConfirmed && chosen.length === 1 && isUnreliable(total.row)) {
    extractForeignHints(candidates, rows, hasUnreadableTotal, out);
    return reject('AMOUNT_LOW_CONFIDENCE', usable);
  }
  out.set('amountMinor', total.minor);
  const ruleId = total.kind === 'PAYABLE' ? 'total.payable' : 'total.plain';
  for (const c of chosen.slice(0, 3)) {
    out.addEvidence('amountMinor', c.row, ruleId, isConfirmed ? 'HIGH' : 'MEDIUM');
  }
  extractForeignHints(candidates, rows, hasUnreadableTotal, out);
  if (out.fields.detectedCurrency === null) {
    out.set('detectedCurrency', 'RON');
    out.addEvidence('detectedCurrency', total.row, 'currency.ron', 'MEDIUM');
  }
}

/** The amount of a row that holds nothing else, for labels printed above their value. */
function amountAlone(row: Row | undefined): number | null {
  if (!row || row.cells.length !== 1) return null;
  if (!/^-?[\d., ]+(?:LEI|RON)?$/.test(row.folded.trim())) return null;
  const amounts = findAmounts(row.folded);
  return amounts.length === 1 ? (amounts[0]?.minor ?? null) : null;
}
