import { randomUUID } from 'node:crypto';
import {
  AdvanceSettlementMode,
  AdvanceStatus,
  Branch,
  BudgetEntryKind,
  BudgetEntrySourceType,
  DocumentType,
  ExpenseStatus,
  PrismaClient,
} from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuditService } from '@/modules/audit/audit.service';
import { checkP2FlagTransitionSafety } from '@/modules/reconciliation/flag-safety.service';
import {
  BACKFILL_AUDIT_ACTION,
  buildBackfillIdempotencyKey,
  runHistoricalBudgetBackfill,
  verifyBudgetLedgerDrift,
} from '@/modules/reconciliation/p2-backfill.service';
import { SEED_IDS, runSeed } from '../../../prisma/seed';

const describePg = process.env.DATABASE_URL?.trim() ? describe : describe.skip;

const run = `p2-12-${randomUUID().slice(0, 8)}`;
const AUTHOR = SEED_IDS.users.voluntarCluj;
const COORDINATOR = SEED_IDS.users.coordinatorCluj;
const FINANCE = SEED_IDS.users.financiarGlobal;
const SYNTHETIC_IBAN = 'RO00TEST0000000000009999';
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

describePg('P2-12 Historical Budget Backfill, Drift Verifier & Flag Safety (PostgreSQL)', () => {
  const client = new PrismaClient();
  let seq = 0;
  const nextId = (kind: string) => `${run}-${kind}-${++seq}`;

  let configuredProjectCode = '';
  let unconfiguredProjectCode = '';
  let budgetId = '';

  let draftExpenseId = '';
  let submittedExpenseId = '';
  let rejectedExpenseId = '';
  let approvedExpenseId = '';
  let verifiedExpenseId = '';
  let paidExpenseId = '';
  let unconfiguredExpenseId = '';
  let outOfPeriodExpenseId = '';
  let historicalAuditId = '';

  beforeAll(async () => {
    await runSeed(client);

    const configuredProject = await client.project.create({
      data: {
        id: nextId('project-cfg'),
        code: `${run.toUpperCase()}_CFG`,
        name: 'Proiect Backfill Configurat',
      },
    });
    configuredProjectCode = configuredProject.code;

    const unconfiguredProject = await client.project.create({
      data: {
        id: nextId('project-uncfg'),
        code: `${run.toUpperCase()}_UNCFG`,
        name: 'Proiect Fara Buget',
      },
    });
    unconfiguredProjectCode = unconfiguredProject.code;

    const budget = await client.projectBudget.create({
      data: {
        id: nextId('budget'),
        projectId: configuredProject.id,
        branch: Branch.CLUJ_NAPOCA,
        periodStart: day('2026-01-01'),
        periodEnd: day('2026-12-31'),
        limitMinor: 500_000,
        createdById: FINANCE,
      },
    });
    budgetId = budget.id;

    // Historical G0 expenses (all created with budgetId = NULL)
    const draftExp = await client.expense.create({
      data: {
        id: nextId('exp-draft'),
        authorId: AUTHOR,
        project: configuredProjectCode,
        branch: Branch.CLUJ_NAPOCA,
        status: ExpenseStatus.DRAFT,
        iban: SYNTHETIC_IBAN,
        totalMinor: 5_000,
        lines: {
          create: {
            id: nextId('line'),
            date: day('2026-05-01'),
            supplier: 'Draft Supplier SRL',
            documentType: DocumentType.FISCAL_RECEIPT,
            documentNumber: 'BF-DRAFT-1',
            amountMinor: 5_000,
          },
        },
      },
    });
    draftExpenseId = draftExp.id;

    const submittedExp = await client.expense.create({
      data: {
        id: nextId('exp-submitted'),
        authorId: AUTHOR,
        project: configuredProjectCode,
        branch: Branch.CLUJ_NAPOCA,
        status: ExpenseStatus.SUBMITTED,
        iban: SYNTHETIC_IBAN,
        totalMinor: 7_500,
        submittedAt: new Date('2026-05-02T10:00:00.000Z'),
        lines: {
          create: {
            id: nextId('line'),
            date: day('2026-05-02'),
            supplier: 'Submitted Supplier SRL',
            documentType: DocumentType.FISCAL_RECEIPT,
            documentNumber: 'BF-SUB-1',
            amountMinor: 7_500,
          },
        },
      },
    });
    submittedExpenseId = submittedExp.id;

    const rejectedExp = await client.expense.create({
      data: {
        id: nextId('exp-rejected'),
        authorId: AUTHOR,
        project: configuredProjectCode,
        branch: Branch.CLUJ_NAPOCA,
        status: ExpenseStatus.REJECTED,
        rejectionReason: 'Document neclar',
        iban: SYNTHETIC_IBAN,
        totalMinor: 9_000,
        submittedAt: new Date('2026-05-03T10:00:00.000Z'),
        lines: {
          create: {
            id: nextId('line'),
            date: day('2026-05-03'),
            supplier: 'Rejected Supplier SRL',
            documentType: DocumentType.FISCAL_RECEIPT,
            documentNumber: 'BF-REJ-1',
            amountMinor: 9_000,
          },
        },
      },
    });
    rejectedExpenseId = rejectedExp.id;

    const approvedExp = await client.expense.create({
      data: {
        id: nextId('exp-approved'),
        authorId: AUTHOR,
        project: configuredProjectCode,
        branch: Branch.CLUJ_NAPOCA,
        status: ExpenseStatus.APPROVED,
        iban: SYNTHETIC_IBAN,
        totalMinor: 12_000,
        submittedAt: new Date('2026-05-04T10:00:00.000Z'),
        approvedAt: new Date('2026-05-05T10:00:00.000Z'),
        lines: {
          create: {
            id: nextId('line'),
            date: day('2026-05-04'),
            supplier: 'Approved Supplier SRL',
            documentType: DocumentType.INVOICE,
            documentNumber: 'FAC-APP-1',
            amountMinor: 12_000,
          },
        },
      },
    });
    approvedExpenseId = approvedExp.id;

    const verifiedExp = await client.expense.create({
      data: {
        id: nextId('exp-verified'),
        authorId: AUTHOR,
        project: configuredProjectCode,
        branch: Branch.CLUJ_NAPOCA,
        status: ExpenseStatus.VERIFIED,
        iban: SYNTHETIC_IBAN,
        totalMinor: 18_000,
        submittedAt: new Date('2026-05-06T10:00:00.000Z'),
        approvedAt: new Date('2026-05-07T10:00:00.000Z'),
        verifiedAt: new Date('2026-05-08T10:00:00.000Z'),
        lines: {
          create: {
            id: nextId('line'),
            date: day('2026-05-06'),
            supplier: 'Verified Supplier SRL',
            documentType: DocumentType.INVOICE,
            documentNumber: 'FAC-VER-1',
            amountMinor: 18_000,
          },
        },
      },
    });
    verifiedExpenseId = verifiedExp.id;

    const paidExp = await client.expense.create({
      data: {
        id: nextId('exp-paid'),
        authorId: AUTHOR,
        project: configuredProjectCode,
        branch: Branch.CLUJ_NAPOCA,
        status: ExpenseStatus.PAID,
        iban: SYNTHETIC_IBAN,
        totalMinor: 25_000,
        expenseContentVersion: 2,
        submittedAt: new Date('2026-06-15T10:00:00.000Z'),
        approvedAt: new Date('2026-06-16T10:00:00.000Z'),
        verifiedAt: new Date('2026-06-17T10:00:00.000Z'),
        paidAt: new Date('2026-06-18T10:00:00.000Z'),
        lines: {
          create: [
            {
              id: nextId('line'),
              date: day('2026-06-14'),
              supplier: 'Paid Supplier B SRL',
              documentType: DocumentType.INVOICE,
              documentNumber: 'FAC-PAID-2',
              amountMinor: 15_000,
            },
            {
              id: nextId('line'),
              date: day('2026-06-10'),
              supplier: 'Paid Supplier A SRL',
              documentType: DocumentType.FISCAL_RECEIPT,
              documentNumber: 'BF-PAID-1',
              amountMinor: 10_000,
            },
          ],
        },
      },
    });
    paidExpenseId = paidExp.id;

    // Historical audit log row that MUST never be mutated or deleted by backfill
    const histAudit = await client.auditLog.create({
      data: {
        id: nextId('audit-hist'),
        actorId: FINANCE,
        action: 'decont.paid',
        entity: 'Expense',
        entityId: paidExpenseId,
        details: { historical: true, totalMinor: 25_000 },
      },
    });
    historicalAuditId = histAudit.id;

    // Expense on a project with NO configured ProjectBudget -> stays NOT_CONFIGURED
    const unconfiguredExp = await client.expense.create({
      data: {
        id: nextId('exp-unconfigured'),
        authorId: AUTHOR,
        project: unconfiguredProjectCode,
        branch: Branch.CLUJ_NAPOCA,
        status: ExpenseStatus.PAID,
        iban: SYNTHETIC_IBAN,
        totalMinor: 33_000,
        submittedAt: new Date('2026-05-10T10:00:00.000Z'),
        paidAt: new Date('2026-05-12T10:00:00.000Z'),
        lines: {
          create: {
            id: nextId('line'),
            date: day('2026-05-10'),
            supplier: 'Unconfigured Project SRL',
            documentType: DocumentType.INVOICE,
            documentNumber: 'FAC-UNCFG-1',
            amountMinor: 33_000,
          },
        },
      },
    });
    unconfiguredExpenseId = unconfiguredExp.id;

    // Expense whose earliest line date falls outside the 2026 budget period -> stays NOT_CONFIGURED
    const outOfPeriodExp = await client.expense.create({
      data: {
        id: nextId('exp-out-of-period'),
        authorId: AUTHOR,
        project: configuredProjectCode,
        branch: Branch.CLUJ_NAPOCA,
        status: ExpenseStatus.APPROVED,
        iban: SYNTHETIC_IBAN,
        totalMinor: 11_000,
        submittedAt: new Date('2025-12-20T10:00:00.000Z'),
        approvedAt: new Date('2025-12-21T10:00:00.000Z'),
        lines: {
          create: {
            id: nextId('line'),
            date: day('2025-12-19'),
            supplier: 'Previous Year SRL',
            documentType: DocumentType.FISCAL_RECEIPT,
            documentNumber: 'BF-2025-1',
            amountMinor: 11_000,
          },
        },
      },
    });
    outOfPeriodExpenseId = outOfPeriodExp.id;
  });

  afterAll(async () => {
    const mine = { startsWith: run };
    await client.auditLog.deleteMany({
      where: {
        OR: [{ id: mine }, { entity: 'Expense', entityId: mine }],
      },
    });
    await client.budgetEntry.deleteMany({
      where: {
        OR: [{ budgetId: mine }, { sourceId: mine }],
      },
    });
    await client.advanceSettlement.deleteMany({
      where: {
        OR: [{ advanceId: mine }, { expenseId: mine }],
      },
    });
    await client.advance.deleteMany({ where: { id: mine } });
    await client.expenseLine.deleteMany({ where: { expenseId: mine } });
    await client.expense.deleteMany({ where: { id: mine } });
    await client.budgetAllocationEvent.deleteMany({ where: { budgetId: mine } });
    await client.projectBudget.deleteMany({ where: { id: mine } });
    await client.project.deleteMany({ where: { id: mine } });
    await client.$disconnect();
  });

  it('performs dry-run with zero database writes and reports unbackfilled expenses on flag-enable check', async () => {
    const scopedExpenseIds = [
      draftExpenseId,
      submittedExpenseId,
      rejectedExpenseId,
      approvedExpenseId,
      verifiedExpenseId,
      paidExpenseId,
      unconfiguredExpenseId,
      outOfPeriodExpenseId,
    ];

    const flagReportBefore = await checkP2FlagTransitionSafety(
      client,
      { PROJECT_BUDGETS_ENABLED: false, ADVANCES_ENABLED: false },
      { PROJECT_BUDGETS_ENABLED: true, ADVANCES_ENABLED: false }
    );
    expect(flagReportBefore.status).toBe('WARN');
    expect(flagReportBefore.safeToProceed).toBe(true);
    expect(flagReportBefore.warnings.map((w) => w.code)).toContain(
      'UNBACKFILLED_HISTORICAL_EXPENSES'
    );
    expect(flagReportBefore.snapshot.unbackfilledMatchingExpensesCount).toBeGreaterThanOrEqual(3);

    const dryReport = await runHistoricalBudgetBackfill(client, {
      mode: 'dry-run',
      actorId: FINANCE,
      expenseIds: scopedExpenseIds,
    });

    expect(dryReport.mode).toBe('dry-run');
    expect(dryReport.scannedCount).toBe(5); // APPROVED, VERIFIED, PAID, UNCONFIGURED, OUT_OF_PERIOD
    expect(dryReport.matchedCount).toBe(3);
    expect(dryReport.wouldReconcileCount).toBe(3);
    expect(dryReport.reconciledCount).toBe(0);
    expect(dryReport.notConfiguredCount).toBe(2);
    expect(dryReport.budgetEntriesCreated).toBe(0);

    // Earliest line date selected for PAID expense (2026-06-10 < 2026-06-14)
    const paidItem = dryReport.items.find((i) => i.expenseId === paidExpenseId);
    expect(paidItem?.effectiveDate).toBe('2026-06-10');
    expect(paidItem?.entryKind).toBe(BudgetEntryKind.SPEND);
    expect(paidItem?.spentDeltaMinor).toBe(25_000);
    expect(paidItem?.reservedDeltaMinor).toBe(0);

    // Verify ZERO writes occurred during dry-run
    const boundCount = await client.expense.count({
      where: { id: { in: scopedExpenseIds }, budgetId: { not: null } },
    });
    expect(boundCount).toBe(0);
    const entryCount = await client.budgetEntry.count({ where: { budgetId } });
    expect(entryCount).toBe(0);
    const backfillAuditCount = await client.auditLog.count({
      where: { action: BACKFILL_AUDIT_ACTION, entityId: { in: scopedExpenseIds } },
    });
    expect(backfillAuditCount).toBe(0);
  });

  it('applies idempotently across repeated runs, preserves untouched/unconfigured rows, emits IBAN-free audit logs, and passes drift verification', async () => {
    const scopedExpenseIds = [
      draftExpenseId,
      submittedExpenseId,
      rejectedExpenseId,
      approvedExpenseId,
      verifiedExpenseId,
      paidExpenseId,
      unconfiguredExpenseId,
      outOfPeriodExpenseId,
    ];

    const firstApply = await runHistoricalBudgetBackfill(client, {
      mode: 'apply',
      actorId: FINANCE,
      expenseIds: scopedExpenseIds,
    });

    expect(firstApply.mode).toBe('apply');
    expect(firstApply.scannedCount).toBe(5);
    expect(firstApply.matchedCount).toBe(3);
    expect(firstApply.reconciledCount).toBe(3);
    expect(firstApply.notConfiguredCount).toBe(2);
    expect(firstApply.budgetEntriesCreated).toBe(3);

    // Second apply MUST be 100% idempotent (0 new entries, 0 reconciled, 0 drift)
    const secondApply = await runHistoricalBudgetBackfill(client, {
      mode: 'apply',
      actorId: FINANCE,
      expenseIds: scopedExpenseIds,
    });

    expect(secondApply.scannedCount).toBe(2); // only the 2 NOT_CONFIGURED expenses still have budgetId=NULL
    expect(secondApply.matchedCount).toBe(0);
    expect(secondApply.reconciledCount).toBe(0);
    expect(secondApply.notConfiguredCount).toBe(2);
    expect(secondApply.budgetEntriesCreated).toBe(0);

    // Verify DRAFT, SUBMITTED, REJECTED, UNCONFIGURED, and OUT_OF_PERIOD remain untouched (budgetId = NULL)
    const untouched = await client.expense.findMany({
      where: {
        id: {
          in: [
            draftExpenseId,
            submittedExpenseId,
            rejectedExpenseId,
            unconfiguredExpenseId,
            outOfPeriodExpenseId,
          ],
        },
      },
      select: { id: true, status: true, budgetId: true },
    });
    for (const row of untouched) {
      expect(row.budgetId).toBeNull();
    }

    // Verify NO dummy budget was fabricated for unconfigured project
    const unconfiguredBudgetCount = await client.projectBudget.count({
      where: { project: { code: unconfiguredProjectCode } },
    });
    expect(unconfiguredBudgetCount).toBe(0);

    // Verify reconciled expenses kept exact status & totalMinor and gained budgetId
    const reconciledRows = await client.expense.findMany({
      where: { id: { in: [approvedExpenseId, verifiedExpenseId, paidExpenseId] } },
      select: { id: true, status: true, totalMinor: true, budgetId: true },
    });
    const byId = new Map(reconciledRows.map((r) => [r.id, r]));
    expect(byId.get(approvedExpenseId)).toMatchObject({
      status: ExpenseStatus.APPROVED,
      totalMinor: 12_000,
      budgetId,
    });
    expect(byId.get(verifiedExpenseId)).toMatchObject({
      status: ExpenseStatus.VERIFIED,
      totalMinor: 18_000,
      budgetId,
    });
    expect(byId.get(paidExpenseId)).toMatchObject({
      status: ExpenseStatus.PAID,
      totalMinor: 25_000,
      budgetId,
    });

    // Verify exact 3 BudgetEntry rows with deterministic idempotency keys and zero duplicates
    const entries = await client.budgetEntry.findMany({
      where: { budgetId },
      orderBy: { idempotencyKey: 'asc' },
    });
    expect(entries).toHaveLength(3);
    expect(entries.map((e) => e.idempotencyKey).sort()).toEqual(
      [
        buildBackfillIdempotencyKey(approvedExpenseId, ExpenseStatus.APPROVED),
        buildBackfillIdempotencyKey(verifiedExpenseId, ExpenseStatus.VERIFIED),
        buildBackfillIdempotencyKey(paidExpenseId, ExpenseStatus.PAID),
      ].sort()
    );

    // Verify atomic AuditLog rows exist, contain zero IBAN, and historical AuditLog is untouched
    const backfillAudits = await client.auditLog.findMany({
      where: { action: BACKFILL_AUDIT_ACTION, entityId: { in: scopedExpenseIds } },
    });
    expect(backfillAudits).toHaveLength(3);
    for (const logRow of backfillAudits) {
      expect(JSON.stringify(logRow.details)).not.toContain(SYNTHETIC_IBAN);
      expect(JSON.stringify(logRow.details)).not.toContain('RO00TEST');
    }

    const histAudit = await client.auditLog.findUnique({ where: { id: historicalAuditId } });
    expect(histAudit).not.toBeNull();
    expect(histAudit?.action).toBe('decont.paid');
    expect(histAudit?.details).toEqual({ historical: true, totalMinor: 25_000 });

    // Verify zero ledger drift for our budget
    const driftReport = await verifyBudgetLedgerDrift(client, { budgetIds: [budgetId] });
    expect(driftReport).toEqual({
      ok: true,
      checkedBudgets: 1,
      mismatches: [],
    });
  });

  it('verifies ledger drift across linked Advance + Expense net reservation max(E-A,0) and detects deliberate mismatch', async () => {
    // Add an ISSUED advance (A = 30_000), a linked APPROVED expense (E = 45_000 -> net R = 15_000),
    // and an APPROVED advance (R = 20_000) bound to our budget.
    const issuedAdv = await client.advance.create({
      data: {
        id: nextId('adv-issued'),
        authorId: AUTHOR,
        project: configuredProjectCode,
        branch: Branch.CLUJ_NAPOCA,
        budgetId,
        requestedMinor: 30_000,
        issuedMinor: 30_000,
        issuedAt: new Date('2026-07-01T10:00:00.000Z'),
        issuedTransactionDate: day('2026-07-01'),
        issuedReference: 'OP-P212-001',
        issuedById: FINANCE,
        approvedById: COORDINATOR,
        settlementDueDate: day('2026-07-31'),
        status: AdvanceStatus.ISSUED,
        purpose: 'Avans test reconciliere',
      },
    });

    const approvedAdv = await client.advance.create({
      data: {
        id: nextId('adv-approved'),
        authorId: AUTHOR,
        project: configuredProjectCode,
        branch: Branch.CLUJ_NAPOCA,
        budgetId,
        requestedMinor: 20_000,
        approvedById: COORDINATOR,
        approvedAt: new Date('2026-07-02T10:00:00.000Z'),
        status: AdvanceStatus.APPROVED,
        purpose: 'Avans aprobat neemis',
      },
    });

    const linkedExp = await client.expense.create({
      data: {
        id: nextId('exp-linked'),
        authorId: AUTHOR,
        project: configuredProjectCode,
        branch: Branch.CLUJ_NAPOCA,
        budgetId,
        status: ExpenseStatus.APPROVED,
        iban: SYNTHETIC_IBAN,
        totalMinor: 45_000,
        submittedAt: new Date('2026-07-03T10:00:00.000Z'),
        approvedAt: new Date('2026-07-04T10:00:00.000Z'),
      },
    });

    await client.advanceSettlement.create({
      data: {
        id: nextId('settlement'),
        advanceId: issuedAdv.id,
        expenseId: linkedExp.id,
      },
    });

    // Post matching ledger entries (Advance APPROVED +20_000 R, Advance ISSUED +30_000 A,
    // Linked Expense APPROVED +max(45_000 - 30_000, 0) = +15_000 R)
    await client.budgetEntry.createMany({
      data: [
        {
          budgetId,
          sourceType: BudgetEntrySourceType.ADVANCE,
          sourceId: issuedAdv.id,
          sourceVersion: 1,
          kind: BudgetEntryKind.ADVANCE_ISSUE,
          reservedDeltaMinor: 0,
          spentDeltaMinor: 0,
          advanceDeltaMinor: 30_000,
          idempotencyKey: `${run}:adv-issued:${issuedAdv.id}`,
          actorId: FINANCE,
        },
        {
          budgetId,
          sourceType: BudgetEntrySourceType.ADVANCE,
          sourceId: approvedAdv.id,
          sourceVersion: 1,
          kind: BudgetEntryKind.RESERVE,
          reservedDeltaMinor: 20_000,
          spentDeltaMinor: 0,
          advanceDeltaMinor: 0,
          idempotencyKey: `${run}:adv-approved:${approvedAdv.id}`,
          actorId: COORDINATOR,
        },
        {
          budgetId,
          sourceType: BudgetEntrySourceType.EXPENSE,
          sourceId: linkedExp.id,
          sourceVersion: 1,
          kind: BudgetEntryKind.RESERVE,
          reservedDeltaMinor: 15_000,
          spentDeltaMinor: 0,
          advanceDeltaMinor: 0,
          idempotencyKey: `${run}:exp-linked:${linkedExp.id}`,
          actorId: COORDINATOR,
        },
      ],
    });

    // Must report 0 drift
    const cleanDrift = await verifyBudgetLedgerDrift(client, { budgetIds: [budgetId] });
    expect(cleanDrift.ok).toBe(true);
    expect(cleanDrift.mismatches).toHaveLength(0);

    // Test flag-transition safety on live DB with open ISSUED + APPROVED advances, unsettled
    // AdvanceSettlement, and active budget R > 0 & A > 0
    const disableAdvancesReport = await checkP2FlagTransitionSafety(
      client,
      { PROJECT_BUDGETS_ENABLED: true, ADVANCES_ENABLED: true },
      { PROJECT_BUDGETS_ENABLED: true, ADVANCES_ENABLED: false }
    );
    expect(disableAdvancesReport.status).toBe('BLOCKED');
    expect(disableAdvancesReport.safeToProceed).toBe(false);
    expect(disableAdvancesReport.blockers.map((b) => b.code)).toEqual(
      expect.arrayContaining([
        'OPEN_ISSUED_ADVANCES',
        'OPEN_APPROVED_ADVANCES',
        'ACTIVE_UNSETTLED_SETTLEMENTS',
      ])
    );

    const disableBudgetsReport = await checkP2FlagTransitionSafety(
      client,
      { PROJECT_BUDGETS_ENABLED: true, ADVANCES_ENABLED: true },
      { PROJECT_BUDGETS_ENABLED: false, ADVANCES_ENABLED: true }
    );
    expect(disableBudgetsReport.status).toBe('BLOCKED');
    expect(disableBudgetsReport.safeToProceed).toBe(false);
    expect(disableBudgetsReport.blockers.map((b) => b.code)).toEqual(
      expect.arrayContaining(['ACTIVE_BUDGET_RESERVATIONS', 'ACTIVE_BUDGET_ADVANCES'])
    );

    // Flag safety check MUST NEVER delete or alter open obligations
    expect(await client.advance.findUnique({ where: { id: issuedAdv.id } })).not.toBeNull();

    // Inject deliberate drift (+500 R) and verify drift detector flags it accurately
    const driftEntry = await client.budgetEntry.create({
      data: {
        budgetId,
        sourceType: BudgetEntrySourceType.EXPENSE,
        sourceId: linkedExp.id,
        sourceVersion: 1,
        kind: BudgetEntryKind.CORRECTION,
        reservedDeltaMinor: 500,
        spentDeltaMinor: 0,
        advanceDeltaMinor: 0,
        idempotencyKey: `${run}:deliberate-drift`,
        actorId: FINANCE,
      },
    });

    try {
      const drifted = await verifyBudgetLedgerDrift(client, { budgetIds: [budgetId] });
      expect(drifted.ok).toBe(false);
      expect(drifted.mismatches).toHaveLength(1);
      expect(drifted.mismatches[0]?.budgetId).toBe(budgetId);
      expect(drifted.mismatches[0]?.delta).toEqual({
        reservedMinor: 500,
        spentMinor: 0,
        advanceMinor: 0,
      });
    } finally {
      await client.budgetEntry.delete({ where: { id: driftEntry.id } });
    }
  });

  it('rolls back Expense.budgetId and BudgetEntry atomically when AuditLog fails (E14)', async () => {
    const rollbackExp = await client.expense.create({
      data: {
        id: nextId('exp-rollback'),
        authorId: AUTHOR,
        project: configuredProjectCode,
        branch: Branch.CLUJ_NAPOCA,
        status: ExpenseStatus.PAID,
        iban: SYNTHETIC_IBAN,
        totalMinor: 14_500,
        submittedAt: new Date('2026-08-10T10:00:00.000Z'),
        paidAt: new Date('2026-08-12T10:00:00.000Z'),
        lines: {
          create: {
            id: nextId('line'),
            date: day('2026-08-10'),
            supplier: 'Rollback Test SRL',
            documentType: DocumentType.INVOICE,
            documentNumber: 'FAC-RB-1',
            amountMinor: 14_500,
          },
        },
      },
    });

    const failingAudit: AuditService = {
      async log() {
        throw new Error('INJECTED_BACKFILL_AUDIT_FAILURE');
      },
    };

    await expect(
      runHistoricalBudgetBackfill(client, {
        mode: 'apply',
        actorId: FINANCE,
        audit: failingAudit,
        expenseIds: [rollbackExp.id],
      })
    ).rejects.toThrow('INJECTED_BACKFILL_AUDIT_FAILURE');

    // Verify complete atomic rollback of BOTH Expense.budgetId AND BudgetEntry
    const persistedExp = await client.expense.findUniqueOrThrow({
      where: { id: rollbackExp.id },
      select: { budgetId: true, status: true, totalMinor: true },
    });
    expect(persistedExp.budgetId).toBeNull();
    expect(persistedExp.status).toBe(ExpenseStatus.PAID);
    expect(persistedExp.totalMinor).toBe(14_500);

    const persistedEntries = await client.budgetEntry.findMany({
      where: { sourceId: rollbackExp.id },
    });
    expect(persistedEntries).toHaveLength(0);
  });

  it('aligns with #98 Advance.budgetId = NULL edge case: reserves full E and verifies zero drift in RepeatableRead snapshot', async () => {
    const unbudgetedAdv = await client.advance.create({
      data: {
        id: nextId('adv-null-budget'),
        authorId: AUTHOR,
        project: configuredProjectCode,
        branch: Branch.CLUJ_NAPOCA,
        budgetId: null,
        requestedMinor: 30_000,
        issuedMinor: 30_000,
        purpose: 'Avans emis înainte de configurarea bugetului',
        status: AdvanceStatus.ISSUED,
        approvedAt: new Date('2026-07-01T10:00:00.000Z'),
        approvedById: COORDINATOR,
        issuedAt: new Date('2026-07-02T10:00:00.000Z'),
        issuedTransactionDate: day('2026-07-02'),
        issuedReference: 'OP-NULL-B-1',
        issuedById: FINANCE,
        settlementDueDate: day('2026-08-01'),
      },
    });

    const expLinkedToNullAdv = await client.expense.create({
      data: {
        id: nextId('exp-null-adv'),
        authorId: AUTHOR,
        project: configuredProjectCode,
        branch: Branch.CLUJ_NAPOCA,
        status: ExpenseStatus.APPROVED,
        iban: SYNTHETIC_IBAN,
        totalMinor: 45_000,
        submittedAt: new Date('2026-07-05T10:00:00.000Z'),
        approvedAt: new Date('2026-07-06T10:00:00.000Z'),
        lines: {
          create: {
            id: nextId('line'),
            date: day('2026-07-05'),
            supplier: 'Furnizor Edge Case SRL',
            documentType: DocumentType.INVOICE,
            documentNumber: 'FAC-NULL-ADV-1',
            amountMinor: 45_000,
          },
        },
      },
    });

    await client.advanceSettlement.create({
      data: {
        id: nextId('set-null-adv'),
        advanceId: unbudgetedAdv.id,
        expenseId: expLinkedToNullAdv.id,
        mode: AdvanceSettlementMode.EXPENSE_RECONCILIATION,
        linkedAt: new Date('2026-07-05T09:00:00.000Z'),
      },
    });

    const report = await runHistoricalBudgetBackfill(client, {
      mode: 'apply',
      actorId: FINANCE,
      expenseIds: [expLinkedToNullAdv.id],
    });
    expect(report.reconciledCount).toBe(1);
    expect(report.items[0]?.reservedDeltaMinor).toBe(45_000); // full E, NOT 15_000!

    const drift = await verifyBudgetLedgerDrift(client, { budgetIds: [budgetId] });
    expect(drift).toEqual({
      ok: true,
      checkedBudgets: 1,
      mismatches: [],
    });
  });
});
