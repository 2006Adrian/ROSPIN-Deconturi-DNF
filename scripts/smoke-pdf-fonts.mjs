/**
 * Docker/CI smoke check for bundled PDF fonts (E12 / #11).
 *
 * Runs INSIDE the built container (`docker compose exec -T app node scripts/smoke-pdf-fonts.mjs`)
 * to prove that:
 * - `assets/fonts/NotoSans-{Regular,Bold}.ttf` are present in the runtime image (no ENOENT);
 * - both fonts expose every Romanian diacritic used by the decont PDF;
 * - pdf-lib + fontkit can actually generate a PDF from those runtime assets.
 *
 * Intentionally dependency-free beyond production `pdf-lib` / `@pdf-lib/fontkit`.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument } from 'pdf-lib';

const REQUIRED_ROMANIAN_CHARS = ['ă', 'â', 'î', 'ș', 'ț', 'Ș', 'Ț'];
const fontsDir = join(process.cwd(), 'assets', 'fonts');

const [regularBytes, boldBytes] = await Promise.all([
  readFile(join(fontsDir, 'NotoSans-Regular.ttf')),
  readFile(join(fontsDir, 'NotoSans-Bold.ttf')),
]);

for (const [name, bytes] of [
  ['regular', regularBytes],
  ['bold', boldBytes],
]) {
  if (bytes.byteLength < 1000) {
    throw new Error(`Bundled ${name} font is unexpectedly small (${bytes.byteLength} bytes).`);
  }
  const font = fontkit.create(bytes);
  for (const ch of REQUIRED_ROMANIAN_CHARS) {
    const codePoint = ch.codePointAt(0);
    if (codePoint === undefined || !font.hasGlyphForCodePoint(codePoint)) {
      throw new Error(`Bundled ${name} font is missing Romanian glyph "${ch}".`);
    }
  }
}

const pdfDoc = await PDFDocument.create();
pdfDoc.registerFontkit(fontkit);
const regular = await pdfDoc.embedFont(regularBytes, { subset: true });
const bold = await pdfDoc.embedFont(boldBytes, { subset: true });
const page = pdfDoc.addPage([595.28, 841.89]);
page.drawText('Decont de cheltuieli — ă â î ș ț Ș Ț', {
  x: 48,
  y: 790,
  size: 12,
  font: regular,
});
page.drawText('Verificare fonturi PDF în container (E12)', {
  x: 48,
  y: 770,
  size: 10,
  font: bold,
});

const pdfBytes = await pdfDoc.save();
if (pdfBytes.byteLength < 1000) {
  throw new Error(`Generated PDF is unexpectedly small (${pdfBytes.byteLength} bytes).`);
}

console.log(
  `OK: generated ${pdfBytes.byteLength}-byte PDF from bundled fonts with Romanian diacritics.`
);
