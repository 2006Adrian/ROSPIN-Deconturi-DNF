import { createHash, randomUUID } from 'node:crypto';
import {
  AdvanceDocumentKind,
  AdvanceStatus,
  Branch,
  FinancialMovementType,
  Role,
} from '@prisma/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { POST as approveAdvanceRoute } from '@/app/api/advances/[id]/approve/route';
import { POST as extendDeadlineRoute } from '@/app/api/advances/[id]/extend-deadline/route';
import { POST as issueAdvanceRoute } from '@/app/api/advances/[id]/issue/route';
import { POST as rejectAdvanceRoute } from '@/app/api/advances/[id]/reject/route';
import { GET as getAdvanceRoute, PATCH as patchAdvanceRoute } from '@/app/api/advances/[id]/route';
import { POST as submitAdvanceRoute } from '@/app/api/advances/[id]/submit/route';
import { GET as listAdvancesRoute, POST as createAdvanceRoute } from '@/app/api/advances/route';
import { prisma } from '@/infrastructure/db/prisma';
import { AdvanceService } from '@/modules/advances/advance.service';
import type { AuditService } from '@/modules/audit/audit.service';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import { ERROR_CODES, P2_ERROR_CODES } from '@/shared/contracts/errors';
import type { AdvanceDto } from '@/shared/dto/advance-dto';
import { SEED_IDS, runSeed } from '../../../prisma/seed';
import { loginAs, type TestAuthHeaders } from '../expenses/helpers';

const describePg = process.env.DATABASE_URL?.trim() ? describe : describe.skip;

const runTag = `adv20-${randomUUID().slice(0, 8)}`;
const dualFinanceVolUserId = `${runTag}-dual-fin-vol`;
const inactiveProjectCode = `INACT_${runTag.replace(/[^A-Za-z0-9]/g, '').toUpperCase()}`;

function routeCtx(id: string) {
  return { params: Promise.resolve({ id }) };
}

