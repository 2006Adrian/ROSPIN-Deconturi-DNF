import { AdvanceStatus, Branch, Role, type Prisma, type PrismaClient } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import {
  assertNewDueDateAfterCurrent,
  assertValidAdvanceTransition,
  computeSettlementDueDate,
  isValidAdvanceTransition,
  parseIsoCalendarDateToUtcDate,
  resolveAdvanceTargetStatus,
  validateIssuedAmountMatchesRequested,
} from '@/modules/advances/advance-state-machine';
import {
  ADVANCE_DETAIL_INCLUDE,
  AdvanceService,
  type AdvanceLifecycleHooks,
} from '@/modules/advances/advance.service';
import type { AuditService } from '@/modules/audit/audit.service';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import { AppError, ERROR_CODES, P2_ERROR_CODES } from '@/shared/contracts/errors';

const VOLUNTEER_CLUJ: AuthenticatedViewer = {
  id: 'user-vol-cluj',
  email: 'vol.cluj@example.com',
  name: 'Voluntar Cluj',
  birthDate: null,
  syntheticParentalConsentRecorded: false,
  branch: Branch.CLUJ_NAPOCA,
  roles: [{ role: Role.VOLUNTAR, branch: Branch.CLUJ_NAPOCA }],
};

const COORDINATOR_CLUJ: AuthenticatedViewer = {
  id: 'user-coord-cluj',
  email: 'coord.cluj@example.com',
  name: 'Coordonator Cluj',
  birthDate: null,
  syntheticParentalConsentRecorded: false,
  branch: Branch.CLUJ_NAPOCA,
  roles: [{ role: Role.COORDONATOR_FILIALA, branch: Branch.CLUJ_NAPOCA }],
};

const FINANCIAR_GLOBAL: AuthenticatedViewer = {
  id: 'user-fin-global',
  email: 'fin.global@example.com',
  name: 'Financiar Global',
  birthDate: null,
  syntheticParentalConsentRecorded: false,
  branch: null,
  roles: [{ role: Role.FINANCIAR, branch: null }],
};

function makeAdvanceRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'adv-1',
    authorId: VOLUNTEER_CLUJ.id,
    project: 'ROSDC',
    branch: Branch.CLUJ_NAPOCA,
    budgetId: null,
    requestedMinor: 50_000,
    issuedMinor: null,
    purpose: 'Achiziție materiale atelier robotică',
    status: AdvanceStatus.SUBMITTED,
    version: 2,
    rejectionReason: null,
    settlementDueDate: null,
    issuedTransactionDate: null,
    issuedReference: null,
    issuedById: null,
    approvedById: null,
    budgetOverspendJustification: null,
    submittedAt: new Date('2026-12-01T10:00:00.000Z'),
    approvedAt: null,
    issuedAt: null,
    settledAt: null,
    createdAt: new Date('2026-12-01T09:00:00.000Z'),
    updatedAt: new Date('2026-12-01T10:00:00.000Z'),
    author: { id: VOLUNTEER_CLUJ.id, name: VOLUNTEER_CLUJ.name },
    projectCatalog: { code: 'ROSDC', name: 'ROSDC' },
    settlements: [],
    deadlineExtensions: [],
    financialMovements: [],
    documents: [],
    ...overrides,
  };
}

