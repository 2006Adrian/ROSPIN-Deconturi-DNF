/**
 * Generates the fictional OCR benchmark files in tests/fixtures/ocr-benchmark.
 *
 * Usage: node scripts/ocr/generate-benchmark.mjs <dev-font-dir> <holdout-font-dir>
 *   dev-font-dir      NotoSans-Regular.ttf and NotoSans-Bold.ttf
 *   holdout-font-dir  DejaVuSansMono.ttf and DejaVuSansMono-Bold.ttf (npm pack dejavu-fonts-ttf@2.37.3)
 *
 * The output is committed, so fonts are needed only to regenerate it. Degradation is seeded per
 * document: the same inputs give the same pixels.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import fontkit from '@pdf-lib/fontkit';
import { PDFiumLibrary } from '@hyzyla/pdfium';
import jpeg from 'jpeg-js';
import { PDFDocument, rgb } from 'pdf-lib';
import { PNG } from 'pngjs';
import { BENCHMARK_DOCUMENTS } from './benchmark-documents.mjs';

const OUTPUT_DIR = join(process.cwd(), 'tests', 'fixtures', 'ocr-benchmark', 'files');
const FIXED_DATE = new Date('2026-12-12T00:00:00Z');

const [devFontDir, holdoutFontDir] = process.argv.slice(2);
if (!devFontDir || !holdoutFontDir) {
  console.error('Usage: node scripts/ocr/generate-benchmark.mjs <dev-font-dir> <holdout-font-dir>');
  process.exit(1);
}
const FONTS = {
  dev: ['NotoSans-Regular.ttf', 'NotoSans-Bold.ttf'].map((f) => readFileSync(join(devFontDir, f))),
  holdout: ['DejaVuSansMono.ttf', 'DejaVuSansMono-Bold.ttf'].map((f) =>
    readFileSync(join(holdoutFontDir, f))
  ),
};

function seededRandom(text) {
  let state = createHash('sha256').update(text).digest().readUInt32LE(0);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let x = Math.imul(state ^ (state >>> 15), 1 | state);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

async function renderPdf(doc) {
  const isReceipt = doc.truth.documentType === 'FISCAL_RECEIPT';
  const isMono = doc.split === 'holdout';
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setCreationDate(FIXED_DATE);
  pdf.setModificationDate(FIXED_DATE);
  const [regular, bold] = await Promise.all(
    FONTS[doc.split].map((bytes) => pdf.embedFont(bytes, { subset: true }))
  );
  const base = (isReceipt ? 9 : 10.5) - (isMono ? 1 : 0);
  const margin = isReceipt ? 14 : 50;
  const width = isReceipt ? 250 : 595;
  const lineHeight = base * 1.5;
  const height = isReceipt
    ? margin * 2 + doc.lines.reduce((sum, line) => sum + lineHeight * (line.size ?? 1), 0)
    : 842;
  const page = pdf.addPage([width, height]);
  const inner = width - margin * 2;
  const draw = (text, x, y, size, font) =>
    page.drawText(text, { x, y, size, font, color: rgb(0.08, 0.08, 0.08) });

  let y = height - margin;
  for (const line of doc.lines) {
    const size = base * (line.size ?? 1);
    const font = line.bold ? bold : regular;
    const widthOf = (text) => font.widthOfTextAtSize(text, size);
    const alignRight = (text) => margin + inner - widthOf(text);
    y -= lineHeight * (line.size ?? 1);
    if (line.kind === 'center') {
      draw(line.text, margin + (inner - widthOf(line.text)) / 2, y, size, font);
    } else if (line.kind === 'left') {
      draw(line.text, margin, y, size, font);
    } else if (line.kind === 'pair') {
      draw(line.left, margin, y, size, font);
      draw(line.right, alignRight(line.right), y, size, font);
    } else if (line.kind === 'columns') {
      for (const [at, text] of line.cols) {
        draw(text, at === 1 ? alignRight(text) : margin + inner * at, y, size, font);
      }
    } else if (line.kind === 'rule') {
      page.drawLine({
        start: { x: margin, y: y + base * 0.4 },
        end: { x: margin + inner, y: y + base * 0.4 },
        thickness: 0.7,
        dashArray: [3, 2],
      });
    }
  }
  return Buffer.from(await pdf.save());
}

async function rasterize(library, pdfBytes, dpi) {
  const document = await library.loadDocument(pdfBytes);
  const { width, height, data } = await document
    .getPage(0)
    .render({ scale: dpi / 72, colorSpace: 'Gray', render: 'bitmap' });
  document.destroy();
  return { width, height, data: Float32Array.from(data) };
}

/** Resamples around the centre by an angle in degrees, filling with a darker "table" colour. */
function rotate(image, degrees) {
  const angle = (degrees * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const width = Math.round(Math.abs(image.width * cos) + Math.abs(image.height * sin));
  const height = Math.round(Math.abs(image.width * sin) + Math.abs(image.height * cos));
  const data = new Float32Array(width * height);
  const at = (x, y) =>
    x < 0 || y < 0 || x >= image.width || y >= image.height ? 170 : image.data[y * image.width + x];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const dx = x - (width - 1) / 2;
      const dy = y - (height - 1) / 2;
      const sx = dx * cos + dy * sin + (image.width - 1) / 2;
      const sy = -dx * sin + dy * cos + (image.height - 1) / 2;
      const x0 = Math.floor(sx + 1e-6);
      const y0 = Math.floor(sy + 1e-6);
      const fx = sx - x0;
      const fy = sy - y0;
      data[y * width + x] =
        (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) +
        (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
    }
  }
  return { width, height, data };
}

