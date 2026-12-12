import {
  AdvanceSettlementMode,
  AdvanceStatus,
  Branch,
  FinancialMovementType,
  Role,
  type PrismaClient,
} from '@prisma/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  calculateExpenseReconciliation,
  calculateFullReturnWithoutExpense,
  parseIsoCalendarDateUtc,
  validateSettlementConfirmationForExpense,
} from '@/modules/advances/advance-settlement.math';
import {
  AdvanceSettlementService,
  type FullReturnSettledHookContext,
} from '@/modules/advances/advance-settlement.service';
import type { AuditService } from '@/modules/audit/audit.service';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import { AppError, ERROR_CODES, G1_ERROR_CODES } from '@/shared/contracts/errors';
import { P2_MAX_ADVANCE_AMOUNT_MINOR } from '@/shared/contracts/p2-contracts';

describe('P2-06 Pure Advance Settlement Math & Confirmation Validation (#97)', () => {
  describe('calculateExpenseReconciliation (Scenarios 1, 2, 3)', () => {
    it('computes Scenario 1 (500 RON advance / 650 RON gross expense -> reimburse volunteer 150 RON)', () => {
      const calc = calculateExpenseReconciliation(50_000, 65_000);

      expect(calc).toEqual({
        scenario: 'REIMBURSE_VOLUNTEER',
        issuedMinor: 50_000,
        justifiedMinor: 65_000,
        dueToVolunteerMinor: 15_000,
        dueToOrganizationMinor: 0,
        requiresFinancialMovement: true,
        movementType: FinancialMovementType.ADVANCE_ADDITIONAL_REIMBURSEMENT,
        movementAmountMinor: 15_000,
      });
    });

    it('computes Scenario 2 (500 RON advance / 500 RON gross expense -> zero difference, ZERO movement)', () => {
      const calc = calculateExpenseReconciliation(50_000, 50_000);

      expect(calc).toEqual({
        scenario: 'ZERO_DIFFERENCE',
        issuedMinor: 50_000,
        justifiedMinor: 50_000,
        dueToVolunteerMinor: 0,
        dueToOrganizationMinor: 0,
        requiresFinancialMovement: false,
        movementType: null,
        movementAmountMinor: 0,
      });
    });

    it('computes Scenario 3 (500 RON advance / 350 RON gross expense -> volunteer returns 150 RON)', () => {
      const calc = calculateExpenseReconciliation(50_000, 35_000);

      expect(calc).toEqual({
        scenario: 'RETURN_SURPLUS',
        issuedMinor: 50_000,
        justifiedMinor: 35_000,
        dueToVolunteerMinor: 0,
        dueToOrganizationMinor: 15_000,
        requiresFinancialMovement: true,
        movementType: FinancialMovementType.ADVANCE_SURPLUS_RETURN,
        movementAmountMinor: 15_000,
      });
    });

    it('handles exact 1-ban differences and upper INT4-safe boundary without floating-point drift', () => {
      const oneBanMore = calculateExpenseReconciliation(10_000, 10_001);
      expect(oneBanMore.scenario).toBe('REIMBURSE_VOLUNTEER');
      expect(oneBanMore.dueToVolunteerMinor).toBe(1);
      expect(oneBanMore.justifiedMinor).toBe(10_001);

      const maxBoundary = calculateExpenseReconciliation(1, P2_MAX_ADVANCE_AMOUNT_MINOR);
      expect(maxBoundary.scenario).toBe('REIMBURSE_VOLUNTEER');
      expect(maxBoundary.dueToVolunteerMinor).toBe(P2_MAX_ADVANCE_AMOUNT_MINOR - 1);
      expect(maxBoundary.justifiedMinor).toBe(P2_MAX_ADVANCE_AMOUNT_MINOR);
    });

    it('rejects non-integers, zero, negative amounts, NaN, and amounts exceeding INT4-safe cap', () => {
      const invalidCases: Array<[number, number]> = [
        [0, 50_000],
        [50_000, 0],
        [-100, 50_000],
        [50_000, -1],
        [500.5, 50_000],
        [50_000, 650.25],
        [Number.NaN, 50_000],
        [Number.POSITIVE_INFINITY, 50_000],
        [P2_MAX_ADVANCE_AMOUNT_MINOR + 1, 50_000],
        [50_000, P2_MAX_ADVANCE_AMOUNT_MINOR + 1],
      ];

      for (const [issued, gross] of invalidCases) {
        expect(() => calculateExpenseReconciliation(issued, gross)).toThrowError(AppError);
        try {
          calculateExpenseReconciliation(issued, gross);
        } catch (err) {
          expect(err).toMatchObject({
            status: 400,
            code: ERROR_CODES.VALIDATION_ERROR,
          });
        }
      }
    });
  });

  describe('calculateFullReturnWithoutExpense (Scenario 4)', () => {
    it('computes Scenario 4 (500 RON advance cancelled -> justified=0, dueToOrganization=500 RON)', () => {
      const calc = calculateFullReturnWithoutExpense(50_000);

      expect(calc).toEqual({
        scenario: 'FULL_RETURN_WITHOUT_EXPENSE',
        issuedMinor: 50_000,
        justifiedMinor: 0,
        dueToVolunteerMinor: 0,
        dueToOrganizationMinor: 50_000,
        requiresFinancialMovement: true,
        movementType: FinancialMovementType.ADVANCE_FULL_RETURN,
        movementAmountMinor: 50_000,
      });
    });

    it('rejects invalid issuedMinor values', () => {
      for (const bad of [0, -50_000, 12.34, P2_MAX_ADVANCE_AMOUNT_MINOR + 1]) {
        expect(() => calculateFullReturnWithoutExpense(bad)).toThrowError(
          expect.objectContaining({ status: 400, code: ERROR_CODES.VALIDATION_ERROR })
        );
      }
    });
  });

  describe('parseIsoCalendarDateUtc', () => {
    it('parses valid YYYY-MM-DD dates at UTC midnight', () => {
      const dt = parseIsoCalendarDateUtc('2026-12-12');
      expect(dt.toISOString()).toBe('2026-12-12T00:00:00.000Z');
    });

    it('rejects malformed or non-existent calendar dates', () => {
      for (const bad of ['2026-02-30', '2026-13-01', '12-12-2026', '2026-12-12T10:00:00Z']) {
        expect(() => parseIsoCalendarDateUtc(bad)).toThrowError(
          expect.objectContaining({ status: 400, code: ERROR_CODES.VALIDATION_ERROR })
        );
      }
    });
  });

  describe('validateSettlementConfirmationForExpense', () => {
    const s1 = calculateExpenseReconciliation(50_000, 65_000);
    const s2 = calculateExpenseReconciliation(50_000, 50_000);
    const s3 = calculateExpenseReconciliation(50_000, 35_000);

    it('requires confirmation object across all 3 expense reconciliation scenarios (409 SETTLEMENT_CONFIRMATION_REQUIRED)', () => {
      for (const calc of [s1, s2, s3]) {
        expect(() => validateSettlementConfirmationForExpense(calc, undefined)).toThrowError(
          expect.objectContaining({
            status: 409,
            code: G1_ERROR_CODES.SETTLEMENT_CONFIRMATION_REQUIRED,
          })
        );
        expect(() => validateSettlementConfirmationForExpense(calc, null)).toThrowError(
          expect.objectContaining({
            status: 409,
            code: G1_ERROR_CODES.SETTLEMENT_CONFIRMATION_REQUIRED,
          })
        );
      }
    });

    it('requires both transactionDate and reference for Scenario 1 & Scenario 3', () => {
      for (const calc of [s1, s3]) {
        expect(() =>
          validateSettlementConfirmationForExpense(calc, { transactionDate: '2026-12-12' })
        ).toThrowError(
          expect.objectContaining({
            status: 409,
            code: G1_ERROR_CODES.SETTLEMENT_CONFIRMATION_REQUIRED,
          })
        );

        expect(() =>
          validateSettlementConfirmationForExpense(calc, { reference: 'OP-RECON-01' })
        ).toThrowError(
          expect.objectContaining({
            status: 409,
            code: G1_ERROR_CODES.SETTLEMENT_CONFIRMATION_REQUIRED,
          })
        );

        const ok = validateSettlementConfirmationForExpense(calc, {
          transactionDate: '2026-12-12',
          reference: 'OP-RECON-150',
          note: 'Reconciliere verificată',
        });
        expect(ok.transactionDateIso).toBe('2026-12-12');
        expect(ok.transactionDate?.toISOString()).toBe('2026-12-12T00:00:00.000Z');
        expect(ok.reference).toBe('OP-RECON-150');
        expect(ok.note).toBe('Reconciliere verificată');
        expect(ok.confirmZeroDifference).toBe(false);
      }
    });

    it('accepts Scenario 2 explicit zero-difference confirmation without transfer fields and rejects confirmZeroDifference=false', () => {
      expect(() =>
        validateSettlementConfirmationForExpense(s2, { confirmZeroDifference: false })
      ).toThrowError(
        expect.objectContaining({
          status: 409,
          code: G1_ERROR_CODES.SETTLEMENT_CONFIRMATION_REQUIRED,
        })
      );

      const ok = validateSettlementConfirmationForExpense(s2, {
        confirmZeroDifference: true,
        note: 'Suma justificată coincide exact cu avansul emis.',
      });
      expect(ok).toEqual({
        transactionDate: null,
        transactionDateIso: null,
        reference: null,
        note: 'Suma justificată coincide exact cu avansul emis.',
        confirmZeroDifference: true,
      });
    });

    it('enforces E06 free-text IBAN rejection on reference and note (400 SENSITIVE_DATA_FORBIDDEN_IN_TEXT)', () => {
      expect(() =>
        validateSettlementConfirmationForExpense(s1, {
          transactionDate: '2026-12-12',
          reference: 'Transfer catre RO49AAAA1B31007593840000',
        })
      ).toThrowError(
        expect.objectContaining({
          status: 400,
          code: ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT,
        })
      );

      expect(() =>
        validateSettlementConfirmationForExpense(s2, {
          confirmZeroDifference: true,
          note: 'Cont RO00TEST0000000000001234',
        })
      ).toThrowError(
        expect.objectContaining({
          status: 400,
          code: ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT,
        })
      );
    });
  });

  describe('AdvanceSettlementService setOnFullReturnSettled & ProjectBudget -> Advance lock order', () => {
    const prevAdvancesFlag = process.env.ADVANCES_ENABLED;

    afterEach(() => {
      if (prevAdvancesFlag === undefined) {
        delete process.env.ADVANCES_ENABLED;
      } else {
        process.env.ADVANCES_ENABLED = prevAdvancesFlag;
      }
    });

    function buildFullReturnMockDb(budgetId: string | null) {
      const lockOrder: string[] = [];
      const now = new Date('2026-12-12T12:00:00.000Z');
      const advanceRow = {
        id: 'adv-lock-1',
        authorId: 'user-author',
        project: 'ROSDC',
        branch: Branch.CLUJ_NAPOCA,
        budgetId,
        requestedMinor: 50_000,
        issuedMinor: 50_000,
        purpose: 'Avans test lock order',
        status: AdvanceStatus.ISSUED,
        version: 1,
        rejectionReason: null,
        settlementDueDate: new Date('2026-12-31T00:00:00.000Z'),
        issuedTransactionDate: new Date('2026-12-01T00:00:00.000Z'),
        issuedReference: 'OP-ISS-1',
        issuedById: 'user-fin',
        approvedById: 'user-coord',
        budgetOverspendJustification: null,
        submittedAt: now,
        approvedAt: now,
        issuedAt: now,
        settledAt: null,
        createdAt: now,
        updatedAt: now,
      };
      const settlementRow = {
        id: 'set-lock-1',
        advanceId: advanceRow.id,
        expenseId: null,
        mode: AdvanceSettlementMode.FULL_RETURN_WITHOUT_EXPENSE,
        linkedAt: now,
        unlinkedAt: null,
        expenseVersion: null,
        issuedMinor: 50_000,
        justifiedMinor: 0,
        dueToVolunteerMinor: 0,
        dueToOrganizationMinor: 50_000,
        returnRecordedAt: now,
        settledAt: now,
        reconciliationConfirmedById: 'user-fin',
        reconciliationTransactionDate: new Date('2026-12-12T00:00:00.000Z'),
        reconciliationReference: 'RET-LOCK-1',
        reconciliationNote: null,
      };
      const movementRow = {
        id: 'fm-lock-1',
        movementType: FinancialMovementType.ADVANCE_FULL_RETURN,
        advanceId: advanceRow.id,
        expenseId: null,
        settlementId: settlementRow.id,
        branch: Branch.CLUJ_NAPOCA,
        project: 'ROSDC',
        amountMinor: 50_000,
        transactionDate: new Date('2026-12-12T00:00:00.000Z'),
        recordedAt: now,
        reference: 'RET-LOCK-1',
        confirmedById: 'user-fin',
        confirmedBy: { id: 'user-fin', name: 'Financiar Test' },
      };

      const tx = {
        $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
          const sql = strings.join('?').replace(/\s+/g, ' ').trim();
          lockOrder.push(`${sql} [${values.join(',')}]`);
          return [{ id: String(values[0]) }];
        }),
        advance: {
          findUnique: vi.fn(async (args: { select?: Record<string, boolean> }) => {
            if (args.select && Object.keys(args.select).length === 1 && args.select.budgetId) {
              return { budgetId };
            }
            return advanceRow;
          }),
          updateMany: vi.fn(async () => ({ count: 1 })),
          findUniqueOrThrow: vi.fn(async () => ({
            ...advanceRow,
            status: AdvanceStatus.SETTLED,
            version: 2,
            settledAt: now,
            settlements: [settlementRow],
            financialMovements: [movementRow],
            deadlineExtensions: [],
            documents: [],
          })),
        },
        advanceSettlement: {
          findFirst: vi.fn(async () => null),
          create: vi.fn(async () => settlementRow),
        },
        financialMovement: {
          create: vi.fn(async () => movementRow),
        },
      };

      const db = {
        $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
      } as unknown as PrismaClient;

      const audit: AuditService = {
        log: vi.fn(async () => undefined),
      };

      const financeViewer: AuthenticatedViewer = {
        id: 'user-fin',
        email: 'fin@example.com',
        name: 'Financiar Test',
        birthDate: null,
        branch: Branch.CLUJ_NAPOCA,
        syntheticParentalConsentRecorded: false,
        roles: [{ role: Role.FINANCIAR, branch: Branch.CLUJ_NAPOCA }],
      };

      return { db, audit, lockOrder, financeViewer };
    }

    it('locks ProjectBudget BEFORE Advance when budgetId is non-null and supports runtime setOnFullReturnSettled registration & clearing', async () => {
      process.env.ADVANCES_ENABLED = 'true';
      const { db, audit, lockOrder, financeViewer } = buildFullReturnMockDb('budget-123');
      const svc = new AdvanceSettlementService({ db, audit });

      const hookCalls: FullReturnSettledHookContext[] = [];
      svc.setOnFullReturnSettled(async (ctx) => {
        hookCalls.push(ctx);
      });

      await svc.recordFullReturnWithoutExpense(financeViewer, 'adv-lock-1', {
        version: 1,
        transactionDate: '2026-12-12',
        reference: 'RET-LOCK-1',
      });

      expect(lockOrder).toEqual([
        'SELECT "id" FROM "ProjectBudget" WHERE "id" = ? FOR UPDATE [budget-123]',
        'SELECT id FROM "Advance" WHERE id = ? FOR UPDATE [adv-lock-1]',
      ]);
      expect(hookCalls).toHaveLength(1);
      expect(hookCalls[0]).toMatchObject({
        advanceId: 'adv-lock-1',
        budgetId: 'budget-123',
        issuedMinor: 50_000,
      });

      // Clearing the runtime hook via setOnFullReturnSettled(undefined) stops invoking it
      svc.setOnFullReturnSettled(undefined);
      await svc.recordFullReturnWithoutExpense(financeViewer, 'adv-lock-1', {
        version: 1,
        transactionDate: '2026-12-12',
        reference: 'RET-LOCK-2',
      });
      expect(hookCalls).toHaveLength(1);
    });

    it('skips ProjectBudget lock and locks only Advance when budgetId is null', async () => {
      process.env.ADVANCES_ENABLED = 'true';
      const { db, audit, lockOrder, financeViewer } = buildFullReturnMockDb(null);
      const svc = new AdvanceSettlementService({ db, audit });

      await svc.recordFullReturnWithoutExpense(financeViewer, 'adv-lock-1', {
        version: 1,
        transactionDate: '2026-12-12',
        reference: 'RET-NO-BUDGET',
      });

      expect(lockOrder).toEqual(['SELECT id FROM "Advance" WHERE id = ? FOR UPDATE [adv-lock-1]']);
    });
  });
});
