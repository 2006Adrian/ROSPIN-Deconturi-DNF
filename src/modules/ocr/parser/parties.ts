import { detectForbiddenIbanInText } from '@/shared/privacy/iban-detector';
import { Findings, isUnreliable } from './findings';
import { type Cell, type Row, isMasked } from './text';
import { isValidCui } from './values';

const SUPPLIER_LABEL_RE = /^(?:DATE )?(?:FURNIZOR|VANZATOR|PRESTATOR|EMITENT)(?:UL)?\b[\s:.]*/;
const BUYER_LABEL_RE =
  /^(?:DATE )?(?:(?:CUMPARATOR|CLIENT|BENEFICIAR|PLATITOR)(?:UL)?|(?:AM PRIMIT|AM INCASAT|S-A INCASAT|S-A PRIMIT|PRIMIT|INCASAT) DE LA)\b[\s:.]*/;
/** Rows that end a party block: document title, item table, totals. */
const SECTION_END_RE =
  /^(?:FACTURA|CHITANTA|BON FISCAL|NR\.? ?(?:CRT|$)|DENUMIRE|PRODUS|ARTICOL|DESCRIERE|T[O0]TA[L1I]|SUBTOTAL|SUMA)/;

const TAX_ID =
  '(?:C\\.? ?U\\.? ?[I1L]\\.?|C\\.? ?[I1L]\\.? ?F\\.?|COD(?:UL)?(?: DE)?(?: IDENTIFICARE| INREGISTRARE)?(?: FISCALA?| TVA))';
const TAX_ID_RE = new RegExp(`(?<![A-Z])${TAX_ID}(?![A-Z])`);
const TAX_NUMBER = '[\\s:.]*(?:R[O0] ?)?(\\d{2,10})(?!\\d)';
const TAX_ID_VALUE_RE = new RegExp(`(?<![A-Z])${TAX_ID}${TAX_NUMBER}`);
const BUYER_WORD = '(?:CLIENT|CUMPARATOR|BENEFICIAR)(?:ULUI|UL)?';
const BUYER_TAX_ID_RE = new RegExp(
  `(?:${TAX_ID} ?${BUYER_WORD}|${BUYER_WORD}[ :]*${TAX_ID})(?:${TAX_NUMBER})?`
);

// SA, II and similar are also ordinary words or numerals, so they count only at the end of a name.
const LEGAL_FORM_RE =
  /(?<![A-Z])S\.? ?R\.? ?L\.?(?: ?-? ?D\.?)?(?![A-Z])|(?<=[A-Z.] ?)(?<![A-Z])(?:S\.? ?A\.?|S\.? ?N\.? ?C\.?|S\.? ?C\.? ?S\.?|P\.? ?F\.? ?A\.?|I\.? ?I\.?|I\.? ?F\.?)$/;
const NOT_A_NAME_RE =
  /^(?:ADRESA|SEDIUL|STR\b|STRADA|BD\b|REG|NR\b|J\d|IBAN|CONT\b|BANCA|TEL|EMAIL|PUNCT DE LUCRU|CAPITAL)|\bBANK\b|\bBANCA\b/;
const NAME_LABEL_RE = /^(?:DENUMIRE|NUME|FIRMA|SOCIETATE)A?\s*:\s*/;

const MAX_SECTION_ROWS = 8;
const COLUMN_TOLERANCE = 0.05;

interface PartySection {
  readonly role: 'SUPPLIER' | 'BUYER';
  readonly rowIndex: number;
  /** Cells of the block, starting with whatever follows the label on its own row. */
  readonly entries: { row: Row; cell: Cell; text: string; folded: string }[];
}

function partyRole(folded: string): PartySection['role'] | null {
  // "CIF client: ..." is a tax code line, not the start of a block.
  if (BUYER_TAX_ID_RE.test(folded)) return null;
  if (SUPPLIER_LABEL_RE.test(folded)) return 'SUPPLIER';
  return BUYER_LABEL_RE.test(folded) ? 'BUYER' : null;
}

