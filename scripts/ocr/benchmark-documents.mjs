/**
 * Fictional documents of the OCR benchmark, with their expected values.
 *
 * Everything here is invented. Names contain "Demo", "Fictiv" or "Inventat", tax codes start with
 * 99999 (longer than any code in use, but with a valid control digit) and the IBAN is one of the
 * repository's synthetic TEST values.
 *
 * `split: 'dev'` documents may be used to tune the parser and the image preparation. The `holdout`
 * documents use other layouts, wordings and another font, and must never be used for tuning.
 *
 * `truth` holds what a person would accept. `null` means the document does not settle the field, so
 * the only right answer is to leave it empty.
 */

const CONTROL_KEY = '753217532';

/** Builds a fictional 10-digit CUI (99999 + serial + control digit). */
export function demoCui(serial) {
  const body = `99999${String(serial).padStart(4, '0')}`;
  const sum = [...body].reduce((acc, d, i) => acc + Number(d) * Number(CONTROL_KEY[i]), 0);
  return `${body}${((sum * 10) % 11) % 10}`;
}

const IBAN = 'RO49 TEST 0000 0000 0000 1234';
const BUYER = 'Asociația Demo Beneficiar';
const BUYER_CUI = demoCui(9001);
const FOOTER = 'DOCUMENT FICTIV - DEMO - FARA VALOARE';

// Line builders: c = centred, l = left, p = label and value at the two margins, t = free columns.
const c = (text, o = {}) => ({ kind: 'center', text, ...o });
const l = (text, o = {}) => ({ kind: 'left', text, ...o });
const p = (left, right, o = {}) => ({ kind: 'pair', left, right, ...o });
const t = (...cols) => ({ kind: 'columns', cols });
const rule = { kind: 'rule' };
const gap = { kind: 'gap' };
const BIG = { size: 1.35, bold: true };
const B = { bold: true };

// ---------------------------------------------------------------- dev layouts

function receiptA(d) {
  return [
    c(d.supplier, B),
    c('Str. Exemplului nr. 1, Cluj-Napoca'),
    c(`COD FISCAL: RO${d.cui}`),
    gap,
    ...(d.buyerCui ? [l(`CIF CLIENT: RO${d.buyerCui}`)] : []),
    ...d.items.flatMap(([name, qty, price]) => [l(qty), p(name, `${price} A`)]),
    rule,
    ...(d.subtotal ? [p('SUBTOTAL', d.subtotal)] : []),
    ...(d.discount ? [p('REDUCERE', d.discount)] : []),
    p(d.totalLabel ?? 'TOTAL LEI', d.total, BIG),
    ...(d.card ? [p('CARD', d.card)] : []),
    ...(d.cash ? [p('NUMERAR LEI', d.cash)] : []),
    ...(d.change ? [p('REST LEI', d.change)] : []),
    rule,
    p('TVA A - 21,00%', d.tva),
    p('TOTAL TVA', d.tva),
    rule,
    ...(d.number ? [l(`NR. BON FISCAL: ${d.number}`)] : []),
    p(`DATA: ${d.date}`, 'ORA: 14:32:10'),
    c('BON FISCAL', B),
    c(FOOTER),
  ];
}

function receiptB(d) {
  return [
    c(d.supplier, B),
    c('Punct de lucru: Bd. Fictiv 22, București'),
    c(`C.I.F. ${d.cui}`),
    rule,
    ...d.items.map(([name, qty, price]) => t([0, `${name} ${qty}`], [1, price])),
    rule,
    p('TOTAL', d.total, BIG),
    p('din care TVA 11%', d.tva),
    ...(d.cash ? [p('NUMERAR', d.cash), p('REST', d.change)] : []),
    ...(d.card ? [p('PLATA CARD', d.card)] : []),
    gap,
    t([0, `${d.date} 09:15`], [1, 'CASIER: 02']),
    ...(d.number ? [l(`BON NR. ${d.number}   Z: 0412`)] : []),
    c('BON FISCAL'),
    c('Vă mulțumim!'),
    c(FOOTER),
  ];
}

