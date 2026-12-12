import { describe, expect, it } from 'vitest';
import { receiptExtractionV2Schema } from '@/modules/ocr';
import { BUYER_CUI, SUPPLIER_CUI, page, parse } from './helpers';

const HEADER = `
        SC CAFENEA DEMO SRL
        CIF: RO${SUPPLIER_CUI}
`;
const FOOTER = `
NR. BON: 0042
DATA: 05.11.2026      ORA: 10:20
        BON FISCAL
`;
const receipt = (body: string) => `${HEADER}${body}${FOOTER}`;

const INVOICE = `
                    FACTURA FISCALA
               Seria DEMO nr. 1024
               Data emiterii: 03.11.2026
               Data scadentei: 18.11.2026
Furnizor:                          Cumparator:
TRANSPORT DEMO SA                  Asociatia Demo Beneficiar
CUI: RO${SUPPLIER_CUI}                  CUI: ${BUYER_CUI}
`;

describe('fiscal receipts', () => {
  it('reads every field, with evidence for each', () => {
    const result = parse(
      receipt(`
CIF CLIENT: RO${BUYER_CUI}
CAFEA            45,50 A
TOTAL LEI        45,50
CARD             45,50
TVA A 21%         7,90
`)
    );
    expect(result).toMatchObject({
      supplier: 'SC CAFENEA DEMO SRL',
      documentDate: '2026-11-05',
      documentType: 'FISCAL_RECEIPT',
      documentNumber: '0042',
      amountMinor: 4550,
      beneficiaryCui: BUYER_CUI,
      warnings: [],
    });
    expect(result.evidence.amountMinor).toEqual([
      { page: 1, snippet: 'TOTAL LEI 45,50', ruleId: 'total.plain', confidence: 'HIGH' },
    ]);
    for (const field of ['supplier', 'documentDate', 'documentType', 'documentNumber'] as const) {
      expect(result.evidence[field]?.[0]?.snippet).toBeTruthy();
    }
    expect(receiptExtractionV2Schema.parse(result)).toEqual(result);
  });

  it('separates the total from subtotal, discount, TVA, cash tendered and change', () => {
    const result = parse(
      receipt(`
SUBTOTAL        110,00
REDUCERE         -5,50
TOTAL           104,50
NUMERAR         150,00
REST             45,50
TOTAL TVA        18,14
`)
    );
    expect(result.amountMinor).toBe(10450);
    expect(result.evidence.amountMinor?.[0]?.confidence).toBe('HIGH');
  });

  it('adds up split payments', () => {
    const result = parse(receipt('TOTAL 100,00\nCARD 60,00\nNUMERAR 50,00\nREST 10,00\n'));
    expect(result.amountMinor).toBe(10000);
  });

  it('refuses to choose between two different totals and shows both', () => {
    const result = parse(receipt('TOTAL 41,50\nTOTAL 47,50\n'));
    expect(result.amountMinor).toBeNull();
    expect(result.warnings).toContain('AMOUNT_AMBIGUOUS');
    expect(result.evidence.amountMinor?.map((e) => e.snippet)).toEqual([
      'TOTAL 41,50',
      'TOTAL 47,50',
    ]);
  });

  it('accepts a total printed twice', () => {
    expect(parse(receipt('TOTAL 41,50\nTOTAL LEI 41,50\n')).amountMinor).toBe(4150);
  });

  it('refuses a total that does not match the payment', () => {
    const result = parse(receipt('TOTAL 46,50\nCARD 45,50\n'));
    expect(result.amountMinor).toBeNull();
    expect(result.warnings).toContain('AMOUNT_PAYMENT_MISMATCH');
  });

  it('keeps a cash total when the change is missing, with lower confidence', () => {
    const result = parse(receipt('TOTAL 45,50\nNUMERAR 50,00\n'));
    expect(result.amountMinor).toBe(4550);
    expect(result.evidence.amountMinor?.[0]?.confidence).toBe('MEDIUM');
  });

  it.each([
    [
      'only TVA, payments and change',
      'TOTAL TVA 7,90\nNUMERAR 50,00\nREST 4,50\n',
      'AMOUNT_NOT_FOUND',
    ],
    ['only a subtotal', 'SUBTOTAL 45,50\n', 'AMOUNT_NOT_FOUND'],
    ['a damaged total', 'TOTAL 45,5O\n', 'AMOUNT_AMBIGUOUS'],
    ['a total split by OCR', 'TOTAL 45, 50\n', 'AMOUNT_AMBIGUOUS'],
    ['a negative total', 'TOTAL -45,50\n', 'AMOUNT_NOT_POSITIVE'],
    ['a zero total', 'TOTAL 0,00\n', 'AMOUNT_NOT_POSITIVE'],
    ['a total in euro', 'TOTAL 45,50 EUR\n', 'AMOUNT_FOREIGN_CURRENCY'],
    ['an amount over the line limit', 'TOTAL 99999999,99\n', 'AMOUNT_NOT_POSITIVE'],
  ])('leaves the amount empty for %s', (_case, body, warning) => {
    const result = parse(receipt(body));
    expect(result.amountMinor).toBeNull();
    expect(result.warnings).toContain(warning);
  });

  it('reads an amount printed under its label, unless labels and amounts are stacked', () => {
    expect(parse(receipt('TOTAL LEI\n45,50\n')).amountMinor).toBe(4550);
    expect(parse(receipt('SUBTOTAL\nTVA\nTOTAL\n100,00\n21,00\n121,00\n')).amountMinor).toBeNull();
  });

  it('drops doubtful OCR values unless another figure confirms them', () => {
    expect(parse(receipt('TOTAL 45,50\n'), 30)).toMatchObject({
      amountMinor: null,
      documentDate: null,
      documentNumber: null,
      warnings: expect.arrayContaining(['AMOUNT_LOW_CONFIDENCE', 'SUPPLIER_LOW_CONFIDENCE']),
    });
    expect(parse(receipt('TOTAL 45,50\nCARD 45,50\n'), 30).amountMinor).toBe(4550);
  });
});

