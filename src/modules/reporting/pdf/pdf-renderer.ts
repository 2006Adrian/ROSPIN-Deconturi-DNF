/**
 * In-memory PDF renderer for numbered "Decont de cheltuieli" documents (Issues #11 / G0-06, #71 / G1-11).
 *
 * Enforces:
 * - [PDF] pp. 3, 7–8 (numbered "Decont de cheltuieli", AC-4 full IBAN strictly FINANCIAR)
 * - [MENTOR] BP-01 / BP-06 (#33, #38): official legal name `Asociația Romanian Space Initiative · CIF/CUI 45667935`, clean finalized layout
 * - [DECISION] E05 (PRE_PAYMENT / FINAL revisions, VOIDED watermark; historical revisions stay immutable)
 * - [DECISION] E07 (redacted variant receives ONLY masked IBAN via `maskIban`, never raw IBAN)
 * - [DECISION] E12 (bundled local OFL-1.1 Noto Sans font supporting ă â î ș ț Ș Ț; zero CDN fetches)
 * - [PDF] p. 7 (amounts formatted deterministically from integer minor units via `formatMinorToRon`)
 */

import { createHash } from 'node:crypto';
import type { Font as FontkitFont } from '@pdf-lib/fontkit';
import fontkit from '@pdf-lib/fontkit';
import {
  Branch,
  DocumentGenerationStatus,
  DocumentRevisionKind,
  DocumentType,
} from '@prisma/client';
import { PDFDocument, type PDFFont, type PDFPage, degrees, rgb } from 'pdf-lib';
import { formatMinorToRon } from '@/modules/expenses/money';
import { P2_OPERATIONAL_DOCUMENT_DISCLAIMER_RO } from '@/shared/contracts/p2-contracts';
import { G0_DEMO_PROJECTS } from '@/shared/contracts/projects';
import { detectForbiddenIbanInText } from '@/shared/privacy/iban-detector';
import { maskIban } from '@/shared/privacy/iban-mask';
import { loadBundledPdfFonts, sanitizePdfText } from './fonts';

export const TEMPLATE_VERSION = 'v1-rospin-hackathon';
/** @deprecated Use `TEMPLATE_VERSION` (`v1-rospin-hackathon`). */
export const PROVISIONAL_TEMPLATE_VERSION = TEMPLATE_VERSION;
export const DOCUMENT_NUMBER_PREFIX = 'DEC';
export const ROSPIN_LEGAL_IDENTITY = 'Asociația Romanian Space Initiative · CIF/CUI 45667935';

const A4_WIDTH = 595.28;
const A4_HEIGHT = 841.89;
const MARGIN_X = 40;
const CONTENT_WIDTH = A4_WIDTH - MARGIN_X * 2;
const TOP_MARGIN = 40;
const BOTTOM_MARGIN = 52;

const COLOR_TEXT = rgb(0.11, 0.14, 0.19);
const COLOR_MUTED = rgb(0.36, 0.42, 0.5);
const COLOR_BORDER = rgb(0.8, 0.84, 0.9);
const COLOR_HEADER_BG = rgb(0.93, 0.95, 0.98);
const COLOR_VOID_RED = rgb(0.8, 0.1, 0.1);
const COLOR_VOID_BG = rgb(0.99, 0.91, 0.91);
const COLOR_ACCENT = rgb(0.09, 0.27, 0.54);

const BRANCH_LABELS: Readonly<Record<Branch, string>> = {
  BUCURESTI: 'București',
  CLUJ_NAPOCA: 'Cluj-Napoca',
  TIMISOARA: 'Timișoara',
  PITESTI: 'Pitești',
  BUZAU: 'Buzău',
};

const DOC_TYPE_LABELS: Readonly<Record<DocumentType, string>> = {
  FISCAL_RECEIPT: 'Bon fiscal',
  INVOICE: 'Factură',
  RECEIPT: 'Chitanță',
};

const KIND_LABELS: Readonly<Record<DocumentRevisionKind, string>> = {
  PRE_PAYMENT: 'PRE_PAYMENT (Pentru semnare)',
  FINAL: 'FINAL (După plată)',
};

export interface RenderExpensePdfLineInput {
  readonly date: Date | null;
  readonly supplier: string | null;
  readonly supplierCui?: string | null;
  readonly description?: string | null;
  readonly documentType: DocumentType | null;
  readonly documentNumber: string | null;
  readonly amountMinor: number | null;
  readonly originalCurrency?: string | null;
  readonly originalAmountMinor?: number | null;
  readonly exchangeRateMicros?: number | null;
  readonly exchangeRateDate?: Date | null;
  readonly exchangeRateSource?: string | null;
}

export interface RenderExpenseAdvanceReconciliationInput {
  readonly advanceId: string;
  readonly issuedMinor: number;
  readonly issuedTransactionDate: Date | null;
  readonly issuedReference: string | null;
  readonly grossExpenseMinor: number;
  readonly dueToVolunteerMinor: number;
  readonly dueToOrganizationMinor: number;
  readonly isSettled: boolean;
  readonly settledAt: Date | null;
  readonly reconciliationTransactionDate: Date | null;
  readonly reconciliationReference: string | null;
}