/** Follows each party label down its own column, so side-by-side blocks are never mixed. */
function findSections(rows: readonly Row[]): PartySection[] {
  const sections: PartySection[] = [];
  rows.forEach((row, rowIndex) => {
    row.cells.forEach((cell, cellIndex) => {
      const folded = cell.folded.trim();
      const role = partyRole(folded);
      if (!role) return;
      const columnEnd = row.cells[cellIndex + 1]?.x0 ?? 1.01;
      const entries: PartySection['entries'] = [];

      const label =
        (role === 'SUPPLIER' ? SUPPLIER_LABEL_RE : BUYER_LABEL_RE).exec(folded)?.[0] ?? '';
      const rest = cell.text.trim().slice(label.length);
      if (rest.trim()) entries.push({ row, cell, text: rest, folded: folded.slice(label.length) });

      for (const below of rows.slice(rowIndex + 1, rowIndex + 1 + MAX_SECTION_ROWS)) {
        if (below.page !== row.page) break;
        const inColumn = below.cells.filter(
          (c) => c.x0 >= cell.x0 - COLUMN_TOLERANCE && c.x0 < columnEnd - COLUMN_TOLERANCE
        );
        const isEnd = inColumn.some(
          (c) => SECTION_END_RE.test(c.folded.trim()) || partyRole(c.folded.trim()) !== null
        );
        if (isEnd) break;
        for (const c of inColumn)
          entries.push({ row: below, cell: c, text: c.text, folded: c.folded });
      }
      sections.push({ role, rowIndex, entries });
    });
  });
  return sections;
}

/** The company name in a cell, cut after its legal form; null if the cell does not hold one. */
function companyName(text: string, folded: string): string | null {
  const trimmed = folded.trim().replace(/[,;]+$/, '');
  const legalForm = LEGAL_FORM_RE.exec(trimmed);
  if (!legalForm || NOT_A_NAME_RE.test(trimmed) || isMasked(text)) return null;
  const name = text
    .trim()
    .slice(0, legalForm.index + legalForm[0].length)
    .trim();
  return (name.match(/\p{L}/gu)?.length ?? 0) >= 5 ? name : null;
}

const sameName = (name: string) =>
  name
    .normalize('NFD')
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase();

function parseSupplier(
  rows: readonly Row[],
  sections: readonly PartySection[],
  out: Findings
): void {
  const buyerCells = new Set(
    sections.filter((s) => s.role === 'BUYER').flatMap((s) => s.entries.map((e) => e.cell))
  );
  const found: { name: string; row: Row; ruleId: string; hasLabel: boolean }[] = [];

  for (const section of sections.filter((s) => s.role === 'SUPPLIER')) {
    const named = section.entries.find((e) => companyName(e.text, e.folded) !== null);
    const first = section.entries[0];
    if (named) {
      const name = companyName(named.text, named.folded) as string;
      found.push({ name, row: named.row, ruleId: 'supplier.label', hasLabel: true });
    } else if (first && !TAX_ID_RE.test(first.folded) && !NOT_A_NAME_RE.test(first.folded.trim())) {
      const name = first.text.replace(NAME_LABEL_RE, '').trim();
      if (/\p{L}{3}/u.test(name) && !isMasked(name)) {
        found.push({ name, row: first.row, ruleId: 'supplier.label', hasLabel: true });
      }
    }
  }

  if (found.length === 0) {
    const firstBuyerRow = Math.min(
      rows.length,
      ...sections.filter((s) => s.role === 'BUYER').map((s) => s.rowIndex)
    );
    // Without a label, only a company named in the header, above any buyer, can be the supplier.
    rows.slice(0, Math.min(12, firstBuyerRow)).forEach((row) => {
      for (const cell of row.cells) {
        const name = companyName(cell.text, cell.folded);
        if (name && !buyerCells.has(cell) && partyRole(cell.folded.trim()) !== 'BUYER') {
          found.push({ name, row, ruleId: 'supplier.header', hasLabel: false });
        }
      }
    });
  }

  const names = new Set(found.map((f) => sameName(f.name)));
  const supplier = found[0];
  if (!supplier) return out.warn('SUPPLIER_NOT_FOUND');
  if (names.size > 1) {
    out.warn('SUPPLIER_AMBIGUOUS');
    for (const f of found) out.addEvidence('supplier', f.row, 'supplier.candidate', 'LOW', f.name);
    return;
  }
  // A misspelt name is easy to see and to fix, so it is suggested with a warning, not dropped.
  const isDoubtful = isUnreliable(supplier.row);
  if (isDoubtful) out.warn('SUPPLIER_LOW_CONFIDENCE');
  out.set('supplier', supplier.name.slice(0, 200));
  const confidence = supplier.hasLabel ? 'HIGH' : 'MEDIUM';
  out.addEvidence(
    'supplier',
    supplier.row,
    supplier.ruleId,
    isDoubtful ? 'LOW' : confidence,
    supplier.name
  );
}