describe('invoices', () => {
  it('reads side-by-side parties and the amount to pay', () => {
    const result = parse(`${INVOICE}
Nr.  Denumire                 Valoare      TVA
1    Transport                1.050,00     220,50
     Total                    1.050,00     220,50
Total de plata                             1.270,50 lei
`);
    expect(result).toMatchObject({
      supplier: 'TRANSPORT DEMO SA',
      documentDate: '2026-11-03',
      documentType: 'INVOICE',
      documentNumber: 'DEMO 1024',
      amountMinor: 127050,
      beneficiaryCui: BUYER_CUI,
      warnings: [],
    });
  });

  it('does not present a total without TVA as the amount to pay', () => {
    const result = parse(`${INVOICE}\nTotal  1.050,00\nTVA 21%  220,50\n`);
    expect(result.amountMinor).toBeNull();
    expect(result.warnings).toContain('AMOUNT_AMBIGUOUS');
  });

  it('refuses a payable total that contradicts net plus TVA', () => {
    const result = parse(`${INVOICE}\nTotal  1.050,00  220,50\nTotal de plata  1.370,50 lei\n`);
    expect(result.amountMinor).toBeNull();
  });

  it('prefers the amount in lei over its equivalent in euro', () => {
    const result = parse(`${INVOICE}\nTotal de plata  100,00 EUR\nTotal de plata  497,00 LEI\n`);
    expect(result.amountMinor).toBe(49700);
  });

  it.each([
    ['Factura nr. 123/05.11.2026', '123', '2026-11-05'],
    ['FACTURA NR 2026/118\nData: 05.11.2026', '2026/118', '2026-11-05'],
    ['Numar factura: AB-77\nData facturii 5 noiembrie 2026', 'AB-77', '2026-11-05'],
  ])('reads the number and date of "%s"', (title, documentNumber, documentDate) => {
    expect(parse(`${title}\nTotal de plata 10,00 lei\n`)).toMatchObject({
      documentType: 'INVOICE',
      documentNumber,
      documentDate,
    });
  });

  it('does not use the due date when the issue date is missing', () => {
    const result = parse('Factura nr. 7\nData scadentei: 18.11.2026\nTotal de plata 10,00 lei\n');
    expect(result.documentDate).toBeNull();
    expect(result.warnings).toContain('DATE_NOT_FOUND');
  });

  it('refuses to choose between two unlabelled dates', () => {
    const result = parse('Factura nr. 7\n01.11.2026\n02.11.2026\n');
    expect(result.documentDate).toBeNull();
    expect(result.warnings).toContain('DATE_AMBIGUOUS');
  });

  it.each([
    ['05.11.26', 'DATE_TWO_DIGIT_YEAR'],
    ['31.02.2026', 'DATE_INVALID'],
    ['05.11.2028', 'DATE_IN_FUTURE'],
  ])('refuses the date %s', (date, warning) => {
    const result = parse(`Factura nr. 7\nData: ${date}\n`);
    expect(result.documentDate).toBeNull();
    expect(result.warnings).toContain(warning);
  });

  it('does not classify a proforma as an invoice', () => {
    const result = parse('FACTURA PROFORMA nr. 7\nData: 05.11.2026\nTotal de plata 10,00 lei\n');
    expect(result.documentType).toBeNull();
    expect(result.warnings).toContain('NOT_A_FISCAL_DOCUMENT');
  });

  it('reports two documents in one file instead of mixing them', () => {
    const result = parse([
      page('FACTURA nr. 7\nData: 05.11.2026\nTotal de plata 10,00 lei'),
      page('FACTURA nr. 8\nData: 06.11.2026\nTotal de plata 20,00 lei', null, 2),
    ]);
    expect(result).toMatchObject({ documentNumber: null, documentDate: null, amountMinor: null });
    expect(result.warnings).toEqual(
      expect.arrayContaining(['DOCUMENT_NUMBER_AMBIGUOUS', 'DATE_AMBIGUOUS', 'AMOUNT_AMBIGUOUS'])
    );
    expect(result.evidence.amountMinor?.map((e) => e.page)).toEqual([1, 2]);
  });
});

