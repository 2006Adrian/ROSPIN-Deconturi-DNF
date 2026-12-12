import { utils, writeXLSX } from 'xlsx';
import { detectForbiddenIbanInText } from '@/shared/privacy/iban-detector';
import { neutralizeCsvFormula } from './csv';

export interface FormattedNumberCell {
  readonly t: 'n';
  readonly v: number;
  readonly z: string;
}

export type ExportCell = string | number | null | FormattedNumberCell;
export interface WorkbookSheet {
  readonly name: string;
  readonly rows: readonly (readonly ExportCell[])[];
}

export function workbookText(value: string | null | undefined): string {
  if (!value || detectForbiddenIbanInText(value).detected) return '';
  return neutralizeCsvFormula(value);
}

export function workbookRon(minor: bigint | number): ExportCell {
  const exact = BigInt(minor);
  const value = Number(exact) / 100;
  // Excel displays 15 significant digits. Preserve larger ledger sums as exact decimal text.
  if (value < 1e13 && value > -1e13 && BigInt(Math.round(value * 100)) === exact) return value;
  const absolute = exact < 0n ? -exact : exact;
  return `${exact < 0n ? '-' : ''}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
}

/**
 * Formats an integer scaled exchange rate (`× 1,000,000`) into an Excel number cell with
 * `0.0000` (BNR 4-decimal) or `0.000000` (5-6 decimal) format, falling back to exact decimal text
 * if IEEE-754 precision cannot preserve all 6 fractional digits.
 */
export function workbookExchangeRate(micros: bigint | number): ExportCell {
  const exact = BigInt(micros);
  const abs = exact < 0n ? -exact : exact;
  const hasSubTenMilli = abs % 100n !== 0n;
  const z = hasSubTenMilli ? '0.000000' : '0.0000';
  const value = Number(exact) / 1_000_000;
  if (value < 1e9 && value > -1e9 && BigInt(Math.round(value * 1_000_000)) === exact) {
    return { t: 'n', v: value, z };
  }
  const frac = String(abs % 1_000_000n).padStart(6, '0');
  const trimmedFrac = hasSubTenMilli ? frac : frac.slice(0, 4);
  return `${exact < 0n ? '-' : ''}${abs / 1_000_000n}.${trimmedFrac}`;
}

export function writeAccountingWorkbook(sheets: readonly WorkbookSheet[]): Uint8Array<ArrayBuffer> {
  const workbook = utils.book_new();
  for (const { name, rows } of sheets) {
    const sheet = utils.aoa_to_sheet(rows.map((row) => [...row]));
    for (const address of Object.keys(sheet)) {
      if (!address.startsWith('!') && sheet[address]?.t === 'n' && !sheet[address]?.z) {
        sheet[address].z = '0.00';
      }
    }
    utils.book_append_sheet(workbook, sheet, name);
  }
  const binary: ArrayBuffer = writeXLSX(workbook, { type: 'array', compression: true });
  return new Uint8Array(binary);
}
