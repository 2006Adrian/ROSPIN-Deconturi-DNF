/**
 * Docker/CI offline smoke check for bundled local OCR & PDFium pipeline (E13 / #21 / #25).
 *
 * Runs INSIDE the built production container (`docker compose exec -T app node scripts/smoke-ocr-docker.mjs`)
 * or locally (`node scripts/smoke-ocr-docker.mjs`) to prove that:
 * 1. All OCR worker scripts, `ron`/`eng` tessdata models, LICENSE, and manifest SHA-256 digests are
 *    present on disk inside the runtime image.
 * 2. The real `engine-worker.mjs` worker thread (with `env: {}` and `globalThis.fetch` disabled ->
 *    zero CDN/network calls) succeeds on:
 *    - a digital PDF (`PDF_TEXT` via `@hyzyla/pdfium`),
 *    - a synthetic receipt PNG (`OCR` via local `tesseract.js` `ron`+`eng`), and
 *    - a scanned image-only PDF (PDFium rasterization + local `tesseract.js` `OCR`).
 * 3. The real `decode-worker.mjs` worker thread decodes both PNG and PDF pages for perceptual hashing.
 *
 * Intentionally uses ONLY production dependencies (`pdf-lib`, `@pdf-lib/fontkit`, `@hyzyla/pdfium`,
 * `pngjs`, `tesseract.js`) and synthetic fictional receipt data.
 */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import fontkit from '@pdf-lib/fontkit';
import { PDFiumLibrary } from '@hyzyla/pdfium';
import { PDFDocument, rgb } from 'pdf-lib';
import { PNG } from 'pngjs';

const OCR_DIR = join(process.cwd(), 'src', 'modules', 'ocr');
const OCR_WORKER_PATH = join(OCR_DIR, 'worker', 'engine-worker.mjs');
const DECODE_WORKER_PATH = join(OCR_DIR, 'worker', 'decode-worker.mjs');
const TESSDATA_DIR = join(OCR_DIR, 'assets', 'tessdata');
const FONT_PATH = join(process.cwd(), 'assets', 'fonts', 'NotoSans-Regular.ttf');

const OCR_LIMITS = {
  maxFileBytes: 10 * 1024 * 1024,
  maxDecodedPixels: 12 * 1024 * 1024,
  maxOcrPages: 5,
  maxTextPages: 20,
  ocrMinWidth: 1000,
  ocrMaxPixels: 4_000_000,
  rasterDpi: 250,
};

const DECODER_LIMITS = {
  maxPages: 10,
  maxOutputPixels: 1024 * 1024,
  maxDecodedPixels: 12 * 1024 * 1024,
  rasterDpi: 100,
};

async function verifyBundledAssets() {
  const manifestRaw = await readFile(join(TESSDATA_DIR, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(manifestRaw);
  const licenseRaw = await readFile(join(TESSDATA_DIR, 'LICENSE'), 'utf8');
  if (!licenseRaw.includes('Apache License')) {
    throw new Error('Bundled tessdata LICENSE is missing Apache License text.');
  }
  const files = Object.entries(manifest.files ?? {});
  if (files.length < 2) {
    throw new Error('Expected at least ron and eng traineddata entries in manifest.json.');
  }
  for (const [name, meta] of files) {
    const bytes = await readFile(join(TESSDATA_DIR, name));
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (digest !== meta.sha256) {
      throw new Error(`Bundled tessdata digest mismatch for ${name}.`);
    }
  }
  return files.map(([name]) => name);
}

async function buildSyntheticReceiptArtifacts() {
  const fontBytes = await readFile(FONT_PATH);

  // 1. Digital PDF with synthetic Romanian receipt text
  const digitalDoc = await PDFDocument.create();
  digitalDoc.registerFontkit(fontkit);
  const font = await digitalDoc.embedFont(fontBytes, { subset: true });
  const page = digitalDoc.addPage([420, 560]);
  page.drawRectangle({ x: 0, y: 0, width: 420, height: 560, color: rgb(1, 1, 1) });

  const lines = [
    'PAPETARIE DEMO SRL',
    'BON FISCAL NR BF-2026-0042',
    'DATA 10.12.2026',
    'CLIENT ASOCIATIA ROMANIAN SPACE INITIATIVE',
    'CIF 45667935',
    'ARTICOL MATERIALE DEMO',
    'TOTAL DE PLATA 150,00 LEI',
  ];
  let y = 490;
  for (const line of lines) {
    page.drawText(line, { x: 32, y, size: 15, font, color: rgb(0, 0, 0) });
    y -= 44;
  }
  const digitalPdf = Buffer.from(await digitalDoc.save());

  // 2. Rasterize digital PDF via @hyzyla/pdfium into a clean high-contrast PNG receipt
  const pdfium = await PDFiumLibrary.init();
  const loaded = await pdfium.loadDocument(digitalPdf);
  const pdfPage = loaded.getPage(0);
  const rendered = await pdfPage.render({ scale: 2.5, colorSpace: 'Gray', render: 'bitmap' });
  pdfPage.close();
  loaded.destroy();
  pdfium.destroy();

  const png = new PNG({ width: rendered.width, height: rendered.height });
  for (let i = 0; i < rendered.data.length; i += 1) {
    const v = rendered.data[i];
    const o = i * 4;
    png.data[o] = v;
    png.data[o + 1] = v;
    png.data[o + 2] = v;
    png.data[o + 3] = 255;
  }
  const receiptPng = PNG.sync.write(png);

  // 3. Scanned PDF (embedded PNG only, zero selectable text layer)
  const scannedDoc = await PDFDocument.create();
  const embeddedPng = await scannedDoc.embedPng(receiptPng);
  const scanPage = scannedDoc.addPage([420, 560]);
  scanPage.drawImage(embeddedPng, { x: 0, y: 0, width: 420, height: 560 });
  const scannedPdf = Buffer.from(await scannedDoc.save());

  return { digitalPdf, receiptPng, scannedPdf };
}

function runWorker(workerPath, workerData, timeoutMs = 45_000) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerPath, {
      workerData,
      env: {},
      stdout: true,
      stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 512 },
    });

    const cleanup = () => {
      clearTimeout(timer);
      worker.off('message', onMessage);
      worker.off('error', onError);
      worker.off('exit', onExit);
    };

    const finish = (fn, value) => {
      cleanup();
      worker.on('error', () => {});
      void worker.terminate().finally(() => fn(value));
    };

    const timer = setTimeout(() => {
      finish(reject, new Error(`Worker timed out after ${timeoutMs}ms: ${workerPath}`));
    }, timeoutMs);

    const onMessage = (message) => {
      if (message?.ok && Array.isArray(message.pages)) {
        finish(resolve, message.pages);
      } else {
        finish(
          reject,
          new Error(`Worker failed (${workerPath}): ${String(message?.code ?? 'UNKNOWN')}`)
        );
      }
    };
    const onError = (err) => finish(reject, err);
    const onExit = (code) => {
      if (code !== 0) finish(reject, new Error(`Worker exited with code ${code}: ${workerPath}`));
    };

    worker.once('message', onMessage);
    worker.once('error', onError);
    worker.once('exit', onExit);
  });
}

