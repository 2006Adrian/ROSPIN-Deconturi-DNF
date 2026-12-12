import {
  AdvanceDocumentKind,
  AdvanceSettlementMode,
  AdvanceStatus,
  Branch,
  BudgetEntryKind,
  BudgetEntrySourceType,
  DocumentLifecycleStatus,
  ExpenseStatus,
  FinancialMovementType,
  Prisma,
  Role,
} from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { mapG1ConstraintError } from '@/infrastructure/db/constraint-errors';
import {
  assertCanEditAdvance,
  assertCanGenerateAdvancePdf,
  assertCanLinkAdvanceToExpense,
  assertCanListBudgets,
  assertCanManageBudget,
  assertCanTransitionAdvance,
  assertCanViewAdvance,
  assertCanViewBudget,
  canViewAdvance,
  canViewBudget,
} from '@/modules/auth/rbac';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import {
  AppError,
  DEFAULT_ADVANCE_REMINDER_DAYS_BEFORE,
  DEFAULT_ADVANCE_SETTLEMENT_DAYS,
  DEFAULT_BUDGET_WARNING_THRESHOLDS,
  ERROR_CODES,
  G1_ERROR_CODES,
  G2_WORKFLOW_HOOK_ORDER,
  P2_BUDGET_POLICY_MODE,
  P2_CANONICAL_LOCK_ORDER,
  P2_ERROR_CODES,
  P2_WORKFLOW_HOOK_ORDER,
  addCalendarDaysIso,
  diffCalendarDaysIso,
  evaluateBudgetThresholds,
  formatAdvanceDocumentNumber,
  getFeatureFlags,
  getP2FinancialConfig,
} from '@/shared/contracts';
import {
  computeAdvanceDueMetrics,
  computeBudgetBalance,
  toAdvanceDocumentRegistryDto,
  toAdvanceDto,
  toBudgetDto,
  toBudgetEntryDto,
  toExpenseDto,
  toFinancialMovementDto,
  toOutstandingAdvanceDto,
} from '@/shared/dto';
import {
  AdvanceListQuerySchema,
  BudgetEntriesQuerySchema,
  BudgetImpactQuerySchema,
  BudgetListQuerySchema,
  GenerateAdvanceDocumentInputSchema,
  OutstandingAdvancesQuerySchema,
  parseAdvanceCreateInput,
  parseAdvancePatchInput,
  parseApproveAdvanceInput,
  parseApproveExpenseInput,
  parseBudgetCreateInput,
  parseBudgetPatchInput,
  parseExtendAdvanceDeadlineInput,
  parseFullReturnAdvanceInput,
  parseIssueAdvanceInput,
  parseLinkAdvanceToExpenseInput,
  parsePayExpenseInput,
  parseRejectAdvanceInput,
} from '@/shared/validation';

const SYNTHETIC_IBAN = 'RO00TEST0000000000001234';

function makeViewer(
  id: string,
  roles: ReadonlyArray<{ readonly role: Role; readonly branch: Branch | null }>
): AuthenticatedViewer {
  return {
    id,
    email: `${id}@example.com`,
    name: `Demo ${id}`,
    birthDate: null,
    branch: Branch.CLUJ_NAPOCA,
    syntheticParentalConsentRecorded: false,
    roles,
  };
}

