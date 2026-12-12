import {
  AdvanceDocumentKind,
  AdvanceSettlementMode,
  AdvanceStatus,
  Branch,
  BudgetEntryKind,
  BudgetEntrySourceType,
  DocumentGenerationStatus,
  DocumentRevisionKind,
  DocumentType,
  ExpenseStatus,
  FinancialMovementType,
} from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { read, utils } from 'xlsx';
import { computeExpenseSummaryAdvanceMath } from '@/modules/read-models/expense-reads';
import {
  buildAccountingWorkbookSheets,
  type P2ReportingSnapshot,
} from '@/modules/reporting/export/p2-reporting.service';
import { writeAccountingWorkbook } from '@/modules/reporting/export/xlsx';
import {
  ADVANCE_PDF_TEMPLATE_VERSION,
  formatAdvancePdfDocumentNumber,
  renderAdvancePdfPair,
  type RenderAdvancePdfInput,
} from '@/modules/reporting/pdf/advance-pdf-renderer';
import { ROMANIAN_REQUIRED_CHARS } from '@/modules/reporting/pdf/fonts';
import { renderExpensePdfPair } from '@/modules/reporting/pdf/pdf-renderer';
import { P2_OPERATIONAL_DOCUMENT_DISCLAIMER_RO } from '@/shared/contracts/p2-contracts';
import { extractPdfText } from './pdf/pdf-text-extract';

const DEMO_IBAN = 'RO00TEST0000000000004321';
const MASKED_DEMO_IBAN = 'RO00 **** 4321';

