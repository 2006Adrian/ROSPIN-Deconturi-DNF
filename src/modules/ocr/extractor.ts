import type { ReceiptExtractionV2, ReceiptExtractor } from '@/shared/contracts/ocr';
import type { FeatureFlags } from '@/shared/contracts/feature-flags';
import { checkFile, readDocument } from './engine';
import { OcrError } from './errors';
import { OCR_ENGINE_VERSION } from './limits';
import { parseReceipt } from './parser';

export interface LocalReceiptExtractorOptions {
  /** Server feature flags; images need OCR_ENABLED, PDFs PDF_EXTRACTION_ENABLED, scans both. */
  readonly flags: Pick<FeatureFlags, 'OCR_ENABLED' | 'PDF_EXTRACTION_ENABLED'>;
  readonly timeoutMs?: number;
  readonly now?: () => Date;
}

/**
 * Local, advisory receipt extractor. It returns suggestions for the form and has no side effects:
 * storing them, auditing and checking who may read the file belong to the caller.
 *
 * Failures are always an `OcrError`, after which the form is filled in by hand.
 */
export class LocalReceiptExtractor implements ReceiptExtractor {
  constructor(private readonly options: LocalReceiptExtractorOptions) {}

  async extract(file: Buffer, mimeType: string): Promise<ReceiptExtractionV2> {
    const { flags, timeoutMs, now = () => new Date() } = this.options;
    const type = checkFile(file, mimeType);
    const isEnabled = type === 'application/pdf' ? flags.PDF_EXTRACTION_ENABLED : flags.OCR_ENABLED;
    if (!isEnabled) throw new OcrError('OCR_DISABLED');
    const pages = await readDocument(file, type, { ocrEnabled: flags.OCR_ENABLED, timeoutMs });
    return parseReceipt(pages, { engineVersion: OCR_ENGINE_VERSION, now: now() });
  }
}
