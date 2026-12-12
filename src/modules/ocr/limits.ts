/**
 * Resource limits and versions of the local OCR engine (V2 §4.2, Technical Errata E13).
 */

export const OCR_LIMITS = {
  maxFileBytes: 10 * 1024 * 1024,
  /** 12 MP counted as 12 × 2^20, so the usual 4032 × 3024 phone photo (12.19 million) still fits. */
  maxDecodedPixels: 12 * 1024 * 1024,
  /** Scanned pages that need OCR. */
  maxOcrPages: 5,
  /** Pages of a digital PDF, whose text is read directly and cheaply. */
  maxTextPages: 20,
  /** One document per worker; at most two at a time. */
  maxWorkers: 2,
  /** Requests waiting for a worker. Beyond this, the engine refuses instead of piling up files. */
  maxQueued: 8,
  /** Covers the whole attempt, including the time spent waiting for a worker. */
  timeoutMs: 30_000,
  ocrMinWidth: 1000,
  ocrMaxPixels: 4_000_000,
  rasterDpi: 250,
} as const;

/** Limits of the decoder used for visual comparison (#22); file size and worker count are shared. */
export const DECODER_LIMITS = {
  /** Later pages of a longer PDF are not decoded. */
  maxPages: 10,
  /** Pages are shrunk to this size, which is plenty for comparing them and cheap to hand over. */
  maxOutputPixels: 1024 * 1024,
  rasterDpi: 100,
  /** Shorter than for OCR: one request may decode several documents. */
  timeoutMs: 15_000,
} as const;

/** Bump the `pre` suffix whenever image preparation or layout reconstruction changes. */
export const OCR_ENGINE_VERSION =
  'tesseract.js@7.0.0;tessdata_fast@87416418:ron+eng;pdfium@3.0.1;pre@1';

/** Bump the `v` number whenever decoded pixels change: stored hashes are keyed by it. */
export const RECEIPT_IMAGE_DECODER_VERSION = 'v1-jpegjs0.4.4-pngjs7.0.0-pdfium3.0.1';

/** Bump whenever a parser rule changes: cached results are keyed by it. */
export const RECEIPT_PARSER_VERSION = 'ro-receipt-parser@1.0.0';