function invoiceA(d) {
  return [
    c(d.title ?? 'FACTURĂ FISCALĂ', BIG),
    c(`Seria ${d.series} nr. ${d.number}`, B),
    c(`Data emiterii: ${d.date}`),
    ...(d.due ? [c(`Data scadenței: ${d.due}`)] : []),
    gap,
    t([0, 'Furnizor:'], [0.55, 'Cumpărător:']),
    t([0, d.supplier], [0.55, d.buyer ?? BUYER]),
    t([0, `CUI: RO${d.cui}`], [0.55, d.buyerCui ? `CUI: ${d.buyerCui}` : 'CUI: -']),
    t([0, 'Reg. com.: J00/0000/2020'], [0.55, 'Adresa: Str. Probei 5, Cluj-Napoca']),
    l(`IBAN: ${IBAN}`),
    l('Banca: Banca Demo Fictivă'),
    rule,
    t([0, 'Nr.'], [0.08, 'Denumire'], [0.6, 'Cant.'], [0.72, 'Valoare'], [1, 'TVA']),
    ...d.items.map(([name, qty, net, tva], i) =>
      t([0, String(i + 1)], [0.08, name], [0.6, qty], [0.72, net], [1, tva])
    ),
    rule,
    t([0.4, 'Total'], [0.72, d.net], [1, d.tva]),
    p('Total de plată', `${d.total} ${d.currency ?? 'lei'}`, BIG),
    gap,
    l('Întocmit de: Operator Demo'),
    c(FOOTER),
  ];
}

function chitantaA(d) {
  return [
    l(d.supplier, B),
    l(`CUI: ${d.cui}`),
    l('Sediul: Str. Exemplului nr. 3, Timișoara'),
    gap,
    c('CHITANȚĂ', BIG),
    c(`Seria ${d.series} Nr. ${d.number}`, B),
    c(`Data: ${d.date}`),
    gap,
    l(`Am primit de la: ${BUYER}`),
    l(`CUI: ${d.buyerCui}`),
    l(`Suma de ${d.total} lei`),
    l(`adică ${d.words}`),
    l(`reprezentând ${d.purpose}`),
    gap,
    l('Casier, Operator Demo'),
    c(FOOTER),
  ];
}

// ------------------------------------------------------------ holdout layouts

function receiptC(d) {
  return [
    c(d.supplier, B),
    c(`CIF: RO${d.cui}`),
    c('STR. INVENTATĂ 7, BUZĂU'),
    ...(d.buyerCui ? [c(`C.U.I. CUMPĂRĂTOR: ${d.buyerCui}`)] : []),
    c('- LEI -'),
    ...d.items.flatMap(([name, qty, price]) => [l(name), p(`  ${qty}`, `${price} B`)]),
    ...(d.subtotal ? [p('Subtotal', d.subtotal)] : []),
    ...(d.discount ? [p('Discount', d.discount)] : []),
    rule,
    p(d.totalLabel ?? 'TOTAL:', d.total, BIG),
    ...(d.card ? [p('Card bancar', d.card)] : []),
    ...(d.cash ? [p('Cash', d.cash), p('Rest', d.change)] : []),
    p('TVA B = 11%', d.tva),
    rule,
    t([0, `BF: ${d.number}`], [0.45, d.date], [1, '18:05']),
    c('* BON FISCAL *'),
    c(FOOTER),
  ];
}

function receiptD(d) {
  return [
    c(d.supplier, B),
    c('Stație Demo km 0, DN 0'),
    c(`Cod identificare fiscală RO${d.cui}`),
    rule,
    ...d.items.map(([name, qty, price]) => t([0, name], [0.55, qty], [1, price])),
    gap,
    p('TOTAL RON', d.total, BIG),
    p('ACHITAT CU CARDUL', d.card),
    p('Taxa TVA 21%', d.tva),
    gap,
    l(`Bon fiscal nr. ${d.number}`),
    l(`Data ${d.date}  Ora 07:41`),
    c(FOOTER),
  ];
}

