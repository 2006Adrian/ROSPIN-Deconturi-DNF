/**
 * In-memory PDF renderer for operational Advance & Settlement documents (#100 / P2-10, ADR-0005 §6).
 *
 * Enforces:
 * - Supports all 3 AdvanceDocumentKind variants:
 *   1. `ADVANCE_REQUEST` (Cerere de avans de trezorerie)
 *   2. `ADVANCE_ISSUANCE` (Confirmare acordare avans de trezorerie)
 *   3. `ADVANCE_SETTLEMENT` (Fișă finală de decontare avans — Scenarios 1–4 incl. full return without expense)
 * - Bundled local OFL-1.1 Noto Sans fonts (`assets/fonts/`) supporting `ă â î ș ț Ș Ț` (E12); zero CDN fetches.
 * - Distinct `full` (FINANCIAR-only) and `redacted` (AC-4 masked IBAN & E06-scrubbed) PDF byte streams.
 * - Mandatory non-certification operational disclaimer (`P2_OPERATIONAL_DOCUMENT_DISCLAIMER_RO`).
 * - Deterministic integer minor-unit formatting via `formatMinorToRon` (never float).
 */

import { createHash } from 'node:crypto';
import fontkit from '@pdf-lib/fontkit';
import {
  AdvanceDocumentKind,
  AdvanceSettlementMode,
  AdvanceStatus,
  Branch,
  FinancialMovementType,
} from '@prisma/client';
import { PDFDocument, type PDFFont, rgb } from 'pdf-lib';
import { formatMinorToRon } from '@/modules/expenses/money';
import {
  P2_OPERATIONAL_DOCUMENT_DISCLAIMER_RO,
  formatAdvanceDocumentNumber,
} from '@/shared/contracts/p2-contracts';
import { G0_DEMO_PROJECTS } from '@/shared/contracts/projects';
import { deriveSettlementScenario } from '@/shared/dto/advance-dto';
import { detectForbiddenIbanInText } from '@/shared/privacy/iban-detector';
import { maskIban } from '@/shared/privacy/iban-mask';
import { loadBundledPdfFonts, sanitizePdfText } from './fonts';
import { ROSPIN_LEGAL_IDENTITY, type RenderedPdfPair } from './pdf-renderer';

export const ADVANCE_PDF_TEMPLATE_VERSION = 'v1-rospin-p2-advance';

const A4_WIDTH = 595.28;
const A4_HEIGHT = 841.89;
const MARGIN_X = 40;
const CONTENT_WIDTH = A4_WIDTH - MARGIN_X * 2;
const TOP_MARGIN = 40;
const BOTTOM_MARGIN = 54;

const COLOR_TEXT = rgb(0.11, 0.14, 0.19);
const COLOR_MUTED = rgb(0.36, 0.42, 0.5);
const COLOR_BORDER = rgb(0.8, 0.84, 0.9);
const COLOR_HEADER_BG = rgb(0.93, 0.95, 0.98);
const COLOR_NOTICE_BG = rgb(0.98, 0.96, 0.9);
const COLOR_NOTICE_BORDER = rgb(0.82, 0.68, 0.32);
const COLOR_ACCENT = rgb(0.09, 0.27, 0.54);

const BRANCH_LABELS: Readonly<Record<Branch, string>> = {
  BUCURESTI: 'București',
  CLUJ_NAPOCA: 'Cluj-Napoca',
  TIMISOARA: 'Timișoara',
  PITESTI: 'Pitești',
  BUZAU: 'Buzău',
};

const KIND_TITLES: Readonly<Record<AdvanceDocumentKind, string>> = {
  ADVANCE_REQUEST: 'CERERE DE AVANS DE TREZORERIE',
  ADVANCE_ISSUANCE: 'CONFIRMARE ACORDARE AVANS DE TREZORERIE',
  ADVANCE_SETTLEMENT: 'FIȘĂ FINALĂ DE DECONTARE AVANS',
};

