import { randomUUID } from 'node:crypto';
import { Branch, BudgetEntryKind, BudgetEntrySourceType, PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GET as getBudget, PATCH as patchBudget } from '@/app/api/budgets/[id]/route';
import { GET as listBudgets, POST as createBudget } from '@/app/api/budgets/route';
import { GET as listProjects } from '@/app/api/projects/route';
import type { AuditService } from '@/modules/audit/audit.service';
import { loadViewerById } from '@/modules/auth/session';
import {
  BudgetService,
  type BudgetListResult,
  type ProjectDto,
} from '@/modules/budgets/budget.service';
import { AppError, ERROR_CODES, P2_ERROR_CODES } from '@/shared/contracts/errors';
import type { BudgetDto } from '@/shared/dto/budget-dto';
import { SEED_IDS, runSeed } from '../../../prisma/seed';
import { loginAs } from '../expenses/helpers';

const describePg = process.env.DATABASE_URL?.trim() ? describe : describe.skip;

const run = `p203-${randomUUID().slice(0, 8)}`;
const runCode = run.toUpperCase().replace(/[^A-Z0-9_-]/g, '_');
const SYNTHETIC_IBAN = 'RO00TEST0000000000001234';

describePg('P2-03 Budget Management Service & API Integration (real PostgreSQL, #19)', () => {
  const client = new PrismaClient();
  const secondClient = new PrismaClient();
  let seq = 0;

  const createdProjectIds: string[] = [];
  const createdBudgetIds: string[] = [];
  const prevBudgetsFlag = process.env.PROJECT_BUDGETS_ENABLED;

  const nextId = (kind: string) => `${run}-${kind}-${++seq}`;
  const nextProjectCode = (suffix: string) => `${runCode}_${suffix}_${++seq}`.toUpperCase();

  async function createTestProject(options: { active?: boolean; suffix?: string } = {}) {
    const id = nextId('proj');
    const code = nextProjectCode(options.suffix ?? 'P');
    const project = await client.project.create({
      data: {
        id,
        code,
        name: `Proiect Test ${code}`,
        active: options.active ?? true,
      },
    });
    createdProjectIds.push(project.id);
    return project;
  }

  beforeAll(async () => {
    await runSeed(client);
  });

  beforeEach(() => {
    process.env.PROJECT_BUDGETS_ENABLED = 'true';
  });

  afterAll(async () => {
    if (prevBudgetsFlag === undefined) {
      delete process.env.PROJECT_BUDGETS_ENABLED;
    } else {
      process.env.PROJECT_BUDGETS_ENABLED = prevBudgetsFlag;
    }

    // Clean up ONLY rows created by this test suite (never truncate shared tables).
    const testBudgets =
      createdProjectIds.length > 0
        ? await client.projectBudget.findMany({
            where: {
              OR: [{ id: { in: createdBudgetIds } }, { projectId: { in: createdProjectIds } }],
            },
            select: { id: true },
          })
        : [];
    const allBudgetIds = [...new Set([...createdBudgetIds, ...testBudgets.map((b) => b.id)])];

    if (allBudgetIds.length > 0) {
      await client.auditLog.deleteMany({
        where: { entity: 'ProjectBudget', entityId: { in: allBudgetIds } },
      });
      await client.budgetEntry.deleteMany({
        where: { budgetId: { in: allBudgetIds } },
      });
      await client.budgetAllocationEvent.deleteMany({
        where: { budgetId: { in: allBudgetIds } },
      });
      await client.projectBudget.deleteMany({
        where: { id: { in: allBudgetIds } },
      });
    }

    if (createdProjectIds.length > 0) {
      await client.project.deleteMany({
        where: { id: { in: createdProjectIds } },
      });
    }

    await client.$disconnect();
    await secondClient.$disconnect();
  });

  it('enforces Route Handler order: 401 auth -> 403 CSRF -> 403 FEATURE_DISABLED -> RBAC -> E06 Zod', async () => {
    const finGlobal = await loginAs(SEED_IDS.users.financiarGlobal);

    // 1. Unauthenticated -> 401 UNAUTHENTICATED even when flag is disabled
    process.env.PROJECT_BUDGETS_ENABLED = 'false';
    const unauthRes = await listProjects(new Request('http://localhost:3000/api/projects'));
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get('cache-control')).toContain('no-store');
    expect(((await unauthRes.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.UNAUTHENTICATED
    );

    // 2. Missing CSRF on POST -> 403 CSRF_INVALID BEFORE FEATURE_DISABLED
    const noCsrfRes = await createBudget(
      new Request('http://localhost:3000/api/budgets', {
        method: 'POST',
        headers: finGlobal.jsonHeaders(false),
        body: JSON.stringify({}),
      })
    );
    expect(noCsrfRes.status).toBe(403);
    expect(((await noCsrfRes.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.CSRF_INVALID
    );

    // 3. Mismatched Origin -> 403 CSRF_ORIGIN_INVALID
    const badOriginRes = await createBudget(
      new Request('http://localhost:3000/api/budgets', {
        method: 'POST',
        headers: {
          ...finGlobal.jsonHeaders(true),
          origin: 'https://evil.example.com',
        },
        body: JSON.stringify({}),
      })
    );
    expect(badOriginRes.status).toBe(403);
    expect(((await badOriginRes.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.CSRF_ORIGIN_INVALID
    );

    // 4. Authenticated + valid CSRF with PROJECT_BUDGETS_ENABLED=false -> 403 FEATURE_DISABLED
    const flagOffProjects = await listProjects(
      new Request('http://localhost:3000/api/projects', {
        headers: { cookie: finGlobal.cookie },
      })
    );
    expect(flagOffProjects.status).toBe(403);
    expect(((await flagOffProjects.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.FEATURE_DISABLED
    );

    const flagOffPost = await createBudget(
      new Request('http://localhost:3000/api/budgets', {
        method: 'POST',
        headers: finGlobal.jsonHeaders(true),
        body: JSON.stringify({}),
      })
    );
    expect(flagOffPost.status).toBe(403);
    expect(((await flagOffPost.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.FEATURE_DISABLED
    );

    // 5. With flag enabled: E06 IBAN in reason -> 400 SENSITIVE_DATA_FORBIDDEN_IN_TEXT
    process.env.PROJECT_BUDGETS_ENABLED = 'true';
    const project = await createTestProject({ suffix: 'E06' });
    const ibanRes = await createBudget(
      new Request('http://localhost:3000/api/budgets', {
        method: 'POST',
        headers: finGlobal.jsonHeaders(true),
        body: JSON.stringify({
          projectCode: project.code,
          branch: Branch.CLUJ_NAPOCA,
          periodStart: '2026-01-01',
          periodEnd: '2026-12-31',
          limitMinor: 100_000,
          reason: `Alocare cont ${SYNTHETIC_IBAN}`,
        }),
      })
    );
    expect(ibanRes.status).toBe(400);
    expect(((await ibanRes.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT
    );
  });

  it('serves GET /api/projects ordered by code asc and supports ?includeInactive=true', async () => {
    const activeProject = await createTestProject({ active: true, suffix: 'ACT' });
    const inactiveProject = await createTestProject({ active: false, suffix: 'INACT' });
    const vol = await loginAs(SEED_IDS.users.voluntarCluj);

    const activeRes = await listProjects(
      new Request('http://localhost:3000/api/projects', {
        headers: { cookie: vol.cookie },
      })
    );
    expect(activeRes.status).toBe(200);
    expect(activeRes.headers.get('cache-control')).toContain('no-store');
    const activeBody = (await activeRes.json()) as { projects: ProjectDto[] };
    const activeCodes = activeBody.projects.map((p) => p.code);
    expect(activeCodes).toContain(activeProject.code);
    expect(activeCodes).not.toContain(inactiveProject.code);
    // Verify ascending code sort order
    const sortedActiveCodes = [...activeCodes].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    expect(activeCodes).toEqual(sortedActiveCodes);

    const allRes = await listProjects(
      new Request('http://localhost:3000/api/projects?includeInactive=true', {
        headers: { cookie: vol.cookie },
      })
    );
    expect(allRes.status).toBe(200);
    const allBody = (await allRes.json()) as { projects: ProjectDto[] };
    const allCodes = allBody.projects.map((p) => p.code);
    expect(allCodes).toContain(activeProject.code);
    expect(allCodes).toContain(inactiveProject.code);
    const inactiveDto = allBody.projects.find((p) => p.code === inactiveProject.code);
    expect(inactiveDto?.active).toBe(false);
  });

  it('enforces E02 concurrent period race: strictly 1 wins, all losers get 409 BUDGET_PERIOD_OVERLAP with zero deadlocks', async () => {
    const project = await createTestProject({ suffix: 'RACE' });
    const finViewer = await loadViewerById(SEED_IDS.users.financiarGlobal, client);
    expect(finViewer).not.toBeNull();

    const svcA = new BudgetService({ db: client, env: { PROJECT_BUDGETS_ENABLED: 'true' } });
    const svcB = new BudgetService({ db: secondClient, env: { PROJECT_BUDGETS_ENABLED: 'true' } });

    const payload = {
      projectCode: project.code,
      branch: Branch.CLUJ_NAPOCA,
      periodStart: '2026-03-01',
      periodEnd: '2026-06-30',
      limitMinor: 150_000,
      reason: 'Alocare concurentă E02 test',
      authorizationRef: 'BD-RACE-01',
    };

    const results = await Promise.allSettled([
      svcA.create(finViewer!, payload),
      svcB.create(finViewer!, payload),
      svcA.create(finViewer!, { ...payload, periodStart: '2026-04-01', periodEnd: '2026-08-31' }),
      // Touches the inclusive boundary 2026-04-01 of the third payload so every pair overlaps
      // regardless of which transaction acquires the Project row lock first.
      svcB.create(finViewer!, { ...payload, periodStart: '2026-01-01', periodEnd: '2026-04-01' }),
    ]);

    const fulfilled = results.filter(
      (r): r is PromiseFulfilledResult<BudgetDto> => r.status === 'fulfilled'
    );
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    for (const win of fulfilled) {
      createdBudgetIds.push(win.value.id);
    }

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(3);

    for (const loss of rejected) {
      expect(loss.reason).toBeInstanceOf(AppError);
      const appErr = loss.reason as AppError;
      expect(appErr.status).toBe(409);
      expect(appErr.code).toBe(ERROR_CODES.BUDGET_PERIOD_OVERLAP);
    }

    // Verify exactly 1 budget, 1 allocation event, and 1 audit log persisted
    const [budgetCount, eventCount, auditCount] = await Promise.all([
      client.projectBudget.count({ where: { projectId: project.id } }),
      client.budgetAllocationEvent.count({ where: { budgetId: fulfilled[0]!.value.id } }),
      client.auditLog.count({
        where: {
          entity: 'ProjectBudget',
          entityId: fulfilled[0]!.value.id,
          action: 'budget.created',
        },
      }),
    ]);
    expect(budgetCount).toBe(1);
    expect(eventCount).toBe(1);
    expect(auditCount).toBe(1);
  }, 20_000);

  it('rolls back ProjectBudget and BudgetAllocationEvent atomically when AuditLog fails (E14)', async () => {
    const project = await createTestProject({ suffix: 'ROLLBACK' });
    const finViewer = await loadViewerById(SEED_IDS.users.financiarGlobal, client);
    expect(finViewer).not.toBeNull();

    const failingAudit: AuditService = {
      async log() {
        throw new Error('SIMULATED_AUDIT_FAILURE');
      },
    };
    const failingService = new BudgetService({
      db: client,
      audit: failingAudit,
      env: { PROJECT_BUDGETS_ENABLED: 'true' },
    });

    // 1. Create rollback
    await expect(
      failingService.create(finViewer!, {
        projectCode: project.code,
        branch: Branch.CLUJ_NAPOCA,
        periodStart: '2026-01-01',
        periodEnd: '2026-06-30',
        limitMinor: 80_000,
        reason: 'Trebuie să facă rollback la eroare audit',
      })
    ).rejects.toThrow('SIMULATED_AUDIT_FAILURE');

    expect(await client.projectBudget.count({ where: { projectId: project.id } })).toBe(0);
    expect(
      await client.budgetAllocationEvent.count({ where: { budget: { projectId: project.id } } })
    ).toBe(0);

    // 2. Create validly, then verify PATCH rollback leaves limitMinor, version & event count intact
    const normalService = new BudgetService({
      db: client,
      env: { PROJECT_BUDGETS_ENABLED: 'true' },
    });
    const created = await normalService.create(finViewer!, {
      projectCode: project.code,
      branch: Branch.CLUJ_NAPOCA,
      periodStart: '2026-01-01',
      periodEnd: '2026-06-30',
      limitMinor: 80_000,
      reason: 'Alocare validă pentru test rollback update',
    });
    createdBudgetIds.push(created.id);

    await expect(
      failingService.update(finViewer!, created.id, {
        version: 1,
        limitMinor: 120_000,
        reason: 'Actualizare care trebuie să facă rollback',
      })
    ).rejects.toThrow('SIMULATED_AUDIT_FAILURE');

    const persisted = await client.projectBudget.findUniqueOrThrow({ where: { id: created.id } });
    expect(persisted.limitMinor).toBe(80_000);
    expect(persisted.version).toBe(1);
    expect(await client.budgetAllocationEvent.count({ where: { budgetId: created.id } })).toBe(1);
  });

  it('enforces cross-branch 404/403 isolation, consolidated partial branch rollups, and NOT_CONFIGURED', async () => {
    const project = await createTestProject({ suffix: 'SCOPE' });
    const finGlobal = await loginAs(SEED_IDS.users.financiarGlobal);
    const finCluj = await loginAs(SEED_IDS.users.financiarCluj);
    const coordCluj = await loginAs(SEED_IDS.users.coordinatorCluj);
    const coordBuc = await loginAs(SEED_IDS.users.coordinatorBucuresti);
    const admin = await loginAs(SEED_IDS.users.admin);
    const vol = await loginAs(SEED_IDS.users.voluntarCluj);

    // Global FINANCIAR creates a CLUJ_NAPOCA budget ONLY (BUCURESTI stays unconfigured)
    const createRes = await createBudget(
      new Request('http://localhost:3000/api/budgets', {
        method: 'POST',
        headers: finGlobal.jsonHeaders(true),
        body: JSON.stringify({
          projectCode: project.code,
          branch: Branch.CLUJ_NAPOCA,
          periodStart: '2026-01-01',
          periodEnd: '2026-12-31',
          limitMinor: 200_000,
          reason: 'Alocare Cluj pentru izolare filială',
          authorizationRef: 'BD-CJ-2026',
        }),
      })
    );
    expect(createRes.status).toBe(201);
    expect(createRes.headers.get('cache-control')).toContain('no-store');
    const { budget: clujBudget } = (await createRes.json()) as { budget: BudgetDto };
    createdBudgetIds.push(clujBudget.id);

    // Cross-branch create attempt by Cluj FINANCIAR for BUCURESTI -> 403 BRANCH_NOT_ALLOWED
    const crossCreateRes = await createBudget(
      new Request('http://localhost:3000/api/budgets', {
        method: 'POST',
        headers: finCluj.jsonHeaders(true),
        body: JSON.stringify({
          projectCode: project.code,
          branch: Branch.BUCURESTI,
          periodStart: '2026-01-01',
          periodEnd: '2026-12-31',
          limitMinor: 50_000,
          reason: 'Tentativă cross-branch',
        }),
      })
    );
    expect(crossCreateRes.status).toBe(403);
    expect(((await crossCreateRes.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.BRANCH_NOT_ALLOWED
    );

    // ADMIN / COORDONATOR_FILIALA / VOLUNTAR cannot POST or PATCH -> 403 FORBIDDEN
    for (const auth of [admin, coordCluj, vol]) {
      const postRes = await createBudget(
        new Request('http://localhost:3000/api/budgets', {
          method: 'POST',
          headers: auth.jsonHeaders(true),
          body: JSON.stringify({
            projectCode: project.code,
            branch: Branch.CLUJ_NAPOCA,
            periodStart: '2027-01-01',
            periodEnd: '2027-12-31',
            limitMinor: 10_000,
            reason: 'Neautorizat',
          }),
        })
      );
      expect(postRes.status).toBe(403);
      expect(((await postRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.FORBIDDEN
      );

      const patchRes = await patchBudget(
        new Request(`http://localhost:3000/api/budgets/${clujBudget.id}`, {
          method: 'PATCH',
          headers: auth.jsonHeaders(true),
          body: JSON.stringify({
            version: 1,
            limitMinor: 250_000,
            reason: 'Neautorizat',
          }),
        }),
        { params: Promise.resolve({ id: clujBudget.id }) }
      );
      expect(patchRes.status).toBe(403);
      expect(((await patchRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.FORBIDDEN
      );
    }

    // GET /api/budgets/:id isolation: VOLUNTAR -> 403, București coord -> 404, Cluj coord & ADMIN -> 200
    const volGetRes = await getBudget(
      new Request(`http://localhost:3000/api/budgets/${clujBudget.id}`, {
        headers: { cookie: vol.cookie },
      }),
      { params: Promise.resolve({ id: clujBudget.id }) }
    );
    expect(volGetRes.status).toBe(403);

    const bucGetRes = await getBudget(
      new Request(`http://localhost:3000/api/budgets/${clujBudget.id}`, {
        headers: { cookie: coordBuc.cookie },
      }),
      { params: Promise.resolve({ id: clujBudget.id }) }
    );
    expect(bucGetRes.status).toBe(404);
    expect(((await bucGetRes.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.RESOURCE_NOT_FOUND
    );

    const adminGetRes = await getBudget(
      new Request(`http://localhost:3000/api/budgets/${clujBudget.id}`, {
        headers: { cookie: admin.cookie },
      }),
      { params: Promise.resolve({ id: clujBudget.id }) }
    );
    expect(adminGetRes.status).toBe(200);
    const adminDetail = (await adminGetRes.json()) as { budget: BudgetDto };
    expect(adminDetail.budget.allocationEvents).toHaveLength(1);
    expect(adminDetail.budget.allocationEvents?.[0]?.previousLimitMinor).toBeNull();

    // București coordinator listing this project gets NOT_CONFIGURED (never 0 RON, never leaks Cluj!)
    const bucListRes = await listBudgets(
      new Request(
        `http://localhost:3000/api/budgets?projectCode=${project.code}&includeConsolidated=true`,
        { headers: { cookie: coordBuc.cookie } }
      )
    );
    expect(bucListRes.status).toBe(200);
    const bucListBody = (await bucListRes.json()) as BudgetListResult;
    expect(bucListBody.status).toBe('NOT_CONFIGURED');
    expect(bucListBody.budgets).toEqual([]);
    expect(bucListBody.summary?.status).toBe('NOT_CONFIGURED');
    expect(bucListBody.summary?.balance).toBeNull();
    expect(bucListBody.consolidated?.[0]?.status).toBe('NOT_CONFIGURED');
    expect(bucListBody.consolidated?.[0]?.balance).toBeNull();

    // București coordinator requesting Cluj branch explicitly -> 403 BRANCH_NOT_ALLOWED
    const bucWrongBranchRes = await listBudgets(
      new Request(
        `http://localhost:3000/api/budgets?projectCode=${project.code}&branch=CLUJ_NAPOCA`,
        { headers: { cookie: coordBuc.cookie } }
      )
    );
    expect(bucWrongBranchRes.status).toBe(403);
    expect(((await bucWrongBranchRes.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.BRANCH_NOT_ALLOWED
    );

    // Create a second budget on BUCURESTI and verify global consolidated rollup & cross-branch PATCH 404
    const bucCreateRes = await createBudget(
      new Request('http://localhost:3000/api/budgets', {
        method: 'POST',
        headers: finGlobal.jsonHeaders(true),
        body: JSON.stringify({
          projectCode: project.code,
          branch: Branch.BUCURESTI,
          periodStart: '2026-01-01',
          periodEnd: '2026-12-31',
          limitMinor: 300_000,
          reason: 'Alocare București',
        }),
      })
    );
    expect(bucCreateRes.status).toBe(201);
    const { budget: bucBudget } = (await bucCreateRes.json()) as { budget: BudgetDto };
    createdBudgetIds.push(bucBudget.id);

    // Cluj FINANCIAR trying to PATCH București budget -> 404 RESOURCE_NOT_FOUND
    const crossPatchRes = await patchBudget(
      new Request(`http://localhost:3000/api/budgets/${bucBudget.id}`, {
        method: 'PATCH',
        headers: finCluj.jsonHeaders(true),
        body: JSON.stringify({
          version: 1,
          limitMinor: 310_000,
          reason: 'Tentativă PATCH cross-branch',
        }),
      }),
      { params: Promise.resolve({ id: bucBudget.id }) }
    );
    expect(crossPatchRes.status).toBe(404);
    expect(((await crossPatchRes.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.RESOURCE_NOT_FOUND
    );

    // Global ADMIN consolidated rollup sums Cluj (200k) + București (300k) = 500k
    const globalListRes = await listBudgets(
      new Request(
        `http://localhost:3000/api/budgets?projectCode=${project.code}&date=2026-06-15&includeConsolidated=true`,
        { headers: { cookie: admin.cookie } }
      )
    );
    expect(globalListRes.status).toBe(200);
    const globalList = (await globalListRes.json()) as BudgetListResult;
    expect(globalList.status).toBe('CONFIGURED');
    expect(globalList.total).toBe(2);
    expect(globalList.consolidated?.[0]).toMatchObject({
      status: 'CONFIGURED',
      isConsolidated: true,
      branch: null,
      includedBranches: [Branch.BUCURESTI, Branch.CLUJ_NAPOCA],
      budgetCount: 2,
      balance: {
        limitMinor: 500_000,
        availableMinor: 500_000,
      },
    });
  });

  it('enforces downward limit reduction confirmBelowCommitments, stale version 409 CONFLICT, and E02 overlap on PATCH', async () => {
    const project = await createTestProject({ suffix: 'PATCH' });
    const finCluj = await loginAs(SEED_IDS.users.financiarCluj);

    // Create H1 and H2 adjacent budgets in CLUJ_NAPOCA
    const h1Res = await createBudget(
      new Request('http://localhost:3000/api/budgets', {
        method: 'POST',
        headers: finCluj.jsonHeaders(true),
        body: JSON.stringify({
          projectCode: project.code,
          branch: Branch.CLUJ_NAPOCA,
          periodStart: '2026-01-01',
          periodEnd: '2026-06-30',
          limitMinor: 100_000,
          reason: 'Alocare H1',
          authorizationRef: 'BD-H1',
        }),
      })
    );
    expect(h1Res.status).toBe(201);
    const { budget: h1 } = (await h1Res.json()) as { budget: BudgetDto };
    createdBudgetIds.push(h1.id);

    const h2Res = await createBudget(
      new Request('http://localhost:3000/api/budgets', {
        method: 'POST',
        headers: finCluj.jsonHeaders(true),
        body: JSON.stringify({
          projectCode: project.code,
          branch: Branch.CLUJ_NAPOCA,
          periodStart: '2026-07-01',
          periodEnd: '2026-12-31',
          limitMinor: 100_000,
          reason: 'Alocare H2',
        }),
      })
    );
    expect(h2Res.status).toBe(201);
    const { budget: h2 } = (await h2Res.json()) as { budget: BudgetDto };
    createdBudgetIds.push(h2.id);

    // Append real BudgetEntry rows to H1: R=20_000, S=30_000, A=10_000 -> committed = 60_000
    await client.budgetEntry.createMany({
      data: [
        {
          id: nextId('be'),
          budgetId: h1.id,
          sourceType: BudgetEntrySourceType.EXPENSE,
          sourceId: nextId('exp'),
          sourceVersion: 1,
          kind: BudgetEntryKind.RESERVE,
          reservedDeltaMinor: 20_000,
          spentDeltaMinor: 0,
          advanceDeltaMinor: 0,
          idempotencyKey: nextId('idem'),
          actorId: SEED_IDS.users.coordinatorCluj,
        },
        {
          id: nextId('be'),
          budgetId: h1.id,
          sourceType: BudgetEntrySourceType.EXPENSE,
          sourceId: nextId('exp'),
          sourceVersion: 1,
          kind: BudgetEntryKind.SPEND,
          reservedDeltaMinor: 0,
          spentDeltaMinor: 30_000,
          advanceDeltaMinor: 0,
          idempotencyKey: nextId('idem'),
          actorId: SEED_IDS.users.financiarCluj,
        },
        {
          id: nextId('be'),
          budgetId: h1.id,
          sourceType: BudgetEntrySourceType.ADVANCE,
          sourceId: nextId('adv'),
          sourceVersion: 1,
          kind: BudgetEntryKind.ADVANCE_ISSUE,
          reservedDeltaMinor: 0,
          spentDeltaMinor: 0,
          advanceDeltaMinor: 10_000,
          idempotencyKey: nextId('idem'),
          actorId: SEED_IDS.users.financiarCluj,
        },
      ],
    });

    // 1. Live GET reflects B=100_000, R=20_000, S=30_000, A=10_000 => available=40_000
    const liveRes = await getBudget(
      new Request(`http://localhost:3000/api/budgets/${h1.id}`, {
        headers: { cookie: finCluj.cookie },
      }),
      { params: Promise.resolve({ id: h1.id }) }
    );
    expect(liveRes.status).toBe(200);
    const { budget: liveH1 } = (await liveRes.json()) as { budget: BudgetDto };
    expect(liveH1.balance).toMatchObject({
      limitMinor: 100_000,
      reservedMinor: 20_000,
      spentMinor: 30_000,
      advanceMinor: 10_000,
      committedTotalMinor: 60_000,
      availableMinor: 40_000,
      utilizationPercent: 60,
      healthStatus: 'OK',
    });

    // 2. Downward reduction below 60_000 WITHOUT confirmBelowCommitments -> 409 ALLOCATION_REDUCTION_REASON_REQUIRED
    const blockedReduceRes = await patchBudget(
      new Request(`http://localhost:3000/api/budgets/${h1.id}`, {
        method: 'PATCH',
        headers: finCluj.jsonHeaders(true),
        body: JSON.stringify({
          version: 1,
          limitMinor: 50_000,
          reason: 'Reducere fără confirmare',
        }),
      }),
      { params: Promise.resolve({ id: h1.id }) }
    );
    expect(blockedReduceRes.status).toBe(409);
    expect(((await blockedReduceRes.json()) as { error: { code: string } }).error.code).toBe(
      P2_ERROR_CODES.ALLOCATION_REDUCTION_REASON_REQUIRED
    );

    // 3. Downward reduction WITH confirmBelowCommitments: true -> 200, honest negative availableMinor = -10_000
    const confirmedReduceRes = await patchBudget(
      new Request(`http://localhost:3000/api/budgets/${h1.id}`, {
        method: 'PATCH',
        headers: finCluj.jsonHeaders(true),
        body: JSON.stringify({
          version: 1,
          limitMinor: 50_000,
          reason: 'Reducere confirmată sub obligații',
          authorizationRef: 'BD-H1-REV',
          confirmBelowCommitments: true,
        }),
      }),
      { params: Promise.resolve({ id: h1.id }) }
    );
    expect(confirmedReduceRes.status).toBe(200);
    const { budget: updatedH1 } = (await confirmedReduceRes.json()) as { budget: BudgetDto };
    expect(updatedH1.version).toBe(2);
    expect(updatedH1.limitMinor).toBe(50_000);
    expect(updatedH1.balance.availableMinor).toBe(-10_000);
    expect(updatedH1.balance.healthStatus).toBe('EXCEEDED');
    expect(updatedH1.allocationEvents).toHaveLength(2);
    expect(updatedH1.allocationEvents?.[1]).toMatchObject({
      previousLimitMinor: 100_000,
      newLimitMinor: 50_000,
      reason: 'Reducere confirmată sub obligații',
      authorizationRef: 'BD-H1-REV',
    });

    // Verify atomic AuditLog entry for budget.updated
    const auditLogs = await client.auditLog.findMany({
      where: { entity: 'ProjectBudget', entityId: h1.id, action: 'budget.updated' },
    });
    expect(auditLogs).toHaveLength(1);

    // 4. Stale version (version: 1) -> 409 CONFLICT
    const staleRes = await patchBudget(
      new Request(`http://localhost:3000/api/budgets/${h1.id}`, {
        method: 'PATCH',
        headers: finCluj.jsonHeaders(true),
        body: JSON.stringify({
          version: 1,
          limitMinor: 90_000,
          reason: 'Versiune expirată',
        }),
      }),
      { params: Promise.resolve({ id: h1.id }) }
    );
    expect(staleRes.status).toBe(409);
    expect(((await staleRes.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.CONFLICT
    );

    // 5. PATCH resizing H2 periodStart into H1 -> 409 BUDGET_PERIOD_OVERLAP
    const overlapPatchRes = await patchBudget(
      new Request(`http://localhost:3000/api/budgets/${h2.id}`, {
        method: 'PATCH',
        headers: finCluj.jsonHeaders(true),
        body: JSON.stringify({
          version: 1,
          periodStart: '2026-06-15',
          reason: 'Extindere suprapusă peste H1',
        }),
      }),
      { params: Promise.resolve({ id: h2.id }) }
    );
    expect(overlapPatchRes.status).toBe(409);
    expect(((await overlapPatchRes.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.BUDGET_PERIOD_OVERLAP
    );
  });
});
