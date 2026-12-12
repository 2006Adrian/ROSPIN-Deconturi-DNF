import { describe, expect, it } from 'vitest';
import { escapeCsvCell, neutralizeCsvFormula, serializeCsv } from '@/modules/reporting/export/csv';

describe('G0-07 RFC 4180 CSV Escaping & Formula-Injection Protection', () => {
  it('neutralizes cells starting with =, +, -, @, tab, CR, LF, and whitespace-prefixed formulas', () => {
    expect(neutralizeCsvFormula('=cmd|"/C calc"!A0')).toBe('\'=cmd|"/C calc"!A0');
    expect(neutralizeCsvFormula('+1+1')).toBe("'+1+1");
    expect(neutralizeCsvFormula('-2+3')).toBe("'-2+3");
    expect(neutralizeCsvFormula('@SUM(1+1)')).toBe("'@SUM(1+1)");
    expect(neutralizeCsvFormula('\t=1+1')).toBe("'\t=1+1");
    expect(neutralizeCsvFormula('\r=1+1')).toBe("'\r=1+1");
    expect(neutralizeCsvFormula('\n=1+1')).toBe("'\n=1+1");
    expect(neutralizeCsvFormula('  =SUM(A1:A2)')).toBe("'  =SUM(A1:A2)");

    // Benign values stay untouched
    expect(neutralizeCsvFormula('ROSDC')).toBe('ROSDC');
    expect(neutralizeCsvFormula('150.00')).toBe('150.00');
    expect(neutralizeCsvFormula('Papetărie Demo SRL')).toBe('Papetărie Demo SRL');
    expect(neutralizeCsvFormula('')).toBe('');
  });

  it('applies RFC 4180 quoting after formula neutralization', () => {
    expect(escapeCsvCell('=HYPERLINK("http://evil.example","Click")')).toBe(
      `"'=HYPERLINK(""http://evil.example"",""Click"")"`
    );
    expect(escapeCsvCell('\r=1+1')).toBe(`"'\r=1+1"`);
    expect(escapeCsvCell('Popescu, "Ion"')).toBe('"Popescu, ""Ion"""');
    expect(escapeCsvCell('Line 1\nLine 2')).toBe('"Line 1\nLine 2"');
    expect(escapeCsvCell('ă â î ș ț Ș Ț')).toBe('ă â î ș ț Ș Ț');
    expect(escapeCsvCell(null)).toBe('');
    expect(escapeCsvCell(undefined)).toBe('');
  });

  it('serializes headers and rows with CRLF endings and exact decimal strings', () => {
    const csv = serializeCsv(
      ['expenseId', 'project', 'authorName', 'totalRon'],
      [
        ['exp-1', 'ROSDC', '=EVIL()', '150.00'],
        ['exp-2', 'MASTERCLASS', 'Ana, "Demo"', '45.50'],
      ]
    );

    expect(csv).toBe(
      'expenseId,project,authorName,totalRon\r\n' +
        "exp-1,ROSDC,'=EVIL(),150.00\r\n" +
        'exp-2,MASTERCLASS,"Ana, ""Demo""",45.50\r\n'
    );
  });
});
