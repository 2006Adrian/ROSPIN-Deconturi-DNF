import { AdvanceStatus, Branch, ExpenseStatus } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import {
  createEmptyP2PopulationSnapshot,
  evaluateP2FlagTransitionSafety,
  type P2FlagState,
  type P2PopulationSnapshot,
} from '@/modules/reconciliation/flag-safety.service';
import {
  buildBackfillIdempotencyKey,
  compareBudgetLedgerBuckets,
  computeExpectedBudgetBuckets,
  findMatchingBudgetId,
  resolveExpenseEffectiveDate,
} from '@/modules/reconciliation/p2-backfill.service';
import { parseCliArgs } from '../../../scripts/p2-backfill-reconcile';

const ALL_FOUR_COMBINATIONS: readonly P2FlagState[] = [
  { PROJECT_BUDGETS_ENABLED: false, ADVANCES_ENABLED: false },
  { PROJECT_BUDGETS_ENABLED: true, ADVANCES_ENABLED: false },
  { PROJECT_BUDGETS_ENABLED: false, ADVANCES_ENABLED: true },
  { PROJECT_BUDGETS_ENABLED: true, ADVANCES_ENABLED: true },
];

describe('P2-12 Flag-Transition Safety Matrix (unit)', () => {
  it('allows all 16 pairwise transitions across the 4 flag combinations on an empty/clean database', () => {
    const empty = createEmptyP2PopulationSnapshot();

    for (const current of ALL_FOUR_COMBINATIONS) {
      for (const target of ALL_FOUR_COMBINATIONS) {
        const report = evaluateP2FlagTransitionSafety(current, target, empty);
        expect(report.status).toBe('SAFE');
        expect(report.safeToProceed).toBe(true);
        expect(report.blockers).toHaveLength(0);
        expect(report.warnings).toHaveLength(0);

        const entersStandaloneAdvances =
          target.ADVANCES_ENABLED &&
          !target.PROJECT_BUDGETS_ENABLED &&
          (current.ADVANCES_ENABLED !== target.ADVANCES_ENABLED ||
            current.PROJECT_BUDGETS_ENABLED !== target.PROJECT_BUDGETS_ENABLED);
        if (entersStandaloneAdvances) {
          expect(report.info.map((i) => i.code)).toContain('ADVANCES_ENABLED_WITHOUT_BUDGETS');
        }
      }
    }
  });

  it('blocks disabling ADVANCES_ENABLED when ISSUED/APPROVED advances or unsettled settlements exist', () => {
    const snapshot: P2PopulationSnapshot = {
      ...createEmptyP2PopulationSnapshot(),
      issuedAdvancesCount: 2,
      issuedAdvancesTotalMinor: 80_000,
      issuedAdvanceIds: ['adv-1', 'adv-2'],
      approvedAdvancesCount: 1,
      approvedAdvancesTotalMinor: 25_000,
      approvedAdvanceIds: ['adv-3'],
      activeUnsettledSettlementsCount: 1,
      activeUnsettledSettlementIds: ['set-1'],
    };

    const report = evaluateP2FlagTransitionSafety(
      { PROJECT_BUDGETS_ENABLED: true, ADVANCES_ENABLED: true },
      { PROJECT_BUDGETS_ENABLED: true, ADVANCES_ENABLED: false },
      snapshot
    );

    expect(report.status).toBe('BLOCKED');
    expect(report.safeToProceed).toBe(false);
    expect(report.blockers.map((b) => b.code)).toEqual([
      'OPEN_ISSUED_ADVANCES',
      'OPEN_APPROVED_ADVANCES',
      'ACTIVE_UNSETTLED_SETTLEMENTS',
    ]);
    expect(report.blockers[0]?.totalMinor).toBe(80_000);
    expect(report.blockers[0]?.sampleEntityIds).toEqual(['adv-1', 'adv-2']);
    expect(report.blockers[2]?.message).toContain('ADVANCE_SETTLEMENT_ACTIVE_WHILE_FLAG_DISABLED');
    for (const blocker of report.blockers) {
      expect(blocker.remediation.length).toBeGreaterThan(10);
    }
  });

  it('blocks disabling PROJECT_BUDGETS_ENABLED when active budget R > 0 or A > 0 exist', () => {
    const snapshot: P2PopulationSnapshot = {
      ...createEmptyP2PopulationSnapshot(),
      budgetsWithActiveReservedCount: 2,
      activeReservedTotalMinor: 45_000,
      budgetsWithActiveReservedIds: ['bud-1', 'bud-2'],
      budgetsWithActiveAdvancesCount: 1,
      activeAdvanceBalanceTotalMinor: 30_000,
      budgetsWithActiveAdvancesIds: ['bud-1'],
    };

    const report = evaluateP2FlagTransitionSafety(
      { PROJECT_BUDGETS_ENABLED: true, ADVANCES_ENABLED: false },
      { PROJECT_BUDGETS_ENABLED: false, ADVANCES_ENABLED: false },
      snapshot
    );

    expect(report.status).toBe('BLOCKED');
    expect(report.safeToProceed).toBe(false);
    expect(report.blockers.map((b) => b.code)).toEqual([
      'ACTIVE_BUDGET_RESERVATIONS',
      'ACTIVE_BUDGET_ADVANCES',
    ]);
    expect(report.blockers[0]?.totalMinor).toBe(45_000);
    expect(report.blockers[1]?.totalMinor).toBe(30_000);
  });

  it('warns with actionable backfill remediation when enabling PROJECT_BUDGETS_ENABLED with unbackfilled expenses', () => {
    const snapshot: P2PopulationSnapshot = {
      ...createEmptyP2PopulationSnapshot(),
      unbackfilledMatchingExpensesCount: 3,
      unbackfilledMatchingExpensesTotalMinor: 120_000,
      unbackfilledMatchingExpenseIds: ['exp-1', 'exp-2', 'exp-3'],
      unbackfilledUnconfiguredExpensesCount: 1,
    };

    const report = evaluateP2FlagTransitionSafety(
      { PROJECT_BUDGETS_ENABLED: false, ADVANCES_ENABLED: false },
      { PROJECT_BUDGETS_ENABLED: true, ADVANCES_ENABLED: false },
      snapshot
    );

    expect(report.status).toBe('WARN');
    expect(report.safeToProceed).toBe(true);
    expect(report.blockers).toHaveLength(0);
    expect(report.warnings).toHaveLength(1);
    expect(report.warnings[0]?.code).toBe('UNBACKFILLED_HISTORICAL_EXPENSES');
    expect(report.warnings[0]?.remediation).toContain('p2-backfill-reconcile.ts --apply');
    expect(report.info.map((i) => i.code)).toContain('UNCONFIGURED_HISTORICAL_EXPENSES');
  });

  it('aggregates blockers and warnings across cross-combination transitions ((false,true) -> (true,false) and (true,true) -> (false,false))', () => {
    const snapshot: P2PopulationSnapshot = {
      ...createEmptyP2PopulationSnapshot(),
      issuedAdvancesCount: 1,
      issuedAdvancesTotalMinor: 50_000,
      issuedAdvanceIds: ['adv-open'],
      budgetsWithActiveReservedCount: 1,
      activeReservedTotalMinor: 15_000,
      budgetsWithActiveReservedIds: ['bud-active'],
      unbackfilledMatchingExpensesCount: 2,
      unbackfilledMatchingExpensesTotalMinor: 40_000,
      unbackfilledMatchingExpenseIds: ['exp-a', 'exp-b'],
    };

    const crossReport = evaluateP2FlagTransitionSafety(
      { PROJECT_BUDGETS_ENABLED: false, ADVANCES_ENABLED: true },
      { PROJECT_BUDGETS_ENABLED: true, ADVANCES_ENABLED: false },
      snapshot
    );
    expect(crossReport.status).toBe('BLOCKED');
    expect(crossReport.safeToProceed).toBe(false);
    expect(crossReport.blockers.map((b) => b.code)).toEqual(['OPEN_ISSUED_ADVANCES']);
    expect(crossReport.warnings.map((w) => w.code)).toEqual(['UNBACKFILLED_HISTORICAL_EXPENSES']);

    const fullShutdownReport = evaluateP2FlagTransitionSafety(
      { PROJECT_BUDGETS_ENABLED: true, ADVANCES_ENABLED: true },
      { PROJECT_BUDGETS_ENABLED: false, ADVANCES_ENABLED: false },
      snapshot
    );
    expect(fullShutdownReport.status).toBe('BLOCKED');
    expect(fullShutdownReport.safeToProceed).toBe(false);
    expect(fullShutdownReport.blockers.map((b) => b.code)).toEqual([
      'OPEN_ISSUED_ADVANCES',
      'ACTIVE_BUDGET_RESERVATIONS',
    ]);
  });
});