const FOREIGN_VAT_RE =
  /\b(?:VAT|UST-ID|UID|NIF)\s*(?:ID|NO|NR)?[\s:.]*([A-Z]{2}[A-Z0-9]{4,14})(?![A-Z0-9])/;
const RO_PREFIXED_TAX_VALUE_RE = new RegExp(
  `(?<![A-Z])${TAX_ID}[\\s:.]*(?:(R[O0]) ?)?(\\d{2,10})(?!\\d)`
);

function parseBeneficiaryCui(
  rows: readonly Row[],
  sections: readonly PartySection[],
  out: Findings
): Set<Cell> {
  const buyer: { cui: string; row: Row; text: string; hasOwnLabel: boolean }[] = [];
  const buyerCells = new Set<Cell>();

  for (const row of rows) {
    for (const cell of row.cells) {
      const match = BUYER_TAX_ID_RE.exec(cell.folded);
      if (!match) continue;
      buyerCells.add(cell);
      if (match[1]) buyer.push({ cui: match[1], row, text: cell.text, hasOwnLabel: true });
      else {
        // Label and value in separate cells of the same row.
        const next = row.cells[row.cells.indexOf(cell) + 1];
        const value = next && /^(?:R[O0] ?)?(\d{2,10})$/.exec(next.folded.trim())?.[1];
        if (value) {
          buyerCells.add(next);
          buyer.push({ cui: value, row, text: `${cell.text} ${next.text}`, hasOwnLabel: true });
        }
      }
    }
  }
  for (const section of sections.filter((s) => s.role === 'BUYER')) {
    for (const entry of section.entries) {
      buyerCells.add(entry.cell);
    }
    const entry = section.entries.find((e) => TAX_ID_RE.test(e.folded));
    if (!entry) continue;
    const cui = TAX_ID_VALUE_RE.exec(entry.folded)?.[1];
    if (cui) buyer.push({ cui, row: entry.row, text: entry.text, hasOwnLabel: false });
  }

  const supplierCuis = new Set<string>();
  for (const row of rows) {
    for (const cell of row.cells) {
      const cui = buyerCells.has(cell) ? undefined : TAX_ID_VALUE_RE.exec(cell.folded)?.[1];
      if (cui) supplierCuis.add(cui);
    }
  }

  const found = buyer[0];
  if (!found) {
    out.warn('BENEFICIARY_CUI_NOT_FOUND');
    return buyerCells;
  }
  const reject = (warning: Parameters<Findings['warn']>[0]) => {
    out.warn(warning);
    for (const b of buyer) out.addEvidence('beneficiaryCui', b.row, 'cui.candidate', 'LOW', b.text);
  };
  if (new Set(buyer.map((b) => b.cui)).size > 1) {
    reject('BENEFICIARY_CUI_AMBIGUOUS');
    return buyerCells;
  }
  if (supplierCuis.has(found.cui)) {
    reject('BENEFICIARY_CUI_MATCHES_SUPPLIER');
    return buyerCells;
  }
  if (!isValidCui(found.cui)) {
    reject('BENEFICIARY_CUI_INVALID');
    return buyerCells;
  }
  // With a single tax code on the whole document, its place alone does not prove whose it is.
  if (!found.hasOwnLabel && supplierCuis.size === 0) {
    reject('BENEFICIARY_CUI_UNCONFIRMED');
    return buyerCells;
  }
  out.set('beneficiaryCui', found.cui);
  out.addEvidence(
    'beneficiaryCui',
    found.row,
    found.hasOwnLabel ? 'cui.buyer-label' : 'cui.buyer-section',
    found.hasOwnLabel ? 'HIGH' : 'MEDIUM',
    found.text
  );
  return buyerCells;
}