describe('chitanțe', () => {
  it('reads the sum and ignores the invoice it refers to', () => {
    const result = parse(`
PAPETARIE DEMO SRL
CUI: ${SUPPLIER_CUI}
               CHITANȚĂ
               Seria CH Nr. 305
               Data: 21.11.2026
Am primit de la: Asociația Demo Beneficiar
CUI: ${BUYER_CUI}
Suma de 242 lei
reprezentând contravaloarea facturii FCT 0077 din 10.11.2026
`);
    expect(result).toMatchObject({
      supplier: 'PAPETARIE DEMO SRL',
      documentDate: '2026-11-21',
      documentType: 'RECEIPT',
      documentNumber: 'CH 305',
      amountMinor: 24200,
      beneficiaryCui: BUYER_CUI,
    });
  });
});

describe('beneficiary CUI', () => {
  const withBuyer = (buyer: string) =>
    parse(`FACTURA nr. 7\nFurnizor: X DEMO SRL\nCUI: RO${SUPPLIER_CUI}\n${buyer}`);

  it('is never filled from the supplier code', () => {
    const result = parse(receipt('TOTAL 45,50\n'));
    expect(result.beneficiaryCui).toBeNull();
    expect(result.warnings).toContain('BENEFICIARY_CUI_NOT_FOUND');
    expect(result.supplierCui).toBe(`RO${SUPPLIER_CUI}`);
    const withoutSupplierCui = {
      ...result,
      supplierCui: null,
      evidence: { ...result.evidence, supplierCui: undefined },
    };
    expect(JSON.stringify(withoutSupplierCui)).not.toContain(SUPPLIER_CUI);
  });

  it.each([
    [
      'the buyer repeats the supplier code',
      `Client: Y\nCUI: ${SUPPLIER_CUI}`,
      'BENEFICIARY_CUI_MATCHES_SUPPLIER',
    ],
    ['the control digit is wrong', 'Client: Y\nCUI: 9999990015', 'BENEFICIARY_CUI_INVALID'],
    ['the buyer has no code', 'Client: Y\nAdresa: Cluj', 'BENEFICIARY_CUI_NOT_FOUND'],
    [
      'two buyers are named',
      `Client: Y\nCUI: ${BUYER_CUI}\nBeneficiar: Z\nCUI: 9999901025`,
      'BENEFICIARY_CUI_AMBIGUOUS',
    ],
  ])('stays empty when %s', (_case, buyer, warning) => {
    const result = withBuyer(buyer);
    expect(result.beneficiaryCui).toBeNull();
    expect(result.warnings).toContain(warning);
  });

  it('stays empty when the only code on the document sits near the buyer without its own label', () => {
    const result = parse(`FACTURA nr. 7\nClient: Y DEMO\nCUI: ${SUPPLIER_CUI}\n`);
    expect(result.beneficiaryCui).toBeNull();
    expect(result.warnings).toContain('BENEFICIARY_CUI_UNCONFIRMED');
  });
});

describe('supplier', () => {
  it('never takes the buyer for the supplier', () => {
    const result = parse('FACTURA nr. 7\nCumparator: CLIENT DEMO SRL\nTotal de plata 10,00 lei\n');
    expect(result.supplier).toBeNull();
    expect(result.warnings).toContain('SUPPLIER_NOT_FOUND');
  });

  it('refuses to choose between two companies in the header', () => {
    const result = parse('ALFA DEMO SRL\nBETA DEMO SRL\nFACTURA nr. 7\n');
    expect(result.supplier).toBeNull();
    expect(result.warnings).toContain('SUPPLIER_AMBIGUOUS');
  });
});