function invoiceB(d) {
  return [
    l(d.supplier, BIG),
    l(`Cod fiscal: RO${d.cui}`),
    l('Cont: RO49TEST0000000000001234'),
    gap,
    c(d.title ?? 'FACTURA', BIG),
    l(`Număr factură: ${d.series}-${d.number}`),
    l(`Data facturii: ${d.date}`),
    ...(d.due ? [l(`Termen de plată: ${d.due}`)] : []),
    gap,
    l('Client', B),
    l(d.buyer ?? BUYER),
    ...(d.buyerCui ? [l(`CIF: RO${d.buyerCui}`)] : []),
    rule,
    t([0, 'Produs / serviciu'], [0.7, 'U.M.'], [1, 'Preț']),
    ...d.items.map(([name, qty, net]) => t([0, name], [0.7, qty], [1, net])),
    rule,
    t([0.5, 'Total fără TVA'], [1, d.net]),
    t([0.5, 'Total TVA'], [1, d.tva]),
    t([0.5, d.totalLabel ?? 'TOTAL DE PLATĂ'], [1, `${d.total} ${d.currency ?? 'RON'}`]),
    gap,
    c(FOOTER),
  ];
}

function chitantaB(d) {
  return [
    t([0, 'Emitent'], [0.6, `CHITANȚA nr. ${d.number}`]),
    t([0, d.supplier], [0.6, `din ${d.date}`]),
    l(`C.I.F.: ${d.cui}`),
    gap,
    l(`S-a încasat de la ${BUYER}`),
    l(`având C.I.F. ${d.buyerCui}`),
    p('Suma încasată:', `${d.total} RON`),
    l(`contravaloarea: ${d.purpose}`),
    gap,
    l('Semnătura casierului: Demo'),
    c(FOOTER),
  ];
}

// -------------------------------------------------------------------- dataset

const truth = (supplier, documentDate, documentType, documentNumber, amountMinor, cui = null) => ({
  supplier,
  documentDate,
  documentType,
  documentNumber,
  amountMinor,
  beneficiaryCui: cui,
});

const doc = (id, format, condition, lines, expected, options = {}) => ({
  id,
  format,
  condition,
  lines,
  truth: expected,
  ...options,
});

const CAFE = 'SC CAFENEA DEMO SRL';
const MARKET = 'S.C. MAGAZIN FICTIV S.R.L.';
const PAPER = 'PAPETĂRIE DEMO ȘI FIICA SRL';
const TRANS = 'TRANSPORT FICTIV DEMO SA';

const coffee = {
  supplier: CAFE,
  cui: demoCui(101),
  items: [
    ['CAFEA DEMO', '2 BUC x 12,00', '24,00'],
    ['SANDVIȘ DEMO', '1 BUC x 21,50', '21,50'],
  ],
  total: '45,50',
  tva: '7,90',
  card: '45,50',
  number: '0123',
  date: '05.11.2026',
};
const coffeeTruth = truth(CAFE, '2026-11-05', 'FISCAL_RECEIPT', '0123', 4550);

const paper = {
  supplier: PAPER,
  cui: demoCui(102),
  buyerCui: BUYER_CUI,
  items: [
    ['HÂRTIE A4 DEMO', '3 BUC x 27,50', '82,50'],
    ['MARKER ROȘU', '4 BUC x 5,50', '22,00'],
  ],
  total: '104,50',
  tva: '18,14',
  cash: '150,00',
  change: '45,50',
  number: '0457',
  date: '07/11/2026',
};
const paperTruth = truth(PAPER, '2026-11-07', 'FISCAL_RECEIPT', '0457', 10450, BUYER_CUI);

const market = {
  supplier: MARKET,
  cui: demoCui(103),
  items: [
    ['APĂ PLATĂ', '6 x 3,20', '19,20'],
    ['FRUCTE DEMO', '1,250 x 8,00', '10,00'],
    ['PÂINE', '2 x 6,15', '12,30'],
  ],
  total: '41,50',
  tva: '4,11',
  cash: '50,00',
  change: '8,50',
  number: '00087',
  date: '12-11-2026',
};
const marketTruth = truth(MARKET, '2026-11-12', 'FISCAL_RECEIPT', '00087', 4150);

const projector = {
  ...coffee,
  supplier: MARKET,
  cui: demoCui(103),
  items: [['PROIECTOR DEMO', '1 BUC x 1.300,00', '1.300,00']],
  subtotal: '1.300,00',
  discount: '-65,44',
  total: '1.234,56',
  tva: '214,26',
  card: '1.234,56',
  number: '1044',
  date: '15.11.2026',
};

