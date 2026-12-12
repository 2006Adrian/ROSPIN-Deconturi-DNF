import type { TextPage } from '@/modules/ocr/document-text';
import { parseReceipt } from '@/modules/ocr/parser';

/** Fictional tax codes: 99999 prefix, valid control digit. */
export const SUPPLIER_CUI = '9999901017';
export const BUYER_CUI = '9999990014';

const PAGE_COLUMNS = 80;

/**
 * Builds a page from plain text as the engine would: two or more spaces start a new cell, placed
 * according to its column.
 */
export function page(text: string, confidence: number | null = null, pageNumber = 1): TextPage {
  const lines = text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => ({
      cells: [...line.matchAll(/\S+(?: \S+)*/g)].map((match) => ({
        text: match[0],
        x0: match.index / PAGE_COLUMNS,
        x1: (match.index + match[0].length) / PAGE_COLUMNS,
        confidence,
      })),
    }));
  return { page: pageNumber, source: confidence === null ? 'PDF_TEXT' : 'OCR', lines };
}

export function parse(text: string | TextPage[], confidence: number | null = null) {
  const pages = typeof text === 'string' ? [page(text, confidence)] : text;
  return parseReceipt(pages, { engineVersion: 'test', now: new Date('2026-12-12T12:00:00Z') });
}
