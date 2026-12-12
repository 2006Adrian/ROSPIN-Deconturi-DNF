import { utils, writeXLSX } from 'xlsx';
import { detectForbiddenIbanInText } from '@/shared/privacy/iban-detector';
import { neutralizeCsvFormula } from './csv';

type ExportCell = string | number | null;
export interface WorkbookSheet {
  readonly name: string;
  readonly rows: readonly (readonly ExportCell[])[];
}

export function workbookText(value: string | null): string {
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

export function writeAccountingWorkbook(sheets: readonly WorkbookSheet[]): Uint8Array<ArrayBuffer> {
  const workbook = utils.book_new();
  for (const { name, rows } of sheets) {
    const sheet = utils.aoa_to_sheet(rows.map((row) => [...row]));
    for (const address of Object.keys(sheet)) {
      if (!address.startsWith('!') && sheet[address]?.t === 'n') sheet[address].z = '0.00';
    }
    utils.book_append_sheet(workbook, sheet, name);
  }
  const binary: ArrayBuffer = writeXLSX(workbook, { type: 'array', compression: true });
  return new Uint8Array(binary);
}
