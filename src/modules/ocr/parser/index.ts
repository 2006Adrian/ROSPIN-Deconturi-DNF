/**
 * Deterministic parser for Romanian fiscal receipts, invoices and chitanțe (V2 §4.1).
 *
 * It only reports what the document states. When the text allows two readings, the field stays null
 * with a warning, and the evidence lists the readings for the person filling in the form.
 */
import type { ReceiptExtractionV2 } from '@/shared/contracts/ocr';
import type { TextPage } from '../document-text';
import { RECEIPT_PARSER_VERSION } from '../limits';
import { receiptExtractionV2Schema } from '../schema';
import { parseAmount } from './amount';
import { parseDocumentDate, parseDocumentNumber, parseDocumentType } from './document';
import { Findings } from './findings';
import { parseParties } from './parties';
import { toScrubbedRows } from './text';

export interface ParseOptions {
  readonly engineVersion: string;
  /** Reference time for refusing dates in the future. */
  readonly now: Date;
}

export function parseReceipt(
  pages: readonly TextPage[],
  { engineVersion, now }: ParseOptions
): ReceiptExtractionV2 {
  const rows = toScrubbedRows(pages).filter((row) => row.folded.trim() !== '');
  const out = new Findings();
  if (rows.length === 0) {
    out.warn('NO_TEXT_FOUND');
  } else {
    // The type comes first: it decides how numbers, dates and totals are read.
    parseDocumentType(rows, out);
    parseDocumentNumber(rows, out);
    parseDocumentDate(rows, now, out);
    parseParties(rows, out);
    parseAmount(rows, out.fields.documentType, out);
  }
  return receiptExtractionV2Schema.parse({
    ...out.fields,
    warnings: out.warnings,
    evidence: out.evidence,
    engineVersion,
    parserVersion: RECEIPT_PARSER_VERSION,
  });
}
