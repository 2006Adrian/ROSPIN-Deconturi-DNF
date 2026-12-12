import type { AllowedAttachmentMimeType } from '@/modules/attachments/file-validation';
import type { AutoRedactionDetectedKind } from '@/shared/validation/g1-schemas';

export interface NormalizedCharBox {
  readonly char: string;
  /** Normalized visual [0..1] coords (origin top-left, y downward). */
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

export interface PositionedWord {
  readonly text: string;
  /** Normalized visual [0..1] coords (origin top-left, y downward). */
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly source: 'PDF_TEXT' | 'OCR';
  readonly confidence: number | null;
  readonly chars?: readonly NormalizedCharBox[];
}

export interface RedactionBox {
  readonly page: number;
  readonly kind: AutoRedactionDetectedKind;
  /** Normalized visual [0..1] coords in the page's upright pixel buffer. */
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

export interface RedactionPageSource {
  readonly page: number;
  readonly width: number;
  readonly height: number;
  readonly visualWidthPts: number;
  readonly visualHeightPts: number;
  readonly rgba: Uint8Array;
  readonly pdfWords: readonly PositionedWord[];
  readonly ocrWords: readonly PositionedWord[];
  readonly ocrRotationDegrees: 0 | 90 | 180 | 270;
}

export interface PiiDetectionResult {
  readonly detectedKinds: readonly AutoRedactionDetectedKind[];
  readonly boxes: readonly RedactionBox[];
}

export type DocumentRedactionResult =
  | {
      readonly status: 'REDACTED';
      readonly detectedKinds: readonly AutoRedactionDetectedKind[];
      readonly pageCount: number;
      readonly redactedBuffer: Buffer;
      readonly mimeType: AllowedAttachmentMimeType;
    }
  | {
      readonly status: 'NONE';
      readonly detectedKinds: readonly [];
      readonly pageCount: number;
    };