describe('sensitive data', () => {
  it.each([
    ['grouped', 'IBAN: RO49 TEST 0000 0000 0000 1234'],
    ['compact', 'Cont RO49TEST0000000000001234 Total de plata 10,00 lei'],
    ['without a label', 'RO49 TEST 0000 0000 0000 1234 Total de plata 10,00 lei'],
    ['misread by OCR', 'lBAN R049 TE5T 0000 0000 0000 1234 Total de plata 10,00 lei'],
    ['in separate columns', 'Total de plata 10,00 lei  RO49 TEST  0000 0000  0000 1234'],
    ['wrapped on the next line', 'Total de plata 10,00 lei  IBAN RO49 TEST 0000\n0000 0000 1234'],
    // Valid check digits, fictional account.
    ['foreign', 'Total de plata 10,00 lei  DE75512108001245126199'],
    ['card number', 'Total de plata 10,00 lei  4000 0000 0000 1234'],
  ])('removes a bank account: %s', (_case, line) => {
    const text = `FACTURA nr. 7\nFurnizor: X DEMO SRL\nData: 05.11.2026\n${line}\n`;
    const json = JSON.stringify(parse(text));
    expect(json).not.toMatch(/TE[S5]T ?0|0000|1234|1245|5121/);
  });

  it('keeps tax codes and long document numbers readable', () => {
    const result = parse(`FACTURA nr. 2026000118\nCIF CLIENT: RO${BUYER_CUI}\n`);
    expect(result).toMatchObject({ documentNumber: '2026000118', beneficiaryCui: BUYER_CUI });
  });

  it('never returns an account as a document number', () => {
    expect(parse('FACTURA nr. RO49TEST0000000000001234\n').documentNumber).toBeNull();
  });
});

it('returns an empty, valid result for a page without text', () => {
  const result = parse('');
  expect(result).toMatchObject({ supplier: null, amountMinor: null, warnings: ['NO_TEXT_FOUND'] });
});

it('gives the same result for the same input', () => {
  const text = receipt('TOTAL 45,50\nCARD 45,50\n');
  expect(parse(text)).toEqual(parse(text));
});

describe('advisory #69/#70 hints (supplierCui, detectedCurrency, foreignAmountMinor)', () => {
  it('extracts supplierCui alongside beneficiaryCui without mixing them', () => {
    const result = parse(`${INVOICE}\nTotal de plata 100,00 lei\n`);
    expect(result.supplierCui).toBe(`RO${SUPPLIER_CUI}`);
    expect(result.beneficiaryCui).toBe(BUYER_CUI);
    expect(result.detectedCurrency).toBe('RON');
    expect(result.foreignAmountMinor).toBeNull();
    expect(result.evidence.supplierCui?.[0]?.snippet).toContain(SUPPLIER_CUI);
  });

  it('extracts foreign EU VAT supplierCui when present and rejects IBANs', () => {
    const result = parse(
      'FACTURA nr. 88\nFurnizor: ESA Store GmbH\nVAT ID: DE123456789\nData: 05.11.2026\nTotal de plata 25,00 EUR\n'
    );
    expect(result.supplierCui).toBe('DE123456789');
    expect(result.detectedCurrency).toBe('EUR');
    expect(result.foreignAmountMinor).toBe(2500);
    expect(result.amountMinor).toBeNull();
    expect(result.warnings).toContain('AMOUNT_FOREIGN_CURRENCY');
  });

  it('surfaces detectedCurrency and foreignAmountMinor on dual EUR+RON invoices without mutating RON amountMinor', () => {
    const result = parse(`${INVOICE}\nTotal de plata  100,00 EUR\nTotal de plata  497,00 LEI\n`);
    expect(result.amountMinor).toBe(49700);
    expect(result.detectedCurrency).toBe('EUR');
    expect(result.foreignAmountMinor).toBe(10000);
  });

  it('leaves supplierCui null when only buyer CUI exists or multiple distinct supplier CUIs appear', () => {
    const buyerOnly = parse(`FACTURA nr. 7\nClient: Y DEMO\nCUI: ${SUPPLIER_CUI}\n`);
    expect(buyerOnly.supplierCui).toBeNull();

    const ambiguous = parse(
      `FACTURA nr. 7\nFurnizor: X SRL\nCUI: ${SUPPLIER_CUI}\nCUI: ${BUYER_CUI}\n`
    );
    expect(ambiguous.supplierCui).toBeNull();
  });
});
