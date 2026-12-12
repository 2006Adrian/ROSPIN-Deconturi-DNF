import { describe, expect, it } from 'vitest';
import { read, utils } from 'xlsx';
import {
  workbookRon,
  workbookText,
  writeAccountingWorkbook,
} from '@/modules/reporting/export/xlsx';

describe('G2-03 XLSX accounting workbook helpers (#28)', () => {
  it('formats minor units as numeric RON within IEEE-754 precision and exact decimal strings beyond 15 digits', () => {
    expect(workbookRon(0)).toBe(0);
    expect(workbookRon(4550)).toBe(45.5);
    expect(workbookRon(-12345)).toBe(-123.45);
    expect(workbookRon(1000000000000001n)).toBe('10000000000000.01');
    expect(workbookRon(-1000000000000005n)).toBe('-10000000000000.05');
  });

  it('strips embedded IBAN strings and neutralizes spreadsheet formulas', () => {
    expect(workbookText(null)).toBe('');
    expect(workbookText('Papetărie Demo SRL')).toBe('Papetărie Demo SRL');
    expect(workbookText('Cont RO49 AAAA 1B31 0075 9384 0000')).toBe('');
    expect(workbookText('=SUM(A1:A10)')).toBe("'=SUM(A1:A10)");
    expect(workbookText('  +CMD|calc')).toBe("'  +CMD|calc");
    expect(workbookText('@HYPERLINK("http://evil.example")')).toBe(
      '\'@HYPERLINK("http://evil.example")'
    );
  });

  it('writes compressed multi-sheet XLSX workbooks with 0.00 numeric format and non-formula text cells', () => {
    const bytes = writeAccountingWorkbook([
      {
        name: 'Expenses',
        rows: [
          ['expenseId', 'supplier', 'grossRon'],
          ['exp-1', workbookText('=1+1'), workbookRon(15050)],
        ],
      },
      {
        name: 'Definitions',
        rows: [
          ['Term', 'Definition'],
          ['Currency', 'RON'],
        ],
      },
    ]);

    const parsed = read(bytes, { type: 'array', cellNF: true });
    expect(parsed.SheetNames).toEqual(['Expenses', 'Definitions']);
    expect(parsed.Sheets.Expenses!.B2).toMatchObject({ t: 's', v: "'=1+1" });
    expect(parsed.Sheets.Expenses!.B2!.f).toBeUndefined();
    expect(parsed.Sheets.Expenses!.C2).toMatchObject({ t: 'n', v: 150.5, w: '150.50', z: '0.00' });
    expect(utils.sheet_to_json(parsed.Sheets.Definitions!, { header: 1 })).toEqual([
      ['Term', 'Definition'],
      ['Currency', 'RON'],
    ]);
  });
});