export interface RenderExpensePdfInput {
  readonly expenseId: string;
  readonly documentNumber: string;
  readonly revision: number;
  readonly kind: DocumentRevisionKind;
  readonly statusAtGeneration: DocumentGenerationStatus;
  readonly expenseRowVersion: number;
  readonly expenseContentVersion: number;
  readonly branch: Branch;
  readonly project: string | null;
  readonly authorId: string;
  readonly authorName: string;
  readonly iban: string | null;
  readonly totalMinor: number;
  readonly submittedAt: Date | null;
  readonly approvedAt: Date | null;
  readonly verifiedAt: Date | null;
  readonly paidAt: Date | null;
  readonly generatedAt: Date;
  readonly generatedByName: string;
  readonly lines: readonly RenderExpensePdfLineInput[];
  readonly advanceReconciliation?: RenderExpenseAdvanceReconciliationInput | null;
}

export interface RenderedPdfPair {
  readonly fullPdfBytes: Uint8Array;
  readonly redactedPdfBytes: Uint8Array;
  readonly fullSha256: string;
  readonly redactedSha256: string;
  readonly templateVersion: string;
}

export interface VoidedWatermarkOptions {
  readonly documentNumber: string;
  readonly voidedAt: Date | null;
  readonly voidReason: string | null;
}

/**
 * Formats a PostgreSQL sequence value into a numbered document identifier (`DEC-2026-000001`).
 */
export function formatDocumentNumber(
  sequenceValue: bigint | number,
  now: Date = new Date()
): string {
  const seq = typeof sequenceValue === 'bigint' ? sequenceValue : BigInt(sequenceValue);
  if (seq < 1n) {
    throw new Error(`Invalid sequence value for documentNumber: ${seq.toString()}`);
  }
  const year = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Bucharest',
    year: 'numeric',
  }).format(now);
  return `${DOCUMENT_NUMBER_PREFIX}-${year}-${seq.toString().padStart(6, '0')}`;
}

function formatBucharestDateTime(date: Date | null): string {
  if (!date) return '—';
  const formatted = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Bucharest',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
  return `${formatted} (RO)`;
}

function formatDateOnly(date: Date | null): string {
  if (!date) return '—';
  return date.toISOString().slice(0, 10);
}

/**
 * Formats an integer scaled exchange rate (`× 1,000,000`) deterministically without floats.
 * Preserves at least 4 decimal places (BNR convention) and up to 6 when non-zero digits exist.
 */
export function formatExchangeRateMicros(micros: number): string {
  if (!Number.isInteger(micros) || !Number.isSafeInteger(micros) || micros <= 0) {
    throw new Error(`Invalid exchangeRateMicros: ${String(micros)}`);
  }
  const exact = BigInt(micros);
  const whole = exact / 1_000_000n;
  let frac = String(exact % 1_000_000n).padStart(6, '0');
  while (frac.length > 4 && frac.endsWith('0')) {
    frac = frac.slice(0, -1);
  }
  return `${whole.toString()}.${frac}`;
}

function formatProjectLabel(projectCode: string | null): string {
  if (!projectCode) return '—';
  const entry = G0_DEMO_PROJECTS.find((p) => p.code === projectCode);
  if (!entry) return projectCode;
  return entry.nameRo.includes(projectCode) ? entry.nameRo : `${entry.nameRo} (${projectCode})`;
}

function scrubFreeTextForRedactedVariant(
  value: string | null | undefined,
  variant: 'full' | 'redacted'
): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (variant === 'redacted' && detectForbiddenIbanInText(trimmed).detected) {
    return '•••';
  }
  return trimmed;
}

function wrapTextToWidth(
  text: string,
  pdfFont: PDFFont,
  fontSize: number,
  maxWidth: number
): string[] {
  if (!text) return ['—'];
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return ['—'];

  const lines: string[] = [];
  let currentLine = '';

  const pushOversizedToken = (token: string) => {
    let segment = '';
    for (const ch of token) {
      const candidate = segment + ch;
      if (pdfFont.widthOfTextAtSize(candidate, fontSize) <= maxWidth || segment.length === 0) {
        segment = candidate;
      } else {
        lines.push(segment);
        segment = ch;
      }
    }
    if (segment) {
      currentLine = segment;
    }
  };

  for (const word of words) {
    const candidate = currentLine ? `${currentLine} ${word}` : word;
    if (pdfFont.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
      currentLine = candidate;
      continue;
    }
    if (currentLine) {
      lines.push(currentLine);
      currentLine = '';
    }
    if (pdfFont.widthOfTextAtSize(word, fontSize) <= maxWidth) {
      currentLine = word;
    } else {
      pushOversizedToken(word);
    }
  }

  if (currentLine) {
    lines.push(currentLine);
  }
  return lines;
}

interface VariantRenderPayload {
  readonly expenseId: string;
  readonly documentNumber: string;
  readonly revision: number;
  readonly kind: DocumentRevisionKind;
  readonly statusAtGeneration: DocumentGenerationStatus;
  readonly expenseRowVersion: number;
  readonly expenseContentVersion: number;
  readonly branch: Branch;
  readonly project: string | null;
  readonly authorId: string;
  readonly authorName: string;
  readonly ibanDisplay: string;
  readonly ibanPolicyNote: string;
  readonly variant: 'full' | 'redacted';
  readonly totalMinor: number;
  readonly submittedAt: Date | null;
  readonly approvedAt: Date | null;
  readonly verifiedAt: Date | null;
  readonly paidAt: Date | null;
  readonly generatedAt: Date;
  readonly generatedByName: string;
  readonly lines: readonly RenderExpensePdfLineInput[];
  readonly advanceReconciliation?: RenderExpenseAdvanceReconciliationInput | null;
}