const transport = {
  series: 'DEMO',
  number: '1024',
  date: '03.11.2026',
  due: '18.11.2026',
  supplier: TRANS,
  cui: demoCui(104),
  buyerCui: BUYER_CUI,
  items: [
    ['Transport materiale demo', '1', '1.000,00', '210,00'],
    ['Taxă manipulare', '2', '50,00', '10,50'],
  ],
  net: '1.050,00',
  tva: '220,50',
  total: '1.270,50',
};
const posters = {
  series: 'FCT',
  number: '0077',
  date: '10 noiembrie 2026',
  supplier: PAPER,
  cui: demoCui(102),
  items: [['Afișe tipărite', '20', '200,00', '42,00']],
  net: '200,00',
  tva: '42,00',
  total: '242,00',
};
const van = {
  ...transport,
  number: '1031',
  date: '09.11.2026',
  due: '24.11.2026',
  items: [['Închiriere dubă demo', '1', '400,00', '84,00']],
  net: '400,00',
  tva: '84,00',
  total: '484,00',
};
const cable = {
  series: 'DEMO',
  number: '1040',
  date: '11.11.2026',
  supplier: MARKET,
  cui: demoCui(103),
  buyerCui: BUYER_CUI,
  items: [['Cablu HDMI demo', '4', '120,00', '25,20']],
  net: '120,00',
  tva: '25,20',
  total: '145,20',
};
const foreign = {
  series: 'EU',
  number: '0009',
  date: '04.11.2026',
  supplier: TRANS,
  cui: demoCui(104),
  buyerCui: BUYER_CUI,
  items: [['Bilet demo', '1', '100,00', '0,00']],
  net: '100,00',
  tva: '0,00',
  total: '100,00',
  currency: 'EUR',
};
const posterReceipt = {
  series: 'CH',
  number: '305',
  date: '21.11.2026',
  supplier: PAPER,
  cui: demoCui(102),
  buyerCui: BUYER_CUI,
  total: '242,00',
  words: 'două sute patruzeci și doi lei',
  purpose: 'contravaloarea facturii FCT 0077',
};
const cateringReceipt = {
  series: 'CH',
  number: '306',
  date: '22.11.2026',
  supplier: CAFE,
  cui: demoCui(101),
  buyerCui: BUYER_CUI,
  total: '1.150,00',
  words: 'una mie una sută cincizeci lei',
  purpose: 'servicii catering demo',
};

