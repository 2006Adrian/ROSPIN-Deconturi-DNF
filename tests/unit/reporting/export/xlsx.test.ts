import { describe, expect, it } from 'vitest';
import { read, utils } from 'xlsx';
import {
  workbookExchangeRate,
  workbookRon,
  workbookText,
  writeAccountingWorkbook,
} from '@/modules/reporting/export/xlsx';

describe('G2-03 & G1-11 XLSX accounting workbook helpers (#28, #71)', () => {
  it('formats minor units as numeric RON within IEEE-754 precision and exact decimal strings beyond 15 digits', () => {
    expect(workbookRon(0)).toBe(0);
    expect(workbookRon(4550)).toBe(45.5);
    expect(workbookRon(-12345)).toBe(-123.45);
    expect(workbookRon(1000000000000001n)).toBe('10000000000000.01');
    expect(workbookRon(-1000000000000005n)).toBe('-10000000000000.05');
  });

  it('formats integer exchangeRateMicros with 4..6 decimal Excel number format and exact text fallback', () => {
    expect(workbookExchangeRate(4_975_000)).toEqual({ t: 'n', v: 4.975, z: '0.0000' });
    expect(workbookExchangeRate(4_975_321)).toEqual({ t: 'n', v: 4.975321, z: '0.000000' });
    expect(workbookExchangeRate(5_000_000)).toEqual({ t: 'n', v: 5, z: '0.0000' });
    expect(workbookExchangeRate(1_000_000_000_000_001n)).toBe('1000000000.000001');
  });

  it('strips embedded IBAN strings and neutralizes spreadsheet formulas', () => {
    expect(workbookText(null)).toBe('');
    expect(workbookText(undefined)).toBe('');
    expect(workbookText('Papetărie Demo SRL')).toBe('Papetărie Demo SRL');
    expect(workbookText('RO12345678')).toBe('RO12345678');
    expect(workbookText('Cont RO49 AAAA 1B31 0075 9384 0000')).toBe('');
    expect(workbookText('=SUM(A1:A10)')).toBe("'=SUM(A1:A10)");
    expect(workbookText('  +CMD|calc')).toBe("'  +CMD|calc");
    expect(workbookText('@HYPERLINK("http://evil.example")')).toBe(
      '\'@HYPERLINK("http://evil.example")'
    );
  });

  it('writes compressed multi-sheet XLSX workbooks preserving 0.00 RON and 0.0000/0.000000 exchange rate formats', () => {
    const bytes = writeAccountingWorkbook([
      {
        name: 'Expenses',
        rows: [
          ['expenseId', 'supplier', 'grossRon'],
          ['exp-1', workbookText('=1+1'), workbookRon(15050)],
        ],
      },
      {
        name: 'ExpenseLines',
        rows: [
          ['expenseId', 'supplierCui', 'originalAmount', 'exchangeRate'],
          [
            'exp-1',
            workbookText('DE123456789'),
            workbookRon(10000),
            workbookExchangeRate(4_975_000),
          ],
          ['exp-2', workbookText('=EVIL()'), workbookRon(2550), workbookExchangeRate(4_975_321)],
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
    expect(parsed.SheetNames).toEqual(['Expenses', 'ExpenseLines', 'Definitions']);
    expect(parsed.Sheets.Expenses!.B2).toMatchObject({ t: 's', v: "'=1+1" });
    expect(parsed.Sheets.Expenses!.B2!.f).toBeUndefined();
    expect(parsed.Sheets.Expenses!.C2).toMatchObject({ t: 'n', v: 150.5, w: '150.50', z: '0.00' });
    expect(parsed.Sheets.ExpenseLines!.B3).toMatchObject({ t: 's', v: "'=EVIL()" });
    expect(parsed.Sheets.ExpenseLines!.B3!.f).toBeUndefined();
    expect(parsed.Sheets.ExpenseLines!.C2).toMatchObject({
      t: 'n',
      v: 100,
      w: '100.00',
      z: '0.00',
    });
    expect(parsed.Sheets.ExpenseLines!.D2).toMatchObject({
      t: 'n',
      v: 4.975,
      w: '4.9750',
      z: '0.0000',
    });
    expect(parsed.Sheets.ExpenseLines!.D3).toMatchObject({
      t: 'n',
      v: 4.975321,
      w: '4.975321',
      z: '0.000000',
    });
    expect(utils.sheet_to_json(parsed.Sheets.Definitions!, { header: 1 })).toEqual([
      ['Term', 'Definition'],
      ['Currency', 'RON'],
    ]);
  });
});