interface TableColumnSpec {
  readonly x: number;
  readonly width: number;
  readonly align?: 'left' | 'right';
}

const TABLE_COLS: Readonly<{
  index: TableColumnSpec;
  date: TableColumnSpec;
  supplier: TableColumnSpec;
  docType: TableColumnSpec;
  docNumber: TableColumnSpec;
  amount: TableColumnSpec;
}> = {
  index: { x: MARGIN_X + 4, width: 20 },
  date: { x: MARGIN_X + 26, width: 66 },
  supplier: { x: MARGIN_X + 96, width: 162 },
  docType: { x: MARGIN_X + 262, width: 74 },
  docNumber: { x: MARGIN_X + 340, width: 84 },
  amount: { x: MARGIN_X + 428, width: 83, align: 'right' },
};

function drawTableHeader(
  page: PDFPage,
  y: number,
  boldFont: PDFFont,
  boldKit: FontkitFont
): number {
  const rowHeight = 20;
  page.drawRectangle({
    x: MARGIN_X,
    y: y - rowHeight,
    width: CONTENT_WIDTH,
    height: rowHeight,
    color: COLOR_HEADER_BG,
    borderColor: COLOR_BORDER,
    borderWidth: 0.75,
  });

  const headerY = y - 14;
  const drawHeaderCell = (label: string, col: TableColumnSpec) => {
    const clean = sanitizePdfText(label, boldKit);
    const x =
      col.align === 'right' ? col.x + col.width - boldFont.widthOfTextAtSize(clean, 8.5) : col.x;
    page.drawText(clean, { x, y: headerY, size: 8.5, font: boldFont, color: COLOR_TEXT });
  };

  drawHeaderCell('#', TABLE_COLS.index);
  drawHeaderCell('Dată', TABLE_COLS.date);
  drawHeaderCell('Furnizor', TABLE_COLS.supplier);
  drawHeaderCell('Tip document', TABLE_COLS.docType);
  drawHeaderCell('Nr. document', TABLE_COLS.docNumber);
  drawHeaderCell('Sumă (RON)', TABLE_COLS.amount);

  return y - rowHeight;
}

