import { Branch, Role, type PrismaClient } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import type { AuditService } from '@/modules/audit/audit.service';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import {
  buildNotConfiguredBudgetSummary,
  consolidateBudgetsForViewer,
  consolidateProjectBudgets,
} from '@/modules/budgets/budget-consolidation.service';
import {
  BudgetService,
  type BudgetBalanceAggregates,
  type BudgetBalanceReader,
} from '@/modules/budgets/budget.service';
import { AppError, ERROR_CODES, P2_ERROR_CODES } from '@/shared/contracts/errors';
import { toBudgetDto, type BudgetDto } from '@/shared/dto/budget-dto';

const SYNTHETIC_IBAN = 'RO00TEST0000000000001234';
const ENABLED_ENV = { PROJECT_BUDGETS_ENABLED: 'true' } as const;
const DISABLED_ENV = { PROJECT_BUDGETS_ENABLED: 'false' } as const;

function makeViewer(
  id: string,
  roles: ReadonlyArray<{ readonly role: Role; readonly branch: Branch | null }>,
  userBranch: Branch | null = Branch.CLUJ_NAPOCA
): AuthenticatedViewer {
  return {
    id,
    email: `${id}@example.com`,
    name: `Demo ${id}`,
    birthDate: null,
    branch: userBranch,
    syntheticParentalConsentRecorded: false,
    roles,
  };
}

function makeBudgetDto(overrides: {
  id: string;
  projectId?: string;
  projectCode?: string;
  projectName?: string;
  branch: Branch;
  limitMinor: number;
  reservedMinor?: number;
  spentMinor?: number;
  advanceMinor?: number;
}): BudgetDto {
  const now = new Date('2026-12-12T10:00:00.000Z');
  return toBudgetDto(
    {
      id: overrides.id,
      projectId: overrides.projectId ?? 'proj-rosdc',
      branch: overrides.branch,
      periodStart: new Date('2026-01-01T00:00:00.000Z'),
      periodEnd: new Date('2026-12-31T00:00:00.000Z'),
      limitMinor: overrides.limitMinor,
      authorizationRef: 'BD-2026-01',
      createdById: 'fin-global',
      version: 1,
      createdAt: now,
      updatedAt: now,
      project: {
        id: overrides.projectId ?? 'proj-rosdc',
        code: overrides.projectCode ?? 'ROSDC',
        name: overrides.projectName ?? 'ROSDC Demo',
      },
    },
    {
      reservedMinor: overrides.reservedMinor ?? 0,
      spentMinor: overrides.spentMinor ?? 0,
      advanceMinor: overrides.advanceMinor ?? 0,
    }
  );
}

const volunteerCluj = makeViewer('vol-cj', [{ role: Role.VOLUNTAR, branch: Branch.CLUJ_NAPOCA }]);
const participant = makeViewer('part-cj', [{ role: Role.PARTICIPANT, branch: Branch.CLUJ_NAPOCA }]);
const coordCluj = makeViewer('coord-cj', [
  { role: Role.COORDONATOR_FILIALA, branch: Branch.CLUJ_NAPOCA },
]);
const coordTimisoara = makeViewer(
  'coord-tm',
  [{ role: Role.COORDONATOR_FILIALA, branch: Branch.TIMISOARA }],
  Branch.CLUJ_NAPOCA // E15: User.branch MUST NEVER grant Cluj access
);
const finCluj = makeViewer('fin-cj', [{ role: Role.FINANCIAR, branch: Branch.CLUJ_NAPOCA }]);
const finGlobal = makeViewer('fin-global', [{ role: Role.FINANCIAR, branch: null }]);
const adminGlobal = makeViewer('admin-global', [{ role: Role.ADMIN, branch: null }]);

async function expectAppError(
  promise: Promise<unknown>,
  status: number,
  code: string
): Promise<AppError> {
  try {
    await promise;
    expect.unreachable(`Expected AppError ${status} ${code}`);
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    const appErr = err as AppError;
    expect(appErr.status).toBe(status);
    expect(appErr.code).toBe(code);
    return appErr;
  }
}