function buildSampleSnapshot(): P2ReportingSnapshot {
  return {
    month: '2026-12',
    snapshot: new Date('2026-12-20T12:00:00.000Z'),
    expenses: [
      {
        id: 'exp-canon-450',
        project: 'ROSDC',
        branch: Branch.CLUJ_NAPOCA,
        status: ExpenseStatus.PAID,
        totalMinor: 45000,
        paidAt: new Date('2026-12-15T10:00:00.000Z'),
        author: { name: '=HYPERLINK("http://evil.example","Vol")' },
        lines: [
          {
            date: new Date('2026-12-10T00:00:00.000Z'),
            supplier: '+Papetărie Demo SRL',
            supplierCui: 'RO45667935',
            description: '@Materiale satelitare',
            documentType: DocumentType.INVOICE,
            documentNumber: 'FAC-450',
            amountMinor: 45000,
            originalCurrency: null,
            originalAmountMinor: null,
            exchangeRateMicros: null,
            exchangeRateDate: null,
          },
        ],
        advanceSettlements: [
          {
            issuedMinor: 30000,
            justifiedMinor: 45000,
            dueToVolunteerMinor: 15000,
            dueToOrganizationMinor: 0,
          },
        ],
      },
      {
        id: 'exp-scen2-500',
        project: 'ROSDC',
        branch: Branch.CLUJ_NAPOCA,
        status: ExpenseStatus.PAID,
        totalMinor: 50000,
        paidAt: new Date('2026-12-16T10:00:00.000Z'),
        author: { name: 'Ana Voluntar' },
        lines: [
          {
            date: new Date('2026-12-11T00:00:00.000Z'),
            supplier: 'Transport SRL',
            supplierCui: null,
            description: null,
            documentType: DocumentType.FISCAL_RECEIPT,
            documentNumber: 'BF-500',
            amountMinor: 50000,
            originalCurrency: null,
            originalAmountMinor: null,
            exchangeRateMicros: null,
            exchangeRateDate: null,
          },
        ],
        advanceSettlements: [
          {
            issuedMinor: 50000,
            justifiedMinor: 50000,
            dueToVolunteerMinor: 0,
            dueToOrganizationMinor: 0,
          },
        ],
      },
      {
        id: 'exp-scen3-350',
        project: 'ROSDC',
        branch: Branch.CLUJ_NAPOCA,
        status: ExpenseStatus.PAID,
        totalMinor: 35000,
        paidAt: new Date('2026-12-17T10:00:00.000Z'),
        author: { name: 'Mihai Voluntar' },
        lines: [
          {
            date: new Date('2026-12-12T00:00:00.000Z'),
            supplier: 'Cazare SA',
            supplierCui: null,
            description: null,
            documentType: DocumentType.INVOICE,
            documentNumber: 'FAC-350',
            amountMinor: 35000,
            originalCurrency: null,
            originalAmountMinor: null,
            exchangeRateMicros: null,
            exchangeRateDate: null,
          },
        ],
        advanceSettlements: [
          {
            issuedMinor: 50000,
            justifiedMinor: 35000,
            dueToVolunteerMinor: 0,
            dueToOrganizationMinor: 15000,
          },
        ],
      },
      {
        id: 'exp-ord-200',
        project: 'ROSDC',
        branch: Branch.CLUJ_NAPOCA,
        status: ExpenseStatus.PAID,
        totalMinor: 20000,
        paidAt: new Date('2026-12-18T10:00:00.000Z'),
        author: { name: 'Ioana Voluntar' },
        lines: [
          {
            date: new Date('2026-12-13T00:00:00.000Z'),
            supplier: 'Librărie SRL',
            supplierCui: null,
            description: null,
            documentType: DocumentType.RECEIPT,
            documentNumber: 'CH-200',
            amountMinor: 20000,
            originalCurrency: null,
            originalAmountMinor: null,
            exchangeRateMicros: null,
            exchangeRateDate: null,
          },
        ],
        advanceSettlements: [],
      },
    ],
    advances: [
      {
        id: 'adv-canon-300',
        project: 'ROSDC',
        branch: Branch.CLUJ_NAPOCA,
        status: AdvanceStatus.SETTLED,
        purpose: '=1+1 Deplasare laborator',
        issuedMinor: 30000,
        issuedAt: new Date('2026-12-05T10:00:00.000Z'),
        issuedTransactionDate: new Date('2026-12-05T00:00:00.000Z'),
        settlementDueDate: new Date('2027-01-04T00:00:00.000Z'),
        issuedReference: '+OP-300',
        settledAt: new Date('2026-12-15T10:00:00.000Z'),
        author: { name: 'Ștefan Voluntar' },
        settlements: [
          {
            expenseId: 'exp-canon-450',
            mode: AdvanceSettlementMode.EXPENSE_RECONCILIATION,
            justifiedMinor: 45000,
            dueToOrganizationMinor: 0,
            returnRecordedAt: null,
            reconciliationTransactionDate: new Date('2026-12-15T00:00:00.000Z'),
          },
        ],
        financialMovements: [
          {
            movementType: FinancialMovementType.ADVANCE_ISSUED,
            amountMinor: 30000,
            transactionDate: new Date('2026-12-05T00:00:00.000Z'),
          },
          {
            movementType: FinancialMovementType.ADVANCE_ADDITIONAL_REIMBURSEMENT,
            amountMinor: 15000,
            transactionDate: new Date('2026-12-15T00:00:00.000Z'),
          },
        ],
      },
      {
        id: 'adv-scen4-500',
        project: 'ROSDC',
        branch: Branch.CLUJ_NAPOCA,
        status: AdvanceStatus.SETTLED,
        purpose: `Scop cu IBAN ${DEMO_IBAN}`,
        issuedMinor: 50000,
        issuedAt: new Date('2026-12-06T10:00:00.000Z'),
        issuedTransactionDate: new Date('2026-12-06T00:00:00.000Z'),
        settlementDueDate: new Date('2027-01-05T00:00:00.000Z'),
        issuedReference: 'OP-500-S4',
        settledAt: new Date('2026-12-19T10:00:00.000Z'),
        author: { name: 'Radu Voluntar' },
        settlements: [
          {
            expenseId: null,
            mode: AdvanceSettlementMode.FULL_RETURN_WITHOUT_EXPENSE,
            justifiedMinor: 0,
            dueToOrganizationMinor: 50000,
            returnRecordedAt: new Date('2026-12-19T10:00:00.000Z'),
            reconciliationTransactionDate: new Date('2026-12-19T00:00:00.000Z'),
          },
        ],
        financialMovements: [
          {
            movementType: FinancialMovementType.ADVANCE_ISSUED,
            amountMinor: 50000,
            transactionDate: new Date('2026-12-06T00:00:00.000Z'),
          },
          {
            movementType: FinancialMovementType.ADVANCE_FULL_RETURN,
            amountMinor: 50000,
            transactionDate: new Date('2026-12-19T00:00:00.000Z'),
          },
        ],
      },
    ],
    settlements: [
      {
        id: 'set-canon',
        advanceId: 'adv-canon-300',
        expenseId: 'exp-canon-450',
        mode: AdvanceSettlementMode.EXPENSE_RECONCILIATION,
        issuedMinor: 30000,
        justifiedMinor: 45000,
        dueToVolunteerMinor: 15000,
        dueToOrganizationMinor: 0,
        settledAt: new Date('2026-12-15T10:00:00.000Z'),
        reconciliationTransactionDate: new Date('2026-12-15T00:00:00.000Z'),
        reconciliationReference: '-REF-150',
        reconciliationNote: '\t=CMD|calc',
        advance: { project: 'ROSDC', branch: Branch.CLUJ_NAPOCA },
        reconciliationConfirmedBy: { name: 'Financiar Cluj' },
      },
      {
        id: 'set-scen2',
        advanceId: 'adv-scen2-500',
        expenseId: 'exp-scen2-500',
        mode: AdvanceSettlementMode.EXPENSE_RECONCILIATION,
        issuedMinor: 50000,
        justifiedMinor: 50000,
        dueToVolunteerMinor: 0,
        dueToOrganizationMinor: 0,
        settledAt: new Date('2026-12-16T10:00:00.000Z'),
        reconciliationTransactionDate: null,
        reconciliationReference: null,
        reconciliationNote: 'Zero difference confirmed',
        advance: { project: 'ROSDC', branch: Branch.CLUJ_NAPOCA },
        reconciliationConfirmedBy: { name: 'Financiar Cluj' },
      },
      {
        id: 'set-scen4',
        advanceId: 'adv-scen4-500',
        expenseId: null,
        mode: AdvanceSettlementMode.FULL_RETURN_WITHOUT_EXPENSE,
        issuedMinor: 50000,
        justifiedMinor: 0,
        dueToVolunteerMinor: 0,
        dueToOrganizationMinor: 50000,
        settledAt: new Date('2026-12-19T10:00:00.000Z'),
        reconciliationTransactionDate: new Date('2026-12-19T00:00:00.000Z'),
        reconciliationReference: 'RET-500',
        reconciliationNote: 'Activitate anulată',
        advance: { project: 'ROSDC', branch: Branch.CLUJ_NAPOCA },
        reconciliationConfirmedBy: { name: 'Financiar Cluj' },
      },
    ],
    financialMovements: [
      {
        id: 'mov-1',
        movementType: FinancialMovementType.ADVANCE_ISSUED,
        advanceId: 'adv-canon-300',
        expenseId: null,
        settlementId: null,
        branch: Branch.CLUJ_NAPOCA,
        project: 'ROSDC',
        amountMinor: 30000,
        transactionDate: new Date('2026-12-05T00:00:00.000Z'),
        recordedAt: new Date('2026-12-05T10:00:00.000Z'),
        reference: '@OP-300',
        confirmedBy: { name: 'Financiar Cluj' },
      },
      {
        id: 'mov-2',
        movementType: FinancialMovementType.ADVANCE_ADDITIONAL_REIMBURSEMENT,
        advanceId: 'adv-canon-300',
        expenseId: 'exp-canon-450',
        settlementId: 'set-canon',
        branch: Branch.CLUJ_NAPOCA,
        project: 'ROSDC',
        amountMinor: 15000,
        transactionDate: new Date('2026-12-15T00:00:00.000Z'),
        recordedAt: new Date('2026-12-15T10:00:00.000Z'),
        reference: 'OP-150',
        confirmedBy: { name: 'Financiar Cluj' },
      },
      {
        id: 'mov-3',
        movementType: FinancialMovementType.ADVANCE_FULL_RETURN,
        advanceId: 'adv-scen4-500',
        expenseId: null,
        settlementId: 'set-scen4',
        branch: Branch.CLUJ_NAPOCA,
        project: 'ROSDC',
        amountMinor: 50000,
        transactionDate: new Date('2026-12-19T00:00:00.000Z'),
        recordedAt: new Date('2026-12-19T10:00:00.000Z'),
        reference: 'RET-500',
        confirmedBy: { name: 'Financiar Cluj' },
      },
    ],
    budgets: [
      {
        id: 'bud-canon',
        branch: Branch.CLUJ_NAPOCA,
        periodStart: new Date('2026-12-01T00:00:00.000Z'),
        periodEnd: new Date('2026-12-31T00:00:00.000Z'),
        limitMinor: 100000,
        authorizationRef: '=BOARD-2026',
        project: { code: 'ROSDC' },
        entries: [
          { reservedDeltaMinor: 30000, spentDeltaMinor: 0, advanceDeltaMinor: 0 },
          { reservedDeltaMinor: -30000, spentDeltaMinor: 0, advanceDeltaMinor: 30000 },
          { reservedDeltaMinor: 15000, spentDeltaMinor: 0, advanceDeltaMinor: 0 },
          { reservedDeltaMinor: -15000, spentDeltaMinor: 45000, advanceDeltaMinor: -30000 },
        ],
      },
      {
        id: 'bud-overspent',
        branch: Branch.CLUJ_NAPOCA,
        periodStart: new Date('2026-12-01T00:00:00.000Z'),
        periodEnd: new Date('2026-12-31T00:00:00.000Z'),
        limitMinor: 20000,
        authorizationRef: 'AUTH-OVERSPEND',
        project: { code: 'MASTERCLASS' },
        entries: [{ reservedDeltaMinor: 0, spentDeltaMinor: 35000, advanceDeltaMinor: 0 }],
      },
    ],
    budgetLedger: [
      {
        id: 'led-1',
        budgetId: 'bud-canon',
        sourceType: BudgetEntrySourceType.ADVANCE_SETTLEMENT,
        sourceId: 'set-canon',
        sourceVersion: 2,
        kind: BudgetEntryKind.ADVANCE_SETTLE,
        reservedDeltaMinor: -15000,
        spentDeltaMinor: 45000,
        advanceDeltaMinor: -30000,
        idempotencyKey: 'settle:adv-canon-300:v2',
        createdAt: new Date('2026-12-15T10:00:00.000Z'),
        actor: { name: '+Financiar Cluj' },
        budget: { branch: Branch.CLUJ_NAPOCA, project: { code: 'ROSDC' } },
      },
    ],
  };
}