async function renderSingleVariantPdf(payload: VariantRenderPayload): Promise<Uint8Array> {
  const fonts = await loadBundledPdfFonts();
  const pdfDoc = await PDFDocument.create();
  pdfDoc.registerFontkit(fontkit);

  pdfDoc.setTitle(
    sanitizePdfText(`Decont de cheltuieli ${payload.documentNumber}`, fonts.regularFontkit)
  );
  pdfDoc.setSubject(
    sanitizePdfText(`ROSPIN Deconturi - ${payload.kind} (${payload.variant})`, fonts.regularFontkit)
  );
  pdfDoc.setCreator('ROSPIN Deconturi PDF Generator');
  pdfDoc.setProducer('pdf-lib + @pdf-lib/fontkit');
  pdfDoc.setCreationDate(payload.generatedAt);
  pdfDoc.setModificationDate(payload.generatedAt);

  const regularFont = await pdfDoc.embedFont(fonts.regularBytes, { subset: true });
  const boldFont = await pdfDoc.embedFont(fonts.boldBytes, { subset: true });

  const sReg = (text: string) => sanitizePdfText(text, fonts.regularFontkit);
  const sBold = (text: string) => sanitizePdfText(text, fonts.boldFontkit);

  let page = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
  let y = A4_HEIGHT - TOP_MARGIN;

  // 1. Title, Document Number & Official ROSPIN Legal Identity (BP-01 / BP-06)
  const titleText = sBold('DECONT DE CHELTUIELI');
  page.drawText(titleText, {
    x: MARGIN_X,
    y: y - 14,
    size: 16,
    font: boldFont,
    color: COLOR_ACCENT,
  });

  const docNumText = sBold(`Nr. ${payload.documentNumber}`);
  const docNumWidth = boldFont.widthOfTextAtSize(docNumText, 13);
  page.drawText(docNumText, {
    x: MARGIN_X + CONTENT_WIDTH - docNumWidth,
    y: y - 13,
    size: 13,
    font: boldFont,
    color: COLOR_TEXT,
  });
  y -= 28;

  const branchLabel = BRANCH_LABELS[payload.branch] ?? payload.branch;
  page.drawText(sBold(ROSPIN_LEGAL_IDENTITY), {
    x: MARGIN_X,
    y: y - 4,
    size: 9.5,
    font: boldFont,
    color: COLOR_TEXT,
  });
  y -= 14;

  page.drawText(sReg(`Filiala ${branchLabel} · Document justificativ de decontare`), {
    x: MARGIN_X,
    y: y - 4,
    size: 8.5,
    font: regularFont,
    color: COLOR_MUTED,
  });
  y -= 14;

  page.drawLine({
    start: { x: MARGIN_X, y },
    end: { x: MARGIN_X + CONTENT_WIDTH, y },
    thickness: 1,
    color: COLOR_BORDER,
  });
  y -= 14;

  // 3. Metadata summary block
  // Long fields (UUID / e-mail-like author labels) get a dedicated full-width row so they can
  // never overlap the neighbouring column or overflow the right page margin.
  const META_VALUE_LEFT_X = MARGIN_X + 108;
  const META_COL_MID = MARGIN_X + CONTENT_WIDTH / 2 + 6;
  const META_VALUE_RIGHT_X = META_COL_MID + 106;
  const META_RIGHT_EDGE = MARGIN_X + CONTENT_WIDTH;
  const META_FONT_SIZE = 8.8;

  const drawWrappedMetaValue = (
    lines: readonly string[],
    x: number,
    lineHeight: number,
    valueFont: PDFFont,
    size: number,
    color = COLOR_TEXT
  ) => {
    lines.forEach((line, index) => {
      page.drawText(line, { x, y: y - index * lineHeight, size, font: valueFont, color });
    });
  };

  const drawMetaRow = (
    leftLabel: string,
    leftValue: string,
    rightLabel: string,
    rightValue: string
  ) => {
    const leftWidth = META_COL_MID - META_VALUE_LEFT_X - 8;
    const rightWidth = META_RIGHT_EDGE - META_VALUE_RIGHT_X;
    const lineHeight = META_FONT_SIZE + 1.7;
    const leftLines = wrapTextToWidth(sReg(leftValue), regularFont, META_FONT_SIZE, leftWidth);
    const rightLines = wrapTextToWidth(sReg(rightValue), regularFont, META_FONT_SIZE, rightWidth);

    page.drawText(sBold(leftLabel), {
      x: MARGIN_X,
      y,
      size: 8.5,
      font: boldFont,
      color: COLOR_MUTED,
    });
    drawWrappedMetaValue(leftLines, META_VALUE_LEFT_X, lineHeight, regularFont, META_FONT_SIZE);

    page.drawText(sBold(rightLabel), {
      x: META_COL_MID,
      y,
      size: 8.5,
      font: boldFont,
      color: COLOR_MUTED,
    });
    drawWrappedMetaValue(rightLines, META_VALUE_RIGHT_X, lineHeight, regularFont, META_FONT_SIZE);

    y -= Math.max(leftLines.length, rightLines.length) * lineHeight + 4.5;
  };

  const drawMetaFullRow = (
    label: string,
    value: string,
    options: { readonly bold?: boolean; readonly size?: number } = {}
  ) => {
    const size = options.size ?? META_FONT_SIZE;
    const valueFont = options.bold ? boldFont : regularFont;
    const lineHeight = size + 1.7;
    const lines = wrapTextToWidth(
      options.bold ? sBold(value) : sReg(value),
      valueFont,
      size,
      META_RIGHT_EDGE - META_VALUE_LEFT_X
    );

    page.drawText(sBold(label), {
      x: MARGIN_X,
      y,
      size: 8.5,
      font: boldFont,
      color: COLOR_MUTED,
    });
    drawWrappedMetaValue(lines, META_VALUE_LEFT_X, lineHeight, valueFont, size);

    y -= lines.length * lineHeight + 4.5;
  };

  drawMetaFullRow('ID Decont:', payload.expenseId);
  drawMetaRow(
    'Revizie:',
    `v${payload.revision} — ${KIND_LABELS[payload.kind]}`,
    'Stare generare:',
    payload.statusAtGeneration
  );
  drawMetaRow(
    'Versiuni:',
    `Conținut c${payload.expenseContentVersion} / Rând v${payload.expenseRowVersion}`,
    'Proiect:',
    formatProjectLabel(payload.project)
  );
  drawMetaRow(
    'Filială:',
    `${branchLabel} (${payload.branch})`,
    'Generat la:',
    formatBucharestDateTime(payload.generatedAt)
  );
  drawMetaFullRow('Solicitant:', `${payload.authorName} (${payload.authorId})`);
  drawMetaRow('Generat de:', payload.generatedByName, 'Șablon:', TEMPLATE_VERSION);

  // Dedicated full-width IBAN row so long IBANs/policy notes never collide.
  drawMetaFullRow('IBAN rambursare:', `${payload.ibanDisplay}  (${payload.ibanPolicyNote})`, {
    bold: true,
    size: 9,
  });

  const timelineSummary =
    `Depus: ${formatBucharestDateTime(payload.submittedAt)} · ` +
    `Aprobat: ${formatBucharestDateTime(payload.approvedAt)} · ` +
    `Verificat: ${formatBucharestDateTime(payload.verifiedAt)} · ` +
    `Plătit: ${formatBucharestDateTime(payload.paidAt)}`;
  for (const tl of wrapTextToWidth(sReg(timelineSummary), regularFont, 8, CONTENT_WIDTH)) {
    page.drawText(tl, { x: MARGIN_X, y, size: 8, font: regularFont, color: COLOR_MUTED });
    y -= 12;
  }
  y -= 8;

  // 4. Lines table
  page.drawText(sBold(`Linii de cheltuială (${payload.lines.length})`), {
    x: MARGIN_X,
    y,
    size: 10.5,
    font: boldFont,
    color: COLOR_TEXT,
  });
  y -= 10;
  y = drawTableHeader(page, y, boldFont, fonts.boldFontkit);

  const ensureSpace = (neededHeight: number, redrawTableHeader: boolean) => {
    if (y - neededHeight >= BOTTOM_MARGIN) {
      return;
    }
    page = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
    y = A4_HEIGHT - TOP_MARGIN;
    page.drawText(sBold(`Decont de cheltuieli ${payload.documentNumber} (continuare)`), {
      x: MARGIN_X,
      y: y - 10,
      size: 9.5,
      font: boldFont,
      color: COLOR_MUTED,
    });
    y -= 20;
    if (redrawTableHeader) {
      y = drawTableHeader(page, y, boldFont, fonts.boldFontkit);
    }
  };

  const subDetailX = TABLE_COLS.date.x;
  const subDetailWidth = MARGIN_X + CONTENT_WIDTH - 6 - subDetailX;

  payload.lines.forEach((line, index) => {
    const safeSupplier = scrubFreeTextForRedactedVariant(line.supplier, payload.variant) ?? '—';
    const supplierWrapped = wrapTextToWidth(
      sReg(safeSupplier),
      regularFont,
      8.5,
      TABLE_COLS.supplier.width - 4
    );
    const safeSupplierCui = scrubFreeTextForRedactedVariant(line.supplierCui, payload.variant);
    const cuiWrapped = safeSupplierCui
      ? wrapTextToWidth(
          sReg(`CUI/CIF: ${safeSupplierCui}`),
          regularFont,
          7.5,
          TABLE_COLS.supplier.width - 4
        )
      : [];
    const safeDocumentNumber =
      scrubFreeTextForRedactedVariant(line.documentNumber, payload.variant) ?? '—';
    const docNumWrapped = wrapTextToWidth(
      sReg(safeDocumentNumber),
      regularFont,
      8.5,
      TABLE_COLS.docNumber.width - 4
    );

    const safeDescription = scrubFreeTextForRedactedVariant(line.description, payload.variant);
    const descWrapped = safeDescription
      ? wrapTextToWidth(sReg(`Descriere: ${safeDescription}`), regularFont, 7.6, subDetailWidth)
      : [];

    const normalizedOriginalCurrency = line.originalCurrency?.trim().toUpperCase() ?? null;
    const hasForeignCurrency =
      normalizedOriginalCurrency !== null &&
      normalizedOriginalCurrency.length > 0 &&
      normalizedOriginalCurrency !== 'RON' &&
      line.originalAmountMinor !== null &&
      line.originalAmountMinor !== undefined;
    let fxWrapped: string[] = [];
    if (hasForeignCurrency) {
      const fxParts: string[] = [
        `Sumă valută: ${formatMinorToRon(line.originalAmountMinor!)} ${normalizedOriginalCurrency}`,
      ];
      if (line.exchangeRateMicros !== null && line.exchangeRateMicros !== undefined) {
        fxParts.push(
          `Curs: ${formatExchangeRateMicros(line.exchangeRateMicros)} RON/${normalizedOriginalCurrency}`
        );
      }
      if (line.exchangeRateDate) {
        fxParts.push(`Data curs: ${formatDateOnly(line.exchangeRateDate)}`);
      }
      const safeRateSource = scrubFreeTextForRedactedVariant(
        line.exchangeRateSource,
        payload.variant
      );
      if (safeRateSource) {
        fxParts.push(`Sursă: ${safeRateSource}`);
      }
      fxWrapped = wrapTextToWidth(sReg(fxParts.join(' · ')), regularFont, 7.6, subDetailWidth);
    }

    const supplierHeight =
      supplierWrapped.length * 11 + (cuiWrapped.length > 0 ? cuiWrapped.length * 9.5 + 1.5 : 0);
    const docNumHeight = docNumWrapped.length * 11;
    const primaryHeight = Math.max(supplierHeight, docNumHeight, 11);
    const subLinesCount = descWrapped.length + fxWrapped.length;
    const subHeight = subLinesCount > 0 ? 4 + subLinesCount * 9.5 : 0;
    const rowHeight = Math.max(20, primaryHeight + subHeight + 10);

    ensureSpace(rowHeight, true);

    page.drawRectangle({
      x: MARGIN_X,
      y: y - rowHeight,
      width: CONTENT_WIDTH,
      height: rowHeight,
      borderColor: COLOR_BORDER,
      borderWidth: 0.5,
    });

    const rowTopTextY = y - 13;
    page.drawText(sReg(String(index + 1)), {
      x: TABLE_COLS.index.x,
      y: rowTopTextY,
      size: 8.5,
      font: regularFont,
      color: COLOR_TEXT,
    });
    page.drawText(sReg(formatDateOnly(line.date)), {
      x: TABLE_COLS.date.x,
      y: rowTopTextY,
      size: 8.5,
      font: regularFont,
      color: COLOR_TEXT,
    });
    supplierWrapped.forEach((txt, lineIdx) => {
      page.drawText(txt, {
        x: TABLE_COLS.supplier.x,
        y: rowTopTextY - lineIdx * 11,
        size: 8.5,
        font: regularFont,
        color: COLOR_TEXT,
      });
    });
    if (cuiWrapped.length > 0) {
      const cuiStartY = rowTopTextY - supplierWrapped.length * 11 - 1;
      cuiWrapped.forEach((txt, cuiIdx) => {
        page.drawText(txt, {
          x: TABLE_COLS.supplier.x,
          y: cuiStartY - cuiIdx * 9.5,
          size: 7.5,
          font: regularFont,
          color: COLOR_MUTED,
        });
      });
    }
    const docTypeLabel = line.documentType
      ? (DOC_TYPE_LABELS[line.documentType] ?? line.documentType)
      : '—';
    page.drawText(sReg(docTypeLabel), {
      x: TABLE_COLS.docType.x,
      y: rowTopTextY,
      size: 8.5,
      font: regularFont,
      color: COLOR_TEXT,
    });
    docNumWrapped.forEach((txt, lineIdx) => {
      page.drawText(txt, {
        x: TABLE_COLS.docNumber.x,
        y: rowTopTextY - lineIdx * 11,
        size: 8.5,
        font: regularFont,
        color: COLOR_TEXT,
      });
    });

    const amountText =
      line.amountMinor !== null && line.amountMinor !== undefined
        ? sReg(`${formatMinorToRon(line.amountMinor)} RON`)
        : '—';
    const amountWidth = regularFont.widthOfTextAtSize(amountText, 8.5);
    page.drawText(amountText, {
      x: TABLE_COLS.amount.x + TABLE_COLS.amount.width - amountWidth,
      y: rowTopTextY,
      size: 8.5,
      font: regularFont,
      color: COLOR_TEXT,
    });

    if (subLinesCount > 0) {
      let subY = y - primaryHeight - 13;
      for (const txt of descWrapped) {
        page.drawText(txt, {
          x: subDetailX,
          y: subY,
          size: 7.6,
          font: regularFont,
          color: COLOR_MUTED,
        });
        subY -= 9.5;
      }
      for (const txt of fxWrapped) {
        page.drawText(txt, {
          x: subDetailX,
          y: subY,
          size: 7.6,
          font: regularFont,
          color: COLOR_TEXT,
        });
        subY -= 9.5;
      }
    }

    y -= rowHeight;
  });

  // 5. Total bar
  ensureSpace(34, false);
  const totalRowHeight = 24;
  page.drawRectangle({
    x: MARGIN_X,
    y: y - totalRowHeight,
    width: CONTENT_WIDTH,
    height: totalRowHeight,
    color: COLOR_HEADER_BG,
    borderColor: COLOR_BORDER,
    borderWidth: 0.75,
  });
  page.drawText(sBold('TOTAL DECONT (calculat server-side din bani întregi):'), {
    x: MARGIN_X + 8,
    y: y - 16,
    size: 9.5,
    font: boldFont,
    color: COLOR_TEXT,
  });
  const totalFormatted = sBold(`${formatMinorToRon(payload.totalMinor)} RON`);
  const totalFormattedWidth = boldFont.widthOfTextAtSize(totalFormatted, 10.5);
  page.drawText(totalFormatted, {
    x: TABLE_COLS.amount.x + TABLE_COLS.amount.width - totalFormattedWidth,
    y: y - 16,
    size: 10.5,
    font: boldFont,
    color: COLOR_ACCENT,
  });
  y -= totalRowHeight + 24;

  // 5b. Optional Advance Reconciliation Breakdown (P2-10 / ADR-0005 §6; omitted when no advance linked)
  if (payload.advanceReconciliation) {
    const rec = payload.advanceReconciliation;
    const safeIssuedRef = scrubFreeTextForRedactedVariant(rec.issuedReference, payload.variant);
    const safeReconcilRef = scrubFreeTextForRedactedVariant(
      rec.reconciliationReference,
      payload.variant
    );
    const innerWidth = CONTENT_WIDTH - 16;

    const metaParts = [`ID Avans: ${rec.advanceId}`];
    if (rec.issuedTransactionDate) {
      metaParts.push(`Data acordării: ${formatDateOnly(rec.issuedTransactionDate)}`);
    }
    if (safeIssuedRef) {
      metaParts.push(`Ref. acordare: ${safeIssuedRef}`);
    }
    const metaLines = wrapTextToWidth(sReg(metaParts.join(' · ')), regularFont, 8, innerWidth);

    let statusSummary: string;
    if (rec.isSettled) {
      if (rec.dueToVolunteerMinor > 0) {
        statusSummary = 'Stare: Decontat definitiv (rambursare suplimentară către voluntar)';
      } else if (rec.dueToOrganizationMinor > 0) {
        statusSummary = 'Stare: Decontat definitiv (restituire surplus către asociație)';
      } else {
        statusSummary =
          'Stare: Decontat definitiv (diferență 0.00 RON — fără transfer extern suplimentar)';
      }
      if (rec.reconciliationTransactionDate) {
        statusSummary += ` · Data reconcilierii: ${formatDateOnly(rec.reconciliationTransactionDate)}`;
      }
      if (safeReconcilRef) {
        statusSummary += ` · Ref. reconciliere: ${safeReconcilRef}`;
      }
    } else {
      statusSummary = 'Stare: Avans asociat (în curs de decontare finală la marcarea plății)';
    }
    const statusLines = wrapTextToWidth(sReg(statusSummary), regularFont, 8, innerWidth);
    const disclaimerLines = wrapTextToWidth(
      sReg(P2_OPERATIONAL_DOCUMENT_DISCLAIMER_RO),
      regularFont,
      7.2,
      innerWidth
    );

    const amountRows: ReadonlyArray<readonly [string, string, boolean]> = [
      [
        'Total cheltuieli justificate (Brut E):',
        `${formatMinorToRon(rec.grossExpenseMinor)} RON`,
        false,
      ],
      ['Avans acordat anterior (A):', `${formatMinorToRon(rec.issuedMinor)} RON`, false],
      [
        'Diferență de plată către voluntar (max(E - A, 0)):',
        `${formatMinorToRon(rec.dueToVolunteerMinor)} RON`,
        rec.dueToVolunteerMinor > 0,
      ],
      [
        'Diferență de restituit către asociație (max(A - E, 0)):',
        `${formatMinorToRon(rec.dueToOrganizationMinor)} RON`,
        rec.dueToOrganizationMinor > 0,
      ],
    ];

    const headerHeight = 20;
    const bodyHeight =
      8 +
      metaLines.length * 10.5 +
      4 +
      amountRows.length * 13.5 +
      4 +
      statusLines.length * 10.5 +
      5 +
      disclaimerLines.length * 9.2 +
      8;
    const totalBoxHeight = headerHeight + bodyHeight;

    ensureSpace(totalBoxHeight + 16, false);

    page.drawRectangle({
      x: MARGIN_X,
      y: y - totalBoxHeight,
      width: CONTENT_WIDTH,
      height: totalBoxHeight,
      borderColor: COLOR_BORDER,
      borderWidth: 0.75,
    });
    page.drawRectangle({
      x: MARGIN_X,
      y: y - headerHeight,
      width: CONTENT_WIDTH,
      height: headerHeight,
      color: COLOR_HEADER_BG,
      borderColor: COLOR_BORDER,
      borderWidth: 0.75,
    });
    page.drawText(sBold('RECONCILIERE AVANS DE TREZORERIE (Brut vs. Net)'), {
      x: MARGIN_X + 8,
      y: y - 13.5,
      size: 8.8,
      font: boldFont,
      color: COLOR_ACCENT,
    });

    let boxY = y - headerHeight - 12;
    for (const line of metaLines) {
      page.drawText(line, {
        x: MARGIN_X + 8,
        y: boxY,
        size: 8,
        font: regularFont,
        color: COLOR_MUTED,
      });
      boxY -= 10.5;
    }
    boxY -= 4;

    for (const [label, value, highlight] of amountRows) {
      const valueFont = highlight ? boldFont : regularFont;
      const cleanLabel = sReg(label);
      const cleanValue = highlight ? sBold(value) : sReg(value);
      const valWidth = valueFont.widthOfTextAtSize(cleanValue, 8.6);
      page.drawText(cleanLabel, {
        x: MARGIN_X + 8,
        y: boxY,
        size: 8.6,
        font: regularFont,
        color: COLOR_TEXT,
      });
      page.drawText(cleanValue, {
        x: MARGIN_X + CONTENT_WIDTH - 8 - valWidth,
        y: boxY,
        size: 8.6,
        font: valueFont,
        color: highlight ? COLOR_ACCENT : COLOR_TEXT,
      });
      boxY -= 13.5;
    }
    boxY -= 4;

    for (const line of statusLines) {
      page.drawText(line, {
        x: MARGIN_X + 8,
        y: boxY,
        size: 8,
        font: regularFont,
        color: COLOR_TEXT,
      });
      boxY -= 10.5;
    }
    boxY -= 5;

    for (const line of disclaimerLines) {
      page.drawText(line, {
        x: MARGIN_X + 8,
        y: boxY,
        size: 7.2,
        font: regularFont,
        color: COLOR_MUTED,
      });
      boxY -= 9.2;
    }

    y -= totalBoxHeight + 18;
  }

  // 6. Signature block
  ensureSpace(78, false);
  page.drawText(sBold('Semnături și arhivare (semnare fizică/externă conform fluxului ROSPIN):'), {
    x: MARGIN_X,
    y,
    size: 9,
    font: boldFont,
    color: COLOR_TEXT,
  });
  y -= 24;

  const sigLabels = [
    'Solicitant (Voluntar)',
    'Aprobat (Coordonator Filială)',
    'Verificat / Plată (Financiar)',
  ];
  const sigColWidth = CONTENT_WIDTH / 3;
  sigLabels.forEach((label, idx) => {
    const sigX = MARGIN_X + idx * sigColWidth;
    page.drawText(sReg(label), {
      x: sigX,
      y,
      size: 8.2,
      font: regularFont,
      color: COLOR_MUTED,
    });
    page.drawLine({
      start: { x: sigX, y: y - 22 },
      end: { x: sigX + sigColWidth - 18, y: y - 22 },
      thickness: 0.75,
      color: COLOR_BORDER,
    });
  });

  // 7. Page footers
  const pages = pdfDoc.getPages();
  const variantFooterLabel = payload.variant === 'full' ? 'COMPLET (FINANCIAR)' : 'MASCAT (AC-4)';
  pages.forEach((p, idx) => {
    p.drawLine({
      start: { x: MARGIN_X, y: 36 },
      end: { x: MARGIN_X + CONTENT_WIDTH, y: 36 },
      thickness: 0.5,
      color: COLOR_BORDER,
    });
    const footerLeft = sReg(
      `ROSPIN Deconturi · ${payload.documentNumber} · Revizie ${payload.revision} (${payload.kind}) · ${variantFooterLabel}`
    );
    const footerRight = sReg(`Pagina ${idx + 1} / ${pages.length}`);
    const rightWidth = regularFont.widthOfTextAtSize(footerRight, 7.8);
    p.drawText(footerLeft, {
      x: MARGIN_X,
      y: 24,
      size: 7.8,
      font: regularFont,
      color: COLOR_MUTED,
    });
    p.drawText(footerRight, {
      x: MARGIN_X + CONTENT_WIDTH - rightWidth,
      y: 24,
      size: 7.8,
      font: regularFont,
      color: COLOR_MUTED,
    });
  });

  const saved = await pdfDoc.save();
  return new Uint8Array(saved);
}

