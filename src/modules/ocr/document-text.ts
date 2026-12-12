/** Text of a document with the layout the parser needs. Produced by the engine, never stored. */

export interface TextCell {
  readonly text: string;
  /** Horizontal extent as a fraction of the page width. */
  readonly x0: number;
  readonly x1: number;
  /** Weakest word confidence (0-100), or null for text that did not go through OCR. */
  readonly confidence: number | null;
}

export interface TextLine {
  readonly cells: readonly TextCell[];
}

export interface TextPage {
  readonly page: number;
  readonly source: 'PDF_TEXT' | 'OCR';
  readonly lines: readonly TextLine[];
}
