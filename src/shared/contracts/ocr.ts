/**
 * Frozen local ReceiptExtractor contract (V1 §7, V2 §4.1, Technical Errata §19).
 *
 * - Implemented optionally by DEV3 (#21 / G1-04) using local Tesseract.js.
 * - Advisory ONLY: never auto-approves, never mutates confirmed financial fields, never calls cloud LLMs.
 */

import type { DocumentType } from '@prisma/client';

export interface ReceiptExtractionResult {
  supplier: string | null;
  documentDate: string | null;
  documentType: DocumentType | null;
  documentNumber: string | null;
  amountMinor: number | null;
  beneficiaryCui: string | null;
  warnings: string[];
}

export interface ExtractionEvidence {
  page: number;
  snippet: string;
  ruleId: string;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
}

export interface ReceiptExtractionV2 extends ReceiptExtractionResult {
  evidence: Partial<Record<keyof ReceiptExtractionResult, ExtractionEvidence[]>>;
  engineVersion: string;
  parserVersion: string;
}

export interface ReceiptExtractor {
  extract(file: Buffer, mimeType: string): Promise<ReceiptExtractionResult | ReceiptExtractionV2>;
}