describe('P2-12 Effective Date Resolution, Period Matching & Drift Comparison (unit)', () => {
  it('resolves earliest valid ExpenseLine.date and falls back to submittedAt/approvedAt/createdAt in Europe/Bucharest', () => {
    expect(
      resolveExpenseEffectiveDate({
        lines: [
          { date: new Date('2026-07-15T00:00:00.000Z') },
          { date: null },
          { date: new Date('2026-06-03T00:00:00.000Z') },
        ],
        submittedAt: new Date('2026-08-01T10:00:00.000Z'),
        approvedAt: new Date('2026-08-02T10:00:00.000Z'),
        createdAt: new Date('2026-08-01T09:00:00.000Z'),
      })
    ).toBe('2026-06-03');

    // 2026-12-31T22:30:00Z is 2027-01-01 00:30 EET (Europe/Bucharest)
    expect(
      resolveExpenseEffectiveDate({
        lines: [{ date: null }],
        submittedAt: new Date('2026-12-31T22:30:00.000Z'),
        approvedAt: new Date('2026-12-31T12:00:00.000Z'),
        createdAt: new Date('2026-12-30T12:00:00.000Z'),
      })
    ).toBe('2027-01-01');

    // Falls back to approvedAt when submittedAt is null
    expect(
      resolveExpenseEffectiveDate({
        lines: [],
        submittedAt: null,
        approvedAt: new Date('2026-05-10T10:00:00.000Z'),
        createdAt: new Date('2026-05-01T10:00:00.000Z'),
      })
    ).toBe('2026-05-10');

    // Falls back to createdAt when both submittedAt and approvedAt are null
    expect(
      resolveExpenseEffectiveDate({
        lines: [],
        submittedAt: null,
        approvedAt: null,
        createdAt: new Date('2026-04-12T10:00:00.000Z'),
      })
    ).toBe('2026-04-12');
  });

  it('matches inclusive [periodStart, periodEnd] boundaries and returns null for unconfigured ranges', () => {
    const budgets = [
      {
        id: 'bud-q1',
        projectCode: 'ROSDC',
        branch: Branch.CLUJ_NAPOCA,
        periodStart: '2026-01-01',
        periodEnd: '2026-03-31',
      },
    ];

    expect(findMatchingBudgetId(budgets, 'ROSDC', Branch.CLUJ_NAPOCA, '2026-01-01')).toBe('bud-q1');
    expect(findMatchingBudgetId(budgets, 'ROSDC', Branch.CLUJ_NAPOCA, '2026-03-31')).toBe('bud-q1');
    expect(findMatchingBudgetId(budgets, 'ROSDC', Branch.CLUJ_NAPOCA, '2026-04-01')).toBeNull();
    expect(findMatchingBudgetId(budgets, 'ROSDC', Branch.BUCURESTI, '2026-02-15')).toBeNull();
    expect(findMatchingBudgetId(budgets, null, Branch.CLUJ_NAPOCA, '2026-02-15')).toBeNull();
  });

  it('computes expected R, S, A buckets across ordinary expenses, linked advance net reservations max(E-A,0), and advances', () => {
    // ADR-0005 §5.1 canonical proof + all scenarios
    const buckets = computeExpectedBudgetBuckets(
      [
        // Ignored statuses
        { status: ExpenseStatus.DRAFT, totalMinor: 10_000 },
        { status: ExpenseStatus.SUBMITTED, totalMinor: 20_000 },
        { status: ExpenseStatus.REJECTED, totalMinor: 30_000 },
        // Ordinary APPROVED -> R += 12_000
        { status: ExpenseStatus.APPROVED, totalMinor: 12_000 },
        // Linked APPROVED Scenario 1 (E=45_000, A=30_000 -> R += max(15_000, 0) = 15_000)
        {
          status: ExpenseStatus.APPROVED,
          totalMinor: 45_000,
          activeLinkedAdvanceIssuedMinor: 30_000,
        },
        // Linked VERIFIED Scenario 3 (E=20_000, A=30_000 -> R += max(-10_000, 0) = 0)
        {
          status: ExpenseStatus.VERIFIED,
          totalMinor: 20_000,
          activeLinkedAdvanceIssuedMinor: 30_000,
        },
        // PAID gross expenditure -> S += 50_000
        { status: ExpenseStatus.PAID, totalMinor: 50_000 },
      ],
      [
        // Ignored advance statuses
        { status: AdvanceStatus.DRAFT, requestedMinor: 5_000, issuedMinor: null },
        { status: AdvanceStatus.SUBMITTED, requestedMinor: 6_000, issuedMinor: null },
        { status: AdvanceStatus.REJECTED, requestedMinor: 7_000, issuedMinor: null },
        { status: AdvanceStatus.SETTLED, requestedMinor: 8_000, issuedMinor: 8_000 },
        // APPROVED advance -> R += 25_000
        { status: AdvanceStatus.APPROVED, requestedMinor: 25_000, issuedMinor: null },
        // ISSUED advances -> A += 30_000 + 30_000
        { status: AdvanceStatus.ISSUED, requestedMinor: 30_000, issuedMinor: 30_000 },
        { status: AdvanceStatus.ISSUED, requestedMinor: 30_000, issuedMinor: 30_000 },
      ]
    );

    expect(buckets).toEqual({
      reservedMinor: 52_000n, // 12_000 + 15_000 + 0 + 25_000
      spentMinor: 50_000n,
      advanceMinor: 60_000n, // 30_000 + 30_000
    });
  });

  it('compares BigInt ledger buckets cleanly beyond 32-bit INT4 max and reports exact drift deltas', () => {
    const meta = {
      budgetId: 'bud-1',
      projectId: 'proj-1',
      projectCode: 'ROSDC',
      branch: Branch.CLUJ_NAPOCA,
      periodStart: '2026-01-01',
      periodEnd: '2026-12-31',
    };

    // Exact match beyond 32-bit INT4 max (3,000,000,000 bani = 30M RON)
    expect(
      compareBudgetLedgerBuckets(
        meta,
        { reservedMinor: 3_000_000_000n, spentMinor: 2_500_000_000n, advanceMinor: 500_000n },
        { reservedMinor: 3_000_000_000n, spentMinor: 2_500_000_000n, advanceMinor: 500_000n }
      )
    ).toBeNull();

    // Drift detected in R (+500), S (-1000), A (+250)
    const mismatch = compareBudgetLedgerBuckets(
      meta,
      { reservedMinor: 10_000n, spentMinor: 20_000n, advanceMinor: 5_000n },
      { reservedMinor: 10_500n, spentMinor: 19_000n, advanceMinor: 5_250n }
    );
    expect(mismatch).toEqual({
      ...meta,
      expected: { reservedMinor: 10_000, spentMinor: 20_000, advanceMinor: 5_000 },
      actual: { reservedMinor: 10_500, spentMinor: 19_000, advanceMinor: 5_250 },
      delta: { reservedMinor: 500, spentMinor: -1_000, advanceMinor: 250 },
    });
  });

  it('formats deterministic backfill idempotency keys and parses CLI arguments strictly', () => {
    expect(buildBackfillIdempotencyKey('exp-123', ExpenseStatus.PAID)).toBe(
      'backfill:expense:exp-123:PAID'
    );
    expect(buildBackfillIdempotencyKey('exp-456', ExpenseStatus.APPROVED)).toBe(
      'backfill:expense:exp-456:APPROVED'
    );

    expect(parseCliArgs(['--dry-run'])).toEqual({
      command: 'dry-run',
      actorId: undefined,
      currentBudgets: undefined,
      currentAdvances: undefined,
      targetBudgets: undefined,
      targetAdvances: undefined,
    });
    expect(parseCliArgs(['--apply', '--actor-id', 'user-fin-1'])).toMatchObject({
      command: 'apply',
      actorId: 'user-fin-1',
    });
    expect(
      parseCliArgs([
        '--check-flags',
        '--current-budgets=true',
        '--current-advances=true',
        '--target-budgets=false',
        '--target-advances=false',
      ])
    ).toEqual({
      command: 'check-flags',
      actorId: undefined,
      currentBudgets: true,
      currentAdvances: true,
      targetBudgets: false,
      targetAdvances: false,
    });

    expect(() => parseCliArgs(['--dry-run', '--apply'])).toThrow(/Conflicting commands/);
    expect(() => parseCliArgs([])).toThrow(/Missing required mode/);
    expect(() => parseCliArgs(['--check-flags', '--target-budgets=maybe'])).toThrow(
      /Invalid boolean value/
    );
  });
});