describePg('P2-05 Advance Lifecycle Service & API Routes (#20, ADR-0005)', () => {
  const createdAdvanceIds: string[] = [];
  let prevAdvancesEnabled: string | undefined;
  let prevDefaultSettlementDays: string | undefined;

  let volunteerClujAuth: TestAuthHeaders;
  let volunteerMultiAuth: TestAuthHeaders;
  let coordClujAuth: TestAuthHeaders;
  let coordBucurestiAuth: TestAuthHeaders;
  let dualVolCoordAuth: TestAuthHeaders;
  let dualVolFinAuth: TestAuthHeaders;
  let financiarGlobalAuth: TestAuthHeaders;
  let financiarClujAuth: TestAuthHeaders;
  let adminAuth: TestAuthHeaders;

  beforeAll(async () => {
    await runSeed(prisma);

    // Create a dual VOLUNTAR + FINANCIAR user for AC-3 self-issue/self-reject(APPROVED)/self-extend tests
    await prisma.user.create({
      data: {
        id: dualFinanceVolUserId,
        email: `${dualFinanceVolUserId}@example.com`,
        name: 'Demo Dual Voluntar-Financiar (AC-3)',
        branch: Branch.CLUJ_NAPOCA,
        roles: {
          create: [
            { role: Role.VOLUNTAR, branch: Branch.CLUJ_NAPOCA },
            { role: Role.FINANCIAR, branch: Branch.CLUJ_NAPOCA },
          ],
        },
      },
    });

    // Create an inactive project to verify active-project enforcement
    await prisma.project.create({
      data: {
        id: `${runTag}-inactive-proj`,
        code: inactiveProjectCode,
        name: 'Proiect Inactiv Test',
        active: false,
      },
    });

    volunteerClujAuth = await loginAs(SEED_IDS.users.voluntarCluj);
    volunteerMultiAuth = await loginAs(SEED_IDS.users.voluntarMultiBranch);
    coordClujAuth = await loginAs(SEED_IDS.users.coordinatorCluj);
    coordBucurestiAuth = await loginAs(SEED_IDS.users.coordinatorBucuresti);
    dualVolCoordAuth = await loginAs(SEED_IDS.users.dualVolunteerCoordinatorCluj);
    dualVolFinAuth = await loginAs(dualFinanceVolUserId);
    financiarGlobalAuth = await loginAs(SEED_IDS.users.financiarGlobal);
    financiarClujAuth = await loginAs(SEED_IDS.users.financiarCluj);
    adminAuth = await loginAs(SEED_IDS.users.admin);
  });

  beforeEach(() => {
    prevAdvancesEnabled = process.env.ADVANCES_ENABLED;
    prevDefaultSettlementDays = process.env.ADVANCE_DEFAULT_SETTLEMENT_DAYS;
    process.env.ADVANCES_ENABLED = 'true';
    delete process.env.ADVANCE_DEFAULT_SETTLEMENT_DAYS;
  });

  afterEach(() => {
    if (prevAdvancesEnabled === undefined) {
      delete process.env.ADVANCES_ENABLED;
    } else {
      process.env.ADVANCES_ENABLED = prevAdvancesEnabled;
    }
    if (prevDefaultSettlementDays === undefined) {
      delete process.env.ADVANCE_DEFAULT_SETTLEMENT_DAYS;
    } else {
      process.env.ADVANCE_DEFAULT_SETTLEMENT_DAYS = prevDefaultSettlementDays;
    }
  });

  afterAll(async () => {
    if (createdAdvanceIds.length > 0) {
      await prisma.auditLog.deleteMany({
        where: { entity: 'Advance', entityId: { in: createdAdvanceIds } },
      });
      await prisma.advanceDocumentRevision.deleteMany({
        where: { advanceDocument: { advanceId: { in: createdAdvanceIds } } },
      });
      await prisma.advanceDocument.deleteMany({
        where: { advanceId: { in: createdAdvanceIds } },
      });
      await prisma.financialMovement.deleteMany({
        where: { advanceId: { in: createdAdvanceIds } },
      });
      await prisma.advanceDeadlineExtension.deleteMany({
        where: { advanceId: { in: createdAdvanceIds } },
      });
      await prisma.advanceSettlement.deleteMany({
        where: { advanceId: { in: createdAdvanceIds } },
      });
      await prisma.advance.deleteMany({
        where: { id: { in: createdAdvanceIds } },
      });
    }
    await prisma.project.deleteMany({ where: { code: inactiveProjectCode } });
    await prisma.userRole.deleteMany({ where: { userId: dualFinanceVolUserId } });
    await prisma.user.deleteMany({ where: { id: dualFinanceVolUserId } });
  });

  async function createAdvanceViaApi(
    auth: TestAuthHeaders,
    body: Record<string, unknown> = {
      project: 'ROSDC',
      requestedMinor: 50_000,
      purpose: 'Achiziție senzori și componente demo ROSDC',
    }
  ): Promise<{
    advance: AdvanceDto;
    overdueWarning: {
      hasOverdueAdvances: boolean;
      overdueCount: number;
      overdueAdvanceIds: string[];
    };
  }> {
    const res = await createAdvanceRoute(
      new Request('http://localhost:3000/api/advances', {
        method: 'POST',
        headers: auth.jsonHeaders(true),
        body: JSON.stringify(body),
      })
    );
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const json = (await res.json()) as {
      advance: AdvanceDto;
      overdueWarning: {
        hasOverdueAdvances: boolean;
        overdueCount: number;
        overdueAdvanceIds: string[];
      };
    };
    createdAdvanceIds.push(json.advance.id);
    return json;
  }

  it('enforces requireAuth (401) -> requireCsrf (403 CSRF_*) -> feature flag (403 FEATURE_DISABLED) order', async () => {
    process.env.ADVANCES_ENABLED = 'false';

    // 1. Unauthenticated -> 401 UNAUTHENTICATED (even with feature flag disabled and no CSRF)
    const unauthGet = await listAdvancesRoute(new Request('http://localhost:3000/api/advances'));
    expect(unauthGet.status).toBe(401);
    expect(((await unauthGet.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.UNAUTHENTICATED
    );

    const unauthPost = await createAdvanceRoute(
      new Request('http://localhost:3000/api/advances', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      })
    );
    expect(unauthPost.status).toBe(401);
    expect(((await unauthPost.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.UNAUTHENTICATED
    );

    // 2. Authenticated without CSRF -> 403 CSRF_INVALID (even with feature flag disabled)
    const noCsrfPost = await createAdvanceRoute(
      new Request('http://localhost:3000/api/advances', {
        method: 'POST',
        headers: volunteerClujAuth.jsonHeaders(false),
        body: JSON.stringify({ project: 'ROSDC', requestedMinor: 10_000, purpose: 'Test scop' }),
      })
    );
    expect(noCsrfPost.status).toBe(403);
    expect(((await noCsrfPost.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.CSRF_INVALID
    );

    // 3. Authenticated with bad Origin -> 403 CSRF_ORIGIN_INVALID
    const badOriginPost = await createAdvanceRoute(
      new Request('http://localhost:3000/api/advances', {
        method: 'POST',
        headers: { ...volunteerClujAuth.jsonHeaders(true), origin: 'https://evil.example' },
        body: JSON.stringify({ project: 'ROSDC', requestedMinor: 10_000, purpose: 'Test scop' }),
      })
    );
    expect(badOriginPost.status).toBe(403);
    expect(((await badOriginPost.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.CSRF_ORIGIN_INVALID
    );

    // 4. Authenticated + valid CSRF with flag disabled -> 403 FEATURE_DISABLED
    const flagDisabledPost = await createAdvanceRoute(
      new Request('http://localhost:3000/api/advances', {
        method: 'POST',
        headers: volunteerClujAuth.jsonHeaders(true),
        body: JSON.stringify({ project: 'ROSDC', requestedMinor: 10_000, purpose: 'Test scop' }),
      })
    );
    expect(flagDisabledPost.status).toBe(403);
    expect(((await flagDisabledPost.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.FEATURE_DISABLED
    );

    const flagDisabledGet = await listAdvancesRoute(
      new Request('http://localhost:3000/api/advances', {
        headers: { cookie: volunteerClujAuth.cookie },
      })
    );
    expect(flagDisabledGet.status).toBe(403);
    expect(((await flagDisabledGet.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.FEATURE_DISABLED
    );
  });

  it('executes full lifecycle (create -> patch -> submit -> reject -> edit -> resubmit -> approve -> reject by finance -> resubmit -> approve -> issue -> extend-deadline)', async () => {
    // Reject inactive & missing project on create
    const inactiveRes = await createAdvanceRoute(
      new Request('http://localhost:3000/api/advances', {
        method: 'POST',
        headers: volunteerClujAuth.jsonHeaders(true),
        body: JSON.stringify({
          project: inactiveProjectCode,
          requestedMinor: 15_000,
          purpose: 'Proiect inactiv trebuie respins',
        }),
      })
    );
    expect(inactiveRes.status).toBe(400);
    expect(((await inactiveRes.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.VALIDATION_ERROR
    );

    // Multi-branch volunteer without explicit branch -> 400 VALIDATION_ERROR
    const missingBranchRes = await createAdvanceRoute(
      new Request('http://localhost:3000/api/advances', {
        method: 'POST',
        headers: volunteerMultiAuth.jsonHeaders(true),
        body: JSON.stringify({
          project: 'ROSDC',
          requestedMinor: 15_000,
          purpose: 'Multi-branch fără filială',
        }),
      })
    );
    expect(missingBranchRes.status).toBe(400);
    expect(((await missingBranchRes.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.VALIDATION_ERROR
    );

    // 1. Create DRAFT advance (auto-assigned CLUJ_NAPOCA)
    const { advance: created, overdueWarning } = await createAdvanceViaApi(volunteerClujAuth);
    expect(created.status).toBe(AdvanceStatus.DRAFT);
    expect(created.branch).toBe(Branch.CLUJ_NAPOCA);
    expect(created.version).toBe(1);
    expect(created.requestedMinor).toBe(50_000);
    expect(created.issuedMinor).toBeNull();
    expect(created.isOverdue).toBe(false);
    expect(overdueWarning.hasOverdueAdvances).toBe(false);

    // 2. Patch DRAFT advance
    const patchRes = await patchAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${created.id}`, {
        method: 'PATCH',
        headers: volunteerClujAuth.jsonHeaders(true),
        body: JSON.stringify({
          version: 1,
          requestedMinor: 60_000,
          purpose: 'Achiziție senzori și baterii ROSDC actualizat',
        }),
      }),
      routeCtx(created.id)
    );
    expect(patchRes.status).toBe(200);
    const patched = ((await patchRes.json()) as { advance: AdvanceDto }).advance;
    expect(patched.version).toBe(2);
    expect(patched.requestedMinor).toBe(60_000);

    // Stale version patch -> 409 CONFLICT
    const stalePatchRes = await patchAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${created.id}`, {
        method: 'PATCH',
        headers: volunteerClujAuth.jsonHeaders(true),
        body: JSON.stringify({ version: 1, requestedMinor: 65_000 }),
      }),
      routeCtx(created.id)
    );
    expect(stalePatchRes.status).toBe(409);
    expect(((await stalePatchRes.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.CONFLICT
    );

    // 3. Submit (DRAFT -> SUBMITTED)
    const submitRes = await submitAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${created.id}/submit`, {
        method: 'POST',
        headers: volunteerClujAuth.jsonHeaders(true),
        body: JSON.stringify({ version: 2 }),
      }),
      routeCtx(created.id)
    );
    expect(submitRes.status).toBe(200);
    const submittedBody = (await submitRes.json()) as {
      advance: AdvanceDto;
      overdueWarning: { hasOverdueAdvances: boolean };
    };
    expect(submittedBody.advance.status).toBe(AdvanceStatus.SUBMITTED);
    expect(submittedBody.advance.version).toBe(3);
    expect(submittedBody.advance.submittedAt).not.toBeNull();

    // Out-of-scope Bucuresti coordinator gets 404 RESOURCE_NOT_FOUND
    const crossBranchGet = await getAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${created.id}`, {
        headers: { cookie: coordBucurestiAuth.cookie },
      }),
      routeCtx(created.id)
    );
    expect(crossBranchGet.status).toBe(404);
    expect(((await crossBranchGet.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.RESOURCE_NOT_FOUND
    );

    // 4. Reject by Cluj coordinator (SUBMITTED -> REJECTED)
    const rejectCoordRes = await rejectAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${created.id}/reject`, {
        method: 'POST',
        headers: coordClujAuth.jsonHeaders(true),
        body: JSON.stringify({ version: 3, reason: 'Te rog detaliază lista de componente' }),
      }),
      routeCtx(created.id)
    );
    expect(rejectCoordRes.status).toBe(200);
    const rejectedByCoord = ((await rejectCoordRes.json()) as { advance: AdvanceDto }).advance;
    expect(rejectedByCoord.status).toBe(AdvanceStatus.REJECTED);
    expect(rejectedByCoord.rejectionReason).toBe('Te rog detaliază lista de componente');
    expect(rejectedByCoord.version).toBe(4);

    // 5. Author edits in REJECTED and resubmits (REJECTED -> SUBMITTED)
    const editRejectedRes = await patchAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${created.id}`, {
        method: 'PATCH',
        headers: volunteerClujAuth.jsonHeaders(true),
        body: JSON.stringify({
          version: 4,
          purpose: 'Lista detaliată: 4 senzori IMU, 2 baterii LiPo, cabluri',
        }),
      }),
      routeCtx(created.id)
    );
    expect(editRejectedRes.status).toBe(200);

    const resubmitRes = await submitAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${created.id}/submit`, {
        method: 'POST',
        headers: volunteerClujAuth.jsonHeaders(true),
        body: JSON.stringify({ version: 5 }),
      }),
      routeCtx(created.id)
    );
    expect(resubmitRes.status).toBe(200);
    const resubmitted = ((await resubmitRes.json()) as { advance: AdvanceDto }).advance;
    expect(resubmitted.status).toBe(AdvanceStatus.SUBMITTED);
    expect(resubmitted.rejectionReason).toBeNull();
    expect(resubmitted.version).toBe(6);

    // 6. Approve by Cluj coordinator (SUBMITTED -> APPROVED)
    const approveRes = await approveAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${created.id}/approve`, {
        method: 'POST',
        headers: coordClujAuth.jsonHeaders(true),
        body: JSON.stringify({
          version: 6,
          overspendJustification: 'Cheltuială prioritară pentru etapa regională ROSDC',
        }),
      }),
      routeCtx(created.id)
    );
    expect(approveRes.status).toBe(200);
    const approved = ((await approveRes.json()) as { advance: AdvanceDto }).advance;
    expect(approved.status).toBe(AdvanceStatus.APPROVED);
    expect(approved.approvedById).toBe(SEED_IDS.users.coordinatorCluj);
    expect(approved.budgetOverspendJustification).toBe(
      'Cheltuială prioritară pentru etapa regională ROSDC'
    );
    expect(approved.version).toBe(7);

    // extend-deadline on APPROVED -> 409 ADVANCE_NOT_ISSUED
    const extendNotIssuedRes = await extendDeadlineRoute(
      new Request(`http://localhost:3000/api/advances/${created.id}/extend-deadline`, {
        method: 'POST',
        headers: financiarClujAuth.jsonHeaders(true),
        body: JSON.stringify({
          version: 7,
          newDueDate: '2027-02-01',
          reason: 'Încercare prelungire înainte de emitere',
        }),
      }),
      routeCtx(created.id)
    );
    expect(extendNotIssuedRes.status).toBe(409);
    expect(((await extendNotIssuedRes.json()) as { error: { code: string } }).error.code).toBe(
      P2_ERROR_CODES.ADVANCE_NOT_ISSUED
    );

    // 7. Finance rejects from APPROVED -> REJECTED, then resubmit & re-approve
    const rejectFinRes = await rejectAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${created.id}/reject`, {
        method: 'POST',
        headers: financiarClujAuth.jsonHeaders(true),
        body: JSON.stringify({ version: 7, reason: 'Necesită confirmare furnizor local' }),
      }),
      routeCtx(created.id)
    );
    expect(rejectFinRes.status).toBe(200);
    const rejectedByFin = ((await rejectFinRes.json()) as { advance: AdvanceDto }).advance;
    expect(rejectedByFin.status).toBe(AdvanceStatus.REJECTED);
    expect(rejectedByFin.approvedAt).toBeNull();
    expect(rejectedByFin.approvedById).toBeNull();
    expect(rejectedByFin.version).toBe(8);

    const resubmit2Res = await submitAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${created.id}/submit`, {
        method: 'POST',
        headers: volunteerClujAuth.jsonHeaders(true),
        body: JSON.stringify({ version: 8 }),
      }),
      routeCtx(created.id)
    );
    expect(resubmit2Res.status).toBe(200);

    const approve2Res = await approveAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${created.id}/approve`, {
        method: 'POST',
        headers: coordClujAuth.jsonHeaders(true),
        body: JSON.stringify({ version: 9 }),
      }),
      routeCtx(created.id)
    );
    expect(approve2Res.status).toBe(200);

    // 8. Issue: mismatched issuedMinor -> 409 ADVANCE_ISSUED_AMOUNT_MISMATCH
    const mismatchIssueRes = await issueAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${created.id}/issue`, {
        method: 'POST',
        headers: financiarClujAuth.jsonHeaders(true),
        body: JSON.stringify({
          version: 10,
          issuedMinor: 59_000,
          transactionDate: '2026-12-01',
          reference: 'OP-2026-CLUJ-001',
        }),
      }),
      routeCtx(created.id)
    );
    expect(mismatchIssueRes.status).toBe(409);
    expect(((await mismatchIssueRes.json()) as { error: { code: string } }).error.code).toBe(
      P2_ERROR_CODES.ADVANCE_ISSUED_AMOUNT_MISMATCH
    );

    // 9. Issue: valid -> ISSUED + settlementDueDate (+30 days) + FinancialMovement + AuditLog
    const issueRes = await issueAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${created.id}/issue`, {
        method: 'POST',
        headers: financiarClujAuth.jsonHeaders(true),
        body: JSON.stringify({
          version: 10,
          issuedMinor: 60_000,
          transactionDate: '2026-12-01',
          reference: 'OP-2026-CLUJ-001',
        }),
      }),
      routeCtx(created.id)
    );
    expect(issueRes.status).toBe(200);
    const issued = ((await issueRes.json()) as { advance: AdvanceDto }).advance;
    expect(issued.status).toBe(AdvanceStatus.ISSUED);
    expect(issued.issuedMinor).toBe(60_000);
    expect(issued.issuedTransactionDate).toBe('2026-12-01');
    expect(issued.settlementDueDate).toBe('2026-12-31');
    expect(issued.issuedById).toBe(SEED_IDS.users.financiarCluj);
    expect(issued.version).toBe(11);
    expect(issued.financialMovements).toHaveLength(1);
    expect(issued.financialMovements?.[0]).toMatchObject({
      movementType: FinancialMovementType.ADVANCE_ISSUED,
      amountMinor: 60_000,
      transactionDate: '2026-12-01',
      reference: 'OP-2026-CLUJ-001',
      confirmedById: SEED_IDS.users.financiarCluj,
    });

    const dbMovement = await prisma.financialMovement.findUnique({
      where: { idempotencyKey: `advance:${created.id}:issue` },
    });
    expect(dbMovement).not.toBeNull();
    expect(dbMovement?.amountMinor).toBe(60_000);

    // 10. Extend deadline: equal/earlier date -> 400 VALIDATION_ERROR
    const invalidExtendRes = await extendDeadlineRoute(
      new Request(`http://localhost:3000/api/advances/${created.id}/extend-deadline`, {
        method: 'POST',
        headers: financiarGlobalAuth.jsonHeaders(true),
        body: JSON.stringify({
          version: 11,
          newDueDate: '2026-12-31',
          reason: 'Aceeași dată trebuie respinsă',
        }),
      }),
      routeCtx(created.id)
    );
    expect(invalidExtendRes.status).toBe(400);
    expect(((await invalidExtendRes.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.VALIDATION_ERROR
    );

    // 11. Extend deadline: valid later date -> updates dueDate + appends AdvanceDeadlineExtension
    const extendRes = await extendDeadlineRoute(
      new Request(`http://localhost:3000/api/advances/${created.id}/extend-deadline`, {
        method: 'POST',
        headers: financiarGlobalAuth.jsonHeaders(true),
        body: JSON.stringify({
          version: 11,
          newDueDate: '2027-01-20',
          reason: 'Furnizorul a decalat livrarea cu 20 de zile',
        }),
      }),
      routeCtx(created.id)
    );
    expect(extendRes.status).toBe(200);
    const extended = ((await extendRes.json()) as { advance: AdvanceDto }).advance;
    expect(extended.settlementDueDate).toBe('2027-01-20');
    expect(extended.version).toBe(12);
    expect(extended.deadlineExtensions).toHaveLength(1);
    expect(extended.deadlineExtensions?.[0]).toMatchObject({
      previousDueDate: '2026-12-31',
      newDueDate: '2027-01-20',
      reason: 'Furnizorul a decalat livrarea cu 20 de zile',
      actorId: SEED_IDS.users.financiarGlobal,
    });

    // Verify full audit trail written atomically
    const audits = await prisma.auditLog.findMany({
      where: { entity: 'Advance', entityId: created.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(audits.map((a) => a.action)).toEqual([
      'advance.created',
      'advance.updated',
      'advance.submitted',
      'advance.rejected',
      'advance.updated',
      'advance.resubmitted',
      'advance.approved',
      'advance.rejected',
      'advance.resubmitted',
      'advance.approved',
      'advance.issued',
      'advance.deadline_extended',
    ]);
  });

  it('enforces strict AC-3 anti-self-approval (403 SELF_APPROVAL_FORBIDDEN) and read-only ADMIN oversight', async () => {
    // 1. Dual VOLUNTAR + COORDONATOR_FILIALA cannot self-approve or self-reject
    const { advance: dualCoordAdv } = await createAdvanceViaApi(dualVolCoordAuth, {
      project: 'ROSDC',
      requestedMinor: 25_000,
      purpose: 'Avans test AC-3 dual coordonator',
    });

    await submitAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${dualCoordAdv.id}/submit`, {
        method: 'POST',
        headers: dualVolCoordAuth.jsonHeaders(true),
        body: JSON.stringify({ version: 1 }),
      }),
      routeCtx(dualCoordAdv.id)
    );

    const selfApproveRes = await approveAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${dualCoordAdv.id}/approve`, {
        method: 'POST',
        headers: dualVolCoordAuth.jsonHeaders(true),
        body: JSON.stringify({ version: 2 }),
      }),
      routeCtx(dualCoordAdv.id)
    );
    expect(selfApproveRes.status).toBe(403);
    expect(((await selfApproveRes.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.SELF_APPROVAL_FORBIDDEN
    );

    const selfRejectSubmittedRes = await rejectAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${dualCoordAdv.id}/reject`, {
        method: 'POST',
        headers: dualVolCoordAuth.jsonHeaders(true),
        body: JSON.stringify({ version: 2, reason: 'Încercare auto-respingere' }),
      }),
      routeCtx(dualCoordAdv.id)
    );
    expect(selfRejectSubmittedRes.status).toBe(403);
    expect(((await selfRejectSubmittedRes.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.SELF_APPROVAL_FORBIDDEN
    );

    // 2. Dual VOLUNTAR + FINANCIAR cannot self-issue, self-reject (APPROVED), or self-extend-deadline
    const { advance: dualFinAdv } = await createAdvanceViaApi(dualVolFinAuth, {
      project: 'ROSDC',
      requestedMinor: 30_000,
      purpose: 'Avans test AC-3 dual financiar',
    });

    // Even before state check (while DRAFT), self-issue & self-extend-deadline return 403 SELF_APPROVAL_FORBIDDEN
    const selfIssueEarlyRes = await issueAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${dualFinAdv.id}/issue`, {
        method: 'POST',
        headers: dualVolFinAuth.jsonHeaders(true),
        body: JSON.stringify({
          version: 1,
          transactionDate: '2026-12-05',
          reference: 'OP-SELF-001',
        }),
      }),
      routeCtx(dualFinAdv.id)
    );
    expect(selfIssueEarlyRes.status).toBe(403);
    expect(((await selfIssueEarlyRes.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.SELF_APPROVAL_FORBIDDEN
    );

    // Submit and have Cluj coordinator approve it
    await submitAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${dualFinAdv.id}/submit`, {
        method: 'POST',
        headers: dualVolFinAuth.jsonHeaders(true),
        body: JSON.stringify({ version: 1 }),
      }),
      routeCtx(dualFinAdv.id)
    );
    await approveAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${dualFinAdv.id}/approve`, {
        method: 'POST',
        headers: coordClujAuth.jsonHeaders(true),
        body: JSON.stringify({ version: 2 }),
      }),
      routeCtx(dualFinAdv.id)
    );

    // Self-reject APPROVED & self-issue APPROVED -> 403 SELF_APPROVAL_FORBIDDEN
    const selfRejectApprovedRes = await rejectAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${dualFinAdv.id}/reject`, {
        method: 'POST',
        headers: dualVolFinAuth.jsonHeaders(true),
        body: JSON.stringify({ version: 3, reason: 'Încercare auto-respingere financiar' }),
      }),
      routeCtx(dualFinAdv.id)
    );
    expect(selfRejectApprovedRes.status).toBe(403);
    expect(((await selfRejectApprovedRes.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.SELF_APPROVAL_FORBIDDEN
    );

    const selfIssueApprovedRes = await issueAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${dualFinAdv.id}/issue`, {
        method: 'POST',
        headers: dualVolFinAuth.jsonHeaders(true),
        body: JSON.stringify({
          version: 3,
          transactionDate: '2026-12-05',
          reference: 'OP-SELF-002',
        }),
      }),
      routeCtx(dualFinAdv.id)
    );
    expect(selfIssueApprovedRes.status).toBe(403);
    expect(((await selfIssueApprovedRes.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.SELF_APPROVAL_FORBIDDEN
    );

    // Another FINANCIAR issues it; author (who also holds FINANCIAR) still cannot self-extend-deadline
    const otherFinIssueRes = await issueAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${dualFinAdv.id}/issue`, {
        method: 'POST',
        headers: financiarGlobalAuth.jsonHeaders(true),
        body: JSON.stringify({
          version: 3,
          transactionDate: '2026-12-05',
          reference: 'OP-FIN-GLOBAL-001',
        }),
      }),
      routeCtx(dualFinAdv.id)
    );
    expect(otherFinIssueRes.status).toBe(200);

    const selfExtendRes = await extendDeadlineRoute(
      new Request(`http://localhost:3000/api/advances/${dualFinAdv.id}/extend-deadline`, {
        method: 'POST',
        headers: dualVolFinAuth.jsonHeaders(true),
        body: JSON.stringify({
          version: 4,
          newDueDate: '2027-02-15',
          reason: 'Încercare auto-prelungire termen',
        }),
      }),
      routeCtx(dualFinAdv.id)
    );
    expect(selfExtendRes.status).toBe(403);
    expect(((await selfExtendRes.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.SELF_APPROVAL_FORBIDDEN
    );

    // 3. ADMIN is strictly read-only oversight
    const adminReadRes = await getAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${dualCoordAdv.id}`, {
        headers: { cookie: adminAuth.cookie },
      }),
      routeCtx(dualCoordAdv.id)
    );
    expect(adminReadRes.status).toBe(200);

    const adminCreateRes = await createAdvanceRoute(
      new Request('http://localhost:3000/api/advances', {
        method: 'POST',
        headers: adminAuth.jsonHeaders(true),
        body: JSON.stringify({
          project: 'ROSDC',
          branch: Branch.CLUJ_NAPOCA,
          requestedMinor: 10_000,
          purpose: 'Admin nu poate crea avans',
        }),
      })
    );
    expect(adminCreateRes.status).toBe(403);

    const adminApproveRes = await approveAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${dualCoordAdv.id}/approve`, {
        method: 'POST',
        headers: adminAuth.jsonHeaders(true),
        body: JSON.stringify({ version: 2 }),
      }),
      routeCtx(dualCoordAdv.id)
    );
    expect(adminApproveRes.status).toBe(403);
    expect(((await adminApproveRes.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.FORBIDDEN
    );

    const adminExtendRes = await extendDeadlineRoute(
      new Request(`http://localhost:3000/api/advances/${dualFinAdv.id}/extend-deadline`, {
        method: 'POST',
        headers: adminAuth.jsonHeaders(true),
        body: JSON.stringify({
          version: 4,
          newDueDate: '2027-02-15',
          reason: 'Admin nu poate prelungi termenul',
        }),
      }),
      routeCtx(dualFinAdv.id)
    );
    expect(adminExtendRes.status).toBe(403);
    expect(((await adminExtendRes.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.FORBIDDEN
    );
  });

  it('handles concurrent approve and concurrent issue with row locks (1 succeeds, 1 returns 409 CONFLICT, 1 FinancialMovement)', async () => {
    const { advance: created } = await createAdvanceViaApi(volunteerClujAuth, {
      project: 'ROSDC',
      requestedMinor: 42_000,
      purpose: 'Avans test concurență approve & issue',
    });

    await submitAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${created.id}/submit`, {
        method: 'POST',
        headers: volunteerClujAuth.jsonHeaders(true),
        body: JSON.stringify({ version: 1 }),
      }),
      routeCtx(created.id)
    );

    // Concurrent approve
    const approveResults = await Promise.all([
      approveAdvanceRoute(
        new Request(`http://localhost:3000/api/advances/${created.id}/approve`, {
          method: 'POST',
          headers: coordClujAuth.jsonHeaders(true),
          body: JSON.stringify({ version: 2 }),
        }),
        routeCtx(created.id)
      ),
      approveAdvanceRoute(
        new Request(`http://localhost:3000/api/advances/${created.id}/approve`, {
          method: 'POST',
          headers: coordClujAuth.jsonHeaders(true),
          body: JSON.stringify({ version: 2 }),
        }),
        routeCtx(created.id)
      ),
    ]);

    const approveStatuses = approveResults.map((r) => r.status).sort();
    expect(approveStatuses).toEqual([200, 409]);

    // Concurrent issue
    const issueResults = await Promise.all([
      issueAdvanceRoute(
        new Request(`http://localhost:3000/api/advances/${created.id}/issue`, {
          method: 'POST',
          headers: financiarGlobalAuth.jsonHeaders(true),
          body: JSON.stringify({
            version: 3,
            transactionDate: '2026-12-08',
            reference: 'OP-CONC-1',
          }),
        }),
        routeCtx(created.id)
      ),
      issueAdvanceRoute(
        new Request(`http://localhost:3000/api/advances/${created.id}/issue`, {
          method: 'POST',
          headers: financiarClujAuth.jsonHeaders(true),
          body: JSON.stringify({
            version: 3,
            transactionDate: '2026-12-08',
            reference: 'OP-CONC-2',
          }),
        }),
        routeCtx(created.id)
      ),
    ]);

    const issueStatuses = issueResults.map((r) => r.status).sort();
    expect(issueStatuses).toEqual([200, 409]);

    const movements = await prisma.financialMovement.findMany({
      where: { advanceId: created.id },
    });
    expect(movements).toHaveLength(1);
    expect(movements[0]?.idempotencyKey).toBe(`advance:${created.id}:issue`);
  });

  it('rolls back Advance, FinancialMovement, and AdvanceDeadlineExtension atomically when AuditLog fails', async () => {
    const { advance: created } = await createAdvanceViaApi(volunteerClujAuth, {
      project: 'ROSDC',
      requestedMinor: 18_000,
      purpose: 'Avans test rollback audit atomic',
    });

    await submitAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${created.id}/submit`, {
        method: 'POST',
        headers: volunteerClujAuth.jsonHeaders(true),
        body: JSON.stringify({ version: 1 }),
      }),
      routeCtx(created.id)
    );
    await approveAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${created.id}/approve`, {
        method: 'POST',
        headers: coordClujAuth.jsonHeaders(true),
        body: JSON.stringify({ version: 2 }),
      }),
      routeCtx(created.id)
    );

    const faultyAudit: AuditService = {
      async log() {
        throw new Error('INJECTED_AUDIT_FAILURE');
      },
    };
    const faultyService = new AdvanceService({
      db: prisma,
      auditService: faultyAudit,
      env: { ADVANCES_ENABLED: 'true' },
    });
    const finViewer: AuthenticatedViewer = {
      id: SEED_IDS.users.financiarGlobal,
      email: 'financiar.global@example.com',
      name: 'Demo Financiar Global',
      birthDate: null,
      syntheticParentalConsentRecorded: false,
      branch: null,
      roles: [{ role: Role.FINANCIAR, branch: null }],
    };

    // Faulty issue rolls back BOTH Advance update AND FinancialMovement
    await expect(
      faultyService.issueAdvance(finViewer, created.id, {
        version: 3,
        transactionDate: '2026-12-09',
        reference: 'OP-ROLLBACK-001',
      })
    ).rejects.toThrow('INJECTED_AUDIT_FAILURE');

    const afterFailedIssue = await prisma.advance.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(afterFailedIssue.status).toBe(AdvanceStatus.APPROVED);
    expect(afterFailedIssue.version).toBe(3);
    expect(afterFailedIssue.issuedMinor).toBeNull();
    expect(await prisma.financialMovement.count({ where: { advanceId: created.id } })).toBe(0);

    // Issue cleanly, then verify faulty extend-deadline rolls back Advance + AdvanceDeadlineExtension
    await issueAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${created.id}/issue`, {
        method: 'POST',
        headers: financiarGlobalAuth.jsonHeaders(true),
        body: JSON.stringify({
          version: 3,
          transactionDate: '2026-12-09',
          reference: 'OP-REAL-001',
        }),
      }),
      routeCtx(created.id)
    );

    await expect(
      faultyService.extendAdvanceDeadline(finViewer, created.id, {
        version: 4,
        newDueDate: '2027-02-01',
        reason: 'Rollback test extindere termen',
      })
    ).rejects.toThrow('INJECTED_AUDIT_FAILURE');

    const afterFailedExtend = await prisma.advance.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(afterFailedExtend.version).toBe(4);
    expect(afterFailedExtend.settlementDueDate?.toISOString().slice(0, 10)).toBe('2027-01-08');
    expect(await prisma.advanceDeadlineExtension.count({ where: { advanceId: created.id } })).toBe(
      0
    );
  });

  it('derives OVERDUE indicator, returns non-blocking overdueWarning on create & submit, and strips PDF bytes in getAdvance', async () => {
    // 1. Create and issue an advance with an old transactionDate so it is overdue today
    const { advance: oldAdv } = await createAdvanceViaApi(volunteerClujAuth, {
      project: 'ROSDC',
      requestedMinor: 20_000,
      purpose: 'Avans vechi scadent pentru test overdue warning',
    });

    await submitAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${oldAdv.id}/submit`, {
        method: 'POST',
        headers: volunteerClujAuth.jsonHeaders(true),
        body: JSON.stringify({ version: 1 }),
      }),
      routeCtx(oldAdv.id)
    );
    await approveAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${oldAdv.id}/approve`, {
        method: 'POST',
        headers: coordClujAuth.jsonHeaders(true),
        body: JSON.stringify({ version: 2 }),
      }),
      routeCtx(oldAdv.id)
    );
    await issueAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${oldAdv.id}/issue`, {
        method: 'POST',
        headers: financiarGlobalAuth.jsonHeaders(true),
        body: JSON.stringify({
          version: 3,
          transactionDate: '2026-01-01',
          reference: 'OP-OLD-OVERDUE-001',
        }),
      }),
      routeCtx(oldAdv.id)
    );

    // Attach an AdvanceDocument + AdvanceDocumentRevision containing raw PDF bytes
    const samplePdf = Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\n%%EOF\n', 'utf8');
    const sampleSha = createHash('sha256').update(samplePdf).digest('hex');
    await prisma.advanceDocument.create({
      data: {
        advanceId: oldAdv.id,
        kind: AdvanceDocumentKind.ADVANCE_ISSUANCE,
        documentNumber: `ADV-2026-${randomUUID().slice(0, 8)}`,
        revisions: {
          create: {
            revision: 1,
            advanceRowVersionAtGeneration: 4,
            templateVersion: 'p2-v1',
            generatedById: SEED_IDS.users.financiarGlobal,
            fullPdfBytes: samplePdf,
            redactedPdfBytes: samplePdf,
            fullSha256: sampleSha,
            redactedSha256: sampleSha,
          },
        },
      },
    });

    // GET /api/advances/:id verifies derived OVERDUE and zero PDF bytes exposed
    const getOldRes = await getAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${oldAdv.id}`, {
        headers: { cookie: volunteerClujAuth.cookie },
      }),
      routeCtx(oldAdv.id)
    );
    expect(getOldRes.status).toBe(200);
    const oldBodyText = await getOldRes.text();
    expect(oldBodyText).not.toContain('fullPdfBytes');
    expect(oldBodyText).not.toContain('redactedPdfBytes');
    const oldDto = (JSON.parse(oldBodyText) as { advance: AdvanceDto }).advance;
    expect(oldDto.status).toBe(AdvanceStatus.ISSUED);
    expect(oldDto.settlementDueDate).toBe('2026-01-31');
    expect(oldDto.isOverdue).toBe(true);
    expect((oldDto.daysOverdue ?? 0) > 0).toBe(true);
    expect(oldDto.daysUntilDue).toBe(0);
    expect(oldDto.documents).toHaveLength(1);
    expect(oldDto.documents?.[0]?.latestRevision?.fullSha256).toBe(sampleSha);

    // 2. Creating a NEW advance by the same author is NOT blocked and returns overdueWarning
    const { advance: newAdv, overdueWarning: createWarning } = await createAdvanceViaApi(
      volunteerClujAuth,
      {
        project: 'ROSDC',
        requestedMinor: 12_000,
        purpose: 'Avans nou permis cu avertisment neblocant',
      }
    );
    expect(createWarning.hasOverdueAdvances).toBe(true);
    expect(createWarning.overdueCount).toBeGreaterThanOrEqual(1);
    expect(createWarning.overdueAdvanceIds).toContain(oldAdv.id);

    // 3. Submitting the new advance is also NOT blocked and returns overdueWarning
    const submitNewRes = await submitAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${newAdv.id}/submit`, {
        method: 'POST',
        headers: volunteerClujAuth.jsonHeaders(true),
        body: JSON.stringify({ version: 1 }),
      }),
      routeCtx(newAdv.id)
    );
    expect(submitNewRes.status).toBe(200);
    const submitNewJson = (await submitNewRes.json()) as {
      advance: AdvanceDto;
      overdueWarning: {
        hasOverdueAdvances: boolean;
        overdueCount: number;
        overdueAdvanceIds: string[];
      };
    };
    expect(submitNewJson.advance.status).toBe(AdvanceStatus.SUBMITTED);
    expect(submitNewJson.overdueWarning.hasOverdueAdvances).toBe(true);
    expect(submitNewJson.overdueWarning.overdueAdvanceIds).toContain(oldAdv.id);

    // 4. List advances supports pagination, status/project filters, and E15 branch scoping
    const listClujRes = await listAdvancesRoute(
      new Request(
        'http://localhost:3000/api/advances?status=ISSUED&project=ROSDC&page=1&pageSize=10',
        {
          headers: { cookie: coordClujAuth.cookie },
        }
      )
    );
    expect(listClujRes.status).toBe(200);
    const listCluj = (await listClujRes.json()) as {
      items: AdvanceDto[];
      total: number;
      page: number;
      pageSize: number;
    };
    expect(listCluj.page).toBe(1);
    expect(listCluj.pageSize).toBe(10);
    expect(listCluj.items.some((a) => a.id === oldAdv.id)).toBe(true);

    const listBucurestiRes = await listAdvancesRoute(
      new Request('http://localhost:3000/api/advances?branch=CLUJ_NAPOCA', {
        headers: { cookie: coordBucurestiAuth.cookie },
      })
    );
    expect(listBucurestiRes.status).toBe(200);
    const listBucuresti = (await listBucurestiRes.json()) as { items: AdvanceDto[]; total: number };
    expect(listBucuresti.items.some((a) => a.id === oldAdv.id)).toBe(false);
    expect(listBucuresti.total).toBe(0);

    // 5. Extending the overdue advance deadline into the future clears its overdue status
    await extendDeadlineRoute(
      new Request(`http://localhost:3000/api/advances/${oldAdv.id}/extend-deadline`, {
        method: 'POST',
        headers: financiarGlobalAuth.jsonHeaders(true),
        body: JSON.stringify({
          version: 4,
          newDueDate: '2029-12-31',
          reason: 'Prelungire termen pentru curățare stare overdue',
        }),
      }),
      routeCtx(oldAdv.id)
    );
    const getClearedRes = await getAdvanceRoute(
      new Request(`http://localhost:3000/api/advances/${oldAdv.id}`, {
        headers: { cookie: volunteerClujAuth.cookie },
      }),
      routeCtx(oldAdv.id)
    );
    const clearedDto = ((await getClearedRes.json()) as { advance: AdvanceDto }).advance;
    expect(clearedDto.isOverdue).toBe(false);
    expect(clearedDto.daysOverdue).toBe(0);

    // 6. Settled advance refuses extend-deadline with 409 ADVANCE_ALREADY_SETTLED
    await prisma.advance.update({
      where: { id: oldAdv.id },
      data: { status: AdvanceStatus.SETTLED, settledAt: new Date() },
    });
    const extendSettledRes = await extendDeadlineRoute(
      new Request(`http://localhost:3000/api/advances/${oldAdv.id}/extend-deadline`, {
        method: 'POST',
        headers: financiarGlobalAuth.jsonHeaders(true),
        body: JSON.stringify({
          version: 5,
          newDueDate: '2030-01-15',
          reason: 'Încercare prelungire avans deja decontat',
        }),
      }),
      routeCtx(oldAdv.id)
    );
    expect(extendSettledRes.status).toBe(409);
    expect(((await extendSettledRes.json()) as { error: { code: string } }).error.code).toBe(
      P2_ERROR_CODES.ADVANCE_ALREADY_SETTLED
    );
  });

  it('executes runtime setLifecycleHooks (onSubmit, beforeAdvanceLock, onApprove, onIssue) with real ProjectBudget -> Advance lock order in PostgreSQL', async () => {
    const project = await prisma.project.findUniqueOrThrow({ where: { code: 'ROSDC' } });
    const budget = await prisma.projectBudget.create({
      data: {
        projectId: project.id,
        branch: Branch.CLUJ_NAPOCA,
        periodStart: new Date('2026-01-01T00:00:00.000Z'),
        periodEnd: new Date('2026-12-31T00:00:00.000Z'),
        limitMinor: 500_000,
        authorizationRef: `AUTH-${runTag}`,
        createdById: SEED_IDS.users.financiarGlobal,
      },
    });

    try {
      const hookLog: string[] = [];
      const hookedService = new AdvanceService({
        db: prisma,
        env: { ADVANCES_ENABLED: 'true' },
      });

      hookedService.setLifecycleHooks({
        async beforeAdvanceLock(tx, preAdvance) {
          hookLog.push(`beforeLock:${preAdvance.status}:${preAdvance.budgetId ?? 'none'}`);
          // Lock the matching ProjectBudget before Advance when not yet bound (Wave 3 #98 pattern)
          if (!preAdvance.budgetId) {
            await tx.$queryRaw`
              SELECT "id" FROM "ProjectBudget" WHERE "id" = ${budget.id} FOR UPDATE
            `;
          }
        },
        async onSubmit(_tx, adv, ctx) {
          hookLog.push(`onSubmit:${ctx.fromStatus}->${ctx.toStatus}:v${adv.version}`);
        },
        async onApprove(tx, adv, ctx) {
          hookLog.push(`onApprove:${ctx.fromStatus}->${ctx.toStatus}:v${adv.version}`);
          // Bind Advance.budgetId inside the same transaction so returned DTO reflects it
          await tx.advance.update({
            where: { id: adv.id },
            data: { budgetId: budget.id },
          });
        },
        async onIssue(_tx, adv, ctx) {
          hookLog.push(
            `onIssue:${ctx.fromStatus}->${ctx.toStatus}:budget=${adv.budgetId ?? 'none'}`
          );
        },
      });

      const volViewer: AuthenticatedViewer = {
        id: SEED_IDS.users.voluntarCluj,
        email: 'voluntar.cluj@example.com',
        name: 'Demo Voluntar Cluj',
        birthDate: null,
        syntheticParentalConsentRecorded: false,
        branch: Branch.CLUJ_NAPOCA,
        roles: [{ role: Role.VOLUNTAR, branch: Branch.CLUJ_NAPOCA }],
      };
      const coordViewer: AuthenticatedViewer = {
        id: SEED_IDS.users.coordinatorCluj,
        email: 'coordonator.cluj@example.com',
        name: 'Demo Coordonator Cluj',
        birthDate: null,
        syntheticParentalConsentRecorded: false,
        branch: Branch.CLUJ_NAPOCA,
        roles: [{ role: Role.COORDONATOR_FILIALA, branch: Branch.CLUJ_NAPOCA }],
      };
      const finViewer: AuthenticatedViewer = {
        id: SEED_IDS.users.financiarGlobal,
        email: 'financiar.global@example.com',
        name: 'Demo Financiar Global',
        birthDate: null,
        syntheticParentalConsentRecorded: false,
        branch: null,
        roles: [{ role: Role.FINANCIAR, branch: null }],
      };

      const { advance: created } = await hookedService.createAdvance(volViewer, {
        project: 'ROSDC',
        requestedMinor: 15_000,
        purpose: 'Test hook-uri runtime și ordine blocare buget',
      });
      createdAdvanceIds.push(created.id);

      await hookedService.submitAdvance(volViewer, created.id, { version: 1 });
      const approved = await hookedService.approveAdvance(coordViewer, created.id, { version: 2 });
      expect(approved.budgetId).toBe(budget.id);

      const issued = await hookedService.issueAdvance(finViewer, created.id, {
        version: 3,
        transactionDate: '2026-12-10',
        reference: 'OP-HOOK-LOCK-001',
      });
      expect(issued.status).toBe(AdvanceStatus.ISSUED);
      expect(issued.budgetId).toBe(budget.id);

      expect(hookLog).toEqual([
        'onSubmit:DRAFT->SUBMITTED:v2',
        'beforeLock:SUBMITTED:none',
        'onApprove:SUBMITTED->APPROVED:v3',
        `beforeLock:APPROVED:${budget.id}`,
        `onIssue:APPROVED->ISSUED:budget=${budget.id}`,
      ]);
    } finally {
      // Unbind and clean up budget row created for this test
      if (createdAdvanceIds.length > 0) {
        await prisma.advance.updateMany({
          where: { id: { in: createdAdvanceIds }, budgetId: budget.id },
          data: { budgetId: null },
        });
      }
      await prisma.projectBudget.deleteMany({ where: { id: budget.id } });
    }
  });
});
