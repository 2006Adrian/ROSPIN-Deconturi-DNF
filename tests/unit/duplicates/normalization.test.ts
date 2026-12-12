import { DocumentType } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import {
  differingMetadataFields,
  missingMetadataFields,
  normalizeDate,
  normalizeDocumentNumber,
  normalizeMetadata,
  normalizeSupplier,
  suppliersMatch,
  type DocumentMetadataInput,
} from '@/modules/duplicates';

function sameSupplier(a: string, b: string): boolean {
  return suppliersMatch(normalizeSupplier(a)!, normalizeSupplier(b)!);
}

describe('supplier normalisation', () => {
  it.each([
    ['comma vs cedilla diacritics', 'Brutăria Ștefan și Țară', 'Brutăria Ştefan şi Ţară'],
    ['diacritics vs none', 'Papetărie Însorită Șoimul SRL', 'PAPETARIE INSORITA SOIMUL SRL'],
    ['precomposed vs combining marks', 'Cofetăria Șah', 'Cofetăria Șah'.normalize('NFD')],
    ['casing and whitespace', '  Papetărie   Demo\tSRL ', 'papetărie demo srl'],
    ['punctuation', 'Coca-Cola HBC, S.R.L.', 'Coca Cola HBC SRL'],
    ['dotted and spaced suffix', 'Alfa S. R. L.', 'ALFA S R L'],
    ['SC prefix with a legal form', 'S.C. Alfa S.R.L.', 'Alfa SRL'],
    ['long legal form', 'Alfa Societate cu Răspundere Limitată', 'Alfa SRL'],
    ['debutant SRL', 'Alfa S.R.L.-D', 'Alfa SRL'],
    ['legal form not typed', 'Transport Demo SA', 'Transport Demo'],
    ['ampersand spacing', 'H&M Demo', 'H & M Demo'],
    ['dotted abbreviation', 'O.M.V. Demo', 'OMV Demo'],
  ])('treats %s as the same supplier', (_label, a, b) => {
    expect(sameSupplier(a, b)).toBe(true);
    expect(sameSupplier(b, a)).toBe(true);
  });

  it.each([
    ['different names', 'Alfa SRL', 'Beta SRL'],
    ['different legal forms', 'Alfa SRL', 'Alfa SA'],
    ['an extra word', 'Alfa SRL', 'Alfa Construct SRL'],
    ['an extra number', 'Farmacia 1 SRL', 'Farmacia 2 SRL'],
    ['SC without a legal form', 'SC Bacău', 'Bacău'],
    ['roman numerals', 'Hotel Carol II', 'Hotel Carol'],
    ['suffix letters inside a word', 'Casa', 'Ca'],
    ['a letter before S.A.', 'Vitamina C S.A.', 'Vitamina SA'],
  ])('keeps suppliers apart: %s', (_label, a, b) => {
    expect(sameSupplier(a, b)).toBe(false);
  });

  it('keeps the legal form as separate information', () => {
    expect(normalizeSupplier('S.C. Papetărie Demo S.R.L.')).toEqual({
      name: 'papetarie demo',
      legalForm: 'srl',
    });
    expect(normalizeSupplier('Vitamina C S.A.')).toEqual({ name: 'vitamina c', legalForm: 'sa' });
  });

  it.each(['', '   ', '---', 'S.R.L.'])('treats %j as a missing supplier', (value) => {
    expect(normalizeSupplier(value)).toBeNull();
  });
});

describe('document number normalisation', () => {
  it.each([
    ['FCT 00123', 'fct-123'],
    ['FCT123', 'FCT/123'],
    ['Seria ABC Nr. 4567', 'ABC 4567'],
    ['nr. 45', '0045'],
    ['2026/001', '2026-1'],
  ])('%j equals %j', (a, b) => {
    expect(normalizeDocumentNumber(a)).toBe(normalizeDocumentNumber(b));
    expect(normalizeDocumentNumber(a)).not.toBeNull();
  });

  it.each([
    ['12-3', '1-23'],
    ['12-3', '123'],
    ['A 123', 'B 123'],
    ['A 123', '123'],
    ['1230', '123'],
    ['O123', '0123'],
    ['100', '1'],
  ])('%j differs from %j', (a, b) => {
    expect(normalizeDocumentNumber(a)).not.toBe(normalizeDocumentNumber(b));
  });

  it.each(['', ' ', '-', '0', '000', 'N/A', 'n.a.', 'F.N.', 'fără număr', 'Nr.', 'x'])(
    'treats %j as missing, so two documents without a number never match',
    (value) => {
      expect(normalizeDocumentNumber(value)).toBeNull();
    }
  );
});

describe('metadata normalisation', () => {
  const complete: DocumentMetadataInput = {
    supplier: 'Papetărie Demo SRL',
    date: new Date('2026-03-14T00:00:00.000Z'),
    documentType: DocumentType.FISCAL_RECEIPT,
    documentNumber: 'BF-001',
    amountMinor: 12_345,
  };

  it('accepts the Date of a @db.Date column and an ISO string', () => {
    expect(normalizeDate(complete.date)).toBe('2026-03-14');
    expect(normalizeDate('2026-03-14')).toBe('2026-03-14');
    expect(normalizeDate('2026-02-30')).toBeNull();
    expect(normalizeDate('14.03.2026')).toBeNull();
    expect(normalizeDate(new Date('invalid'))).toBeNull();
  });

  it('lists missing fields, including amounts that are not positive integers', () => {
    expect(missingMetadataFields(normalizeMetadata(complete))).toEqual([]);
    for (const amountMinor of [null, 0, -5, 12.5, Number.NaN]) {
      expect(missingMetadataFields(normalizeMetadata({ ...complete, amountMinor }))).toEqual([
        'amountMinor',
      ]);
    }
    expect(
      missingMetadataFields(
        normalizeMetadata({
          supplier: null,
          date: null,
          documentType: null,
          documentNumber: null,
          amountMinor: null,
        })
      )
    ).toEqual(['supplier', 'date', 'documentType', 'documentNumber', 'amountMinor']);
  });

  it('reports differing fields only when both sides have a value', () => {
    const a = normalizeMetadata(complete);
    const b = normalizeMetadata({ ...complete, supplier: 'Alt Demo', documentNumber: null });
    expect(differingMetadataFields(a, b)).toEqual(['supplier']);
  });
});