describe('Advance state machine & pure invariants (#20 / P2-05)', () => {
  it('allows only valid AdvanceStatus transitions and rejects invalid or terminal transitions', () => {
    const validPairs: Array<[AdvanceStatus, AdvanceStatus]> = [
      [AdvanceStatus.DRAFT, AdvanceStatus.SUBMITTED],
      [AdvanceStatus.SUBMITTED, AdvanceStatus.APPROVED],
      [AdvanceStatus.SUBMITTED, AdvanceStatus.REJECTED],
      [AdvanceStatus.APPROVED, AdvanceStatus.ISSUED],
      [AdvanceStatus.APPROVED, AdvanceStatus.REJECTED],
      [AdvanceStatus.REJECTED, AdvanceStatus.SUBMITTED],
      [AdvanceStatus.ISSUED, AdvanceStatus.SETTLED],
    ];

    for (const [from, to] of validPairs) {
      expect(isValidAdvanceTransition(from, to)).toBe(true);
      expect(() => assertValidAdvanceTransition(from, to)).not.toThrow();
    }

    const invalidPairs: Array<[AdvanceStatus, AdvanceStatus]> = [
      [AdvanceStatus.DRAFT, AdvanceStatus.APPROVED],
      [AdvanceStatus.DRAFT, AdvanceStatus.ISSUED],
      [AdvanceStatus.DRAFT, AdvanceStatus.REJECTED],
      [AdvanceStatus.SUBMITTED, AdvanceStatus.ISSUED],
      [AdvanceStatus.SUBMITTED, AdvanceStatus.SETTLED],
      [AdvanceStatus.APPROVED, AdvanceStatus.SUBMITTED],
      [AdvanceStatus.APPROVED, AdvanceStatus.SETTLED],
      [AdvanceStatus.REJECTED, AdvanceStatus.APPROVED],
      [AdvanceStatus.ISSUED, AdvanceStatus.REJECTED],
      [AdvanceStatus.ISSUED, AdvanceStatus.APPROVED],
    ];

    for (const [from, to] of invalidPairs) {
      expect(isValidAdvanceTransition(from, to)).toBe(false);
      expect(() => assertValidAdvanceTransition(from, to)).toThrowError(AppError);
      try {
        assertValidAdvanceTransition(from, to);
      } catch (err) {
        expect((err as AppError).status).toBe(409);
        expect((err as AppError).code).toBe(P2_ERROR_CODES.ADVANCE_INVALID_STATUS);
      }
    }

    // SETTLED is strictly terminal
    for (const target of Object.values(AdvanceStatus)) {
      expect(isValidAdvanceTransition(AdvanceStatus.SETTLED, target)).toBe(false);
      try {
        assertValidAdvanceTransition(AdvanceStatus.SETTLED, target);
      } catch (err) {
        expect((err as AppError).status).toBe(409);
        expect((err as AppError).code).toBe(P2_ERROR_CODES.ADVANCE_ALREADY_SETTLED);
      }
    }
  });

  it('resolves target status by action and rejects illegal action-state combinations', () => {
    expect(resolveAdvanceTargetStatus('submit', AdvanceStatus.DRAFT)).toBe(AdvanceStatus.SUBMITTED);
    expect(resolveAdvanceTargetStatus('submit', AdvanceStatus.REJECTED)).toBe(
      AdvanceStatus.SUBMITTED
    );
    expect(resolveAdvanceTargetStatus('approve', AdvanceStatus.SUBMITTED)).toBe(
      AdvanceStatus.APPROVED
    );
    expect(resolveAdvanceTargetStatus('reject', AdvanceStatus.SUBMITTED)).toBe(
      AdvanceStatus.REJECTED
    );
    expect(resolveAdvanceTargetStatus('reject', AdvanceStatus.APPROVED)).toBe(
      AdvanceStatus.REJECTED
    );
    expect(resolveAdvanceTargetStatus('issue', AdvanceStatus.APPROVED)).toBe(AdvanceStatus.ISSUED);
    expect(resolveAdvanceTargetStatus('settle', AdvanceStatus.ISSUED)).toBe(AdvanceStatus.SETTLED);
    expect(resolveAdvanceTargetStatus('full_return', AdvanceStatus.ISSUED)).toBe(
      AdvanceStatus.SETTLED
    );

    expect(() => resolveAdvanceTargetStatus('issue', AdvanceStatus.SUBMITTED)).toThrowError(
      AppError
    );
    try {
      resolveAdvanceTargetStatus('reject', AdvanceStatus.SETTLED);
    } catch (err) {
      expect((err as AppError).code).toBe(P2_ERROR_CODES.ADVANCE_ALREADY_SETTLED);
    }
  });

  it('computes settlementDueDate accurately across month/year/leap-year boundaries', () => {
    expect(computeSettlementDueDate('2026-12-01')).toBe('2026-12-31');
    expect(computeSettlementDueDate('2026-12-15', 30)).toBe('2027-01-14');
    expect(computeSettlementDueDate('2024-02-01', 30)).toBe('2024-03-02'); // leap year
    expect(computeSettlementDueDate('2025-02-01', 30)).toBe('2025-03-03'); // non-leap year
    expect(computeSettlementDueDate('2026-03-20', 14)).toBe('2026-04-03'); // crosses DST boundary

    expect(() => computeSettlementDueDate('2026-02-31', 30)).toThrowError(AppError);
    expect(() => computeSettlementDueDate('2026-12-01', 0)).toThrowError(AppError);
    expect(() => computeSettlementDueDate('2026-12-01', 366)).toThrowError(AppError);
  });

  it('enforces issuedMinor === requestedMinor and returns requestedMinor when omitted', () => {
    expect(validateIssuedAmountMatchesRequested(50_000, undefined)).toBe(50_000);
    expect(validateIssuedAmountMatchesRequested(50_000, 50_000)).toBe(50_000);

    try {
      validateIssuedAmountMatchesRequested(50_000, 49_999);
      expect.unreachable('Should have thrown ADVANCE_ISSUED_AMOUNT_MISMATCH');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).status).toBe(409);
      expect((err as AppError).code).toBe(P2_ERROR_CODES.ADVANCE_ISSUED_AMOUNT_MISMATCH);
    }
  });

  it('validates that newDueDate is strictly after currentDueDate', () => {
    expect(() => assertNewDueDateAfterCurrent('2026-12-31', '2027-01-01')).not.toThrow();

    for (const invalid of ['2026-12-31', '2026-12-30', '2026-01-01']) {
      try {
        assertNewDueDateAfterCurrent('2026-12-31', invalid);
        expect.unreachable(`Expected ${invalid} to fail`);
      } catch (err) {
        expect(err).toBeInstanceOf(AppError);
        expect((err as AppError).status).toBe(400);
        expect((err as AppError).code).toBe(ERROR_CODES.VALIDATION_ERROR);
      }
    }

    expect(() => parseIsoCalendarDateToUtcDate('2026-02-30')).toThrowError(AppError);
  });
});