describe('P2-10 XLSX 4-flag sheet matrix, formula neutralization & non-double-counting', () => {
  it('preserves 100% G0/G2 sheet structure when both P2 flags are false', () => {
    const sheets = buildAccountingWorkbookSheets(buildSampleSnapshot(), {
      PROJECT_BUDGETS_ENABLED: false,
      ADVANCES_ENABLED: false,
    });
    const book = read(writeAccountingWorkbook(sheets), { type: 'array' });

    expect(book.SheetNames).toEqual(['Expenses', 'ExpenseLines', 'Definitions']);
    const expHeader = utils.sheet_to_json<string[]>(book.Sheets.Expenses!, { header: 1 })[0];
    expect(expHeader).toEqual([
      'expenseId',
      'project',
      'branch',
      'authorName',
      'paidAt',
      'grossRon',
      'status',
    ]);
    const defs = utils.sheet_to_json<Record<string, string>>(book.Sheets.Definitions!);
    expect(defs.some((r) => r.Term === 'Operational notice')).toBe(false);
  });

  it('adds Budgets & BudgetLedger with honest negative availableRon when only PROJECT_BUDGETS_ENABLED=true', () => {
    const sheets = buildAccountingWorkbookSheets(buildSampleSnapshot(), {
      PROJECT_BUDGETS_ENABLED: true,
      ADVANCES_ENABLED: false,
    });
    const book = read(writeAccountingWorkbook(sheets), { type: 'array', cellNF: true });

    expect(book.SheetNames).toEqual([
      'Expenses',
      'ExpenseLines',
      'Definitions',
      'Budgets',
      'BudgetLedger',
    ]);
    const expHeader = utils.sheet_to_json<string[]>(book.Sheets.Expenses!, { header: 1 })[0];
    expect(expHeader).toHaveLength(7);

    const budgetRows = utils.sheet_to_json<Record<string, unknown>>(book.Sheets.Budgets!);
    expect(budgetRows[0]).toMatchObject({
      budgetId: 'bud-canon',
      project: 'ROSDC',
      limitRon: 1000,
      reservedRon: 0,
      spentRon: 450,
      advanceRon: 0,
      availableRon: 550,
      authorizationRef: "'=BOARD-2026",
    });
    // Honest negative availability: 200 - 350 = -150 (never clamped to 0)
    expect(budgetRows[1]).toMatchObject({
      budgetId: 'bud-overspent',
      limitRon: 200,
      spentRon: 350,
      availableRon: -150,
    });

    const ledgerRows = utils.sheet_to_json<Record<string, unknown>>(book.Sheets.BudgetLedger!);
    expect(ledgerRows[0]).toMatchObject({
      entryId: 'led-1',
      sourceVersion: 2,
      reservedDeltaRon: -150,
      spentDeltaRon: 450,
      advanceDeltaRon: -300,
      actorName: "'+Financiar Cluj",
    });
    expect(book.Sheets.BudgetLedger!.H2).toMatchObject({ t: 'n', v: 2, z: '0' });
  });

  it('adds Advances, Settlements & FinancialMovements when ADVANCES_ENABLED=true without replacing grossRon or fabricating Scenario 2 movements', () => {
    const sheets = buildAccountingWorkbookSheets(buildSampleSnapshot(), {
      PROJECT_BUDGETS_ENABLED: false,
      ADVANCES_ENABLED: true,
    });
    const book = read(writeAccountingWorkbook(sheets), { type: 'array' });

    expect(book.SheetNames).toEqual([
      'Expenses',
      'ExpenseLines',
      'Definitions',
      'Advances',
      'Settlements',
      'FinancialMovements',
    ]);

    const expRows = utils.sheet_to_json<Record<string, unknown>>(book.Sheets.Expenses!);
    // Gross always stays Expense.totalMinor; reconciliation columns are separate
    expect(expRows[0]).toMatchObject({
      expenseId: 'exp-canon-450',
      grossRon: 450,
      advanceIssuedRon: 300,
      paidToVolunteerRon: 150,
      dueToOrganizationRon: 0,
    });
    expect(expRows[1]).toMatchObject({
      expenseId: 'exp-scen2-500',
      grossRon: 500,
      advanceIssuedRon: 500,
      paidToVolunteerRon: 0,
      dueToOrganizationRon: 0,
    });
    expect(expRows[2]).toMatchObject({
      expenseId: 'exp-scen3-350',
      grossRon: 350,
      advanceIssuedRon: 500,
      paidToVolunteerRon: 0,
      dueToOrganizationRon: 150,
    });
    expect(expRows[3]).toMatchObject({
      expenseId: 'exp-ord-200',
      grossRon: 200,
      advanceIssuedRon: 0,
      paidToVolunteerRon: 200,
      dueToOrganizationRon: 0,
    });

    const settlementRows = utils.sheet_to_json<Record<string, unknown>>(book.Sheets.Settlements!);
    const scen2 = settlementRows.find((r) => r.settlementId === 'set-scen2');
    expect(scen2).toMatchObject({
      scenario: 'ZERO_DIFFERENCE',
      issuedRon: 500,
      justifiedRon: 500,
      dueToVolunteerRon: 0,
      dueToOrganizationRon: 0,
      externalMovementRequired: 'NO',
    });
    const scen4 = settlementRows.find((r) => r.settlementId === 'set-scen4');
    expect(scen4).toMatchObject({
      mode: 'FULL_RETURN_WITHOUT_EXPENSE',
      scenario: 'FULL_RETURN_WITHOUT_EXPENSE',
      issuedRon: 500,
      justifiedRon: 0,
      dueToVolunteerRon: 0,
      dueToOrganizationRon: 500,
      externalMovementRequired: 'YES',
    });

    const movRows = utils.sheet_to_json<Record<string, unknown>>(book.Sheets.FinancialMovements!);
    expect(movRows.some((m) => m.settlementId === 'set-scen2')).toBe(false);
    expect(movRows[0]).toMatchObject({
      movementType: 'ADVANCE_ISSUED',
      direction: 'OUTFLOW',
      amountRon: 300,
      signedCashImpactRon: -300,
      reference: "'@OP-300",
    });
    expect(movRows[2]).toMatchObject({
      movementType: 'ADVANCE_FULL_RETURN',
      direction: 'INFLOW',
      amountRon: 500,
      signedCashImpactRon: 500,
    });

    // Formula neutralization & IBAN stripping across EVERY sheet
    for (const sheet of Object.values(book.Sheets)) {
      for (const [address, cell] of Object.entries(sheet)) {
        if (!address.startsWith('!')) {
          expect((cell as { f?: string }).f, address).toBeUndefined();
          expect(String((cell as { v?: unknown }).v ?? '')).not.toContain(DEMO_IBAN);
        }
      }
    }

    const defs = Object.fromEntries(
      utils
        .sheet_to_json<Record<string, string>>(book.Sheets.Definitions!)
        .map((row) => [row.Term, row.Definition])
    );
    expect(defs['Operational notice']).toBe(P2_OPERATIONAL_DOCUMENT_DISCLAIMER_RO);
    expect(defs['Non-double-counting rule']).toContain('NEVER sum advance issuance');
  });

  it('produces all 8 sheets when both PROJECT_BUDGETS_ENABLED and ADVANCES_ENABLED are true', () => {
    const sheets = buildAccountingWorkbookSheets(buildSampleSnapshot(), {
      PROJECT_BUDGETS_ENABLED: true,
      ADVANCES_ENABLED: true,
    });
    expect(sheets.map((s) => s.name)).toEqual([
      'Expenses',
      'ExpenseLines',
      'Definitions',
      'Advances',
      'Settlements',
      'FinancialMovements',
      'Budgets',
      'BudgetLedger',
    ]);
  });
});

