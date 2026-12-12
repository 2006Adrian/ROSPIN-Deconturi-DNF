/**
 * Dedicated redaction inspection worker (#70 / BP-03).
 *
 * Runs PDFium char-box extraction + RGBA rasterization + local Tesseract OCR (`rotateAuto: false`)
 * inside an isolated worker thread so decoding, PDFium, and Tesseract never block the server,
 * cannot access network (`globalThis.fetch` blocked), and stop immediately on `worker.terminate()`.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { createWorker, OEM, PSM } from 'tesseract.js';
import { EngineError } from './engine-error.mjs';
import {
  decodeToRgba,
  looksSideways,
  prepareForOcr,
  rgbaToGray,
  rotateGray,
  toPgm,
} from './image.mjs';
import { extractPageCharWords, openPdf, rasterizePageRgba } from './pdf.mjs';

const MIN_DIMENSION = 40;

const { bytes, mimeType, tessdataDir, limits } = workerData;

// Everything needed is on disk. Any attempt to download something is a bug (E13).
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

const clamp01 = (v) => Math.max(0, Math.min(1, v));

async function recognizeNoAutoRotate(image) {
  const recognizer = await getRecognizer();
  let blocks;
  try {
    const { data } = await recognizer.recognize(
      toPgm(image),
      { rotateAuto: false },
      { text: false, blocks: true }
    );
    blocks = data.blocks ?? [];
  } catch {
    throw new EngineError('OCR_FAILED');
  }

  const rawWords = blocks
    .flatMap((b) => b.paragraphs)
    .flatMap((p) => p.lines)
    .flatMap((l) => l.words);

  const words = rawWords
    .filter(
      (w) => w.text && w.text.trim().length > 0 && w.bbox.x1 > w.bbox.x0 && w.bbox.y1 > w.bbox.y0
    )
    .map((w) => ({
      text: w.text,
      x0: clamp01(w.bbox.x0 / image.width),
      y0: clamp01(w.bbox.y0 / image.height),
      x1: clamp01(w.bbox.x1 / image.width),
      y1: clamp01(w.bbox.y1 / image.height),
      source: 'OCR',
      confidence: Math.round(w.confidence),
    }));

  const score = rawWords
    .filter((w) => Math.round(w.confidence) >= 60)
    .reduce((sum, w) => sum + (w.text.match(/[\p{L}\p{N}]/gu)?.length ?? 0), 0);
  const total = rawWords.reduce((sum, w) => sum + (w.text.match(/[\p{L}\p{N}]/gu)?.length ?? 0), 0);
  return { words, score, quality: total === 0 ? 0 : score / total };
}

async function ocrPageForRedaction(gray) {
  const prepared = prepareForOcr(gray, {
    minWidth: limits.ocrMinWidth,
    maxPixels: limits.ocrMaxPixels,
  });
  let best = null;
  for (const degrees of looksSideways(prepared) ? [90, 270, 0, 180] : [0, 180, 90, 270]) {
    const rotated = rotateGray(prepared, degrees);
    const result = await recognizeNoAutoRotate(rotated);
    if (best === null || result.score > best.score) {
      best = { ...result, degrees };
    }
    if (best.quality >= 0.5 && best.score >= 40) break;
  }
  return {
    ocrWords: best ? best.words : [],
    ocrRotationDegrees: best ? best.degrees : 0,
  };
}

async function inspectImage() {
  const rgbaImg = decodeToRgba(bytes, mimeType, limits.maxDecodedPixels);
  if (Math.min(rgbaImg.width, rgbaImg.height) < MIN_DIMENSION) {
    throw new EngineError('CORRUPT_FILE');
  }
  const gray = rgbaToGray(rgbaImg);
  const { ocrWords, ocrRotationDegrees } = await ocrPageForRedaction(gray);
  const rgba = new Uint8Array(rgbaImg.data);
  return [
    {
      page: 1,
      width: rgbaImg.width,
      height: rgbaImg.height,
      visualWidthPts: rgbaImg.width,
      visualHeightPts: rgbaImg.height,
      rgba,
      pdfWords: [],
      ocrWords,
      ocrRotationDegrees,
    },
  ];
}

async function inspectPdf() {
  const document = await openPdf(bytes);
  const pageCount = document.getPageCount();
  if (pageCount === 0) throw new EngineError('CORRUPT_FILE');
  if (pageCount > limits.maxTextPages) throw new EngineError('TOO_MANY_PAGES');

  const meta = [];
  for (let index = 0; index < pageCount; index += 1) {
    const page = document.getPage(index);
    const extracted = extractPageCharWords(page);
    meta.push({ pageNumber: index + 1, ...extracted });
    page.close();
  }

  const scannedCount = meta.filter((m) => !m.hasDigitalText).length;
  if (scannedCount > limits.maxOcrPages) throw new EngineError('TOO_MANY_PAGES');

  const runOcrAll = pageCount <= limits.maxOcrPages;
  const pages = [];
  for (let index = 0; index < pageCount; index += 1) {
    const entry = meta[index];
    const page = document.getPage(index);
    const rendered = await rasterizePageRgba(page, {
      targetDpi: limits.rasterDpi,
      maxPixels: limits.ocrMaxPixels,
    });
    page.close();

    const rgba = new Uint8Array(rendered.data);
    let ocrWords = [];
    let ocrRotationDegrees = 0;
    if (runOcrAll || !entry.hasDigitalText) {
      const gray = rgbaToGray({ width: rendered.width, height: rendered.height, data: rgba });
      const ocr = await ocrPageForRedaction(gray);
      ocrWords = ocr.ocrWords;
      ocrRotationDegrees = ocr.ocrRotationDegrees;
    }

    pages.push({
      page: entry.pageNumber,
      width: rendered.width,
      height: rendered.height,
      visualWidthPts: entry.visualWidthPts,
      visualHeightPts: entry.visualHeightPts,
      rgba,
      pdfWords: entry.words,
      ocrWords,
      ocrRotationDegrees,
    });
  }

  return pages;
}

let message;
let transfer = [];
try {
  const pages = mimeType === 'application/pdf' ? await inspectPdf() : await inspectImage();
  transfer = pages.map((p) => p.rgba.buffer);
  message = { ok: true, pages };
} catch (error) {
  message = { ok: false, code: error instanceof EngineError ? error.code : 'OCR_FAILED' };
}
parentPort.postMessage(message, transfer);