const dev = [
  doc('dev-01', 'png', 'clear', receiptA(coffee), coffeeTruth),
  doc('dev-02', 'jpg', 'clear', receiptA(paper), paperTruth),
  doc('dev-03', 'jpg', 'clear', receiptB(market), marketTruth),
  doc('dev-04', 'jpg', 'blur', receiptA(coffee), coffeeTruth, { degrade: { blur: 1.6, noise: 5 } }),
  doc('dev-05', 'jpg', 'blur', receiptB(market), marketTruth, { degrade: { blur: 2.4, noise: 4 } }),
  doc('dev-06', 'jpg', 'rotated', receiptA(paper), paperTruth, { degrade: { rotate: 90 } }),
  doc('dev-07', 'jpg', 'rotated', receiptB(market), marketTruth, { degrade: { rotate: 180 } }),
  doc('dev-08', 'jpg', 'skewed', receiptA(coffee), coffeeTruth, { degrade: { skew: 3, noise: 4 } }),
  doc('dev-09', 'jpg', 'dim', receiptA(paper), paperTruth, { degrade: { dim: 0.35, noise: 6 } }),
  doc(
    'dev-10',
    'png',
    'vat-subtotal',
    receiptA(projector),
    truth(MARKET, '2026-11-15', 'FISCAL_RECEIPT', '1044', 123456)
  ),
  doc(
    'dev-11',
    'jpg',
    'vat-subtotal',
    receiptA({ ...paper, subtotal: '110,00', discount: '-5,50', totalLabel: 'TOTAL' }),
    paperTruth,
    { degrade: { blur: 0.8, noise: 4 } }
  ),
  doc('dev-12', 'png', 'missing-field', receiptB({ ...market, number: null }), {
    ...marketTruth,
    documentNumber: null,
  }),
  doc('dev-13', 'png', 'ambiguous-total', [...receiptB(market), rule, p('TOTAL', '47,50', BIG)], {
    ...marketTruth,
    amountMinor: null,
  }),
  doc(
    'dev-14',
    'pdf',
    'digital-pdf',
    invoiceA(transport),
    truth(TRANS, '2026-11-03', 'INVOICE', 'DEMO 1024', 127050, BUYER_CUI)
  ),
  doc(
    'dev-15',
    'pdf',
    'digital-pdf',
    invoiceA(posters),
    truth(PAPER, '2026-11-10', 'INVOICE', 'FCT 0077', 24200)
  ),
  doc(
    'dev-16',
    'pdf',
    'digital-pdf',
    chitantaA(posterReceipt),
    truth(PAPER, '2026-11-21', 'RECEIPT', 'CH 305', 24200, BUYER_CUI)
  ),
  doc(
    'dev-17',
    'scan-pdf',
    'scanned-pdf',
    invoiceA(van),
    truth(TRANS, '2026-11-09', 'INVOICE', 'DEMO 1031', 48400, BUYER_CUI),
    { degrade: { noise: 4, skew: 0.6 } }
  ),
  doc(
    'dev-18',
    'scan-pdf',
    'scanned-pdf',
    chitantaA(cateringReceipt),
    truth(CAFE, '2026-11-22', 'RECEIPT', 'CH 306', 115000, BUYER_CUI),
    { degrade: { blur: 0.8, noise: 5 } }
  ),
  doc(
    'dev-19',
    'jpg',
    'clear',
    invoiceA(cable),
    truth(MARKET, '2026-11-11', 'INVOICE', 'DEMO 1040', 14520, BUYER_CUI)
  ),
  doc(
    'dev-20',
    'pdf',
    'foreign-currency',
    invoiceA(foreign),
    truth(TRANS, '2026-11-04', 'INVOICE', 'EU 0009', null, BUYER_CUI)
  ),
  doc('dev-21', 'jpg', 'low-resolution', receiptA(coffee), coffeeTruth, { dpi: 110 }),
  doc('dev-22', 'jpg', 'low-quality', receiptA(paper), paperTruth, {
    quality: 18,
    degrade: { noise: 10 },
  }),
];

const FUEL = 'BENZINĂRIE DEMO FICTIVĂ S.R.L.';
const BOOKS = 'LIBRĂRIA FICTIVĂ SRL';
const BISTRO = 'BISTRO INVENTAT DEMO SRL';
const PRINT = 'Tipografia Demo Țiglari SRL';

const bistro = {
  supplier: BISTRO,
  cui: demoCui(201),
  items: [
    ['Meniu zilei demo', '3 x 32.90', '98.70'],
    ['Limonadă', '3 x 14.00', '42.00'],
  ],
  total: '140.70',
  tva: '13.94',
  card: '140.70',
  number: '000412',
  date: '19.10.2026',
};
const bistroTruth = truth(BISTRO, '2026-10-19', 'FISCAL_RECEIPT', '000412', 14070);

const books = {
  supplier: BOOKS,
  cui: demoCui(202),
  buyerCui: BUYER_CUI,
  items: [
    ['Caiet proiect', '10 x 7.99', '79.90'],
    ['Set creioane', '2 x 18.35', '36.70'],
  ],
  subtotal: '116.60',
  discount: '-11.66',
  total: '104.94',
  tva: '10.40',
  cash: '110.00',
  change: '5.06',
  number: '000978',
  date: '23.10.2026',
};
const booksTruth = truth(BOOKS, '2026-10-23', 'FISCAL_RECEIPT', '000978', 10494, BUYER_CUI);

const fuel = {
  supplier: FUEL,
  cui: demoCui(203),
  items: [
    ['Motorină demo', '41,07 L', '307,20'],
    ['Rovinietă fictivă', '1', '28,00'],
  ],
  total: '335,20',
  tva: '58,18',
  card: '335,20',
  number: '7741',
  date: '28.10.2026',
};
const fuelTruth = truth(FUEL, '2026-10-28', 'FISCAL_RECEIPT', '7741', 33520);

const printing = {
  series: 'TIP',
  number: '20260118',
  date: '14.10.2026',
  due: '29.10.2026',
  supplier: PRINT,
  cui: demoCui(204),
  buyerCui: BUYER_CUI,
  items: [
    ['Roll-up eveniment demo', 'buc', '780,00'],
    ['Broșuri informative', 'set', '1.465,50'],
  ],
  net: '2.245,50',
  tva: '471,56',
  total: '2.717,06',
};
const printTruth = truth(PRINT, '2026-10-14', 'INVOICE', 'TIP-20260118', 271706, BUYER_CUI);

