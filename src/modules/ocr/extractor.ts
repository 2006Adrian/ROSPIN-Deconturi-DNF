import type { ReceiptExtractionV2, ReceiptExtractor } from '@/shared/contracts/ocr';
import type { FeatureFlags } from '@/shared/contracts/feature-flags';
import { SUPPORTED_MIME_TYPES, type SupportedMimeType, readDocument } from './engine';
import { OcrError } from './errors';
import { OCR_ENGINE_VERSION, OCR_LIMITS } from './limits';
import { parseReceipt } from './parser';

const MAGIC_BYTES: Record<SupportedMimeType, readonly number[]> = {
  'image/jpeg': [0xff, 0xd8, 0xff],
  'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  'application/pdf': [0x25, 0x50, 0x44, 0x46, 0x2d],
};

function checkFile(file: Buffer, mimeType: string): SupportedMimeType {
  const supported = SUPPORTED_MIME_TYPES.find((type) => type === mimeType);
  if (!supported) throw new OcrError('UNSUPPORTED_FILE_TYPE');
  if (file.length > OCR_LIMITS.maxFileBytes) throw new OcrError('FILE_TOO_LARGE');
  if (!MAGIC_BYTES[supported].every((byte, i) => file[i] === byte)) {
    throw new OcrError('CORRUPT_FILE');
  }
  return supported;
}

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