function blur(image, sigma) {
  const radius = Math.ceil(sigma * 3);
  const kernel = Array.from({ length: radius * 2 + 1 }, (_, i) =>
    Math.exp(-((i - radius) ** 2) / (2 * sigma * sigma))
  );
  const norm = kernel.reduce((a, b) => a + b, 0);
  const pass = (source, stepX, stepY) => {
    const out = new Float32Array(source.length);
    for (let y = 0; y < image.height; y += 1) {
      for (let x = 0; x < image.width; x += 1) {
        let sum = 0;
        for (let k = -radius; k <= radius; k += 1) {
          const sx = Math.min(image.width - 1, Math.max(0, x + k * stepX));
          const sy = Math.min(image.height - 1, Math.max(0, y + k * stepY));
          sum += source[sy * image.width + sx] * kernel[k + radius];
        }
        out[y * image.width + x] = sum / norm;
      }
    }
    return out;
  };
  return { ...image, data: pass(pass(image.data, 1, 0), 0, 1) };
}

function degrade(image, options, random) {
  let result = image;
  if (options.rotate || options.skew) {
    result = rotate(result, (options.rotate ?? 0) + (options.skew ?? 0));
  }
  if (options.blur) result = blur(result, options.blur);
  const { width, height, data } = result;
  for (let i = 0; i < data.length; i += 1) {
    if (options.dim) {
      // Dark, uneven light: brightness falls towards the bottom-right corner.
      const shade = ((i % width) / width + Math.floor(i / width) / height) / 2;
      data[i] *= options.dim * (1.3 - 0.7 * shade);
    }
    if (options.noise) data[i] += (random() + random() - 1) * options.noise * 2;
  }
  return result;
}

function toRgba(image) {
  const rgba = Buffer.alloc(image.width * image.height * 4, 255);
  for (let i = 0; i < image.data.length; i += 1) {
    const value = Math.max(0, Math.min(255, Math.round(image.data[i])));
    rgba.fill(value, i * 4, i * 4 + 3);
  }
  return { width: image.width, height: image.height, data: rgba };
}

const encodeJpeg = (image, quality) => Buffer.from(jpeg.encode(toRgba(image), quality).data);

function encodePng(image) {
  const { width, height, data } = toRgba(image);
  const png = new PNG({ width, height });
  data.copy(png.data);
  return PNG.sync.write(png, { colorType: 0 });
}

async function wrapInPdf(jpegBytes, { width, height }, dpi) {
  const pdf = await PDFDocument.create();
  pdf.setCreationDate(FIXED_DATE);
  pdf.setModificationDate(FIXED_DATE);
  const size = { width: (width * 72) / dpi, height: (height * 72) / dpi };
  pdf
    .addPage([size.width, size.height])
    .drawImage(await pdf.embedJpg(jpegBytes), { x: 0, y: 0, ...size });
  return Buffer.from(await pdf.save());
}

const library = await PDFiumLibrary.init();
rmSync(OUTPUT_DIR, { recursive: true, force: true });
mkdirSync(OUTPUT_DIR, { recursive: true });
const labels = [];
for (const doc of BENCHMARK_DOCUMENTS) {
  let bytes = await renderPdf(doc);
  if (doc.format !== 'pdf') {
    const dpi = doc.dpi ?? (doc.truth.documentType === 'FISCAL_RECEIPT' ? 250 : 170);
    const clean = await rasterize(library, bytes, dpi);
    const image = degrade(clean, doc.degrade ?? {}, seededRandom(doc.id));
    bytes = doc.format === 'png' ? encodePng(image) : encodeJpeg(image, doc.quality ?? 75);
    if (doc.format === 'scan-pdf') bytes = await wrapInPdf(bytes, image, dpi);
  }
  const extension = doc.format === 'scan-pdf' ? 'pdf' : doc.format;
  const file = `${doc.id}-${doc.condition}.${extension}`;
  writeFileSync(join(OUTPUT_DIR, file), bytes);
  labels.push({
    id: doc.id,
    split: doc.split,
    condition: doc.condition,
    file,
    mimeType: { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg' }[extension],
    sha256: createHash('sha256').update(bytes).digest('hex'),
    truth: doc.truth,
  });
  console.log(`${file}: ${Math.round(bytes.length / 1024)} KB`);
}
writeFileSync(join(OUTPUT_DIR, '..', 'labels.json'), `${JSON.stringify(labels, null, 2)}\n`);
console.log(`Wrote ${labels.length} documents.`);