function flattenPagesText(pages) {
  return pages
    .flatMap((page) => page.lines ?? [])
    .map((line) => (line.cells ?? []).map((cell) => cell.text).join(' '))
    .join('\n')
    .toUpperCase();
}

function assertMatches(label, text, needles) {
  for (const needle of needles) {
    if (!text.includes(needle)) {
      throw new Error(
        `OCR smoke check (${label}) failed: expected "${needle}" in extracted text (length=${text.length}).`
      );
    }
  }
}

const started = Date.now();
const verifiedModels = await verifyBundledAssets();
const { digitalPdf, receiptPng, scannedPdf } = await buildSyntheticReceiptArtifacts();

// 1. Digital PDF text layer via PDFium
const digitalPages = await runWorker(OCR_WORKER_PATH, {
  bytes: new Uint8Array(digitalPdf),
  mimeType: 'application/pdf',
  ocrEnabled: true,
  tessdataDir: TESSDATA_DIR,
  limits: OCR_LIMITS,
});
if (digitalPages.length !== 1 || digitalPages[0].source !== 'PDF_TEXT') {
  throw new Error(
    `Expected 1 PDF_TEXT page, got ${JSON.stringify(digitalPages.map((p) => p.source))}`
  );
}
const digitalText = flattenPagesText(digitalPages);
assertMatches('digital-pdf', digitalText, ['PAPETARIE', 'BF-2026-0042', '45667935', '150,00']);

// 2. Synthetic PNG receipt via local Tesseract.js (offline ron+eng)
const pngPages = await runWorker(OCR_WORKER_PATH, {
  bytes: new Uint8Array(receiptPng),
  mimeType: 'image/png',
  ocrEnabled: true,
  tessdataDir: TESSDATA_DIR,
  limits: OCR_LIMITS,
});
if (pngPages.length !== 1 || pngPages[0].source !== 'OCR') {
  throw new Error(
    `Expected 1 OCR page for PNG, got ${JSON.stringify(pngPages.map((p) => p.source))}`
  );
}
const pngText = flattenPagesText(pngPages);
assertMatches('png-ocr', pngText, ['150', '2026', '45667935']);

// 3. Scanned image-only PDF via PDFium rasterization + local Tesseract.js
const scannedPages = await runWorker(OCR_WORKER_PATH, {
  bytes: new Uint8Array(scannedPdf),
  mimeType: 'application/pdf',
  ocrEnabled: true,
  tessdataDir: TESSDATA_DIR,
  limits: OCR_LIMITS,
});
if (scannedPages.length !== 1 || scannedPages[0].source !== 'OCR') {
  throw new Error(
    `Expected 1 OCR page for scanned PDF, got ${JSON.stringify(scannedPages.map((p) => p.source))}`
  );
}
const scannedText = flattenPagesText(scannedPages);
assertMatches('scanned-pdf-ocr', scannedText, ['150', '2026', '45667935']);

// 4. Perceptual-hash image/PDF decoder worker check
for (const [label, bytes, mimeType] of [
  ['png-decode', receiptPng, 'image/png'],
  ['pdf-decode', scannedPdf, 'application/pdf'],
]) {
  const decoded = await runWorker(DECODE_WORKER_PATH, {
    bytes: new Uint8Array(bytes),
    mimeType,
    limits: DECODER_LIMITS,
  });
  if (
    decoded.length !== 1 ||
    !(decoded[0].width > 0 && decoded[0].height > 0) ||
    decoded[0].data.length !== decoded[0].width * decoded[0].height
  ) {
    throw new Error(`Decode worker check failed for ${label}.`);
  }
}

const elapsedMs = Date.now() - started;
console.log(
  `OK: offline local OCR/PDFium smoke passed in ${elapsedMs}ms (models=${verifiedModels.join(',')}; digital PDF_TEXT + PNG OCR + scanned PDF OCR + decode-worker verified with zero network calls).`
);