describe('P2-03 BudgetService Unit Tests — Feature Flag & RBAC Matrix (#19)', () => {
  it('blocks every BudgetService operation with 403 FEATURE_DISABLED when PROJECT_BUDGETS_ENABLED=false', async () => {
    const db = {} as PrismaClient;
    const service = new BudgetService({ db, env: DISABLED_ENV });

    await expectAppError(service.listProjects(), 403, ERROR_CODES.FEATURE_DISABLED);
    await expectAppError(
      service.list(finGlobal, { page: 1, pageSize: 25 }),
      403,
      ERROR_CODES.FEATURE_DISABLED
    );
    await expectAppError(service.get(finGlobal, 'bud-1'), 403, ERROR_CODES.FEATURE_DISABLED);
    await expectAppError(service.create(finGlobal, {}), 403, ERROR_CODES.FEATURE_DISABLED);
    await expectAppError(service.update(finGlobal, 'bud-1', {}), 403, ERROR_CODES.FEATURE_DISABLED);
  });

  it('enforces RBAC matrix on list/get/create/update (FINANCIAR manage, ADMIN/COORD read-only, VOLUNTAR denied)', async () => {
    const findUnique = vi.fn().mockResolvedValue({
      id: 'bud-buc',
      projectId: 'proj-1',
      branch: Branch.BUCURESTI,
      periodStart: new Date('2026-01-01T00:00:00.000Z'),
      periodEnd: new Date('2026-12-31T00:00:00.000Z'),
      limitMinor: 100_000,
      authorizationRef: null,
      createdById: finGlobal.id,
      version: 1,
      createdAt: new Date('2026-12-12T10:00:00.000Z'),
      updatedAt: new Date('2026-12-12T10:00:00.000Z'),
      project: { id: 'proj-1', code: 'ROSDC', name: 'ROSDC', active: true },
      allocationEvents: [],
    });
    const db = {
      projectBudget: { findUnique },
    } as unknown as PrismaClient;
    const balanceReader: BudgetBalanceReader = {
      getBalances: vi.fn().mockResolvedValue(new Map()),
    };
    const service = new BudgetService({ db, balanceReader, env: ENABLED_ENV });

    // VOLUNTAR & PARTICIPANT cannot list or get budgets
    await expectAppError(
      service.list(volunteerCluj, { page: 1, pageSize: 25 }),
      403,
      ERROR_CODES.FORBIDDEN
    );
    await expectAppError(
      service.list(participant, { page: 1, pageSize: 25 }),
      403,
      ERROR_CODES.FORBIDDEN
    );
    await expectAppError(service.get(volunteerCluj, 'bud-buc'), 403, ERROR_CODES.FORBIDDEN);

    // Out-of-scope branch query -> 403 BRANCH_NOT_ALLOWED (including E15 User.branch non-grant)
    await expectAppError(
      service.list(coordCluj, { branch: Branch.BUCURESTI, page: 1, pageSize: 25 }),
      403,
      ERROR_CODES.BRANCH_NOT_ALLOWED
    );
    await expectAppError(
      service.list(coordTimisoara, { branch: Branch.CLUJ_NAPOCA, page: 1, pageSize: 25 }),
      403,
      ERROR_CODES.BRANCH_NOT_ALLOWED
    );

    // Out-of-scope get -> 404 RESOURCE_NOT_FOUND; global ADMIN -> allowed
    await expectAppError(service.get(coordCluj, 'bud-buc'), 404, ERROR_CODES.RESOURCE_NOT_FOUND);
    await expectAppError(service.get(finCluj, 'bud-buc'), 404, ERROR_CODES.RESOURCE_NOT_FOUND);
    const adminBudget = await service.get(adminGlobal, 'bud-buc');
    expect(adminBudget.id).toBe('bud-buc');

    // create: ADMIN, COORDONATOR_FILIALA, VOLUNTAR -> 403 FORBIDDEN (even with invalid payload!)
    for (const nonFin of [adminGlobal, coordCluj, volunteerCluj]) {
      await expectAppError(service.create(nonFin, { invalid: true }), 403, ERROR_CODES.FORBIDDEN);
      await expectAppError(
        service.update(nonFin, 'bud-buc', { invalid: true }),
        403,
        ERROR_CODES.FORBIDDEN
      );
    }

    // create: out-of-scope FINANCIAR -> 403 BRANCH_NOT_ALLOWED BEFORE Zod validation
    await expectAppError(
      service.create(finCluj, { branch: Branch.BUCURESTI, reason: 'x' }),
      403,
      ERROR_CODES.BRANCH_NOT_ALLOWED
    );

    // update: out-of-scope FINANCIAR -> 404 RESOURCE_NOT_FOUND BEFORE Zod validation
    await expectAppError(
      service.update(finCluj, 'bud-buc', { invalid: true }),
      404,
      ERROR_CODES.RESOURCE_NOT_FOUND
    );

    // create: in-scope FINANCIAR with IBAN in reason -> 400 SENSITIVE_DATA_FORBIDDEN_IN_TEXT
    await expectAppError(
      service.create(finCluj, {
        projectCode: 'ROSDC',
        branch: Branch.CLUJ_NAPOCA,
        periodStart: '2026-01-01',
        periodEnd: '2026-12-31',
        limitMinor: 50_000,
        reason: `Alocare cont ${SYNTHETIC_IBAN}`,
      }),
      400,
      ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT
    );
  });
});