describe('P2-02 Frozen Error Codes, Hook Order, Lock Order & Config (#95, ADR-0005)', () => {
  it('keeps P2_ERROR_CODES strictly separate from ERROR_CODES and G1_ERROR_CODES', () => {
    const g0Codes = new Set<string>(Object.values(ERROR_CODES));
    const g1Codes = new Set<string>(Object.values(G1_ERROR_CODES));
    for (const code of Object.values(P2_ERROR_CODES)) {
      expect(g0Codes.has(code), `${code} must not be added to ERROR_CODES`).toBe(false);
      expect(g1Codes.has(code), `${code} must not duplicate G1_ERROR_CODES`).toBe(false);
    }
    expect(P2_ERROR_CODES.OVERSPEND_JUSTIFICATION_REQUIRED).toBe(
      'OVERSPEND_JUSTIFICATION_REQUIRED'
    );
    expect(P2_ERROR_CODES.ADVANCE_SETTLEMENT_ACTIVE_WHILE_FLAG_DISABLED).toBe(
      'ADVANCE_SETTLEMENT_ACTIVE_WHILE_FLAG_DISABLED'
    );
  });

  it('orders P2 workflow hooks strictly before G2 hooks and freezes canonical lock order', () => {
    expect(P2_WORKFLOW_HOOK_ORDER).toEqual({
      advanceSettlement: 100,
      budgetAccounting: 110,
    });
    expect(P2_WORKFLOW_HOOK_ORDER.advanceSettlement).toBeLessThan(
      P2_WORKFLOW_HOOK_ORDER.budgetAccounting
    );
    expect(P2_WORKFLOW_HOOK_ORDER.budgetAccounting).toBeLessThan(
      G2_WORKFLOW_HOOK_ORDER.expenseRevision
    );
    expect(P2_CANONICAL_LOCK_ORDER).toEqual(['Project', 'ProjectBudget', 'Advance', 'Expense']);
    expect(P2_BUDGET_POLICY_MODE).toBe('WARN_ONLY');
  });

  it('keeps PROJECT_BUDGETS_ENABLED and ADVANCES_ENABLED false by default and parses P2 config safely', () => {
    const flags = getFeatureFlags({});
    expect(flags.PROJECT_BUDGETS_ENABLED).toBe(false);
    expect(flags.ADVANCES_ENABLED).toBe(false);

    expect(getP2FinancialConfig({})).toEqual({
      BUDGET_WARNING_THRESHOLDS: DEFAULT_BUDGET_WARNING_THRESHOLDS,
      ADVANCE_DEFAULT_SETTLEMENT_DAYS: DEFAULT_ADVANCE_SETTLEMENT_DAYS,
      ADVANCE_REMINDER_DAYS_BEFORE: DEFAULT_ADVANCE_REMINDER_DAYS_BEFORE,
    });

    expect(
      getP2FinancialConfig({
        BUDGET_WARNING_THRESHOLDS: '95, 70, 95, 100',
        ADVANCE_DEFAULT_SETTLEMENT_DAYS: '45',
        ADVANCE_REMINDER_DAYS_BEFORE: '2, 10, 5, 2',
      })
    ).toEqual({
      BUDGET_WARNING_THRESHOLDS: [70, 95, 100],
      ADVANCE_DEFAULT_SETTLEMENT_DAYS: 45,
      ADVANCE_REMINDER_DAYS_BEFORE: [10, 5, 2],
    });

    // Invalid env overrides fall back safely to documented TEAM_DEFAULTs
    expect(
      getP2FinancialConfig({
        BUDGET_WARNING_THRESHOLDS: 'abc,-5',
        ADVANCE_DEFAULT_SETTLEMENT_DAYS: '0',
        ADVANCE_REMINDER_DAYS_BEFORE: '999',
      })
    ).toEqual({
      BUDGET_WARNING_THRESHOLDS: [80, 90, 100],
      ADVANCE_DEFAULT_SETTLEMENT_DAYS: 30,
      ADVANCE_REMINDER_DAYS_BEFORE: [7, 3],
    });
  });

  it('formats advance document numbers and computes calendar dates deterministically', () => {
    expect(formatAdvanceDocumentNumber(2026, 1)).toBe('ADV-2026-000001');
    expect(formatAdvanceDocumentNumber(2026, 42n)).toBe('ADV-2026-000042');
    expect(() => formatAdvanceDocumentNumber(2026, 0)).toThrow(RangeError);
    expect(addCalendarDaysIso('2026-12-01', 30)).toBe('2026-12-31');
    expect(addCalendarDaysIso('2026-01-31', 30)).toBe('2026-03-02');
    expect(diffCalendarDaysIso('2026-12-31', '2026-12-01')).toBe(30);
    expect(diffCalendarDaysIso('2026-12-01', '2026-12-05')).toBe(-4);
  });
});