const KIND_SUBTITLES: Readonly<Record<AdvanceDocumentKind, string>> = {
  ADVANCE_REQUEST: 'Document operațional de solicitare și aprobare avans',
  ADVANCE_ISSUANCE: 'Confirmare internă de acordare externă a avansului de trezorerie',
  ADVANCE_SETTLEMENT: 'Document operațional de reconciliere și închidere avans (Scenariile 1–4)',
};

const MOVEMENT_TYPE_LABELS: Readonly<Record<FinancialMovementType, string>> = {
  ADVANCE_ISSUED: 'Acordare avans (ieșire)',
  ADVANCE_ADDITIONAL_REIMBURSEMENT: 'Rambursare suplimentară voluntar (ieșire)',
  ADVANCE_SURPLUS_RETURN: 'Restituire surplus către asociație (intrare)',
  ADVANCE_FULL_RETURN: 'Restituire integrală fără decont (intrare)',
};

export interface RenderAdvancePdfMovementInput {
  readonly movementType: FinancialMovementType;
  readonly amountMinor: number;
  readonly transactionDate: Date;
  readonly reference: string;
  readonly confirmedByName: string;
}

export interface RenderAdvancePdfExtensionInput {
  readonly previousDueDate: Date;
  readonly newDueDate: Date;
  readonly reason: string;
  readonly actorName: string;
  readonly createdAt: Date;
}

export interface RenderAdvancePdfSettlementInput {
  readonly id: string;
  readonly expenseId: string | null;
  readonly mode: AdvanceSettlementMode;
  readonly issuedMinor: number | null;
  readonly justifiedMinor: number | null;
  readonly dueToVolunteerMinor: number | null;
  readonly dueToOrganizationMinor: number | null;
  readonly settledAt: Date | null;
  readonly returnRecordedAt: Date | null;
  readonly reconciliationTransactionDate: Date | null;
  readonly reconciliationReference: string | null;
  readonly reconciliationNote: string | null;
  readonly confirmedByName: string | null;
}

export interface RenderAdvancePdfInput {
  readonly advanceId: string;
  readonly documentNumber: string;
  readonly revision: number;
  readonly kind: AdvanceDocumentKind;
  readonly advanceRowVersion: number;
  readonly branch: Branch;
  readonly project: string;
  readonly projectName?: string | null;
  readonly authorId: string;
  readonly authorName: string;
  readonly beneficiaryIban?: string | null;
  readonly purpose: string;
  readonly status: AdvanceStatus;
  readonly requestedMinor: number;
  readonly issuedMinor: number | null;
  readonly submittedAt: Date | null;
  readonly approvedAt: Date | null;
  readonly approvedByName: string | null;
  readonly issuedAt: Date | null;
  readonly issuedByName: string | null;
  readonly issuedTransactionDate: Date | null;
  readonly issuedReference: string | null;
  readonly settlementDueDate: Date | null;
  readonly settledAt: Date | null;
  readonly budgetOverspendJustification: string | null;
  readonly settlement?: RenderAdvancePdfSettlementInput | null;
  readonly deadlineExtensions?: readonly RenderAdvancePdfExtensionInput[];
  readonly financialMovements?: readonly RenderAdvancePdfMovementInput[];
  readonly generatedAt: Date;
  readonly generatedByName: string;
}

/**
 * Formats a PostgreSQL `advance_document_number_seq` value into `ADV-YYYY-NNNNNN`
 * using the calendar year in `Europe/Bucharest`.
 */
export function formatAdvancePdfDocumentNumber(
  sequenceValue: bigint | number,
  now: Date = new Date()
): string {
  const yearStr = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Bucharest',
    year: 'numeric',
  }).format(now);
  return formatAdvanceDocumentNumber(Number(yearStr), sequenceValue);
}