describe('P2-03 BudgetService Unit Tests — NOT_CONFIGURED vs 0 & National Consolidation (#19)', () => {
  it('returns explicit NOT_CONFIGURED (balance: null) when no budget exists, distinct from a configured 0 RON budget', async () => {
    const projectMeta = { id: 'proj-rosdc', code: 'ROSDC', name: 'ROSDC Demo', active: true };
    const txEmpty = {
      projectBudget: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      project: {
        findUnique: vi.fn().mockResolvedValue(projectMeta),
      },
    };
    const dbEmpty = {
      $transaction: vi.fn((cb: (tx: typeof txEmpty) => Promise<unknown>) => cb(txEmpty)),
    } as unknown as PrismaClient;
    const balanceReader: BudgetBalanceReader = {
      getBalances: vi.fn().mockResolvedValue(new Map()),
    };
    const emptyService = new BudgetService({ db: dbEmpty, balanceReader, env: ENABLED_ENV });

    const notConfigured = await emptyService.list(coordCluj, {
      projectCode: 'ROSDC',
      includeConsolidated: true,
      page: 1,
      pageSize: 25,
    });
    expect(notConfigured.status).toBe('NOT_CONFIGURED');
    expect(notConfigured.budgets).toEqual([]);
    expect(notConfigured.total).toBe(0);
    expect(notConfigured.summary).toMatchObject({
      status: 'NOT_CONFIGURED',
      projectCode: 'ROSDC',
      projectName: 'ROSDC Demo',
      budgetCount: 0,
      includedBranches: [],
      balance: null,
    });
    expect(notConfigured.consolidated).toHaveLength(1);
    expect(notConfigured.consolidated?.[0]?.balance).toBeNull();

    // Now test a configured 0 RON budget (limitMinor === 0)
    const now = new Date('2026-12-12T10:00:00.000Z');
    const txZero = {
      projectBudget: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'bud-zero',
            projectId: 'proj-rosdc',
            branch: Branch.CLUJ_NAPOCA,
            periodStart: new Date('2026-01-01T00:00:00.000Z'),
            periodEnd: new Date('2026-12-31T00:00:00.000Z'),
            limitMinor: 0,
            authorizationRef: null,
            createdById: finGlobal.id,
            version: 1,
            createdAt: now,
            updatedAt: now,
            project: projectMeta,
          },
        ]),
      },
      project: {
        findUnique: vi.fn().mockResolvedValue(projectMeta),
      },
    };
    const dbZero = {
      $transaction: vi.fn((cb: (tx: typeof txZero) => Promise<unknown>) => cb(txZero)),
    } as unknown as PrismaClient;
    const zeroService = new BudgetService({ db: dbZero, balanceReader, env: ENABLED_ENV });

    const zeroConfigured = await zeroService.list(coordCluj, {
      projectCode: 'ROSDC',
      page: 1,
      pageSize: 25,
    });
    expect(zeroConfigured.status).toBe('CONFIGURED');
    expect(zeroConfigured.budgets).toHaveLength(1);
    expect(zeroConfigured.summary?.status).toBe('CONFIGURED');
    expect(zeroConfigured.summary?.balance).toEqual({
      limitMinor: 0,
      reservedMinor: 0,
      spentMinor: 0,
      advanceMinor: 0,
      committedTotalMinor: 0,
      availableMinor: 0,
      utilizationPercent: null,
      crossedThresholds: [],
      healthStatus: 'OK',
    });
  });

  it('consolidates partial branch coverage strictly within viewer scope and never fabricates a national pool', () => {
    const clujBudget = makeBudgetDto({
      id: 'bud-cj',
      branch: Branch.CLUJ_NAPOCA,
      limitMinor: 100_000,
      reservedMinor: 20_000,
      spentMinor: 10_000,
      advanceMinor: 5_000,
    });
    const bucBudget = makeBudgetDto({
      id: 'bud-buc',
      branch: Branch.BUCURESTI,
      limitMinor: 200_000,
      reservedMinor: 0,
      spentMinor: 150_000,
      advanceMinor: 75_000, // Overspent in Bucharest by -25,000
    });
    const fastExpoBuc = makeBudgetDto({
      id: 'bud-fast-buc',
      projectId: 'proj-fast',
      projectCode: 'FAST_EXPO',
      projectName: 'FAST Expo',
      branch: Branch.BUCURESTI,
      limitMinor: 50_000,
      spentMinor: 60_000, // Overspent by -10,000
    });

    const allBudgets = [clujBudget, bucBudget, fastExpoBuc];

    // 1. Global ADMIN sees partial coverage (BUCURESTI + CLUJ_NAPOCA only; TIMISOARA/PITESTI/BUZAU absent)
    const [globalRosdc] = consolidateBudgetsForViewer(adminGlobal, allBudgets, {
      projectCode: 'ROSDC',
    });
    expect(globalRosdc).toMatchObject({
      status: 'CONFIGURED',
      projectCode: 'ROSDC',
      branch: null,
      isConsolidated: true,
      includedBranches: [Branch.BUCURESTI, Branch.CLUJ_NAPOCA],
      budgetCount: 2,
      balance: {
        limitMinor: 300_000,
        reservedMinor: 20_000,
        spentMinor: 160_000,
        advanceMinor: 80_000,
        committedTotalMinor: 260_000,
        availableMinor: 40_000,
        utilizationPercent: 86,
        crossedThresholds: [80],
        healthStatus: 'WARNING',
      },
    });

    // 2. Scoped Cluj coordinator sees ONLY Cluj (Bucharest excluded even though present in input!)
    const [clujRosdc] = consolidateBudgetsForViewer(coordCluj, allBudgets, {
      projectCode: 'ROSDC',
    });
    expect(clujRosdc).toMatchObject({
      status: 'CONFIGURED',
      includedBranches: [Branch.CLUJ_NAPOCA],
      budgetCount: 1,
      balance: {
        limitMinor: 100_000,
        reservedMinor: 20_000,
        spentMinor: 10_000,
        advanceMinor: 5_000,
        committedTotalMinor: 35_000,
        availableMinor: 65_000,
        utilizationPercent: 35,
        crossedThresholds: [],
        healthStatus: 'OK',
      },
    });

    // 3. Scoped Timisoara coordinator (unconfigured branch) gets NOT_CONFIGURED, never 0 RON
    const [tmRosdc] = consolidateBudgetsForViewer(coordTimisoara, allBudgets, {
      projectCode: 'ROSDC',
    });
    expect(tmRosdc).toEqual(
      buildNotConfiguredBudgetSummary({
        projectCode: 'ROSDC',
      })
    );
    expect(tmRosdc?.balance).toBeNull();

    // 4. Multi-project rollup for global FINANCIAR preserves honest negative availability on FAST_EXPO
    const multiProject = consolidateBudgetsForViewer(finGlobal, allBudgets);
    expect(multiProject.map((s) => s.projectCode)).toEqual(['FAST_EXPO', 'ROSDC']);
    expect(multiProject[0]?.balance?.availableMinor).toBe(-10_000);
    expect(multiProject[0]?.balance?.healthStatus).toBe('EXCEEDED');

    // 5. Direct single-branch filter sets isConsolidated=false and branch=CLUJ_NAPOCA
    const singleBranch = consolidateProjectBudgets({
      projectCode: 'ROSDC',
      budgets: allBudgets,
      allowedBranches: [Branch.BUCURESTI, Branch.CLUJ_NAPOCA],
      requestedBranch: Branch.CLUJ_NAPOCA,
    });
    expect(singleBranch.isConsolidated).toBe(false);
    expect(singleBranch.branch).toBe(Branch.CLUJ_NAPOCA);
    expect(singleBranch.includedBranches).toEqual([Branch.CLUJ_NAPOCA]);
  });
});

