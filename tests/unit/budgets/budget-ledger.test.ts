import { Branch, BudgetEntryKind, BudgetEntrySourceType } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import {
  computeBudgetImpactProjection,
  getTodayBucharestIso,
} from '@/modules/budgets/budget-impact.service';
import {
  assertValidMinorDelta,
  assertValidNonNegativeMinorAmount,
  assertValidPositiveMinorAmount,
  assertValidSourceVersion,
  buildAdvanceFullReturnIdempotencyKey,
  buildAdvanceIssueIdempotencyKey,
  buildAdvanceReleaseIdempotencyKey,
  buildAdvanceReserveIdempotencyKey,
  buildExpenseReleaseIdempotencyKey,
  buildExpenseReserveIdempotencyKey,
  buildExpenseSpendIdempotencyKey,
  computeLinkedExpenseNetDeltaMinor,
  parseBigIntSumToSafeMinor,
  postBudgetEntryIdempotent,
} from '@/modules/budgets/budget-ledger.service';
import { P2_CANONICAL_LOCK_ORDER } from '@/modules/budgets/budget-locks';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import {
  P2_BUDGET_POLICY_MODE,
  P2_MAX_BUDGET_LIMIT_MINOR,
  P2_NOT_CONFIGURED_STATUS,
} from '@/shared/contracts/p2-contracts';
import { computeBudgetBalance } from '@/shared/dto/budget-dto';