describe('P2-02 Budget Balance Engine & DTO Privacy Scrubbing (#95)', () => {
  it('computes B - R - S - A in integer minor units and preserves honest negative availability', () => {
    // Canonical ADR-0005 scenario: B=1000, R=150, S=0, A=300 => avail=550
    const mid = computeBudgetBalance({
      limitMinor: 100_000,
      reservedMinor: 15_000,
      spentMinor: 0,
      advanceMinor: 30_000,
    });
    expect(mid.committedTotalMinor).toBe(45_000);
    expect(mid.availableMinor).toBe(55_000);
    expect(mid.utilizationPercent).toBe(45);
    expect(mid.crossedThresholds).toEqual([]);
    expect(mid.healthStatus).toBe('OK');

    // Warning boundary at 80% and 90%
    const warn = computeBudgetBalance({
      limitMinor: 100_000,
      reservedMinor: 50_000,
      spentMinor: 40_000,
      advanceMinor: 0,
    });
    expect(warn.availableMinor).toBe(10_000);
    expect(warn.crossedThresholds).toEqual([80, 90]);
    expect(warn.healthStatus).toBe('WARNING');

    // Honest negative availability (never clamped to 0)
    const overspent = computeBudgetBalance({
      limitMinor: 100_000,
      reservedMinor: 20_000,
      spentMinor: 85_000,
      advanceMinor: 10_000,
    });
    expect(overspent.availableMinor).toBe(-15_000);
    expect(overspent.utilizationPercent).toBe(115);
    expect(overspent.crossedThresholds).toEqual([80, 90, 100]);
    expect(overspent.healthStatus).toBe('EXCEEDED');

    // Zero budget limit with zero commitments vs positive commitments
    expect(evaluateBudgetThresholds(0, 0)).toEqual({
      utilizationPercent: null,
      crossedThresholds: [],
      healthStatus: 'OK',
    });
    expect(evaluateBudgetThresholds(0, 100)).toEqual({
      utilizationPercent: null,
      crossedThresholds: [80, 90, 100],
      healthStatus: 'EXCEEDED',
    });
  });

  it('scrubs forbidden IBAN strings defensively across Budget, Advance, Expense & Movement DTOs', () => {
    const now = new Date('2026-12-12T10:00:00.000Z');
    const budgetDto = toBudgetDto(
      {
        id: 'bud-1',
        projectId: 'proj-1',
        branch: Branch.CLUJ_NAPOCA,
        periodStart: new Date('2026-01-01T00:00:00.000Z'),
        periodEnd: new Date('2026-12-31T00:00:00.000Z'),
        limitMinor: 100_000,
        authorizationRef: `Ref ${SYNTHETIC_IBAN}`,
        createdById: 'fin-1',
        version: 1,
        createdAt: now,
        updatedAt: now,
        project: { id: 'proj-1', code: 'ROSDC', name: 'ROSDC' },
        allocationEvents: [
          {
            id: 'evt-1',
            budgetId: 'bud-1',
            previousLimitMinor: null,
            newLimitMinor: 100_000,
            reason: `Alocare ${SYNTHETIC_IBAN}`,
            authorizationRef: `Ref ${SYNTHETIC_IBAN}`,
            actorId: 'fin-1',
            createdAt: now,
          },
        ],
      },
      { reservedMinor: 10_000, spentMinor: 0, advanceMinor: 0 }
    );
    expect(budgetDto.authorizationRef).toBe('•••');
    expect(budgetDto.allocationEvents?.[0]?.reason).toBe('•••');
    expect(JSON.stringify(budgetDto)).not.toContain(SYNTHETIC_IBAN);

    const entryDto = toBudgetEntryDto({
      id: 'be-1',
      budgetId: 'bud-1',
      sourceType: BudgetEntrySourceType.EXPENSE,
      sourceId: 'exp-1',
      sourceVersion: 1,
      kind: BudgetEntryKind.RESERVE,
      reservedDeltaMinor: 10_000,
      spentDeltaMinor: 0,
      advanceDeltaMinor: 0,
      actorId: 'coord-1',
      createdAt: now,
    });
    expect(entryDto.reservedDeltaMinor).toBe(10_000);

    const advanceDto = toAdvanceDto(
      {
        id: 'adv-1',
        authorId: 'vol-1',
        project: 'ROSDC',
        branch: Branch.CLUJ_NAPOCA,
        budgetId: 'bud-1',
        requestedMinor: 50_000,
        issuedMinor: 50_000,
        purpose: `Scop ${SYNTHETIC_IBAN}`,
        status: AdvanceStatus.ISSUED,
        version: 3,
        rejectionReason: null,
        settlementDueDate: new Date('2026-12-10T00:00:00.000Z'),
        issuedTransactionDate: new Date('2026-11-10T00:00:00.000Z'),
        issuedReference: `OP ${SYNTHETIC_IBAN}`,
        issuedById: 'fin-1',
        approvedById: 'coord-1',
        budgetOverspendJustification: `Motiv ${SYNTHETIC_IBAN}`,
        submittedAt: now,
        approvedAt: now,
        issuedAt: now,
        settledAt: null,
        createdAt: now,
        updatedAt: now,
        settlements: [
          {
            id: 'set-1',
            advanceId: 'adv-1',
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
            reconciliationConfirmedById: 'fin-1',
            reconciliationTransactionDate: new Date('2026-12-12T00:00:00.000Z'),
            reconciliationReference: `RET ${SYNTHETIC_IBAN}`,
            reconciliationNote: `Nota ${SYNTHETIC_IBAN}`,
          },
        ],
        financialMovements: [
          {
            id: 'fm-1',
            movementType: FinancialMovementType.ADVANCE_FULL_RETURN,
            advanceId: 'adv-1',
            expenseId: null,
            settlementId: 'set-1',
            branch: Branch.CLUJ_NAPOCA,
            project: 'ROSDC',
            amountMinor: 50_000,
            transactionDate: new Date('2026-12-12T00:00:00.000Z'),
            recordedAt: now,
            reference: `FM ${SYNTHETIC_IBAN}`,
            confirmedById: 'fin-1',
          },
        ],
        documents: [
          {
            id: 'adoc-1',
            advanceId: 'adv-1',
            kind: AdvanceDocumentKind.ADVANCE_ISSUANCE,
            documentNumber: 'ADV-2026-000001',
            lifecycleStatus: DocumentLifecycleStatus.ACTIVE,
            createdAt: now,
            voidedAt: null,
            voidReason: null,
            revisions: [
              {
                id: 'arev-1',
                revision: 1,
                advanceRowVersionAtGeneration: 3,
                templateVersion: 'adv-v1',
                generatedById: 'fin-1',
                generatedAt: now,
                fullSha256: 'a'.repeat(64),
                redactedSha256: 'b'.repeat(64),
              },
            ],
          },
        ],
      },
      { referenceDateIso: '2026-12-13' }
    );

    expect(advanceDto.isOverdue).toBe(true);
    expect(advanceDto.daysOverdue).toBe(3);
    expect(advanceDto.daysUntilDue).toBe(0);
    expect(advanceDto.activeSettlement?.scenario).toBe('FULL_RETURN_WITHOUT_EXPENSE');
    expect(advanceDto.documents?.[0]?.latestRevision?.downloadUrl).toBe(
      '/api/advance-documents/adoc-1'
    );
    expect(JSON.stringify(advanceDto)).not.toContain(SYNTHETIC_IBAN);

    // Non-ISSUED advances are never overdue
    expect(computeAdvanceDueMetrics(AdvanceStatus.SETTLED, '2026-01-01', '2026-12-13')).toEqual({
      isOverdue: false,
      daysUntilDue: null,
      daysOverdue: null,
    });

    const outstanding = toOutstandingAdvanceDto(
      {
        id: 'adv-2',
        authorId: 'vol-1',
        project: 'ROSDC',
        branch: Branch.CLUJ_NAPOCA,
        issuedMinor: 30_000,
        issuedTransactionDate: new Date('2026-12-01T00:00:00.000Z'),
        settlementDueDate: new Date('2026-12-31T00:00:00.000Z'),
        purpose: 'Materiale demo',
        linkedExpense: { id: 'exp-1', status: ExpenseStatus.DRAFT },
      },
      '2026-12-28'
    );
    expect(outstanding.isOverdue).toBe(false);
    expect(outstanding.daysUntilDue).toBe(3);

    // Direct movement & document registry mappers never leak IBANs
    const mov = toFinancialMovementDto({
      id: 'fm-2',
      movementType: FinancialMovementType.ADVANCE_ISSUED,
      advanceId: 'adv-2',
      expenseId: null,
      settlementId: null,
      branch: Branch.CLUJ_NAPOCA,
      project: 'ROSDC',
      amountMinor: 30_000,
      transactionDate: new Date('2026-12-01T00:00:00.000Z'),
      recordedAt: now,
      reference: `OP ${SYNTHETIC_IBAN}`,
      confirmedById: 'fin-1',
    });
    expect(mov.reference).toBe('•••');

    const reg = toAdvanceDocumentRegistryDto({
      id: 'adoc-2',
      advanceId: 'adv-2',
      kind: AdvanceDocumentKind.ADVANCE_REQUEST,
      documentNumber: 'ADV-2026-000002',
      lifecycleStatus: DocumentLifecycleStatus.VOIDED,
      createdAt: now,
      voidedAt: now,
      voidReason: `Anulat ${SYNTHETIC_IBAN}`,
    });
    expect(reg.voidReason).toBe('•••');

    // G0 ExpenseDto omits budgetId / budgetOverspendJustification when null (preserving G0 shape)
    const coordViewer = makeViewer('coord-1', [
      { role: Role.COORDONATOR_FILIALA, branch: Branch.CLUJ_NAPOCA },
    ]);
    const g0Dto = toExpenseDto(
      {
        id: 'exp-g0',
        authorId: 'vol-1',
        project: 'ROSDC',
        branch: Branch.CLUJ_NAPOCA,
        status: ExpenseStatus.DRAFT,
        iban: SYNTHETIC_IBAN,
        totalMinor: 0,
        version: 1,
        expenseContentVersion: 1,
        rejectionReason: null,
        submittedAt: null,
        approvedAt: null,
        verifiedAt: null,
        paidAt: null,
        budgetId: null,
        budgetOverspendJustification: null,
        createdAt: now,
        updatedAt: now,
      },
      coordViewer
    );
    expect('budgetId' in g0Dto).toBe(false);
    expect('budgetOverspendJustification' in g0Dto).toBe(false);
  });
});

