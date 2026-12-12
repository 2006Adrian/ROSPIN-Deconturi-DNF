/**
 * Decodes a document into small grayscale pages for visual comparison (#22). Runs in a worker thread
 * of its own, like the OCR engine, but loads neither Tesseract nor its models.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { EngineError } from './engine-error.mjs';
import { decodeToGray, shrinkGray } from './image.mjs';
import { openPdf, rasterizePage } from './pdf.mjs';

const { bytes, mimeType, limits } = workerData;

// Everything needed is on disk. Any attempt to download something is a bug.
globalThis.fetch = () => Promise.reject(new EngineError('ENGINE_UNAVAILABLE'));

async function decodePdf() {
  const document = await openPdf(bytes);
  const pageCount = document.getPageCount();
  if (pageCount === 0) throw new EngineError('CORRUPT_FILE');
  const pages = [];
  for (let index = 0; index < Math.min(pageCount, limits.maxPages); index += 1) {
    const page = document.getPage(index);
    const image = await rasterizePage(page, {
      targetDpi: limits.rasterDpi,
      maxPixels: limits.maxOutputPixels,
    });
    page.close();
    // Copied, so that the message never drags the memory of PDFium along.
    pages.push({ ...image, data: new Uint8Array(image.data) });
  }
  return pages;
}

let message;
try {
  const pages =
    mimeType === 'application/pdf'
      ? await decodePdf()
      : [
          shrinkGray(
            decodeToGray(bytes, mimeType, limits.maxDecodedPixels),
            limits.maxOutputPixels
          ),
        ];
  message = { ok: true, pages };
} catch (error) {
  message = { ok: false, code: error instanceof EngineError ? error.code : 'CORRUPT_FILE' };
}
parentPort.postMessage(message);