describe('P2-10 expenseSummary Scenarios 1–4 integer cash-flow math', () => {
  it('computes Scenario 1 (E > A: A=500, E=650) accurately without double counting', () => {
    const res = computeExpenseSummaryAdvanceMath({
      grossPaidMinor: 65000,
      expenseSettlements: [
        { justifiedMinor: 65000, dueToVolunteerMinor: 15000, dueToOrganizationMinor: 0 },
      ],
      fullReturnSettlements: [],
      movements: [
        { movementType: FinancialMovementType.ADVANCE_ISSUED, amountMinor: 50000 },
        {
          movementType: FinancialMovementType.ADVANCE_ADDITIONAL_REIMBURSEMENT,
          amountMinor: 15000,
        },
      ],
    });
    expect(res.grossPaidMinor).toBe(65000);
    expect(res.netReimbursedMinor).toBe(15000);
    expect(res.advanceCashFlow.netCashOutflowMinor).toBe(65000);
  });

  it('computes Scenario 2 (E == A: A=500, E=500) with zero additional cash movement', () => {
    const res = computeExpenseSummaryAdvanceMath({
      grossPaidMinor: 50000,
      expenseSettlements: [
        { justifiedMinor: 50000, dueToVolunteerMinor: 0, dueToOrganizationMinor: 0 },
      ],
      fullReturnSettlements: [],
      movements: [{ movementType: FinancialMovementType.ADVANCE_ISSUED, amountMinor: 50000 }],
    });
    expect(res.grossPaidMinor).toBe(50000);
    expect(res.netReimbursedMinor).toBe(0);
    expect(res.advanceCashFlow.zeroDifferenceSettlementCount).toBe(1);
    expect(res.advanceCashFlow.netCashOutflowMinor).toBe(50000);
  });

  it('computes Scenario 3 (E < A: A=500, E=350) preserving surplus return (-150 RON net at settlement)', () => {
    const res = computeExpenseSummaryAdvanceMath({
      grossPaidMinor: 35000,
      expenseSettlements: [
        { justifiedMinor: 35000, dueToVolunteerMinor: 0, dueToOrganizationMinor: 15000 },
      ],
      fullReturnSettlements: [],
      movements: [
        { movementType: FinancialMovementType.ADVANCE_ISSUED, amountMinor: 50000 },
        { movementType: FinancialMovementType.ADVANCE_SURPLUS_RETURN, amountMinor: 15000 },
      ],
    });
    expect(res.grossPaidMinor).toBe(35000);
    expect(res.netReimbursedMinor).toBe(-15000);
    expect(res.advanceCashFlow.returnedToOrganizationMinor).toBe(15000);
    expect(res.advanceCashFlow.surplusReturnedMinor).toBe(15000);
    expect(res.advanceCashFlow.netCashOutflowMinor).toBe(35000);
  });

  it('computes Scenario 4 (A=500 FULL_RETURN_WITHOUT_EXPENSE) with grossPaidMinor=0 and netCashOutflow=0', () => {
    const res = computeExpenseSummaryAdvanceMath({
      grossPaidMinor: 0,
      expenseSettlements: [],
      fullReturnSettlements: [{ issuedMinor: 50000, dueToOrganizationMinor: 50000 }],
      movements: [
        { movementType: FinancialMovementType.ADVANCE_ISSUED, amountMinor: 50000 },
        { movementType: FinancialMovementType.ADVANCE_FULL_RETURN, amountMinor: 50000 },
      ],
    });
    expect(res.grossPaidMinor).toBe(0);
    expect(res.netReimbursedMinor).toBe(-50000);
    expect(res.advanceCashFlow.fullReturnSettlementCount).toBe(1);
    expect(res.advanceCashFlow.fullReturnedMinor).toBe(50000);
    expect(res.advanceCashFlow.netCashOutflowMinor).toBe(0);
  });

  it('reconciles mixed Ordinary + Scenarios 1–4 with exact bani identity grossPaidMinor === netCashOutflowMinor', () => {
    const res = computeExpenseSummaryAdvanceMath({
      grossPaidMinor: 20000 + 65000 + 50000 + 35000, // 1700.00 RON
      expenseSettlements: [
        { justifiedMinor: 65000, dueToVolunteerMinor: 15000, dueToOrganizationMinor: 0 },
        { justifiedMinor: 50000, dueToVolunteerMinor: 0, dueToOrganizationMinor: 0 },
        { justifiedMinor: 35000, dueToVolunteerMinor: 0, dueToOrganizationMinor: 15000 },
      ],
      fullReturnSettlements: [{ issuedMinor: 50000, dueToOrganizationMinor: 50000 }],
      movements: [
        { movementType: FinancialMovementType.ADVANCE_ISSUED, amountMinor: 50000 },
        { movementType: FinancialMovementType.ADVANCE_ISSUED, amountMinor: 50000 },
        { movementType: FinancialMovementType.ADVANCE_ISSUED, amountMinor: 50000 },
        { movementType: FinancialMovementType.ADVANCE_ISSUED, amountMinor: 50000 },
        {
          movementType: FinancialMovementType.ADVANCE_ADDITIONAL_REIMBURSEMENT,
          amountMinor: 15000,
        },
        { movementType: FinancialMovementType.ADVANCE_SURPLUS_RETURN, amountMinor: 15000 },
        { movementType: FinancialMovementType.ADVANCE_FULL_RETURN, amountMinor: 50000 },
      ],
    });
    expect(res.grossPaidMinor).toBe(170000);
    expect(res.advanceCashFlow.ordinaryPaidMinor).toBe(20000);
    expect(res.advanceCashFlow.paidToVolunteerAtSettlementMinor).toBe(35000);
    expect(res.advanceCashFlow.returnedToOrganizationMinor).toBe(65000);
    expect(res.netReimbursedMinor).toBe(-30000);
    expect(res.advanceCashFlow.netCashOutflowMinor).toBe(170000);
  });
});