interface SupplierCuiCandidate {
  readonly value: string;
  readonly dedupKey: string;
  readonly row: Row;
  readonly text: string;
  readonly inSection: boolean;
}

function extractSupplierCuiFromText(
  folded: string,
  text: string,
  row: Row,
  inSection: boolean
): SupplierCuiCandidate | null {
  if (isMasked(text)) return null;
  const roMatch = RO_PREFIXED_TAX_VALUE_RE.exec(folded);
  if (roMatch && roMatch[2]) {
    const digits = roMatch[2];
    if (!isValidCui(digits)) return null;
    const value = roMatch[1] ? `RO${digits}` : digits;
    if (detectForbiddenIbanInText(value).detected) return null;
    return { value, dedupKey: `RO:${digits}`, row, text, inSection };
  }
  const foreignMatch = FOREIGN_VAT_RE.exec(folded);
  if (foreignMatch && foreignMatch[1]) {
    const code = foreignMatch[1];
    if (code.startsWith('RO') || detectForbiddenIbanInText(code).detected) return null;
    return { value: code, dedupKey: code, row, text, inSection };
  }
  return null;
}

function parseSupplierCui(
  rows: readonly Row[],
  sections: readonly PartySection[],
  buyerCells: ReadonlySet<Cell>,
  out: Findings
): void {
  const candidates: SupplierCuiCandidate[] = [];

  for (const section of sections.filter((s) => s.role === 'SUPPLIER')) {
    for (const entry of section.entries) {
      if (buyerCells.has(entry.cell)) continue;
      const hit = extractSupplierCuiFromText(entry.folded, entry.text, entry.row, true);
      if (hit) candidates.push(hit);
    }
  }

  if (candidates.length === 0) {
    for (const row of rows) {
      row.cells.forEach((cell, idx) => {
        if (buyerCells.has(cell) || BUYER_TAX_ID_RE.test(cell.folded)) return;
        const direct = extractSupplierCuiFromText(cell.folded, cell.text, row, false);
        if (direct) {
          candidates.push(direct);
          return;
        }
        if (TAX_ID_RE.test(cell.folded)) {
          const next = row.cells[idx + 1];
          if (next && !buyerCells.has(next)) {
            const sepMatch = /^(?:(R[O0]) ?)?(\d{2,10})$/.exec(next.folded.trim());
            if (sepMatch && sepMatch[2] && isValidCui(sepMatch[2])) {
              const value = sepMatch[1] ? `RO${sepMatch[2]}` : sepMatch[2];
              candidates.push({
                value,
                dedupKey: `RO:${sepMatch[2]}`,
                row,
                text: `${cell.text} ${next.text}`,
                inSection: false,
              });
            }
          }
        }
      });
    }
  }

  const beneficiaryDigits = out.fields.beneficiaryCui;
  const filtered = candidates.filter(
    (c) => !beneficiaryDigits || c.dedupKey !== `RO:${beneficiaryDigits}`
  );
  const first = filtered[0];
  if (!first) return;

  const distinctKeys = new Set(filtered.map((c) => c.dedupKey));
  if (distinctKeys.size > 1) {
    for (const c of filtered) {
      out.addEvidence('supplierCui', c.row, 'cui.supplier-candidate', 'LOW', c.text);
    }
    return;
  }

  if (filtered.length === 1 && isUnreliable(first.row)) {
    return;
  }

  out.set('supplierCui', first.value.slice(0, 32));
  out.addEvidence(
    'supplierCui',
    first.row,
    first.inSection ? 'cui.supplier-section' : 'cui.supplier-header',
    first.inSection ? 'HIGH' : 'MEDIUM',
    first.text
  );
}

export function parseParties(rows: readonly Row[], out: Findings): void {
  const sections = findSections(rows);
  parseSupplier(rows, sections, out);
  const buyerCells = parseBeneficiaryCui(rows, sections, out);
  parseSupplierCui(rows, sections, buyerCells, out);
}
