/**
 * Rebuilds visual rows from positioned words. The same code serves OCR words and PDF characters, so
 * the parser sees one layout model: rows of cells, where a cell ends at a wide horizontal gap.
 *
 * Word: { text, x0, y0, x1, y1, confidence|null } in any unit, with y growing downwards.
 */

const CELL_GAP_IN_HEIGHTS = 1.6;

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

export function wordsToLines(words, pageWidth) {
  const usable = words.filter((w) => w.text.trim().length > 0 && w.x1 > w.x0 && w.y1 > w.y0);
  const typicalHeight = median(usable.map((w) => w.y1 - w.y0));
  if (typicalHeight === 0) return [];

  // Words join the row whose vertical centre is nearest, if it lies within half a text height.
  const rows = [];
  for (const word of [...usable].sort((a, b) => a.y0 + a.y1 - (b.y0 + b.y1))) {
    const centre = (word.y0 + word.y1) / 2;
    const row = rows
      .slice(-3)
      .filter((r) => Math.abs(r.centre - centre) < Math.max(r.height, typicalHeight) * 0.45)
      .sort((a, b) => Math.abs(a.centre - centre) - Math.abs(b.centre - centre))[0];
    if (row) {
      row.words.push(word);
      row.centre += (centre - row.centre) / row.words.length;
      row.height = Math.max(row.height, Math.min(word.y1 - word.y0, typicalHeight * 2));
    } else {
      rows.push({
        centre,
        height: Math.min(word.y1 - word.y0, typicalHeight * 2),
        words: [word],
      });
    }
  }

  return rows
    .sort((a, b) => a.centre - b.centre)
    .map((row) => {
      const ordered = row.words.sort((a, b) => a.x0 - b.x0);
      const gapLimit = median(ordered.map((w) => w.y1 - w.y0)) * CELL_GAP_IN_HEIGHTS;
      const cells = [];
      let previous = null;
      for (const word of ordered) {
        const cell = cells[cells.length - 1];
        if (cell && previous && word.x0 - previous.x1 <= gapLimit) {
          cell.texts.push(word.text.trim());
          cell.x1 = Math.max(cell.x1, word.x1);
          if (word.confidence !== null) cell.confidences.push(word.confidence);
        } else {
          cells.push({
            texts: [word.text.trim()],
            x0: word.x0,
            x1: word.x1,
            confidences: word.confidence === null ? [] : [word.confidence],
          });
        }
        previous = word;
      }
      return {
        cells: cells.map((cell) => ({
          text: cell.texts.join(' '),
          x0: cell.x0 / pageWidth,
          x1: cell.x1 / pageWidth,
          // The weakest word decides: one misread digit is enough to make a cell unreliable.
          confidence: cell.confidences.length > 0 ? Math.min(...cell.confidences) : null,
        })),
      };
    });
}