describe('P2-10 Advance PDF & Expense Reconciliation PDF renderers (E12, AC-4, ADR-0005 §6)', () => {
  function buildAdvanceRenderInput(
    overrides: Partial<RenderAdvancePdfInput> = {}
  ): RenderAdvancePdfInput {
    return {
      advanceId: 'adv-unit-1',
      documentNumber: 'ADV-2026-000001',
      revision: 1,
      kind: AdvanceDocumentKind.ADVANCE_SETTLEMENT,
      advanceRowVersion: 4,
      branch: Branch.TIMISOARA,
      project: 'ROSPIN_SAT_1',
      projectName: 'ROSPIN-SAT-1',
      authorId: 'user-vol-1',
      authorName: 'Ștefan Țăranu Împăratul',
      beneficiaryIban: DEMO_IBAN,
      purpose: `Achiziție șuruburi și cabluri în Timișoara — ${DEMO_IBAN}`,
      status: AdvanceStatus.SETTLED,
      requestedMinor: 30000,
      issuedMinor: 30000,
      submittedAt: new Date('2026-12-01T09:00:00.000Z'),
      approvedAt: new Date('2026-12-02T10:00:00.000Z'),
      approvedByName: 'Coordonator Timișoara',
      issuedAt: new Date('2026-12-03T11:00:00.000Z'),
      issuedByName: 'Financiar Timișoara',
      issuedTransactionDate: new Date('2026-12-03T00:00:00.000Z'),
      issuedReference: 'OP-300-2026',
      settlementDueDate: new Date('2027-01-02T00:00:00.000Z'),
      settledAt: new Date('2026-12-15T14:00:00.000Z'),
      budgetOverspendJustification: null,
      settlement: {
        id: 'set-unit-1',
        expenseId: 'exp-unit-450',
        mode: AdvanceSettlementMode.EXPENSE_RECONCILIATION,
        issuedMinor: 30000,
        justifiedMinor: 45000,
        dueToVolunteerMinor: 15000,
        dueToOrganizationMinor: 0,
        settledAt: new Date('2026-12-15T14:00:00.000Z'),
        returnRecordedAt: null,
        reconciliationTransactionDate: new Date('2026-12-15T00:00:00.000Z'),
        reconciliationReference: `OP-150-${DEMO_IBAN}`,
        reconciliationNote: 'Reconciliere finală completă',
        confirmedByName: 'Financiar Timișoara',
      },
      financialMovements: [
        {
          movementType: FinancialMovementType.ADVANCE_ISSUED,
          amountMinor: 30000,
          transactionDate: new Date('2026-12-03T00:00:00.000Z'),
          reference: 'OP-300-2026',
          confirmedByName: 'Financiar Timișoara',
        },
        {
          movementType: FinancialMovementType.ADVANCE_ADDITIONAL_REIMBURSEMENT,
          amountMinor: 15000,
          transactionDate: new Date('2026-12-15T00:00:00.000Z'),
          reference: `OP-150-${DEMO_IBAN}`,
          confirmedByName: 'Financiar Timișoara',
        },
      ],
      generatedAt: new Date('2026-12-15T15:00:00.000Z'),
      generatedByName: 'Financiar Timișoara',
      ...overrides,
    };
  }

  it('formats ADV-YYYY-NNNNNN sequence numbers deterministically in Europe/Bucharest', () => {
    expect(formatAdvancePdfDocumentNumber(1n, new Date('2026-12-31T21:59:00.000Z'))).toBe(
      'ADV-2026-000001'
    );
    // 22:30 UTC on Dec 31 = 00:30 EET Jan 1 next year
    expect(formatAdvancePdfDocumentNumber(42, new Date('2026-12-31T22:30:00.000Z'))).toBe(
      'ADV-2027-000042'
    );
  });

  it('renders ADVANCE_SETTLEMENT with diacritics ă â î ș ț Ș Ț, non-certified disclaimer, and strict AC-4 IBAN redaction', async () => {
    const rendered = await renderAdvancePdfPair(buildAdvanceRenderInput());

    expect(rendered.templateVersion).toBe(ADVANCE_PDF_TEMPLATE_VERSION);
    expect(rendered.fullSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(rendered.redactedSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(rendered.fullSha256).not.toBe(rendered.redactedSha256);

    const fullExtracted = await extractPdfText(rendered.fullPdfBytes);
    const redactedExtracted = await extractPdfText(rendered.redactedPdfBytes);

    for (const ch of ROMANIAN_REQUIRED_CHARS) {
      expect(fullExtracted.text).toContain(ch);
      expect(redactedExtracted.text).toContain(ch);
    }

    for (const text of [
      fullExtracted.text.replace(/\s+/g, ' '),
      redactedExtracted.text.replace(/\s+/g, ' '),
    ]) {
      expect(text).toContain('ADV-2026-000001');
      expect(text).toContain('300.00 RON');
      expect(text).toContain('450.00 RON');
      expect(text).toContain('150.00 RON');
      expect(text).toContain('NU reprezintă document financiar-contabil certificat statutar');
      expect(text).toContain('OMFP 2634/2015');
    }

    // Strict AC-4 IBAN isolation in redacted variant
    expect(fullExtracted.text).toContain(DEMO_IBAN);
    expect(redactedExtracted.text).toContain(MASKED_DEMO_IBAN);
    expect(redactedExtracted.text).not.toContain(DEMO_IBAN);
    expect(redactedExtracted.decodedStreams).not.toContain(DEMO_IBAN);
    expect(Buffer.from(rendered.redactedPdfBytes).toString('latin1')).not.toContain(DEMO_IBAN);
  });

  it('renders ADVANCE_REQUEST, ADVANCE_ISSUANCE, and Scenario 4 FULL_RETURN_WITHOUT_EXPENSE cleanly', async () => {
    const reqPdf = await renderAdvancePdfPair(
      buildAdvanceRenderInput({
        kind: AdvanceDocumentKind.ADVANCE_REQUEST,
        documentNumber: 'ADV-2026-000002',
        status: AdvanceStatus.APPROVED,
        issuedMinor: null,
        issuedAt: null,
        issuedTransactionDate: null,
        issuedReference: null,
        settlementDueDate: null,
        settledAt: null,
        settlement: null,
        financialMovements: [],
        beneficiaryIban: null,
      })
    );
    const reqText = (await extractPdfText(reqPdf.redactedPdfBytes)).text.replace(/\s+/g, ' ');
    expect(reqText).toContain('CERERE DE AVANS DE TREZORERIE');
    expect(reqText).toContain('300.00 RON');
    expect(reqText).toContain('OMFP 2634/2015');

    const issPdf = await renderAdvancePdfPair(
      buildAdvanceRenderInput({
        kind: AdvanceDocumentKind.ADVANCE_ISSUANCE,
        documentNumber: 'ADV-2026-000003',
        status: AdvanceStatus.ISSUED,
        settledAt: null,
        settlement: null,
        beneficiaryIban: null,
      })
    );
    const issText = (await extractPdfText(issPdf.redactedPdfBytes)).text.replace(/\s+/g, ' ');
    expect(issText).toContain('CONFIRMARE ACORDARE AVANS DE TREZORERIE');
    expect(issText).toContain('2027-01-02');
    expect(issText).toContain('OP-300-2026');

    const scen4Pdf = await renderAdvancePdfPair(
      buildAdvanceRenderInput({
        kind: AdvanceDocumentKind.ADVANCE_SETTLEMENT,
        documentNumber: 'ADV-2026-000004',
        requestedMinor: 50000,
        issuedMinor: 50000,
        beneficiaryIban: null,
        settlement: {
          id: 'set-scen4',
          expenseId: null,
          mode: AdvanceSettlementMode.FULL_RETURN_WITHOUT_EXPENSE,
          issuedMinor: 50000,
          justifiedMinor: 0,
          dueToVolunteerMinor: 0,
          dueToOrganizationMinor: 50000,
          settledAt: new Date('2026-12-19T10:00:00.000Z'),
          returnRecordedAt: new Date('2026-12-19T10:00:00.000Z'),
          reconciliationTransactionDate: new Date('2026-12-19T00:00:00.000Z'),
          reconciliationReference: 'RET-FULL-500',
          reconciliationNote: 'Activitate anulată complet',
          confirmedByName: 'Financiar Timișoara',
        },
        financialMovements: [
          {
            movementType: FinancialMovementType.ADVANCE_ISSUED,
            amountMinor: 50000,
            transactionDate: new Date('2026-12-03T00:00:00.000Z'),
            reference: 'OP-500',
            confirmedByName: 'Financiar Timișoara',
          },
          {
            movementType: FinancialMovementType.ADVANCE_FULL_RETURN,
            amountMinor: 50000,
            transactionDate: new Date('2026-12-19T00:00:00.000Z'),
            reference: 'RET-FULL-500',
            confirmedByName: 'Financiar Timișoara',
          },
        ],
      })
    );
    const scen4Text = (await extractPdfText(scen4Pdf.redactedPdfBytes)).text.replace(/\s+/g, ' ');
    expect(scen4Text).toContain('Scenariul 4');
    expect(scen4Text).toContain('Fără decont asociat');
    expect(scen4Text).toContain('500.00 RON');
    expect(scen4Text).toContain('0.00 RON');
  });

  it('adds optional advance reconciliation breakdown to Expense PDF without altering G0 PDF when absent', async () => {
    const baseInput = {
      expenseId: 'exp-reconcil-450',
      documentNumber: 'DEC-2026-000099',
      revision: 1,
      kind: DocumentRevisionKind.FINAL,
      statusAtGeneration: DocumentGenerationStatus.PAID,
      expenseRowVersion: 5,
      expenseContentVersion: 1,
      branch: Branch.CLUJ_NAPOCA,
      project: 'ROSDC',
      authorId: 'user-vol-1',
      authorName: 'Ștefan Voluntar',
      iban: DEMO_IBAN,
      totalMinor: 45000,
      submittedAt: new Date('2026-12-10T09:00:00.000Z'),
      approvedAt: new Date('2026-12-11T09:00:00.000Z'),
      verifiedAt: new Date('2026-12-12T09:00:00.000Z'),
      paidAt: new Date('2026-12-15T10:00:00.000Z'),
      generatedAt: new Date('2026-12-15T10:05:00.000Z'),
      generatedByName: 'Financiar Cluj',
      lines: [
        {
          date: new Date('2026-12-09T00:00:00.000Z'),
          supplier: 'Furnizor Test SRL',
          documentType: DocumentType.INVOICE,
          documentNumber: 'FAC-1',
          amountMinor: 45000,
        },
      ],
    };

    const g0Only = await renderExpensePdfPair(baseInput);
    const g0Text = (await extractPdfText(g0Only.redactedPdfBytes)).text.replace(/\s+/g, ' ');
    expect(g0Text).not.toContain('RECONCILIERE AVANS DE TREZORERIE');

    const withAdvance = await renderExpensePdfPair({
      ...baseInput,
      advanceReconciliation: {
        advanceId: 'adv-canon-300',
        issuedMinor: 30000,
        issuedTransactionDate: new Date('2026-12-05T00:00:00.000Z'),
        issuedReference: 'OP-300',
        grossExpenseMinor: 45000,
        dueToVolunteerMinor: 15000,
        dueToOrganizationMinor: 0,
        isSettled: true,
        settledAt: new Date('2026-12-15T10:00:00.000Z'),
        reconciliationTransactionDate: new Date('2026-12-15T00:00:00.000Z'),
        reconciliationReference: `OP-150-${DEMO_IBAN}`,
      },
    });
    const recFullText = (await extractPdfText(withAdvance.fullPdfBytes)).text.replace(/\s+/g, ' ');
    const recRedactedExtracted = await extractPdfText(withAdvance.redactedPdfBytes);
    const recRedactedText = recRedactedExtracted.text.replace(/\s+/g, ' ');

    for (const text of [recFullText, recRedactedText]) {
      expect(text).toContain('RECONCILIERE AVANS DE TREZORERIE');
      expect(text).toContain('adv-canon-300');
      expect(text).toContain('450.00 RON');
      expect(text).toContain('300.00 RON');
      expect(text).toContain('150.00 RON');
      expect(text).toContain('OMFP 2634/2015');
    }
    expect(recRedactedText).not.toContain(DEMO_IBAN);
    expect(recRedactedExtracted.decodedStreams).not.toContain(DEMO_IBAN);
  });
});