describe('P2-03 BudgetService Unit Tests — Downward Allocation Warning Guard & Optimistic Locking (#19)', () => {
  function createUpdateHarness(aggregates: BudgetBalanceAggregates, currentVersion = 2) {
    const now = new Date('2026-12-12T10:00:00.000Z');
    const lockedRow = {
      id: 'bud-1',
      projectId: 'proj-1',
      branch: Branch.CLUJ_NAPOCA,
      periodStart: new Date('2026-01-01T00:00:00.000Z'),
      periodEnd: new Date('2026-12-31T00:00:00.000Z'),
      limitMinor: 100_000,
      authorizationRef: 'BD-INIT',
      version: currentVersion,
    };

    const projectBudgetUpdate = vi.fn().mockImplementation(async ({ data }) => ({
      ...lockedRow,
      ...data,
      limitMinor: data.limitMinor ?? lockedRow.limitMinor,
      periodStart: data.periodStart ?? lockedRow.periodStart,
      periodEnd: data.periodEnd ?? lockedRow.periodEnd,
      authorizationRef:
        data.authorizationRef !== undefined ? data.authorizationRef : lockedRow.authorizationRef,
      version: lockedRow.version + 1,
      createdById: finCluj.id,
      createdAt: now,
      updatedAt: now,
      project: { id: 'proj-1', code: 'ROSDC', name: 'ROSDC', active: true },
    }));

    const allocationCreate = vi.fn().mockResolvedValue({ id: 'evt-2' });
    const auditLog = vi.fn().mockResolvedValue(undefined);
    const audit: AuditService = { log: auditLog };

    const tx = {
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([{ id: 'proj-1' }])
        .mockResolvedValueOnce([lockedRow]),
      projectBudget: {
        update: projectBudgetUpdate,
        findUniqueOrThrow: vi.fn().mockImplementation(async () => ({
          ...lockedRow,
          limitMinor:
            projectBudgetUpdate.mock.calls[0]?.[0]?.data?.limitMinor ?? lockedRow.limitMinor,
          version: lockedRow.version + 1,
          createdById: finCluj.id,
          createdAt: now,
          updatedAt: now,
          project: { id: 'proj-1', code: 'ROSDC', name: 'ROSDC', active: true },
          allocationEvents: [
            {
              id: 'evt-2',
              budgetId: 'bud-1',
              previousLimitMinor: lockedRow.limitMinor,
              newLimitMinor:
                projectBudgetUpdate.mock.calls[0]?.[0]?.data?.limitMinor ?? lockedRow.limitMinor,
              reason: 'Reducere justificată',
              authorizationRef: 'BD-REV-2',
              actorId: finCluj.id,
              createdAt: now,
              actor: { id: finCluj.id, name: finCluj.name },
            },
          ],
        })),
      },
      budgetAllocationEvent: {
        create: allocationCreate,
      },
    };

    const db = {
      projectBudget: {
        findUnique: vi.fn().mockResolvedValue({
          id: lockedRow.id,
          projectId: lockedRow.projectId,
          branch: lockedRow.branch,
        }),
      },
      $transaction: vi.fn((cb: (client: typeof tx) => Promise<unknown>) => cb(tx)),
    } as unknown as PrismaClient;

    const balanceReader: BudgetBalanceReader = {
      getBalances: vi.fn().mockResolvedValue(new Map([['bud-1', aggregates]])),
    };

    const service = new BudgetService({ db, audit, balanceReader, env: ENABLED_ENV });
    return { service, projectBudgetUpdate, allocationCreate, auditLog };
  }

  it('throws 409 ALLOCATION_REDUCTION_REASON_REQUIRED when new limitMinor < (R+S+A) without confirmBelowCommitments', async () => {
    // R=25_000, S=30_000, A=15_000 => committed = 70_000
    const { service, projectBudgetUpdate, allocationCreate, auditLog } = createUpdateHarness({
      reservedMinor: 25_000,
      spentMinor: 30_000,
      advanceMinor: 15_000,
    });

    const err = await expectAppError(
      service.update(finCluj, 'bud-1', {
        version: 2,
        limitMinor: 60_000,
        reason: 'Reducere buget trimestrial',
      }),
      409,
      P2_ERROR_CODES.ALLOCATION_REDUCTION_REASON_REQUIRED
    );
    expect(err.details).toMatchObject({
      requestedLimitMinor: 60_000,
      committedTotalMinor: 70_000,
    });
    expect(projectBudgetUpdate).not.toHaveBeenCalled();
    expect(allocationCreate).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('allows downward reduction below (R+S+A) when confirmBelowCommitments is true and preserves honest negative availability', async () => {
    const { service, projectBudgetUpdate, allocationCreate, auditLog } = createUpdateHarness({
      reservedMinor: 25_000,
      spentMinor: 30_000,
      advanceMinor: 15_000,
    });

    const updated = await service.update(finCluj, 'bud-1', {
      version: 2,
      limitMinor: 60_000,
      reason: 'Reducere aprobată de board',
      authorizationRef: 'BD-REV-2',
      confirmBelowCommitments: true,
    });

    expect(projectBudgetUpdate).toHaveBeenCalledTimes(1);
    expect(allocationCreate).toHaveBeenCalledTimes(1);
    expect(auditLog).toHaveBeenCalledTimes(1);
    expect(updated.version).toBe(3);
    expect(updated.limitMinor).toBe(60_000);
    expect(updated.balance.committedTotalMinor).toBe(70_000);
    expect(updated.balance.availableMinor).toBe(-10_000);
    expect(updated.balance.healthStatus).toBe('EXCEEDED');
  });

  it('does not block non-limit PATCHes (e.g. authorizationRef) on an already overspent budget', async () => {
    const { service, projectBudgetUpdate } = createUpdateHarness({
      reservedMinor: 0,
      spentMinor: 120_000,
      advanceMinor: 0,
    });

    const updated = await service.update(finCluj, 'bud-1', {
      version: 2,
      authorizationRef: 'BD-NOTE-2',
      reason: 'Actualizare referință autorizare',
    });

    expect(projectBudgetUpdate).toHaveBeenCalledTimes(1);
    expect(updated.version).toBe(3);
  });

  it('rejects stale version with 409 CONFLICT and inverted partial period with 400 VALIDATION_ERROR', async () => {
    const staleHarness = createUpdateHarness(
      { reservedMinor: 0, spentMinor: 0, advanceMinor: 0 },
      5
    );
    await expectAppError(
      staleHarness.service.update(finCluj, 'bud-1', {
        version: 4,
        limitMinor: 110_000,
        reason: 'Versiune veche',
      }),
      409,
      ERROR_CODES.CONFLICT
    );

    const invertedHarness = createUpdateHarness(
      { reservedMinor: 0, spentMinor: 0, advanceMinor: 0 },
      2
    );
    await expectAppError(
      invertedHarness.service.update(finCluj, 'bud-1', {
        version: 2,
        periodStart: '2027-01-01', // after existing periodEnd 2026-12-31
        reason: 'Perioadă invalidă',
      }),
      400,
      ERROR_CODES.VALIDATION_ERROR
    );
  });
});
