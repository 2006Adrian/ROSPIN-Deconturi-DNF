/**
 * OCR/PDF engine. Runs in a worker thread of its own, one per document, so that decoding, PDFium and
 * Tesseract never block the server and can all be stopped with a single terminate().
 *
 * Plain JavaScript on purpose: it is loaded from disk by path, outside the Next.js bundle, both
 * locally and in the Docker image.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { createWorker, OEM, PSM } from 'tesseract.js';
import { EngineError } from './engine-error.mjs';
import { decodeToGray, looksSideways, prepareForOcr, rotateGray, toPgm } from './image.mjs';
import { wordsToLines } from './layout.mjs';
import { extractPageText, openPdf, rasterizePage } from './pdf.mjs';

/** Nothing readable fits in fewer pixels. */
const MIN_DIMENSION = 40;

const { bytes, mimeType, ocrEnabled, tessdataDir, limits } = workerData;

// Everything needed is on disk. Any attempt to download something is a bug.
globalThis.fetch = () => Promise.reject(new EngineError('ENGINE_UNAVAILABLE'));

let recognizerPromise = null;

async function verifyModels() {
  const manifest = JSON.parse(await readFile(join(tessdataDir, 'manifest.json'), 'utf8'));
  for (const [file, { sha256 }] of Object.entries(manifest.files)) {
    const actual = createHash('sha256')
      .update(await readFile(join(tessdataDir, file)))
      .digest('hex');
    if (actual !== sha256) throw new EngineError('ENGINE_UNAVAILABLE');
  }
}

function getRecognizer() {
  recognizerPromise ??= (async () => {
    try {
      await verifyModels();
      const recognizer = await createWorker(['ron', 'eng'], OEM.LSTM_ONLY, {
        langPath: tessdataDir,
        gzip: false,
        cacheMethod: 'none',
        // Without a handler tesseract.js throws inside a message listener.
        errorHandler: () => {},
      });
      await recognizer.setParameters({
        tessedit_pageseg_mode: PSM.SINGLE_BLOCK,
        preserve_interword_spaces: '1',
        user_defined_dpi: '300',
      });
      return recognizer;
    } catch {
      throw new EngineError('ENGINE_UNAVAILABLE');
    }
  })();
  return recognizerPromise;
}

async function recognize(image) {
  const recognizer = await getRecognizer();
  let blocks;
  try {
    const { data } = await recognizer.recognize(
      toPgm(image),
      { rotateAuto: true },
      { text: false, blocks: true }
    );
    blocks = data.blocks ?? [];
  } catch {
    throw new EngineError('OCR_FAILED');
  }
  const words = blocks
    .flatMap((b) => b.paragraphs)
    .flatMap((p) => p.lines)
    .flatMap((l) => l.words)
    .map((w) => ({ text: w.text, confidence: Math.round(w.confidence), ...w.bbox }));
  // Characters read with good confidence: grows with both the amount and the quality of the text.
  const score = words
    .filter((w) => w.confidence >= 60)
    .reduce((sum, w) => sum + (w.text.match(/[\p{L}\p{N}]/gu)?.length ?? 0), 0);
  const total = words.reduce((sum, w) => sum + (w.text.match(/[\p{L}\p{N}]/gu)?.length ?? 0), 0);
  return { words, score, quality: total === 0 ? 0 : score / total, width: image.width };
}

/** Recognizes a page, trying other orientations until one gives readable text. */
async function ocrPage(gray) {
  const prepared = prepareForOcr(gray, {
    minWidth: limits.ocrMinWidth,
    maxPixels: limits.ocrMaxPixels,
  });
  let best = null;
  for (const degrees of looksSideways(prepared) ? [90, 270, 0, 180] : [0, 180, 90, 270]) {
    const result = await recognize(rotateGray(prepared, degrees));
    if (best === null || result.score > best.score) best = result;
    if (best.quality >= 0.5 && best.score >= 40) break;
  }
  return wordsToLines(best.words, best.width);
}

async function readImage() {
  if (!ocrEnabled) throw new EngineError('OCR_DISABLED');
  const gray = decodeToGray(bytes, mimeType, limits.maxDecodedPixels);
  if (Math.min(gray.width, gray.height) < MIN_DIMENSION) throw new EngineError('CORRUPT_FILE');
  return [{ page: 1, source: 'OCR', lines: await ocrPage(gray) }];
}

async function readPdf() {
  const document = await openPdf(bytes);
  const pageCount = document.getPageCount();
  if (pageCount === 0) throw new EngineError('CORRUPT_FILE');
  if (pageCount > limits.maxTextPages) throw new EngineError('TOO_MANY_PAGES');

  const pages = [];
  for (let index = 0; index < pageCount; index += 1) {
    const page = document.getPage(index);
    const lines = extractPageText(page);
    pages.push({ page: index + 1, source: lines ? 'PDF_TEXT' : 'OCR', lines });
    page.close();
  }

  const scanned = pages.filter((p) => p.lines === null);
  if (scanned.length > limits.maxOcrPages) throw new EngineError('TOO_MANY_PAGES');
  if (scanned.length > 0 && !ocrEnabled) throw new EngineError('OCR_DISABLED');
  for (const entry of scanned) {
    const page = document.getPage(entry.page - 1);
    const image = await rasterizePage(page, {
      targetDpi: limits.rasterDpi,
      maxPixels: limits.ocrMaxPixels,
    });
    page.close();
    entry.lines = await ocrPage(image);
  }
  return pages;
}

let message;
try {
  const pages = mimeType === 'application/pdf' ? await readPdf() : await readImage();
  message = { ok: true, pages };
} catch (error) {
  message = { ok: false, code: error instanceof EngineError ? error.code : 'OCR_FAILED' };
}
parentPort.postMessage(message);
