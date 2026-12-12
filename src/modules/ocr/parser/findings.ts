import type { ExtractionEvidence, ReceiptExtractionResult } from '@/shared/contracts/ocr';
import type { ExtractionWarning } from '../schema';
import { type Row, toSnippet } from './text';

export type FieldName = Exclude<keyof ReceiptExtractionResult, 'warnings'>;
type Fields = Pick<ReceiptExtractionResult, FieldName>;

/** Below this word confidence, Tesseract output is too doubtful to suggest on its own. */
const MIN_CONFIDENCE = 60;

/** True if any part of the row was read with low confidence. Digital PDF text is always reliable. */
export function isUnreliable(row: Row): boolean {
  return row.cells.some((cell) => cell.confidence !== null && cell.confidence < MIN_CONFIDENCE);
}

/** Collects values, warnings and evidence. A field stays null unless a rule sets it. */
export class Findings {
  readonly fields: Fields = {
    supplier: null,
    supplierCui: null,
    documentDate: null,
    documentType: null,
    documentNumber: null,
    amountMinor: null,
    beneficiaryCui: null,
    detectedCurrency: null,
    foreignAmountMinor: null,
  };
  readonly evidence: Partial<Record<FieldName, ExtractionEvidence[]>> = {};
  private readonly warningSet = new Set<ExtractionWarning>();

  get warnings(): ExtractionWarning[] {
    return [...this.warningSet];
  }

  set<F extends FieldName>(field: F, value: Fields[F]): void {
    this.fields[field] = value;
  }

  warn(warning: ExtractionWarning): void {
    this.warningSet.add(warning);
  }

  addEvidence(
    field: FieldName,
    row: Row,
    ruleId: string,
    confidence: ExtractionEvidence['confidence'],
    text: string = row.text
  ): void {
    const list = (this.evidence[field] ??= []);
    const snippet = toSnippet(text);
    if (list.length < 5 && !list.some((e) => e.page === row.page && e.snippet === snippet)) {
      list.push({ page: row.page, snippet, ruleId, confidence });
    }
  }
}