describe('AdvanceService unit guards, DTO projection & Wave 3 lifecycle hooks (#20 / P2-05)', () => {
  it('blocks every method with 403 FEATURE_DISABLED when ADVANCES_ENABLED is false', async () => {
    const mockDb = {
      $transaction: vi.fn(),
      advance: {
        findMany: vi.fn(),
        count: vi.fn(),
        findUnique: vi.fn(),
      },
    } as unknown as PrismaClient;

    const service = new AdvanceService({
      db: mockDb,
      env: { ADVANCES_ENABLED: 'false' },
    });

    const calls = [
      () => service.listAdvances(VOLUNTEER_CLUJ, { page: 1, pageSize: 25 }),
      () => service.getAdvance(VOLUNTEER_CLUJ, 'adv-1'),
      () =>
        service.createAdvance(VOLUNTEER_CLUJ, {
          project: 'ROSDC',
          requestedMinor: 10_000,
          purpose: 'Materiale proiect',
        }),
      () => service.updateAdvance(VOLUNTEER_CLUJ, 'adv-1', { version: 1, purpose: 'Scop nou' }),
      () => service.submitAdvance(VOLUNTEER_CLUJ, 'adv-1', { version: 1 }),
      () => service.approveAdvance(COORDINATOR_CLUJ, 'adv-1', { version: 2 }),
      () =>
        service.rejectAdvance(COORDINATOR_CLUJ, 'adv-1', {
          version: 2,
          reason: 'Buget insuficient',
        }),
      () =>
        service.issueAdvance(FINANCIAR_GLOBAL, 'adv-1', {
          version: 3,
          transactionDate: '2026-12-10',
          reference: 'OP-123',
        }),
      () =>
        service.extendAdvanceDeadline(FINANCIAR_GLOBAL, 'adv-1', {
          version: 4,
          newDueDate: '2027-01-31',
          reason: 'Eveniment reprogramat',
        }),
    ];

    for (const call of calls) {
      await expect(call()).rejects.toMatchObject({
        status: 403,
        code: ERROR_CODES.FEATURE_DISABLED,
      });
    }

    expect(mockDb.$transaction).not.toHaveBeenCalled();
    expect(mockDb.advance.findMany).not.toHaveBeenCalled();
    expect(mockDb.advance.findUnique).not.toHaveBeenCalled();
  });

  it('never selects fullPdfBytes or redactedPdfBytes in ADVANCE_DETAIL_INCLUDE', () => {
    const revSelect = ADVANCE_DETAIL_INCLUDE.documents.include.revisions.select as Record<
      string,
      unknown
    >;
    expect(revSelect.fullPdfBytes).toBeUndefined();
    expect(revSelect.redactedPdfBytes).toBeUndefined();
    expect(revSelect.fullSha256).toBe(true);
    expect(revSelect.redactedSha256).toBe(true);
  });

  it('rejects forbidden IBANs in free-text fields before opening a transaction (E06)', async () => {
    const mockDb = {
      $transaction: vi.fn(),
    } as unknown as PrismaClient;

    const service = new AdvanceService({
      db: mockDb,
      env: { ADVANCES_ENABLED: 'true' },
    });

    await expect(
      service.createAdvance(VOLUNTEER_CLUJ, {
        project: 'ROSDC',
        requestedMinor: 10_000,
        purpose: 'Transfer în contul RO49AAAA1B31007593840000',
      })
    ).rejects.toMatchObject({
      status: 400,
      code: ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT,
    });

    await expect(
      service.issueAdvance(FINANCIAR_GLOBAL, 'adv-1', {
        version: 3,
        transactionDate: '2026-12-10',
        reference: 'RO49AAAA1B31007593840000',
      })
    ).rejects.toMatchObject({
      status: 400,
      code: ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT,
    });

    expect(mockDb.$transaction).not.toHaveBeenCalled();
  });

  it('invokes optional AdvanceLifecycleHooks (onApprove, onIssue, onReject) inside the transaction', async () => {
    const onApprove = vi.fn().mockResolvedValue(undefined);
    const onIssue = vi.fn().mockResolvedValue(undefined);
    const onReject = vi.fn().mockResolvedValue(undefined);
    const hooks: AdvanceLifecycleHooks = { onApprove, onIssue, onReject };

    const auditLog = vi.fn().mockResolvedValue(undefined);
    const mockAudit: AuditService = { log: auditLog };

    let currentRow = makeAdvanceRow({ status: AdvanceStatus.SUBMITTED, version: 2 });
    const mockTx = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: currentRow.id }]),
      advance: {
        findUnique: vi.fn().mockImplementation(async () => currentRow),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: vi.fn().mockImplementation(async () => currentRow),
      },
      financialMovement: {
        create: vi.fn().mockResolvedValue({ id: 'fm-1' }),
      },
    } as unknown as Prisma.TransactionClient;

    const mockDb = {
      $transaction: vi
        .fn()
        .mockImplementation(async (fn: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
          fn(mockTx)
        ),
    } as unknown as PrismaClient;

    const fixedNow = new Date('2026-12-12T10:00:00.000Z');
    const service = new AdvanceService({
      db: mockDb,
      auditService: mockAudit,
      now: () => fixedNow,
      env: { ADVANCES_ENABLED: 'true', ADVANCE_DEFAULT_SETTLEMENT_DAYS: '15' },
      lifecycleHooks: hooks,
    });

    // 1. Approve
    await service.approveAdvance(COORDINATOR_CLUJ, 'adv-1', {
      version: 2,
      overspendJustification: 'Aprobat conform deciziei de proiect',
    });
    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(onApprove.mock.calls[0]?.[0]).toBe(mockTx);
    expect(onApprove.mock.calls[0]?.[1]).toMatchObject({
      id: 'adv-1',
      status: AdvanceStatus.APPROVED,
      version: 3,
    });
    expect(onApprove.mock.calls[0]?.[2]).toMatchObject({
      fromStatus: AdvanceStatus.SUBMITTED,
      toStatus: AdvanceStatus.APPROVED,
      nextVersion: 3,
      overspendJustification: 'Aprobat conform deciziei de proiect',
    });

    // 2. Issue
    currentRow = makeAdvanceRow({ status: AdvanceStatus.APPROVED, version: 3 });
    await service.issueAdvance(FINANCIAR_GLOBAL, 'adv-1', {
      version: 3,
      transactionDate: '2026-12-12',
      reference: 'OP-2026-009',
    });
    expect(onIssue).toHaveBeenCalledTimes(1);
    expect(onIssue.mock.calls[0]?.[1]).toMatchObject({
      id: 'adv-1',
      status: AdvanceStatus.ISSUED,
      issuedMinor: 50_000,
      version: 4,
    });
    expect(onIssue.mock.calls[0]?.[2]).toMatchObject({
      fromStatus: AdvanceStatus.APPROVED,
      toStatus: AdvanceStatus.ISSUED,
      settlementDueDate: '2026-12-27',
    });

    // 3. Reject
    currentRow = makeAdvanceRow({ status: AdvanceStatus.APPROVED, version: 3 });
    await service.rejectAdvance(FINANCIAR_GLOBAL, 'adv-1', {
      version: 3,
      reason: 'Documentație neclară pentru emitere',
    });
    expect(onReject).toHaveBeenCalledTimes(1);
    expect(onReject.mock.calls[0]?.[1]).toMatchObject({
      id: 'adv-1',
      status: AdvanceStatus.REJECTED,
      version: 4,
    });
    expect(onReject.mock.calls[0]?.[2]).toMatchObject({
      fromStatus: AdvanceStatus.APPROVED,
      toStatus: AdvanceStatus.REJECTED,
      rejectionReason: 'Documentație neclară pentru emitere',
    });
  });

  it('supports runtime setLifecycleHooks, invokes onSubmit before AuditLog, and enforces ProjectBudget -> beforeAdvanceLock -> Advance lock order', async () => {
    const events: string[] = [];
    const onSubmit = vi.fn().mockImplementation(async () => {
      events.push('hook:onSubmit');
    });
    const beforeAdvanceLock = vi.fn().mockImplementation(async () => {
      events.push('hook:beforeAdvanceLock');
    });
    const onApprove = vi.fn().mockImplementation(async () => {
      events.push('hook:onApprove');
    });

    const mockAudit: AuditService = {
      log: vi.fn().mockImplementation(async (_tx, entry) => {
        events.push(`audit:${entry.action}`);
      }),
    };

    let currentRow = makeAdvanceRow({
      status: AdvanceStatus.DRAFT,
      version: 1,
      budgetId: 'budget-123',
    });

    const mockTx = {
      $queryRaw: vi
        .fn()
        .mockImplementation(async (strings: TemplateStringsArray, ...vals: unknown[]) => {
          const sql = strings.join('?');
          if (sql.includes('"ProjectBudget"')) {
            events.push(`lock:ProjectBudget:${String(vals[0])}`);
            return [{ id: String(vals[0]) }];
          }
          if (sql.includes('"Advance"')) {
            events.push(`lock:Advance:${String(vals[0])}`);
            return [{ id: String(vals[0]) }];
          }
          return [];
        }),
      advance: {
        findUnique: vi.fn().mockImplementation(async () => currentRow),
        findMany: vi.fn().mockResolvedValue([]),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: vi.fn().mockImplementation(async () => currentRow),
      },
      financialMovement: {
        create: vi.fn().mockResolvedValue({ id: 'fm-1' }),
      },
    } as unknown as Prisma.TransactionClient;

    const mockDb = {
      $transaction: vi
        .fn()
        .mockImplementation(async (fn: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
          fn(mockTx)
        ),
    } as unknown as PrismaClient;

    const service = new AdvanceService({
      db: mockDb,
      auditService: mockAudit,
      now: () => new Date('2026-12-12T10:00:00.000Z'),
      env: { ADVANCES_ENABLED: 'true' },
    });

    // Attach hooks at runtime via setLifecycleHooks
    service.setLifecycleHooks({
      onSubmit,
      beforeAdvanceLock,
      onApprove,
    });

    // 1. submitAdvance calls onSubmit BEFORE audit.log
    await service.submitAdvance(VOLUNTEER_CLUJ, 'adv-1', { version: 1 });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0]?.[0]).toBe(mockTx);
    expect(onSubmit.mock.calls[0]?.[1]).toMatchObject({
      id: 'adv-1',
      status: AdvanceStatus.SUBMITTED,
      version: 2,
    });
    expect(onSubmit.mock.calls[0]?.[2]).toMatchObject({
      fromStatus: AdvanceStatus.DRAFT,
      toStatus: AdvanceStatus.SUBMITTED,
      nextVersion: 2,
    });
    expect(events).toEqual(['lock:Advance:adv-1', 'hook:onSubmit', 'audit:advance.submitted']);

    // 2. approveAdvance locks ProjectBudget -> calls beforeAdvanceLock -> locks Advance -> calls onApprove -> audit.log
    events.length = 0;
    currentRow = makeAdvanceRow({
      status: AdvanceStatus.SUBMITTED,
      version: 2,
      budgetId: 'budget-123',
    });
    await service.approveAdvance(COORDINATOR_CLUJ, 'adv-1', { version: 2 });
    expect(beforeAdvanceLock).toHaveBeenCalledTimes(1);
    expect(beforeAdvanceLock).toHaveBeenCalledWith(
      mockTx,
      expect.objectContaining({
        id: 'adv-1',
        project: 'ROSDC',
        branch: Branch.CLUJ_NAPOCA,
        budgetId: 'budget-123',
        status: AdvanceStatus.SUBMITTED,
        requestedMinor: 50_000,
      })
    );
    expect(events).toEqual([
      'lock:ProjectBudget:budget-123',
      'hook:beforeAdvanceLock',
      'lock:Advance:adv-1',
      'hook:onApprove',
      'audit:advance.approved',
    ]);

    // 3. issueAdvance also locks ProjectBudget -> beforeAdvanceLock -> Advance
    events.length = 0;
    currentRow = makeAdvanceRow({
      status: AdvanceStatus.APPROVED,
      version: 3,
      budgetId: 'budget-123',
    });
    await service.issueAdvance(FINANCIAR_GLOBAL, 'adv-1', {
      version: 3,
      transactionDate: '2026-12-12',
      reference: 'OP-LOCK-001',
    });
    expect(events).toEqual([
      'lock:ProjectBudget:budget-123',
      'hook:beforeAdvanceLock',
      'lock:Advance:adv-1',
      'audit:advance.issued',
    ]);

    // 4. rejectAdvance also locks ProjectBudget -> beforeAdvanceLock -> Advance
    events.length = 0;
    currentRow = makeAdvanceRow({
      status: AdvanceStatus.APPROVED,
      version: 3,
      budgetId: 'budget-123',
    });
    await service.rejectAdvance(FINANCIAR_GLOBAL, 'adv-1', {
      version: 3,
      reason: 'Verificare ordin blocare',
    });
    expect(events).toEqual([
      'lock:ProjectBudget:budget-123',
      'hook:beforeAdvanceLock',
      'lock:Advance:adv-1',
      'audit:advance.rejected',
    ]);
  });

  it('derives isOverdue against Europe/Bucharest calendar day using injected clock', async () => {
    const issuedRow = makeAdvanceRow({
      status: AdvanceStatus.ISSUED,
      issuedMinor: 50_000,
      issuedAt: new Date('2026-11-15T10:00:00.000Z'),
      issuedTransactionDate: new Date('2026-11-15T00:00:00.000Z'),
      issuedReference: 'OP-1',
      issuedById: FINANCIAR_GLOBAL.id,
      settlementDueDate: new Date('2026-12-15T00:00:00.000Z'),
    });

    const mockDb = {
      advance: {
        findUnique: vi.fn().mockResolvedValue(issuedRow),
      },
    } as unknown as PrismaClient;

    // 2026-12-15 21:30 UTC == 2026-12-15 23:30 Europe/Bucharest -> due today, NOT overdue
    const serviceDueToday = new AdvanceService({
      db: mockDb,
      now: () => new Date('2026-12-15T21:30:00.000Z'),
      env: { ADVANCES_ENABLED: 'true' },
    });
    const dtoToday = await serviceDueToday.getAdvance(VOLUNTEER_CLUJ, 'adv-1');
    expect(dtoToday.status).toBe(AdvanceStatus.ISSUED);
    expect(dtoToday.isOverdue).toBe(false);
    expect(dtoToday.daysUntilDue).toBe(0);
    expect(dtoToday.daysOverdue).toBe(0);

    // 2026-12-15 22:30 UTC == 2026-12-16 00:30 Europe/Bucharest -> 1 day overdue
    const serviceOverdue = new AdvanceService({
      db: mockDb,
      now: () => new Date('2026-12-15T22:30:00.000Z'),
      env: { ADVANCES_ENABLED: 'true' },
    });
    const dtoOverdue = await serviceOverdue.getAdvance(VOLUNTEER_CLUJ, 'adv-1');
    expect(dtoOverdue.status).toBe(AdvanceStatus.ISSUED);
    expect(dtoOverdue.isOverdue).toBe(true);
    expect(dtoOverdue.daysUntilDue).toBe(0);
    expect(dtoOverdue.daysOverdue).toBe(1);
  });
});