/**
 * Renders both the full (FINANCIAR-only) and redacted (masked IBAN) PDF bytes in memory
 * before opening a PostgreSQL transaction (`E05` §6.4, `E07`, `E12`).
 */
export async function renderExpensePdfPair(input: RenderExpensePdfInput): Promise<RenderedPdfPair> {
  const fullIbanDisplay =
    input.iban && input.iban.trim().length > 0 ? input.iban.trim() : 'Necompletat';
  const redactedIbanDisplay = maskIban(input.iban) ?? 'Necompletat';

  const basePayload = {
    expenseId: input.expenseId,
    documentNumber: input.documentNumber,
    revision: input.revision,
    kind: input.kind,
    statusAtGeneration: input.statusAtGeneration,
    expenseRowVersion: input.expenseRowVersion,
    expenseContentVersion: input.expenseContentVersion,
    branch: input.branch,
    project: input.project,
    authorId: input.authorId,
    authorName: input.authorName,
    totalMinor: input.totalMinor,
    submittedAt: input.submittedAt,
    approvedAt: input.approvedAt,
    verifiedAt: input.verifiedAt,
    paidAt: input.paidAt,
    generatedAt: input.generatedAt,
    generatedByName: input.generatedByName,
    lines: input.lines,
    ...(input.advanceReconciliation ? { advanceReconciliation: input.advanceReconciliation } : {}),
  };

  const [fullPdfBytes, redactedPdfBytes] = await Promise.all([
    renderSingleVariantPdf({
      ...basePayload,
      variant: 'full',
      ibanDisplay: fullIbanDisplay,
      ibanPolicyNote: 'IBAN complet — acces exclusiv FINANCIAR',
    }),
    renderSingleVariantPdf({
      ...basePayload,
      variant: 'redacted',
      ibanDisplay: redactedIbanDisplay,
      ibanPolicyNote: 'IBAN mascat conform AC-4 / E07',
    }),
  ]);

  const fullSha256 = createHash('sha256').update(fullPdfBytes).digest('hex');
  const redactedSha256 = createHash('sha256').update(redactedPdfBytes).digest('hex');

  return {
    fullPdfBytes,
    redactedPdfBytes,
    fullSha256,
    redactedSha256,
    templateVersion: TEMPLATE_VERSION,
  };
}