describe('P2-02 Zod Validation & E06 Free-Text IBAN Guards (#95)', () => {
  it('accepts valid P2 budget/advance payloads and preserves backward-compatible approve/pay schemas', () => {
    expect(
      parseBudgetCreateInput({
        projectCode: 'ROSDC',
        branch: Branch.CLUJ_NAPOCA,
        periodStart: '2026-01-01',
        periodEnd: '2026-12-31',
        limitMinor: 100_000,
        reason: 'Alocare anuală ROSDC Cluj',
        authorizationRef: 'BD-2026-01',
      }).limitMinor
    ).toBe(100_000);

    expect(
      parseBudgetPatchInput({
        version: 1,
        limitMinor: 80_000,
        reason: 'Ajustare semestrială',
        confirmBelowCommitments: true,
      }).confirmBelowCommitments
    ).toBe(true);

    // Backward-compatible G0 payloads still pass ApproveExpense & PayExpense
    expect(parseApproveExpenseInput({ version: 2 })).toEqual({ version: 2 });
    expect(
      parseApproveExpenseInput({
        version: 2,
        overspendJustification: 'Cheltuială esențială aprobată de coordonator',
      }).overspendJustification
    ).toBe('Cheltuială esențială aprobată de coordonator');

    expect(parsePayExpenseInput({ version: 4 })).toEqual({ version: 4 });
    expect(
      parsePayExpenseInput({
        version: 4,
        settlementConfirmation: {
          transactionDate: '2026-12-12',
          reference: 'OP-2026-77',
          note: 'Diferență confirmată',
        },
      }).settlementConfirmation?.reference
    ).toBe('OP-2026-77');

    expect(
      parseAdvanceCreateInput({
        project: 'ROSDC',
        requestedMinor: 50_000,
        purpose: 'Materiale competiție ROSDC Cluj',
      }).requestedMinor
    ).toBe(50_000);
    expect(parseAdvancePatchInput({ version: 1, requestedMinor: 45_000 }).requestedMinor).toBe(
      45_000
    );
    expect(parseApproveAdvanceInput({ version: 2 }).version).toBe(2);
    expect(parseRejectAdvanceInput({ version: 2, reason: 'Suma nu este justificată' }).reason).toBe(
      'Suma nu este justificată'
    );
    expect(
      parseIssueAdvanceInput({
        version: 3,
        issuedMinor: 50_000,
        transactionDate: '2026-12-01',
        reference: 'OP-ADV-001',
      }).reference
    ).toBe('OP-ADV-001');
    expect(
      parseExtendAdvanceDeadlineInput({
        version: 4,
        newDueDate: '2027-01-15',
        reason: 'Eveniment reprogramat',
      }).newDueDate
    ).toBe('2027-01-15');
    expect(parseLinkAdvanceToExpenseInput({ advanceId: 'adv-1' }).advanceId).toBe('adv-1');
    expect(
      parseFullReturnAdvanceInput({
        version: 4,
        transactionDate: '2026-12-12',
        reference: 'RET-2026-01',
        note: 'Activitate anulată',
      }).reference
    ).toBe('RET-2026-01');

    expect(BudgetListQuerySchema.parse({ includeConsolidated: 'true' }).includeConsolidated).toBe(
      true
    );
    expect(BudgetEntriesQuerySchema.parse({}).pageSize).toBe(25);
    expect(
      BudgetImpactQuerySchema.parse({
        projectCode: 'ROSDC',
        branch: Branch.CLUJ_NAPOCA,
        amountMinor: '15000',
      }).amountMinor
    ).toBe(15_000);
    expect(AdvanceListQuerySchema.parse({}).page).toBe(1);
    expect(OutstandingAdvancesQuerySchema.parse({ overdueOnly: 'true' }).overdueOnly).toBe(true);
    expect(
      GenerateAdvanceDocumentInputSchema.parse({ kind: AdvanceDocumentKind.ADVANCE_REQUEST }).kind
    ).toBe(AdvanceDocumentKind.ADVANCE_REQUEST);
  });

  it('rejects IBAN strings in every P2 free-text schema with 400 SENSITIVE_DATA_FORBIDDEN_IN_TEXT (E06)', () => {
    const calls: Array<() => unknown> = [
      () =>
        parseBudgetCreateInput({
          projectCode: 'ROSDC',
          branch: Branch.CLUJ_NAPOCA,
          periodStart: '2026-01-01',
          periodEnd: '2026-12-31',
          limitMinor: 100_000,
          reason: `Motiv ${SYNTHETIC_IBAN}`,
        }),
      () =>
        parseBudgetCreateInput({
          projectCode: 'ROSDC',
          branch: Branch.CLUJ_NAPOCA,
          periodStart: '2026-01-01',
          periodEnd: '2026-12-31',
          limitMinor: 100_000,
          reason: 'Motiv valid',
          authorizationRef: SYNTHETIC_IBAN,
        }),
      () =>
        parseApproveExpenseInput({
          version: 1,
          overspendJustification: `Aprobat pentru ${SYNTHETIC_IBAN}`,
        }),
      () =>
        parseAdvanceCreateInput({
          project: 'ROSDC',
          requestedMinor: 10_000,
          purpose: `Contul meu este ${SYNTHETIC_IBAN}`,
        }),
      () =>
        parseIssueAdvanceInput({
          version: 2,
          transactionDate: '2026-12-01',
          reference: `Transfer ${SYNTHETIC_IBAN}`,
        }),
      () =>
        parseExtendAdvanceDeadlineInput({
          version: 3,
          newDueDate: '2027-01-10',
          reason: `Prelungire ${SYNTHETIC_IBAN}`,
        }),
      () =>
        parsePayExpenseInput({
          version: 3,
          settlementConfirmation: {
            transactionDate: '2026-12-12',
            reference: `OP ${SYNTHETIC_IBAN}`,
          },
        }),
      () =>
        parseFullReturnAdvanceInput({
          version: 3,
          transactionDate: '2026-12-12',
          reference: 'RET-1',
          note: `Restituit din ${SYNTHETIC_IBAN}`,
        }),
    ];

    for (const invoke of calls) {
      try {
        invoke();
        expect.unreachable('Expected E06 AppError');
      } catch (err) {
        expect(err).toBeInstanceOf(AppError);
        expect((err as AppError).status).toBe(400);
        expect((err as AppError).code).toBe(ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT);
      }
    }
  });

  it('rejects floats, negative/overflow minor units, and inverted budget periods', () => {
    expect(() =>
      parseBudgetCreateInput({
        projectCode: 'ROSDC',
        branch: Branch.CLUJ_NAPOCA,
        periodStart: '2026-06-01',
        periodEnd: '2026-01-01',
        limitMinor: 10_000,
        reason: 'Perioadă inversată',
      })
    ).toThrow(AppError);

    expect(() =>
      parseBudgetCreateInput({
        projectCode: 'ROSDC',
        branch: Branch.CLUJ_NAPOCA,
        periodStart: '2026-01-01',
        periodEnd: '2026-12-31',
        limitMinor: 100.5,
        reason: 'Float interzis',
      })
    ).toThrow(AppError);

    expect(() =>
      parseAdvanceCreateInput({
        project: 'ROSDC',
        requestedMinor: 0,
        purpose: 'Sumă zero interzisă',
      })
    ).toThrow(AppError);

    expect(() =>
      parseAdvanceCreateInput({
        project: 'ROSDC',
        requestedMinor: 2_147_483_647,
        purpose: 'Overflow peste limita tehnică',
      })
    ).toThrow(AppError);
  });
});

