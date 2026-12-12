import { PDFiumLibrary } from '@hyzyla/pdfium';
import { EngineError } from './engine-error.mjs';
import { wordsToLines } from './layout.mjs';

const MAX_CHARS_PER_PAGE = 20_000;
/**
 * PDFium reports the spaces between words itself, even when the file only leaves a gap. This limit is
 * therefore generous: in monospaced fonts the ink of "1" and "." is far apart within one number.
 */
const MAX_LETTER_GAP_IN_SIZES = 0.8;
/** Below this many letters and digits, a page is treated as a scan and not as digital text. */
const MIN_TEXT_CHARS = 20;

export async function openPdf(bytes) {
  const library = await PDFiumLibrary.init();
  try {
    return await library.loadDocument(bytes);
  } catch (error) {
    const isLocked = /password|security/i.test(error instanceof Error ? error.message : '');
    throw new EngineError(isLocked ? 'ENCRYPTED_PDF' : 'CORRUPT_FILE');
  }
}

/**
 * Text of a digital page with its layout, or null if the page has no usable text layer.
 *
 * The wrapper's getText() drops the positions that separate the supplier and buyer columns, so this
 * reads character boxes through the PDFium module the wrapper already holds. Those members are not
 * part of its typed API, which is why the dependency is pinned to an exact version.
 */
export function extractPageText(page) {
  const { module, pageIdx } = page;
  const textPage = page.loadTextPage();
  const count = module._FPDFText_CountChars(textPage);
  if (count <= 0) return null;
  if (count > MAX_CHARS_PER_PAGE) throw new EngineError('DOCUMENT_TOO_COMPLEX');

  const rawRotation = module._FPDFPage_GetRotation(pageIdx);
  const rotation = rawRotation >= 0 && rawRotation <= 3 ? rawRotation : 0;
  const { originalWidth: width, originalHeight: height } = page.getOriginalSize();
  if (!(width > 0 && height > 0)) throw new EngineError('CORRUPT_FILE');
  // Character boxes ignore the page's /Rotate; undo it so that rows are horizontal.
  const toVisual = {
    0: (x, y) => [x, height - y],
    1: (x, y) => [y, x],
    2: (x, y) => [width - x, y],
    3: (x, y) => [height - y, width - x],
  }[rotation];
  const visualWidth = rotation === 1 || rotation === 3 ? height : width;

  const pointer = module.wasmExports.malloc(32);
  const words = [];
  let current = null;
  let readable = 0;
  let unreadable = 0;
  try {
    for (let i = 0; i < count; i += 1) {
      const codePoint = module._FPDFText_GetUnicode(textPage, i);
      const char = codePoint > 0 ? String.fromCodePoint(codePoint) : '';
      if (char === '' || /[\s\u0000-\u001f]/.test(char)) {
        current = null;
        continue;
      }
      if (/[\ufffd\ufffe\uffff\ue000-\uf8ff]/.test(char)) unreadable += 1;
      else if (/[\p{L}\p{N}]/u.test(char)) readable += 1;

      if (
        !module._FPDFText_GetCharBox(textPage, i, pointer, pointer + 8, pointer + 16, pointer + 24)
      ) {
        continue;
      }
      const box = new Float64Array(module.HEAPU8.buffer.slice(pointer, pointer + 32));
      const [left, right, bottom, top] = box;
      const [ax, ay] = toVisual(left, bottom);
      const [bx, by] = toVisual(right, top);
      const fontSize = module._FPDFText_GetFontSize(textPage, i);
      const baseline = Math.max(ay, by);
      const x0 = Math.min(ax, bx);
      const x1 = Math.max(ax, bx, x0 + 0.1);
      const size = fontSize > 1 ? fontSize : Math.max(Math.abs(ay - by), 1);
      // Glyph boxes vary with the letter, so the row position comes from the baseline.
      const y0 = baseline - size * 0.7;

      if (
        current &&
        Math.abs(current.baseline - baseline) < size * 0.4 &&
        x0 - current.x1 < size * MAX_LETTER_GAP_IN_SIZES &&
        x0 >= current.x0 - size * 0.1
      ) {
        current.text += char;
        current.x1 = Math.max(current.x1, x1);
      } else {
        current = { text: char, x0, x1, y0, y1: baseline, baseline, confidence: null };
        words.push(current);
      }
    }
  } finally {
    module.wasmExports.free(pointer);
  }

  if (readable < MIN_TEXT_CHARS || unreadable > readable * 0.1) return null;
  return wordsToLines(words, visualWidth);
}

/**
 * Extracts ALL text-layer words with character-level normalized [0..1] visual bounding boxes for
 * sensitive-data redaction, regardless of `MIN_TEXT_CHARS`.
 */
