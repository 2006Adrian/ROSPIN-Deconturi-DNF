/**
 * Pure PDF Unicode text extraction helper for testing embedded TTF + ToUnicode CMap output (E12).
 * Uses `pdf-lib` context/stream decoding directly without external network or binary tools.
 */

import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  PDFRef,
  decodePDFRawStream,
} from 'pdf-lib';

function decodeUtf16BeHex(hex: string): string {
  const clean = hex.replace(/\s+/g, '');
  if (clean.length === 0) return '';
  let result = '';
  for (let i = 0; i + 3 < clean.length; i += 4) {
    const codeUnit = Number.parseInt(clean.slice(i, i + 4), 16);
    if (!Number.isNaN(codeUnit)) {
      result += String.fromCharCode(codeUnit);
    }
  }
  return result;
}

function parseToUnicodeCMap(cmapText: string): Map<string, string> {
  const map = new Map<string, string>();

  const bfCharRe = /beginbfchar([\s\S]*?)endbfchar/g;
  let block: RegExpExecArray | null;
  while ((block = bfCharRe.exec(cmapText)) !== null) {
    const entryRe = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
    let entry: RegExpExecArray | null;
    while ((entry = entryRe.exec(block[1] ?? '')) !== null) {
      const src = (entry[1] ?? '').toUpperCase();
      const dst = decodeUtf16BeHex(entry[2] ?? '');
      map.set(src, dst);
    }
  }

  const bfRangeRe = /beginbfrange([\s\S]*?)endbfrange/g;
  while ((block = bfRangeRe.exec(cmapText)) !== null) {
    const body = block[1] ?? '';
    const lineRe = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]+)>|\[([^\]]+)\])/g;
    let line: RegExpExecArray | null;
    while ((line = lineRe.exec(body)) !== null) {
      const start = Number.parseInt(line[1] ?? '0', 16);
      const end = Number.parseInt(line[2] ?? '0', 16);
      const width = (line[1] ?? '').length;
      if (line[3]) {
        let target = Number.parseInt(line[3], 16);
        for (let cid = start; cid <= end; cid++) {
          map.set(cid.toString(16).toUpperCase().padStart(width, '0'), String.fromCharCode(target));
          target++;
        }
      } else if (line[4]) {
        const targets = [...line[4].matchAll(/<([0-9A-Fa-f]+)>/g)];
        let offset = 0;
        for (let cid = start; cid <= end && offset < targets.length; cid++, offset++) {
          map.set(
            cid.toString(16).toUpperCase().padStart(width, '0'),
            decodeUtf16BeHex(targets[offset]?.[1] ?? '')
          );
        }
      }
    }
  }

  return map;
}

function decodeHexChunks(hex: string, cmap: Map<string, string>): string {
  const clean = hex.replace(/\s+/g, '').toUpperCase();
  let out = '';
  for (let i = 0; i + 3 < clean.length; i += 4) {
    const cid = clean.slice(i, i + 4);
    out += cmap.get(cid) ?? '';
  }
  return out;
}

function extractStreamText(streamObj: unknown, doc: PDFDocument): string {
  const resolved = streamObj instanceof PDFRef ? doc.context.lookup(streamObj) : streamObj;
  if (!(resolved instanceof PDFRawStream)) return '';
  const decoded = decodePDFRawStream(resolved).decode();
  return Buffer.from(decoded).toString('latin1');
}

export async function extractPdfText(pdfBytes: Uint8Array): Promise<{
  readonly text: string;
  readonly pageCount: number;
  readonly decodedStreams: string;
}> {
  const doc = await PDFDocument.load(pdfBytes);
  const pages = doc.getPages();
  const pageTexts: string[] = [];
  const allDecodedStreams: string[] = [];

  for (const page of pages) {
    const fontCmaps = new Map<string, Map<string, string>>();
    const resources = page.node.Resources();
    const fontDictObj = resources?.get(PDFName.of('Font'));
    const fontDict = fontDictObj instanceof PDFRef ? doc.context.lookup(fontDictObj) : fontDictObj;

    if (fontDict instanceof PDFDict) {
      for (const [key, val] of fontDict.entries()) {
        const fontObj = val instanceof PDFRef ? doc.context.lookup(val) : val;
        if (!(fontObj instanceof PDFDict)) continue;
        const toUnicodeRef = fontObj.get(PDFName.of('ToUnicode'));
        if (!toUnicodeRef) continue;
        const cmapText = extractStreamText(toUnicodeRef, doc);
        if (cmapText) {
          fontCmaps.set(key.asString(), parseToUnicodeCMap(cmapText));
        }
      }
    }

    const contentsObj = page.node.get(PDFName.of('Contents'));
    const contentsResolved =
      contentsObj instanceof PDFRef ? doc.context.lookup(contentsObj) : contentsObj;
    const streamChunks: string[] = [];

    if (contentsResolved instanceof PDFArray) {
      for (let i = 0; i < contentsResolved.size(); i++) {
        streamChunks.push(extractStreamText(contentsResolved.get(i), doc));
      }
    } else if (contentsResolved) {
      streamChunks.push(extractStreamText(contentsResolved, doc));
    }

    const combinedStream = streamChunks.join('\n');
    allDecodedStreams.push(combinedStream);

    let activeCmap = new Map<string, string>();
    const tokenRe =
      /\/([^\s/]+)\s+[0-9.]+\s+Tf|<([0-9A-Fa-f]+)>\s*Tj|\[([^\]]+)\]\s*TJ|\(([^)]*)\)\s*Tj/g;
    let tok: RegExpExecArray | null;
    const segments: string[] = [];

    while ((tok = tokenRe.exec(combinedStream)) !== null) {
      if (tok[1]) {
        const fontKey = `/${tok[1]}`;
        activeCmap = fontCmaps.get(fontKey) ?? activeCmap;
      } else if (tok[2]) {
        segments.push(decodeHexChunks(tok[2], activeCmap));
      } else if (tok[3]) {
        const arrayParts = [...tok[3].matchAll(/<([0-9A-Fa-f]+)>/g)];
        let text = '';
        for (const part of arrayParts) {
          text += decodeHexChunks(part[1] ?? '', activeCmap);
        }
        segments.push(text);
      } else if (tok[4] !== undefined) {
        segments.push(tok[4]);
      }
    }

    pageTexts.push(segments.join('\n'));
  }

  return {
    text: pageTexts.join('\n---PAGE---\n'),
    pageCount: pages.length,
    decodedStreams: allDecodedStreams.join('\n'),
  };
}