const workshopReceipt = {
  number: '0551',
  date: '30.10.2026',
  supplier: BOOKS,
  cui: demoCui(202),
  buyerCui: BUYER_CUI,
  total: '320,00',
  purpose: 'materiale atelier demo',
};
const advanceReceipt = {
  number: '0552',
  date: '31.10.2026',
  supplier: PRINT,
  cui: demoCui(204),
  buyerCui: BUYER_CUI,
  total: '1.480,25',
  purpose: 'avans broșuri demo',
};

const holdout = [
  doc('hold-01', 'png', 'clear', receiptC(bistro), bistroTruth),
  doc('hold-02', 'jpg', 'clear', receiptC(books), booksTruth),
  doc('hold-03', 'jpg', 'clear', receiptD(fuel), fuelTruth),
  doc('hold-04', 'jpg', 'blur', receiptC(books), booksTruth, { degrade: { blur: 1.8, noise: 5 } }),
  doc('hold-05', 'jpg', 'blur', receiptD(fuel), fuelTruth, { degrade: { blur: 2.2, noise: 4 } }),
  doc('hold-06', 'jpg', 'rotated', receiptC(bistro), bistroTruth, { degrade: { rotate: 270 } }),
  doc('hold-07', 'jpg', 'skewed', receiptD(fuel), fuelTruth, { degrade: { skew: -4, noise: 5 } }),
  doc('hold-08', 'jpg', 'dim', receiptC(bistro), bistroTruth, { degrade: { dim: 0.45, noise: 7 } }),
  doc(
    'hold-09',
    'jpg',
    'vat-subtotal',
    receiptC({ ...books, totalLabel: 'TOTAL LEI', buyerCui: null }),
    { ...booksTruth, beneficiaryCui: null },
    { degrade: { noise: 5 } }
  ),
  doc('hold-10', 'pdf', 'digital-pdf', invoiceB(printing), printTruth),
  doc(
    'hold-11',
    'pdf',
    'digital-pdf',
    chitantaB(workshopReceipt),
    truth(BOOKS, '2026-10-30', 'RECEIPT', '0551', 32000, BUYER_CUI)
  ),
  doc(
    'hold-12',
    'pdf',
    'missing-field',
    invoiceB({
      ...printing,
      number: '20260119',
      buyer: 'Persoană fizică demo',
      buyerCui: null,
      due: null,
    }),
    { ...printTruth, documentNumber: 'TIP-20260119', beneficiaryCui: null }
  ),
  doc('hold-13', 'scan-pdf', 'scanned-pdf', invoiceB(printing), printTruth, {
    degrade: { noise: 5, skew: -0.8 },
  }),
  doc(
    'hold-14',
    'scan-pdf',
    'scanned-pdf',
    chitantaB(advanceReceipt),
    truth(PRINT, '2026-10-31', 'RECEIPT', '0552', 148025, BUYER_CUI),
    { degrade: { blur: 1, noise: 4 } }
  ),
  doc(
    'hold-15',
    'jpg',
    'ambiguous-total',
    [...receiptD(fuel), rule, p('TOTAL RON', '353,20', BIG)],
    { ...fuelTruth, amountMinor: null }
  ),
  doc(
    'hold-16',
    'pdf',
    'foreign-currency',
    invoiceB({ ...printing, number: '20260120', currency: 'EUR' }),
    { ...printTruth, documentNumber: 'TIP-20260120', amountMinor: null }
  ),
  doc(
    'hold-17',
    'pdf',
    'not-fiscal',
    invoiceB({ ...printing, number: '20260121', title: 'FACTURĂ PROFORMĂ' }),
    { ...printTruth, documentType: null, documentNumber: 'TIP-20260121' }
  ),
  doc('hold-18', 'jpg', 'low-resolution', receiptC(bistro), bistroTruth, { dpi: 120 }),
];

export const BENCHMARK_DOCUMENTS = [
  ...dev.map((entry) => ({ split: 'dev', ...entry })),
  ...holdout.map((entry) => ({ split: 'holdout', ...entry })),
];