function formatBucharestDateTime(date: Date | null | undefined): string {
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

function formatDateOnly(date: Date | null | undefined): string {
  if (!date) return '—';
  return date.toISOString().slice(0, 10);
}

function formatProjectLabel(projectCode: string, projectName?: string | null): string {
  if (projectName && projectName.trim().length > 0) {
    return projectName.includes(projectCode)
      ? projectName.trim()
      : `${projectName.trim()} (${projectCode})`;
  }
  const entry = G0_DEMO_PROJECTS.find((p) => p.code === projectCode);
  if (!entry) return projectCode;
  return entry.nameRo.includes(projectCode) ? entry.nameRo : `${entry.nameRo} (${projectCode})`;
}

function scrubFreeTextForVariant(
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

function formatScenarioDescription(settlement: RenderAdvancePdfSettlementInput): string {
  const scenario = deriveSettlementScenario(settlement);
  switch (scenario) {
    case 'REIMBURSE_VOLUNTEER':
      return 'Scenariul 1 — Cheltuieli > Avans (Rambursare suplimentară către voluntar)';
    case 'ZERO_DIFFERENCE':
      return 'Scenariul 2 — Cheltuieli = Avans (Diferență 0.00 RON, fără transfer extern suplimentar)';
    case 'RETURN_SURPLUS':
      return 'Scenariul 3 — Cheltuieli < Avans (Restituire surplus către asociație)';
    case 'FULL_RETURN_WITHOUT_EXPENSE':
      return 'Scenariul 4 — Restituire integrală fără decont (activitate anulată, fără cheltuială fictivă)';
    default:
      return 'În curs de reconciliere';
  }
}

interface VariantAdvanceRenderPayload extends RenderAdvancePdfInput {
  readonly variant: 'full' | 'redacted';
  readonly ibanDisplay: string | null;
  readonly ibanPolicyNote: string | null;
}

async function renderSingleAdvanceVariantPdf(
  payload: VariantAdvanceRenderPayload
): Promise<Uint8Array> {
  const fonts = await loadBundledPdfFonts();
  const pdfDoc = await PDFDocument.create();
  pdfDoc.registerFontkit(fontkit);

  const title = KIND_TITLES[payload.kind];
  pdfDoc.setTitle(sanitizePdfText(`${title} ${payload.documentNumber}`, fonts.regularFontkit));
  pdfDoc.setSubject(
    sanitizePdfText(
      `ROSPIN Deconturi Avans - ${payload.kind} (${payload.variant})`,
      fonts.regularFontkit
    )
  );
  pdfDoc.setCreator('ROSPIN Deconturi P2 Advance PDF Generator');
  pdfDoc.setProducer('pdf-lib + @pdf-lib/fontkit');
  pdfDoc.setCreationDate(payload.generatedAt);
  pdfDoc.setModificationDate(payload.generatedAt);

  const regularFont = await pdfDoc.embedFont(fonts.regularBytes, { subset: true });
  const boldFont = await pdfDoc.embedFont(fonts.boldBytes, { subset: true });

  const sReg = (text: string) => sanitizePdfText(text, fonts.regularFontkit);
  const sBold = (text: string) => sanitizePdfText(text, fonts.boldFontkit);

  let page = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
  let y = A4_HEIGHT - TOP_MARGIN;

  const ensureSpace = (neededHeight: number) => {
    if (y - neededHeight >= BOTTOM_MARGIN) {
      return;
    }
    page = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
    y = A4_HEIGHT - TOP_MARGIN;
    page.drawText(sBold(`${title} ${payload.documentNumber} (continuare)`), {
      x: MARGIN_X,
      y: y - 10,
      size: 9.5,
      font: boldFont,
      color: COLOR_MUTED,
    });
    y -= 24;
  };

  // 1. Header: Title, Document Number & ROSPIN Legal Identity
  const titleLines = wrapTextToWidth(sBold(title), boldFont, 14.5, CONTENT_WIDTH - 145);
  titleLines.forEach((line, idx) => {
    page.drawText(line, {
      x: MARGIN_X,
      y: y - 13 - idx * 17,
      size: 14.5,
      font: boldFont,
      color: COLOR_ACCENT,
    });
  });

  const docNumText = sBold(`Nr. ${payload.documentNumber}`);
  const docNumWidth = boldFont.widthOfTextAtSize(docNumText, 12.5);
  page.drawText(docNumText, {
    x: MARGIN_X + CONTENT_WIDTH - docNumWidth,
    y: y - 13,
    size: 12.5,
    font: boldFont,
    color: COLOR_TEXT,
  });
  y -= Math.max(titleLines.length * 17, 22) + 8;

  const branchLabel = BRANCH_LABELS[payload.branch] ?? payload.branch;
  page.drawText(sBold(ROSPIN_LEGAL_IDENTITY), {
    x: MARGIN_X,
    y: y - 4,
    size: 9.5,
    font: boldFont,
    color: COLOR_TEXT,
  });
  y -= 14;

  page.drawText(sReg(`Filiala ${branchLabel} · ${KIND_SUBTITLES[payload.kind]}`), {
    x: MARGIN_X,
    y: y - 4,
    size: 8.5,
    font: regularFont,
    color: COLOR_MUTED,
  });
  y -= 14;

  // 2. Mandatory non-certification operational disclaimer banner (ADR-0005 §6)
  const disclaimerLines = wrapTextToWidth(
    sReg(P2_OPERATIONAL_DOCUMENT_DISCLAIMER_RO),
    regularFont,
    7.8,
    CONTENT_WIDTH - 16
  );
  const disclaimerHeight = disclaimerLines.length * 10.5 + 10;
  page.drawRectangle({
    x: MARGIN_X,
    y: y - disclaimerHeight,
    width: CONTENT_WIDTH,
    height: disclaimerHeight,
    color: COLOR_NOTICE_BG,
    borderColor: COLOR_NOTICE_BORDER,
    borderWidth: 0.75,
  });
  let noticeY = y - 12;
  for (const line of disclaimerLines) {
    page.drawText(line, {
      x: MARGIN_X + 8,
      y: noticeY,
      size: 7.8,
      font: regularFont,
      color: COLOR_TEXT,
    });
    noticeY -= 10.5;
  }
  y -= disclaimerHeight + 14;

  // 3. Metadata summary block
  const META_VALUE_LEFT_X = MARGIN_X + 116;
  const META_COL_MID = MARGIN_X + CONTENT_WIDTH / 2 + 8;
  const META_VALUE_RIGHT_X = META_COL_MID + 102;
  const META_RIGHT_EDGE = MARGIN_X + CONTENT_WIDTH;
  const META_FONT_SIZE = 8.6;

  const drawMetaRow = (
    leftLabel: string,
    leftValue: string,
    rightLabel: string,
    rightValue: string
  ) => {
    const leftWidth = META_COL_MID - META_VALUE_LEFT_X - 8;
    const rightWidth = META_RIGHT_EDGE - META_VALUE_RIGHT_X;
    const lineHeight = META_FONT_SIZE + 1.8;
    const leftLines = wrapTextToWidth(sReg(leftValue), regularFont, META_FONT_SIZE, leftWidth);
    const rightLines = wrapTextToWidth(sReg(rightValue), regularFont, META_FONT_SIZE, rightWidth);
    const needed = Math.max(leftLines.length, rightLines.length) * lineHeight + 5;
    ensureSpace(needed);

    page.drawText(sBold(leftLabel), {
      x: MARGIN_X,
      y,
      size: 8.3,
      font: boldFont,
      color: COLOR_MUTED,
    });
    leftLines.forEach((line, idx) => {
      page.drawText(line, {
        x: META_VALUE_LEFT_X,
        y: y - idx * lineHeight,
        size: META_FONT_SIZE,
        font: regularFont,
        color: COLOR_TEXT,
      });
    });

    page.drawText(sBold(rightLabel), {
      x: META_COL_MID,
      y,
      size: 8.3,
      font: boldFont,
      color: COLOR_MUTED,
    });
    rightLines.forEach((line, idx) => {
      page.drawText(line, {
        x: META_VALUE_RIGHT_X,
        y: y - idx * lineHeight,
        size: META_FONT_SIZE,
        font: regularFont,
        color: COLOR_TEXT,
      });
    });

    y -= needed;
  };

  const drawMetaFullRow = (
    label: string,
    value: string,
    options: { readonly bold?: boolean; readonly size?: number } = {}
  ) => {
    const size = options.size ?? META_FONT_SIZE;
    const valueFont = options.bold ? boldFont : regularFont;
    const lineHeight = size + 1.8;
    const lines = wrapTextToWidth(
      options.bold ? sBold(value) : sReg(value),
      valueFont,
      size,
      META_RIGHT_EDGE - META_VALUE_LEFT_X
    );
    const needed = lines.length * lineHeight + 5;
    ensureSpace(needed);

    page.drawText(sBold(label), {
      x: MARGIN_X,
      y,
      size: 8.3,
      font: boldFont,
      color: COLOR_MUTED,
    });
    lines.forEach((line, idx) => {
      page.drawText(line, {
        x: META_VALUE_LEFT_X,
        y: y - idx * lineHeight,
        size,
        font: valueFont,
        color: COLOR_TEXT,
      });
    });
    y -= needed;
  };

  const safePurpose = scrubFreeTextForVariant(payload.purpose, payload.variant) ?? '—';
  const safeIssuedRef = scrubFreeTextForVariant(payload.issuedReference, payload.variant);
  const safeOverspendJustification = scrubFreeTextForVariant(
    payload.budgetOverspendJustification,
    payload.variant
  );

  drawMetaFullRow('ID Avans:', payload.advanceId);
  drawMetaRow(
    'Tip document:',
    payload.kind,
    'Revizie:',
    `v${payload.revision} (rând avans v${payload.advanceRowVersion})`
  );
  drawMetaRow(
    'Stare avans:',
    payload.status,
    'Proiect:',
    formatProjectLabel(payload.project, payload.projectName)
  );
  drawMetaRow(
    'Filială:',
    `${branchLabel} (${payload.branch})`,
    'Generat la:',
    formatBucharestDateTime(payload.generatedAt)
  );
  drawMetaFullRow('Solicitant:', `${payload.authorName} (${payload.authorId})`);
  drawMetaRow('Generat de:', payload.generatedByName, 'Șablon:', ADVANCE_PDF_TEMPLATE_VERSION);

  if (payload.ibanDisplay && payload.ibanPolicyNote) {
    drawMetaFullRow('IBAN beneficiar:', `${payload.ibanDisplay}  (${payload.ibanPolicyNote})`, {
      bold: true,
      size: 8.8,
    });
  }

  drawMetaFullRow('Scopul avansului:', safePurpose);

  if (safeOverspendJustification) {
    drawMetaFullRow('Justificare buget:', safeOverspendJustification);
  }

  const timelineText =
    `Depus: ${formatBucharestDateTime(payload.submittedAt)} · ` +
    `Aprobat: ${formatBucharestDateTime(payload.approvedAt)}` +
    (payload.approvedByName ? ` (${payload.approvedByName})` : '') +
    ` · Acordat: ${formatBucharestDateTime(payload.issuedAt)}` +
    (payload.issuedByName ? ` (${payload.issuedByName})` : '') +
    ` · Decontat: ${formatBucharestDateTime(payload.settledAt)}`;
  const timelineLines = wrapTextToWidth(sReg(timelineText), regularFont, 7.9, CONTENT_WIDTH);
  ensureSpace(timelineLines.length * 11 + 10);
  for (const line of timelineLines) {
    page.drawText(line, { x: MARGIN_X, y, size: 7.9, font: regularFont, color: COLOR_MUTED });
    y -= 11;
  }
  y -= 8;

  // Helper to draw structured key-value financial summary boxes
  const drawSummaryBox = (
    sectionTitle: string,
    rows: ReadonlyArray<readonly [string, string, boolean]>
  ) => {
    const headerH = 20;
    const rowH = 15;
    const boxH = headerH + rows.length * rowH + 10;
    ensureSpace(boxH + 14);

    page.drawRectangle({
      x: MARGIN_X,
      y: y - boxH,
      width: CONTENT_WIDTH,
      height: boxH,
      borderColor: COLOR_BORDER,
      borderWidth: 0.75,
    });
    page.drawRectangle({
      x: MARGIN_X,
      y: y - headerH,
      width: CONTENT_WIDTH,
      height: headerH,
      color: COLOR_HEADER_BG,
      borderColor: COLOR_BORDER,
      borderWidth: 0.75,
    });
    page.drawText(sBold(sectionTitle), {
      x: MARGIN_X + 8,
      y: y - 13.5,
      size: 9,
      font: boldFont,
      color: COLOR_ACCENT,
    });

    let rowY = y - headerH - 14;
    for (const [label, value, highlight] of rows) {
      const f = highlight ? boldFont : regularFont;
      const cleanLabel = sReg(label);
      const cleanVal = highlight ? sBold(value) : sReg(value);
      const valWidth = f.widthOfTextAtSize(cleanVal, 8.8);
      page.drawText(cleanLabel, {
        x: MARGIN_X + 8,
        y: rowY,
        size: 8.8,
        font: regularFont,
        color: COLOR_TEXT,
      });
      page.drawText(cleanVal, {
        x: MARGIN_X + CONTENT_WIDTH - 8 - valWidth,
        y: rowY,
        size: 8.8,
        font: f,
        color: highlight ? COLOR_ACCENT : COLOR_TEXT,
      });
      rowY -= rowH;
    }

    y -= boxH + 14;
  };

  // 4. Kind-specific financial sections
  if (payload.kind === AdvanceDocumentKind.ADVANCE_REQUEST) {
    drawSummaryBox('DETALII SOLICITARE AVANS', [
      [
        'Sumă solicitată (bani întregi -> RON):',
        `${formatMinorToRon(payload.requestedMinor)} RON`,
        true,
      ],
      [
        'Sumă acordată (dacă a fost emis):',
        payload.issuedMinor !== null
          ? `${formatMinorToRon(payload.issuedMinor)} RON`
          : 'Neacordat încă',
        false,
      ],
      ['Termen estimat / scadent decontare:', formatDateOnly(payload.settlementDueDate), false],
    ]);
  }

  if (payload.kind === AdvanceDocumentKind.ADVANCE_ISSUANCE) {
    const issuedMinor = payload.issuedMinor ?? payload.requestedMinor;
    drawSummaryBox('CONFIRMARE ACORDARE EXTERNĂ AVANS', [
      ['Sumă solicitată și aprobată:', `${formatMinorToRon(payload.requestedMinor)} RON`, false],
      ['Sumă acordată efectiv (A):', `${formatMinorToRon(issuedMinor)} RON`, true],
      ['Data tranzacției externe:', formatDateOnly(payload.issuedTransactionDate), false],
      ['Referință transfer extern:', safeIssuedRef ?? '—', false],
      [
        'Termen scadent decontare (settlementDueDate):',
        formatDateOnly(payload.settlementDueDate),
        true,
      ],
      ['Confirmat de (Financiar):', payload.issuedByName ?? '—', false],
    ]);
  }

  if (payload.kind === AdvanceDocumentKind.ADVANCE_SETTLEMENT && payload.settlement) {
    const st = payload.settlement;
    const issuedMinor = st.issuedMinor ?? payload.issuedMinor ?? payload.requestedMinor;
    const justifiedMinor = st.justifiedMinor ?? 0;
    const dueToVolunteerMinor = st.dueToVolunteerMinor ?? 0;
    const dueToOrganizationMinor = st.dueToOrganizationMinor ?? 0;
    const safeRecRef = scrubFreeTextForVariant(st.reconciliationReference, payload.variant);
    const safeRecNote = scrubFreeTextForVariant(st.reconciliationNote, payload.variant);

    const scenarioLines = wrapTextToWidth(
      sBold(formatScenarioDescription(st)),
      boldFont,
      9,
      CONTENT_WIDTH
    );
    ensureSpace(scenarioLines.length * 12 + 8);
    for (const line of scenarioLines) {
      page.drawText(line, { x: MARGIN_X, y, size: 9, font: boldFont, color: COLOR_ACCENT });
      y -= 12;
    }
    y -= 6;

    const settlementRows: Array<readonly [string, string, boolean]> = [
      [
        'Mod decontare:',
        st.mode === AdvanceSettlementMode.FULL_RETURN_WITHOUT_EXPENSE
          ? 'Restituire integrală fără decont (FULL_RETURN_WITHOUT_EXPENSE)'
          : 'Reconciliere cu decont de cheltuieli (EXPENSE_RECONCILIATION)',
        false,
      ],
      ['ID Decont asociat:', st.expenseId ?? 'Fără decont asociat (Scenariul 4)', false],
      ['Avans acordat (A):', `${formatMinorToRon(issuedMinor)} RON`, false],
      ['Cheltuieli justificate brut (E):', `${formatMinorToRon(justifiedMinor)} RON`, false],
      [
        'Diferență rambursată voluntarului (max(E - A, 0)):',
        `${formatMinorToRon(dueToVolunteerMinor)} RON`,
        dueToVolunteerMinor > 0,
      ],
      [
        'Diferență restituită asociației (max(A - E, 0)):',
        `${formatMinorToRon(dueToOrganizationMinor)} RON`,
        dueToOrganizationMinor > 0,
      ],
      [
        'Data tranzacției de reconciliere:',
        formatDateOnly(st.reconciliationTransactionDate),
        false,
      ],
      ['Referință reconciliere:', safeRecRef ?? '—', false],
      ['Data închiderii (settledAt):', formatBucharestDateTime(st.settledAt), false],
      ['Confirmat de (Financiar):', st.confirmedByName ?? '—', false],
    ];
    drawSummaryBox('RECONCILIERE FINANCIARĂ FINALĂ (Fără dublă contabilizare)', settlementRows);

    if (safeRecNote) {
      drawMetaFullRow('Notă reconciliere:', safeRecNote);
    }
  }

  // 5. Deadline extensions (if any)
  if (payload.deadlineExtensions && payload.deadlineExtensions.length > 0) {
    ensureSpace(32);
    page.drawText(sBold(`Prelungiri termen decontare (${payload.deadlineExtensions.length})`), {
      x: MARGIN_X,
      y,
      size: 9.5,
      font: boldFont,
      color: COLOR_TEXT,
    });
    y -= 14;
    for (const ext of payload.deadlineExtensions) {
      const safeReason = scrubFreeTextForVariant(ext.reason, payload.variant) ?? '—';
      const extText =
        `${formatDateOnly(ext.previousDueDate)} -> ${formatDateOnly(ext.newDueDate)} · ` +
        `Actor: ${ext.actorName} · Motiv: ${safeReason}`;
      const wrapped = wrapTextToWidth(sReg(extText), regularFont, 8.2, CONTENT_WIDTH - 8);
      ensureSpace(wrapped.length * 10.5 + 4);
      for (const line of wrapped) {
        page.drawText(line, {
          x: MARGIN_X + 6,
          y,
          size: 8.2,
          font: regularFont,
          color: COLOR_TEXT,
        });
        y -= 10.5;
      }
      y -= 3;
    }
    y -= 6;
  }

  // 6. Recorded External Financial Movements (if any, or explicit zero-transfer note for Scenario 2)
  const movements = payload.financialMovements ?? [];
  if (movements.length > 0 || payload.kind === AdvanceDocumentKind.ADVANCE_SETTLEMENT) {
    ensureSpace(36);
    page.drawText(sBold(`Mișcări financiare externe înregistrate (${movements.length})`), {
      x: MARGIN_X,
      y,
      size: 9.5,
      font: boldFont,
      color: COLOR_TEXT,
    });
    y -= 14;

    if (movements.length === 0) {
      page.drawText(sReg('Nicio mișcare financiară externă înregistrată.'), {
        x: MARGIN_X + 6,
        y,
        size: 8.3,
        font: regularFont,
        color: COLOR_MUTED,
      });
      y -= 14;
    } else {
      for (const mov of movements) {
        const safeRef = scrubFreeTextForVariant(mov.reference, payload.variant) ?? '—';
        const movLabel = MOVEMENT_TYPE_LABELS[mov.movementType] ?? mov.movementType;
        const movLine =
          `${formatDateOnly(mov.transactionDate)} · ${movLabel} · ` +
          `${formatMinorToRon(mov.amountMinor)} RON · Ref: ${safeRef} · Confirmat: ${mov.confirmedByName}`;
        const wrapped = wrapTextToWidth(sReg(movLine), regularFont, 8.1, CONTENT_WIDTH - 8);
        ensureSpace(wrapped.length * 10.5 + 4);
        for (const line of wrapped) {
          page.drawText(line, {
            x: MARGIN_X + 6,
            y,
            size: 8.1,
            font: regularFont,
            color: COLOR_TEXT,
          });
          y -= 10.5;
        }
        y -= 3;
      }
      if (
        payload.kind === AdvanceDocumentKind.ADVANCE_SETTLEMENT &&
        payload.settlement &&
        deriveSettlementScenario(payload.settlement) === 'ZERO_DIFFERENCE'
      ) {
        const zeroLines = wrapTextToWidth(
          sReg(
            'Notă Scenariul 2 (E = A): Reconcilierea la diferență 0.00 RON nu a generat niciun transfer extern suplimentar.'
          ),
          regularFont,
          8,
          CONTENT_WIDTH - 8
        );
        ensureSpace(zeroLines.length * 10.5 + 4);
        for (const line of zeroLines) {
          page.drawText(line, {
            x: MARGIN_X + 6,
            y,
            size: 8,
            font: regularFont,
            color: COLOR_MUTED,
          });
          y -= 10.5;
        }
      }
      y -= 6;
    }
  }

  // 7. Signature block
  ensureSpace(72);
  page.drawText(sBold('Semnături operaționale interne (flux intern ROSPIN):'), {
    x: MARGIN_X,
    y,
    size: 8.8,
    font: boldFont,
    color: COLOR_TEXT,
  });
  y -= 22;

  const sigLabels =
    payload.kind === AdvanceDocumentKind.ADVANCE_REQUEST
      ? ['Solicitant (Voluntar)', 'Aprobat (Coordonator Filială)', 'Verificat (Financiar)']
      : ['Solicitant (Voluntar)', 'Confirmat (Financiar)', 'Arhivare internă'];
  const sigColWidth = CONTENT_WIDTH / sigLabels.length;
  sigLabels.forEach((label, idx) => {
    const sigX = MARGIN_X + idx * sigColWidth;
    page.drawText(sReg(label), {
      x: sigX,
      y,
      size: 8.1,
      font: regularFont,
      color: COLOR_MUTED,
    });
    page.drawLine({
      start: { x: sigX, y: y - 20 },
      end: { x: sigX + sigColWidth - 18, y: y - 20 },
      thickness: 0.75,
      color: COLOR_BORDER,
    });
  });

  // 8. Page footers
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
 * Renders both the `full` (FINANCIAR-only) and `redacted` (AC-4 masked) operational Advance PDFs
 * in memory BEFORE opening any PostgreSQL persistence transaction (`AGENTS.md` §8.3).
 */
export async function renderAdvancePdfPair(input: RenderAdvancePdfInput): Promise<RenderedPdfPair> {
  const hasIban = Boolean(input.beneficiaryIban && input.beneficiaryIban.trim().length > 0);
  const fullIbanDisplay = hasIban ? input.beneficiaryIban!.trim() : null;
  const redactedIbanDisplay = hasIban ? (maskIban(input.beneficiaryIban) ?? '•••') : null;

  const [fullPdfBytes, redactedPdfBytes] = await Promise.all([
    renderSingleAdvanceVariantPdf({
      ...input,
      variant: 'full',
      ibanDisplay: fullIbanDisplay,
      ibanPolicyNote: hasIban ? 'IBAN complet — acces exclusiv FINANCIAR' : null,
    }),
    renderSingleAdvanceVariantPdf({
      ...input,
      variant: 'redacted',
      ibanDisplay: redactedIbanDisplay,
      ibanPolicyNote: hasIban ? 'IBAN mascat conform AC-4 / E07' : null,
    }),
  ]);

  const fullSha256 = createHash('sha256').update(fullPdfBytes).digest('hex');
  const redactedSha256 = createHash('sha256').update(redactedPdfBytes).digest('hex');

  return {
    fullPdfBytes,
    redactedPdfBytes,
    fullSha256,
    redactedSha256,
    templateVersion: ADVANCE_PDF_TEMPLATE_VERSION,
  };
}
