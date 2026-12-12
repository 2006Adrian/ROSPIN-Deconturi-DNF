/**
 * Local OFL-1.1 Noto Sans font loader & Romanian diacritic glyph verification (E12 / E16).
 *
 * Invariants:
 * - ZERO runtime network or CDN font fetches.
 * - Loads strictly from locally bundled `assets/fonts/NotoSans-{Regular,Bold}.ttf`.
 * - Verifies Romanian diacritic glyphs (`ă â î ș ț Ș Ț`) and sanitizes unsupported chars.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import fontkit, { type Font as FontkitFont } from '@pdf-lib/fontkit';

export const ROMANIAN_REQUIRED_CHARS = ['ă', 'â', 'î', 'ș', 'ț', 'Ș', 'Ț'] as const;

export const BUNDLED_FONT_FILES = {
  regular: 'NotoSans-Regular.ttf',
  bold: 'NotoSans-Bold.ttf',
  license: 'LICENSE',
} as const;

export interface BundledPdfFonts {
  readonly regularBytes: Uint8Array;
  readonly boldBytes: Uint8Array;
  readonly regularFontkit: FontkitFont;
  readonly boldFontkit: FontkitFont;
}

let cachedFontsPromise: Promise<BundledPdfFonts> | null = null;

export function resolveFontAssetPath(filename: string): string {
  return join(process.cwd(), 'assets', 'fonts', filename);
}

/**
 * Returns any characters from `requiredChars` that do not have a dedicated glyph in `font`.
 */
export function findMissingFontGlyphs(
  font: FontkitFont,
  requiredChars: readonly string[] = ROMANIAN_REQUIRED_CHARS
): string[] {
  const missing: string[] = [];
  for (const ch of requiredChars) {
    const cp = ch.codePointAt(0);
    if (cp === undefined || !font.hasGlyphForCodePoint(cp)) {
      missing.push(ch);
    }
  }
  return missing;
}

/**
 * Strips control characters and replaces code points absent from the bundled TTF font with `?`
 * so arbitrary user-entered supplier/reference text can never crash PDF generation.
 */
export function sanitizePdfText(raw: string, font: FontkitFont): string {
  const normalizedWhitespace = raw.replace(/[\r\n\t]+/g, ' ').replace(/[\x00-\x1F\x7F]/g, '');
  let out = '';
  for (const ch of normalizedWhitespace) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined && font.hasGlyphForCodePoint(cp)) {
      out += ch;
    } else {
      out += '?';
    }
  }
  return out;
}

export async function loadBundledPdfFonts(): Promise<BundledPdfFonts> {
  if (!cachedFontsPromise) {
    cachedFontsPromise = (async () => {
      const [regularBuf, boldBuf] = await Promise.all([
        readFile(resolveFontAssetPath(BUNDLED_FONT_FILES.regular)),
        readFile(resolveFontAssetPath(BUNDLED_FONT_FILES.bold)),
      ]);
      const regularBytes = new Uint8Array(regularBuf);
      const boldBytes = new Uint8Array(boldBuf);
      const regularFontkit = fontkit.create(regularBytes);
      const boldFontkit = fontkit.create(boldBytes);

      const missingRegular = findMissingFontGlyphs(regularFontkit);
      const missingBold = findMissingFontGlyphs(boldFontkit);
      if (missingRegular.length > 0 || missingBold.length > 0) {
        throw new Error(
          `Bundled fonts missing required Romanian glyphs (regular: [${missingRegular.join(',')}], bold: [${missingBold.join(',')}]).`
        );
      }

      return {
        regularBytes,
        boldBytes,
        regularFontkit,
        boldFontkit,
      };
    })().catch((err) => {
      cachedFontsPromise = null;
      throw err;
    });
  }
  return cachedFontsPromise;
}