/**
 * Stamps a visible `VOIDED` watermark and top notice onto an archived PDF copy for
 * authorized FINANCIAR inspection (`E05` §6.3), leaving stored DB bytes untouched.
 */
export async function stampVoidedWatermark(
  archivedPdfBytes: Uint8Array,
  options: VoidedWatermarkOptions
): Promise<Uint8Array> {
  const fonts = await loadBundledPdfFonts();
  const pdfDoc = await PDFDocument.load(archivedPdfBytes);
  pdfDoc.registerFontkit(fontkit);

  const boldFont = await pdfDoc.embedFont(fonts.boldBytes, { subset: true });
  const regularFont = await pdfDoc.embedFont(fonts.regularBytes, { subset: true });

  const voidDateSuffix = options.voidedAt ? ` · ${formatBucharestDateTime(options.voidedAt)}` : '';
  const bannerText = sanitizePdfText(
    `VOIDED — DOCUMENT ANULAT (${options.documentNumber}${voidDateSuffix}) · Nu este document curent`,
    fonts.boldFontkit
  );
  const reasonText = options.voidReason
    ? sanitizePdfText(`Motiv invalidare: ${options.voidReason}`, fonts.regularFontkit)
    : null;

  for (const page of pdfDoc.getPages()) {
    const { width, height } = page.getSize();
    const bannerWrapWidth = width - MARGIN_X * 2 - 16;
    const bannerLines = wrapTextToWidth(bannerText, boldFont, 8.5, bannerWrapWidth);
    const reasonLines = reasonText
      ? wrapTextToWidth(reasonText, regularFont, 7.5, bannerWrapWidth)
      : [];

    // Top warning banner (height follows wrapped banner + optional wrapped void reason)
    const bannerLineHeight = 10;
    const reasonLineHeight = 9;
    const bannerHeight =
      bannerLines.length * bannerLineHeight +
      (reasonLines.length > 0 ? 4 + reasonLines.length * reasonLineHeight : 0) +
      10;
    page.drawRectangle({
      x: MARGIN_X,
      y: height - bannerHeight - 8,
      width: width - MARGIN_X * 2,
      height: bannerHeight,
      color: COLOR_VOID_BG,
      borderColor: COLOR_VOID_RED,
      borderWidth: 1,
    });
    let bannerY = height - 18;
    for (const line of bannerLines) {
      page.drawText(line, {
        x: MARGIN_X + 8,
        y: bannerY,
        size: 8.5,
        font: boldFont,
        color: COLOR_VOID_RED,
      });
      bannerY -= bannerLineHeight;
    }
    if (reasonLines.length > 0) {
      bannerY -= 2;
      for (const line of reasonLines) {
        page.drawText(line, {
          x: MARGIN_X + 8,
          y: bannerY,
          size: 7.5,
          font: regularFont,
          color: COLOR_VOID_RED,
        });
        bannerY -= reasonLineHeight;
      }
    }

    // Prominent diagonal VOIDED watermark across the center of the page
    page.drawText('VOIDED', {
      x: width / 2 - 125,
      y: height / 2 - 110,
      size: 86,
      font: boldFont,
      color: COLOR_VOID_RED,
      opacity: 0.28,
      rotate: degrees(38),
    });
  }

  const stamped = await pdfDoc.save();
  return new Uint8Array(stamped);
}