export function extractPageCharWords(page) {
  const { module, pageIdx } = page;
  const textPage = page.loadTextPage();
  const count = module._FPDFText_CountChars(textPage);
  const rawRotation = module._FPDFPage_GetRotation(pageIdx);
  const rotation = rawRotation >= 0 && rawRotation <= 3 ? rawRotation : 0;
  const { originalWidth: width, originalHeight: height } = page.getOriginalSize();
  if (!(width > 0 && height > 0)) throw new EngineError('CORRUPT_FILE');

  const toVisual = {
    0: (x, y) => [x, height - y],
    1: (x, y) => [y, x],
    2: (x, y) => [width - x, y],
    3: (x, y) => [height - y, width - x],
  }[rotation];
  const visualWidth = rotation === 1 || rotation === 3 ? height : width;
  const visualHeight = rotation === 1 || rotation === 3 ? width : height;

  if (count <= 0) {
    return {
      words: [],
      hasDigitalText: false,
      visualWidthPts: visualWidth,
      visualHeightPts: visualHeight,
    };
  }
  if (count > MAX_CHARS_PER_PAGE) throw new EngineError('DOCUMENT_TOO_COMPLEX');

  const pointer = module.wasmExports.malloc(32);
  const words = [];
  let current = null;
  let readable = 0;
  let unreadable = 0;
  const clamp01 = (v) => Math.max(0, Math.min(1, v));

  try {
    for (let i = 0; i < count; i += 1) {
      const codePoint = module._FPDFText_GetUnicode(textPage, i);
      const char = codePoint > 0 ? String.fromCodePoint(codePoint) : '';
      if (char === '' || /[\s\u0000-\u001f]/.test(char)) {
        current = null;
        continue;
      }
      if (/[\ufffd\ufffe\uffff\ue000-\uf8ff]/.test(char)) unreadable += 1;
      else if (/[\p{L}\p{N}]/u.test(char)) readable += 1;

      if (
        !module._FPDFText_GetCharBox(textPage, i, pointer, pointer + 8, pointer + 16, pointer + 24)
      ) {
        continue;
      }
      const box = new Float64Array(module.HEAPU8.buffer.slice(pointer, pointer + 32));
      const [left, right, bottom, top] = box;
      const [ax, ay] = toVisual(left, bottom);
      const [bx, by] = toVisual(right, top);
      const fontSize = module._FPDFText_GetFontSize(textPage, i);
      const baseline = Math.max(ay, by);
      const x0 = Math.min(ax, bx);
      const x1 = Math.max(ax, bx, x0 + 0.1);
      const size = fontSize > 1 ? fontSize : Math.max(Math.abs(ay - by), 1);
      const glyphY0 = Math.min(ay, by, baseline - size * 0.85);
      const glyphY1 = Math.max(ay, by, baseline + size * 0.25);

      const normChar = {
        char,
        x0: clamp01(x0 / visualWidth),
        y0: clamp01(glyphY0 / visualHeight),
        x1: clamp01(x1 / visualWidth),
        y1: clamp01(glyphY1 / visualHeight),
      };

      if (
        current &&
        Math.abs(current.baseline - baseline) < size * 0.4 &&
        x0 - current.rawX1 < size * MAX_LETTER_GAP_IN_SIZES &&
        x0 >= current.rawX0 - size * 0.1
      ) {
        current.text += char;
        current.rawX1 = Math.max(current.rawX1, x1);
        current.x0 = Math.min(current.x0, normChar.x0);
        current.y0 = Math.min(current.y0, normChar.y0);
        current.x1 = Math.max(current.x1, normChar.x1);
        current.y1 = Math.max(current.y1, normChar.y1);
        current.chars.push(normChar);
      } else {
        current = {
          text: char,
          rawX0: x0,
          rawX1: x1,
          baseline,
          x0: normChar.x0,
          y0: normChar.y0,
          x1: normChar.x1,
          y1: normChar.y1,
          source: 'PDF_TEXT',
          confidence: null,
          chars: [normChar],
        };
        words.push(current);
      }
    }
  } finally {
    module.wasmExports.free(pointer);
  }

  const normalizedWords = words.map((w) => ({
    text: w.text,
    x0: w.x0,
    y0: w.y0,
    x1: w.x1,
    y1: w.y1,
    source: w.source,
    confidence: w.confidence,
    chars: w.chars,
  }));

  const hasDigitalText = readable >= MIN_TEXT_CHARS && unreadable <= readable * 0.1;
  return {
    words: normalizedWords,
    hasDigitalText,
    visualWidthPts: visualWidth,
    visualHeightPts: visualHeight,
  };
}

/** Renders a page in grayscale at up to `targetDpi`, never above the pixel budget. */
export async function rasterizePage(page, { targetDpi, maxPixels }) {
  const { originalWidth, originalHeight } = page.getOriginalSize();
  if (!(originalWidth > 0 && originalHeight > 0)) throw new EngineError('CORRUPT_FILE');
  const scale = Math.min(targetDpi / 72, Math.sqrt(maxPixels / (originalWidth * originalHeight)));
  const render = await page.render({ scale, colorSpace: 'Gray', render: 'bitmap' });
  return { width: render.width, height: render.height, data: render.data };
}

/** Renders a page in 4-channel RGBA (with form fields) at up to `targetDpi`, never above `maxPixels`. */
export async function rasterizePageRgba(page, { targetDpi, maxPixels }) {
  const { originalWidth, originalHeight } = page.getOriginalSize();
  if (!(originalWidth > 0 && originalHeight > 0)) throw new EngineError('CORRUPT_FILE');
  const scale = Math.min(targetDpi / 72, Math.sqrt(maxPixels / (originalWidth * originalHeight)));
  const render = await page.render({
    scale,
    colorSpace: 'RGBA',
    render: 'bitmap',
    renderFormFields: true,
  });
  return { width: render.width, height: render.height, data: render.data };
}