describe('P2-04 Budget Ledger Unit Tests (#96, ADR-0005)', () => {
  describe('B - R - S - A integer math & threshold boundaries', () => {
    it('evaluates canonical B - R - S - A balances without clamping negative availability', () => {
      // Canonical ADR-0005 §5.1 proof: B=1000, A=300, R=150, S=0 => avail=550
      const afterApprove = computeBudgetBalance({
        limitMinor: 100_000,
        reservedMinor: 15_000,
        spentMinor: 0,
        advanceMinor: 30_000,
      });
      expect(afterApprove.committedTotalMinor).toBe(45_000);
      expect(afterApprove.availableMinor).toBe(55_000);
      expect(afterApprove.utilizationPercent).toBe(45);
      expect(afterApprove.crossedThresholds).toEqual([]);
      expect(afterApprove.healthStatus).toBe('OK');

      // After settlement: A=0, R=0, S=450 => avail=550 (unchanged)
      const afterSettle = computeBudgetBalance({
        limitMinor: 100_000,
        reservedMinor: 0,
        spentMinor: 45_000,
        advanceMinor: 0,
      });
      expect(afterSettle.committedTotalMinor).toBe(45_000);
      expect(afterSettle.availableMinor).toBe(55_000);
      expect(afterSettle.healthStatus).toBe('OK');

      // Honest negative availability (< 0), never clamped to 0
      const overspent = computeBudgetBalance({
        limitMinor: 100_000,
        reservedMinor: 40_000,
        spentMinor: 70_000,
        advanceMinor: 15_000,
      });
      expect(overspent.committedTotalMinor).toBe(125_000);
      expect(overspent.availableMinor).toBe(-25_000);
      expect(overspent.utilizationPercent).toBe(125);
      expect(overspent.crossedThresholds).toEqual([80, 90, 100]);
      expect(overspent.healthStatus).toBe('EXCEEDED');
    });

    it('hits exact threshold boundaries at 79%, 80%, 90%, 100%, and < 0 available', () => {
      const at79 = computeBudgetBalance({
        limitMinor: 100_000,
        reservedMinor: 79_000,
        spentMinor: 0,
        advanceMinor: 0,
      });
      expect(at79.utilizationPercent).toBe(79);
      expect(at79.crossedThresholds).toEqual([]);
      expect(at79.healthStatus).toBe('OK');
      expect(at79.availableMinor).toBe(21_000);

      // 79.99% (79_999 / 100_000) stays strictly below 80% threshold using BigInt exact compare
      const at7999 = computeBudgetBalance({
        limitMinor: 100_000,
        reservedMinor: 79_999,
        spentMinor: 0,
        advanceMinor: 0,
      });
      expect(at7999.utilizationPercent).toBe(79);
      expect(at7999.crossedThresholds).toEqual([]);
      expect(at7999.healthStatus).toBe('OK');

      const at80 = computeBudgetBalance({
        limitMinor: 100_000,
        reservedMinor: 80_000,
        spentMinor: 0,
        advanceMinor: 0,
      });
      expect(at80.utilizationPercent).toBe(80);
      expect(at80.crossedThresholds).toEqual([80]);
      expect(at80.healthStatus).toBe('WARNING');

      const at90 = computeBudgetBalance({
        limitMinor: 100_000,
        reservedMinor: 50_000,
        spentMinor: 40_000,
        advanceMinor: 0,
      });
      expect(at90.utilizationPercent).toBe(90);
      expect(at90.crossedThresholds).toEqual([80, 90]);
      expect(at90.healthStatus).toBe('WARNING');

      const at100 = computeBudgetBalance({
        limitMinor: 100_000,
        reservedMinor: 0,
        spentMinor: 100_000,
        advanceMinor: 0,
      });
      expect(at100.availableMinor).toBe(0);
      expect(at100.utilizationPercent).toBe(100);
      expect(at100.crossedThresholds).toEqual([80, 90, 100]);
      expect(at100.healthStatus).toBe('WARNING');

      const belowZero = computeBudgetBalance({
        limitMinor: 100_000,
        reservedMinor: 1,
        spentMinor: 100_000,
        advanceMinor: 0,
      });
      expect(belowZero.availableMinor).toBe(-1);
      expect(belowZero.utilizationPercent).toBe(100);
      expect(belowZero.crossedThresholds).toEqual([80, 90, 100]);
      expect(belowZero.healthStatus).toBe('EXCEEDED');
    });

    it('distinguishes explicit 0 RON limit from NOT_CONFIGURED impact semantics', () => {
      const zeroLimitZeroCommit = computeBudgetBalance({
        limitMinor: 0,
        reservedMinor: 0,
        spentMinor: 0,
        advanceMinor: 0,
      });
      expect(zeroLimitZeroCommit.limitMinor).toBe(0);
      expect(zeroLimitZeroCommit.availableMinor).toBe(0);
      expect(zeroLimitZeroCommit.utilizationPercent).toBeNull();
      expect(zeroLimitZeroCommit.crossedThresholds).toEqual([]);
      expect(zeroLimitZeroCommit.healthStatus).toBe('OK');

      // Projecting +1 ban onto a configured 0 RON budget triggers WARN_ONLY overspend & justification
      const projectedOnZeroLimit = computeBudgetImpactProjection(zeroLimitZeroCommit, 1);
      expect(projectedOnZeroLimit.projected.availableMinor).toBe(-1);
      expect(projectedOnZeroLimit.projected.healthStatus).toBe('EXCEEDED');
      expect(projectedOnZeroLimit.wouldOverspend).toBe(true);
      expect(projectedOnZeroLimit.requiresOverspendJustification).toBe(true);

      // Projecting 0 delta onto an already-overspent budget keeps wouldOverspend=true but requiresOverspendJustification=false
      const alreadyOverspent = computeBudgetBalance({
        limitMinor: 10_000,
        reservedMinor: 12_000,
        spentMinor: 0,
        advanceMinor: 0,
      });
      const zeroDeltaOnOverspent = computeBudgetImpactProjection(alreadyOverspent, 0);
      expect(zeroDeltaOnOverspent.projected.availableMinor).toBe(-2_000);
      expect(zeroDeltaOnOverspent.wouldOverspend).toBe(true);
      expect(zeroDeltaOnOverspent.requiresOverspendJustification).toBe(false);

      // Contract constants remain WARN_ONLY and NOT_CONFIGURED
      expect(P2_BUDGET_POLICY_MODE).toBe('WARN_ONLY');
      expect(P2_NOT_CONFIGURED_STATUS).toBe('NOT_CONFIGURED');
    });
  });

  describe('BigInt & INT4 integer overflow guards', () => {
    it('rejects floats, NaN, Infinity, and INT4/P2 limit overflows with 400 VALIDATION_ERROR', () => {
      const invalidDeltas = [
        10.5,
        -0.01,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        P2_MAX_BUDGET_LIMIT_MINOR + 1,
        -(P2_MAX_BUDGET_LIMIT_MINOR + 1),
        2_147_483_648,
        -2_147_483_649,
      ];

      for (const value of invalidDeltas) {
        try {
          assertValidMinorDelta(value, 'reservedDeltaMinor');
          expect.unreachable(`Expected VALIDATION_ERROR for ${String(value)}`);
        } catch (err) {
          expect(err).toBeInstanceOf(AppError);
          expect((err as AppError).status).toBe(400);
          expect((err as AppError).code).toBe(ERROR_CODES.VALIDATION_ERROR);
        }
      }

      expect(assertValidMinorDelta(0, 'reservedDeltaMinor')).toBe(0);
      expect(assertValidMinorDelta(P2_MAX_BUDGET_LIMIT_MINOR, 'reservedDeltaMinor')).toBe(
        P2_MAX_BUDGET_LIMIT_MINOR
      );
      expect(assertValidMinorDelta(-P2_MAX_BUDGET_LIMIT_MINOR, 'reservedDeltaMinor')).toBe(
        -P2_MAX_BUDGET_LIMIT_MINOR
      );

      expect(() => assertValidPositiveMinorAmount(0, 'amount')).toThrow(AppError);
      expect(() => assertValidPositiveMinorAmount(-5, 'amount')).toThrow(AppError);
      expect(() => assertValidNonNegativeMinorAmount(-1, 'amount')).toThrow(AppError);
      expect(() => assertValidSourceVersion(0)).toThrow(AppError);
      expect(() => assertValidSourceVersion(1.5)).toThrow(AppError);
    });

    it('validates PostgreSQL BigInt SUM aggregates against MAX_SAFE_INTEGER / MIN_SAFE_INTEGER', () => {
      expect(parseBigIntSumToSafeMinor(null, 'reservedMinor')).toBe(0);
      expect(parseBigIntSumToSafeMinor(undefined, 'reservedMinor')).toBe(0);
      expect(parseBigIntSumToSafeMinor(45_000n, 'reservedMinor')).toBe(45_000);
      expect(parseBigIntSumToSafeMinor('-15000', 'reservedMinor')).toBe(-15_000);
      expect(parseBigIntSumToSafeMinor(BigInt(Number.MAX_SAFE_INTEGER), 'reservedMinor')).toBe(
        Number.MAX_SAFE_INTEGER
      );

      const overflowCases: Array<bigint | string | number> = [
        BigInt(Number.MAX_SAFE_INTEGER) + 1n,
        BigInt(Number.MIN_SAFE_INTEGER) - 1n,
        '99999999999999999999999999',
        '12.34',
        12.5,
      ];

      for (const raw of overflowCases) {
        try {
          parseBigIntSumToSafeMinor(raw, 'reservedMinor');
          expect.unreachable(`Expected overflow AppError for ${String(raw)}`);
        } catch (err) {
          expect(err).toBeInstanceOf(AppError);
          expect((err as AppError).status).toBe(400);
          expect((err as AppError).code).toBe(ERROR_CODES.VALIDATION_ERROR);
        }
      }
    });

    it('rejects non-integer deltas in postBudgetEntryIdempotent before touching the database', async () => {
      const dummyTx = {} as Parameters<typeof postBudgetEntryIdempotent>[0];
      await expect(
        postBudgetEntryIdempotent(dummyTx, {
          budgetId: 'bud-1',
          sourceType: BudgetEntrySourceType.EXPENSE,
          sourceId: 'exp-1',
          sourceVersion: 1,
          kind: BudgetEntryKind.RESERVE,
          reservedDeltaMinor: 123.45,
          idempotencyKey: 'expense:exp-1:v1:approve:reserve',
          actorId: 'actor-1',
        })
      ).rejects.toMatchObject({
        status: 400,
        code: ERROR_CODES.VALIDATION_ERROR,
      });

      await expect(
        postBudgetEntryIdempotent(dummyTx, {
          budgetId: 'bud-1',
          sourceType: BudgetEntrySourceType.EXPENSE,
          sourceId: 'exp-1',
          sourceVersion: 1,
          kind: BudgetEntryKind.RESERVE,
          reservedDeltaMinor: P2_MAX_BUDGET_LIMIT_MINOR + 1,
          idempotencyKey: 'expense:exp-1:v1:approve:reserve',
          actorId: 'actor-1',
        })
      ).rejects.toMatchObject({
        status: 400,
        code: ERROR_CODES.VALIDATION_ERROR,
      });
    });
  });

  describe('Linked-advance net delta max(E - A, 0)', () => {
    it('returns full E when no advance is linked, and max(E - A, 0) when linked', () => {
      expect(computeLinkedExpenseNetDeltaMinor(45_000, null)).toBe(45_000);
      expect(computeLinkedExpenseNetDeltaMinor(45_000, undefined)).toBe(45_000);

      // Scenario 1: E > A => additional reservation is E - A
      expect(computeLinkedExpenseNetDeltaMinor(45_000, 30_000)).toBe(15_000);
      expect(computeLinkedExpenseNetDeltaMinor(65_000, 50_000)).toBe(15_000);

      // Scenario 2: E == A => additional reservation is 0
      expect(computeLinkedExpenseNetDeltaMinor(50_000, 50_000)).toBe(0);

      // Scenario 3: E < A => additional reservation is 0 (never negative)
      expect(computeLinkedExpenseNetDeltaMinor(35_000, 50_000)).toBe(0);
    });
  });

  describe('Deterministic idempotency keys, lock order & Bucharest date', () => {
    it('derives stable unique keys per entity, version, and transition', () => {
      expect(buildExpenseReserveIdempotencyKey('exp-1', 1)).toBe(
        'expense:exp-1:v1:approve:reserve'
      );
      expect(buildExpenseReleaseIdempotencyKey('exp-1', 1)).toBe('expense:exp-1:v1:reject:release');
      expect(buildExpenseSpendIdempotencyKey('exp-1', 2)).toBe('expense:exp-1:v2:pay:spend');

      expect(buildAdvanceReserveIdempotencyKey('adv-1', 2)).toBe(
        'advance:adv-1:v2:approve:reserve'
      );
      expect(buildAdvanceReleaseIdempotencyKey('adv-1', 3)).toBe('advance:adv-1:v3:reject:release');
      expect(buildAdvanceIssueIdempotencyKey('adv-1', 3)).toBe(
        'advance:adv-1:v3:issue:advance_issue'
      );
      expect(buildAdvanceFullReturnIdempotencyKey('adv-1', 4)).toBe(
        'advance:adv-1:v4:full_return:advance_settle'
      );

      // Distinct keys across resubmission versions prevent collision while retries match identically
      expect(buildExpenseReserveIdempotencyKey('exp-1', 1)).not.toBe(
        buildExpenseReserveIdempotencyKey('exp-1', 2)
      );
      expect(() => buildExpenseReserveIdempotencyKey('   ', 1)).toThrow(AppError);
      expect(() => buildExpenseReserveIdempotencyKey('exp-1', 0)).toThrow(AppError);
    });

    it('preserves canonical lock order and formats Europe/Bucharest calendar day across UTC midnight', () => {
      expect(P2_CANONICAL_LOCK_ORDER).toEqual(['Project', 'ProjectBudget', 'Advance', 'Expense']);
      // 2026-12-31 22:30:00Z is already 2027-01-01 00:30:00+02:00 in Europe/Bucharest
      expect(getTodayBucharestIso(new Date('2026-12-31T22:30:00.000Z'))).toBe('2027-01-01');
      // 2026-07-01 20:30:00Z is 2026-07-01 23:30:00+03:00 in Europe/Bucharest
      expect(getTodayBucharestIso(new Date('2026-07-01T20:30:00.000Z'))).toBe('2026-07-01');
      expect(Branch.CLUJ_NAPOCA).toBe('CLUJ_NAPOCA');
    });
  });
});
