import { checkFile, decodePages, type GrayscalePage } from './engine';
import { DECODER_LIMITS, RECEIPT_IMAGE_DECODER_VERSION } from './limits';

/**
 * Decodes receipts into grayscale pages for the duplicate review (#22). It satisfies that module's
 * `ReceiptImageDecoder` port by shape, without importing it.
 *
 * - One page per PDF page in order (at most `DECODER_LIMITS.maxPages`), exactly one for JPEG/PNG.
 * - EXIF and PDF rotation are applied, transparency is flattened on white, and pages are shrunk to
 *   `DECODER_LIMITS.maxOutputPixels`.
 * - Decoding runs in a worker thread that shares the limits and the queue of the OCR engine.
 * - It reads no text and needs no OCR flag: the caller checks its own flag and who may see the file.
 *
 * Rejects with an `OcrError`, whose message never contains document content.
 */
export class LocalReceiptImageDecoder {
  readonly version = RECEIPT_IMAGE_DECODER_VERSION;

  constructor(private readonly options: { readonly timeoutMs?: number } = {}) {}

  async decode(file: Uint8Array, mimeType: string): Promise<readonly GrayscalePage[]> {
    const type = checkFile(file, mimeType);
    return decodePages(file, type, this.options.timeoutMs ?? DECODER_LIMITS.timeoutMs);
  }
}