describe('P2-02 Additive RBAC Policy & Constraint Error Mapping (#95)', () => {
  const volunteer = makeViewer('vol-cj', [{ role: Role.VOLUNTAR, branch: Branch.CLUJ_NAPOCA }]);
  const coordCluj = makeViewer('coord-cj', [
    { role: Role.COORDONATOR_FILIALA, branch: Branch.CLUJ_NAPOCA },
  ]);
  const finCluj = makeViewer('fin-cj', [{ role: Role.FINANCIAR, branch: Branch.CLUJ_NAPOCA }]);
  const adminGlobal = makeViewer('admin-global', [{ role: Role.ADMIN, branch: null }]);
  const dualAuthor = makeViewer('dual-cj', [
    { role: Role.VOLUNTAR, branch: Branch.CLUJ_NAPOCA },
    { role: Role.COORDONATOR_FILIALA, branch: Branch.CLUJ_NAPOCA },
    { role: Role.FINANCIAR, branch: Branch.CLUJ_NAPOCA },
  ]);

  it('enforces budget authorization matrix (FINANCIAR manage, ADMIN/COORD read-only, VOLUNTAR denied)', () => {
    expect(canViewBudget(volunteer, Branch.CLUJ_NAPOCA)).toBe(false);
    expect(() => assertCanListBudgets(volunteer)).toThrow(AppError);
    expect(() => assertCanViewBudget(volunteer, Branch.CLUJ_NAPOCA)).toThrow(AppError);

    expect(assertCanListBudgets(coordCluj)).toEqual([Branch.CLUJ_NAPOCA]);
    expect(() => assertCanViewBudget(coordCluj, Branch.BUCURESTI)).toThrow(/Resursa nu a fost/);
    expect(() => assertCanManageBudget(coordCluj, Branch.CLUJ_NAPOCA)).toThrow(AppError);
    expect(() => assertCanManageBudget(adminGlobal, Branch.CLUJ_NAPOCA)).toThrow(AppError);

    expect(() => assertCanManageBudget(finCluj, Branch.CLUJ_NAPOCA)).not.toThrow();
    expect(() =>
      assertCanManageBudget(finCluj, Branch.BUCURESTI, { isExistingResource: true })
    ).toThrow(/Resursa nu a fost/);
    try {
      assertCanManageBudget(finCluj, Branch.BUCURESTI);
      expect.unreachable();
    } catch (err) {
      expect((err as AppError).code).toBe(ERROR_CODES.BRANCH_NOT_ALLOWED);
    }
  });

  it('enforces AC-3 anti-self-approval, read-only ADMIN, and E03 link scope on Advances', () => {
    const advance = {
      id: 'adv-1',
      authorId: dualAuthor.id,
      project: 'ROSDC',
      branch: Branch.CLUJ_NAPOCA,
      status: AdvanceStatus.SUBMITTED,
    };

    // Dual-role author is strictly blocked by AC-3 BEFORE role/state checks
    for (const action of [
      'approve',
      'reject',
      'issue',
      'extend_deadline',
      'settle',
      'full_return',
    ] as const) {
      try {
        assertCanTransitionAdvance(dualAuthor, advance, action);
        expect.unreachable(`Expected SELF_APPROVAL_FORBIDDEN for ${action}`);
      } catch (err) {
        expect((err as AppError).status).toBe(403);
        expect((err as AppError).code).toBe(ERROR_CODES.SELF_APPROVAL_FORBIDDEN);
      }
    }

    // ADMIN can view but NEVER approve/issue/settle/generate PDF
    expect(canViewAdvance(adminGlobal, advance)).toBe(true);
    expect(() => assertCanViewAdvance(adminGlobal, advance)).not.toThrow();
    expect(() => assertCanTransitionAdvance(adminGlobal, advance, 'approve')).toThrow(AppError);
    expect(() => assertCanGenerateAdvancePdf(adminGlobal, advance)).toThrow(AppError);

    // Valid coordinator approve & finance issue/pdf
    expect(() => assertCanTransitionAdvance(coordCluj, advance, 'approve')).not.toThrow();
    expect(() =>
      assertCanTransitionAdvance(finCluj, { ...advance, status: AdvanceStatus.APPROVED }, 'issue')
    ).not.toThrow();
    expect(() => assertCanGenerateAdvancePdf(finCluj, advance)).not.toThrow();

    // Edit & link checks
    expect(() =>
      assertCanEditAdvance(dualAuthor, { ...advance, status: AdvanceStatus.DRAFT })
    ).not.toThrow();
    expect(() =>
      assertCanLinkAdvanceToExpense(
        dualAuthor,
        { ...advance, status: AdvanceStatus.ISSUED },
        {
          id: 'exp-1',
          authorId: dualAuthor.id,
          project: 'ROSDC',
          branch: Branch.CLUJ_NAPOCA,
          status: ExpenseStatus.DRAFT,
        }
      )
    ).not.toThrow();

    // Mismatched project -> 409 SCOPE_MISMATCH
    try {
      assertCanLinkAdvanceToExpense(
        dualAuthor,
        { ...advance, status: AdvanceStatus.ISSUED },
        {
          id: 'exp-2',
          authorId: dualAuthor.id,
          project: 'FAST_EXPO',
          branch: Branch.CLUJ_NAPOCA,
          status: ExpenseStatus.DRAFT,
        }
      );
      expect.unreachable();
    } catch (err) {
      expect((err as AppError).status).toBe(409);
      expect((err as AppError).code).toBe(G1_ERROR_CODES.SCOPE_MISMATCH);
    }
  });

  it('maps P2 PostgreSQL FK/CHECK constraint errors cleanly', () => {
    const fkErr = new Prisma.PrismaClientKnownRequestError(
      'Foreign key constraint failed on the field: `AdvanceSettlement_expenseId_fkey`',
      {
        code: 'P2003',
        clientVersion: '6.9.0',
        meta: { field_name: 'AdvanceSettlement_expenseId_fkey' },
      }
    );
    expect(mapG1ConstraintError(fkErr)).toMatchObject({
      status: 409,
      code: P2_ERROR_CODES.EXPENSE_HAS_ADVANCE_HISTORY,
    });

    const amountErr = new Prisma.PrismaClientUnknownRequestError(
      'new row for relation "Advance" violates check constraint "Advance_issuedMinor_matches_requested"',
      { clientVersion: '6.9.0' }
    );
    expect(mapG1ConstraintError(amountErr)).toMatchObject({
      status: 409,
      code: P2_ERROR_CODES.ADVANCE_ISSUED_AMOUNT_MISMATCH,
    });

    const selfErr = new Prisma.PrismaClientUnknownRequestError(
      'new row for relation "Advance" violates check constraint "Advance_issuedBy_not_author"',
      { clientVersion: '6.9.0' }
    );
    expect(mapG1ConstraintError(selfErr)).toMatchObject({
      status: 403,
      code: ERROR_CODES.SELF_APPROVAL_FORBIDDEN,
    });
  });
});
