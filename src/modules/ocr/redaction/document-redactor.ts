/**
 * Irreversible local document redactor (#70 / BP-03).
 *
 * - PNG / JPEG: blacks out RGBA pixel buffers over detected IBAN/CNP bounding boxes (with safety
 *   padding) and re-encodes cleanly via `pngjs` / `jpeg-js`, stripping EXIF and ancillary chunks.
 * - PDF: combines PDFium text-layer char boxes and Tesseract OCR word boxes, blacks out pixels on
 *   the rasterized RGBA pages, and rebuilds a flattened image-only PDF via `pdf-lib` with ZERO
 *   underlying text layer and scrubbed metadata (`Title`, `Author`, `Subject`, `Creator`,
 *   `Producer`, `Keywords`).
 */

import jpeg from 'jpeg-js';
import { PDFDocument } from 'pdf-lib';
import { PNG } from 'pngjs';
import type { AllowedAttachmentMimeType } from '@/modules/attachments/file-validation';
import { checkFile, inspectForRedaction } from '../engine';
import { OcrError } from '../errors';
import { OCR_LIMITS } from '../limits';
import { detectPiiOnPages } from './pii-detector';
import type { DocumentRedactionResult, RedactionBox, RedactionPageSource } from './types';

function blackOutBoxesOnPage(page: RedactionPageSource, boxes: readonly RedactionBox[]): void {
  const pageBoxes = boxes.filter((b) => b.page === page.page);
  if (pageBoxes.length === 0) return;

  for (const box of pageBoxes) {
    const rawX0 = Math.floor(box.x0 * page.width);
    const rawY0 = Math.floor(box.y0 * page.height);
    const rawX1 = Math.ceil(box.x1 * page.width);
    const rawY1 = Math.ceil(box.y1 * page.height);
    const boxHeight = Math.max(1, rawY1 - rawY0);
    const padX = Math.max(4, Math.round(boxHeight * 0.3));
    const padY = Math.max(3, Math.round(boxHeight * 0.3));

    const x0 = Math.max(0, rawX0 - padX);
    const y0 = Math.max(0, rawY0 - padY);
    const x1 = Math.min(page.width, rawX1 + padX);
    const y1 = Math.min(page.height, rawY1 + padY);

    for (let y = y0; y < y1; y += 1) {
      const rowOffset = y * page.width;
      for (let x = x0; x < x1; x += 1) {
        const p = (rowOffset + x) * 4;
        page.rgba[p] = 0;
        page.rgba[p + 1] = 0;
        page.rgba[p + 2] = 0;
        page.rgba[p + 3] = 255;
      }
    }
  }
}

function encodeCleanPng(width: number, height: number, rgba: Uint8Array): Buffer {
  const png = new PNG({ width, height });
  png.data = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength);
  return PNG.sync.write(png, { colorType: 2 });
}

function encodeCleanJpeg(width: number, height: number, rgba: Uint8Array, quality = 90): Buffer {
  return Buffer.from(jpeg.encode({ width, height, data: rgba }, quality).data);
}

async function buildFlattenedImagePdf(
  pages: readonly RedactionPageSource[],
  useJpegFallback: boolean
): Promise<Buffer> {
  const pdfDoc = await PDFDocument.create({ updateMetadata: false });
  for (const page of pages) {
    const embedded = useJpegFallback
      ? await pdfDoc.embedJpg(encodeCleanJpeg(page.width, page.height, page.rgba, 85))
      : await pdfDoc.embedPng(encodeCleanPng(page.width, page.height, page.rgba));

    const pdfPage = pdfDoc.addPage([page.visualWidthPts, page.visualHeightPts]);
    pdfPage.drawImage(embedded, {
      x: 0,
      y: 0,
      width: page.visualWidthPts,
      height: page.visualHeightPts,
    });
  }

  // Scrub all standard PDF metadata fields and drop the /Info trailer entry so zero producer/author
  // or original document metadata leaks into the redacted PDF.
  pdfDoc.setTitle('');
  pdfDoc.setAuthor('');
  pdfDoc.setSubject('');
  pdfDoc.setCreator('');
  pdfDoc.setProducer('');
  pdfDoc.setKeywords([]);
  delete pdfDoc.context.trailerInfo.Info;

  return Buffer.from(await pdfDoc.save({ useObjectStreams: false }));
}

export interface DocumentRedactorOptions {
  readonly timeoutMs?: number;
}

export class LocalDocumentRedactor {
  constructor(private readonly defaultOptions: DocumentRedactorOptions = {}) {}

  async redact(
    file: Buffer,
    mimeType: string,
    options: DocumentRedactorOptions = {}
  ): Promise<DocumentRedactionResult> {
    const validatedMime = checkFile(file, mimeType) as AllowedAttachmentMimeType;
    const timeoutMs = options.timeoutMs ?? this.defaultOptions.timeoutMs ?? OCR_LIMITS.timeoutMs;
    const pages = await inspectForRedaction(file, validatedMime, timeoutMs);

    const detection = detectPiiOnPages(
      pages.map((p) => ({
        page: p.page,
        pdfWords: p.pdfWords,
        ocrWords: p.ocrWords,
        ocrRotationDegrees: p.ocrRotationDegrees,
      }))
    );

    if (detection.detectedKinds.length === 0) {
      return {
        status: 'NONE',
        detectedKinds: [],
        pageCount: pages.length,
      };
    }

    for (const page of pages) {
      blackOutBoxesOnPage(page, detection.boxes);
    }

    let redactedBuffer: Buffer;
    if (validatedMime === 'image/png') {
      const page0 = pages[0]!;
      redactedBuffer = encodeCleanPng(page0.width, page0.height, page0.rgba);
    } else if (validatedMime === 'image/jpeg') {
      const page0 = pages[0]!;
      redactedBuffer = encodeCleanJpeg(page0.width, page0.height, page0.rgba, 90);
    } else {
      redactedBuffer = await buildFlattenedImagePdf(pages, false);
      if (redactedBuffer.length > OCR_LIMITS.maxFileBytes) {
        redactedBuffer = await buildFlattenedImagePdf(pages, true);
      }
      if (redactedBuffer.length > OCR_LIMITS.maxFileBytes) {
        throw new OcrError('FILE_TOO_LARGE');
      }
    }

    return {
      status: 'REDACTED',
      detectedKinds: detection.detectedKinds,
      pageCount: pages.length,
      redactedBuffer,
      mimeType: validatedMime,
    };
  }
}

export const localDocumentRedactor = new LocalDocumentRedactor();
