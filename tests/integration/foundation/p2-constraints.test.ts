import { randomUUID } from 'node:crypto';
import {
  AdvanceDocumentKind,
  AdvanceSettlementMode,
  AdvanceStatus,
  Branch,
  FinancialMovementType,
  NotificationType,
  PrismaClient,
} from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mapG1ConstraintError } from '@/infrastructure/db/constraint-errors';
import { ERROR_CODES, P2_ERROR_CODES, formatAdvanceDocumentNumber } from '@/shared/contracts';
import { SEED_IDS, runSeed } from '../../../prisma/seed';

const describePg = process.env.DATABASE_URL?.trim() ? describe : describe.skip;

const run = `p2-${randomUUID().slice(0, 8)}`;
const AUTHOR = SEED_IDS.users.voluntarCluj;
const COORDINATOR = SEED_IDS.users.coordinatorCluj;
const FINANCE = SEED_IDS.users.financiarGlobal;
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

describePg('P2-02 PostgreSQL integrity constraints & Scenario 4 schema (#95, ADR-0005)', () => {
  const client = new PrismaClient();
  let seq = 0;
  const nextId = (kind: string) => `${run}-${kind}-${++seq}`;

  const newProject = () => {
    const id = nextId('project');
    return client.project.create({ data: { id, code: id, name: 'Proiect P2 test' } });
  };

  const newExpense = (extra: Record<string, unknown> = {}) =>
    client.expense.create({
      data: {
        id: nextId('expense'),
        authorId: AUTHOR,
        project: 'ROSDC',
        branch: Branch.CLUJ_NAPOCA,
        ...extra,
      },
    });

  const newIssuedAdvance = (requestedMinor = 50_000) =>
    client.advance.create({
      data: {
        id: nextId('advance'),
        authorId: AUTHOR,
        project: 'ROSDC',
        branch: Branch.CLUJ_NAPOCA,
        requestedMinor,
        issuedMinor: requestedMinor,
        issuedAt: new Date(),
        issuedTransactionDate: day('2026-12-01'),
        issuedReference: 'OP-ADV-TEST-001',
        issuedById: FINANCE,
        approvedById: COORDINATOR,
        settlementDueDate: day('2026-12-31'),
        status: AdvanceStatus.ISSUED,
        purpose: 'Avans test P2',
      },
    });

  beforeAll(async () => {
    await runSeed(client);
  });

  afterAll(async () => {
    const mine = { startsWith: run };
    await client.notification.deleteMany({ where: { eventKey: mine } });
    await client.advanceDocumentRevision.deleteMany({
      where: { advanceDocument: { advanceId: mine } },
    });
    await client.advanceDocument.deleteMany({ where: { advanceId: mine } });
    await client.financialMovement.deleteMany({ where: { advanceId: mine } });
    await client.advanceDeadlineExtension.deleteMany({ where: { advanceId: mine } });
    await client.advanceSettlement.deleteMany({ where: { advanceId: mine } });
    await client.advance.deleteMany({ where: { id: mine } });
    await client.expense.deleteMany({ where: { id: mine } });
    await client.budgetAllocationEvent.deleteMany({ where: { budgetId: mine } });
    await client.projectBudget.deleteMany({ where: { id: mine } });
    await client.project.deleteMany({ where: { id: mine } });
    await client.$disconnect();
  });

  it('enforces ProjectBudget governance metadata, BudgetAllocationEvent CHECKs, and Expense.budgetId FK', async () => {
    const project = await newProject();
    const budget = await client.projectBudget.create({
      data: {
        id: nextId('budget'),
        projectId: project.id,
        branch: Branch.CLUJ_NAPOCA,
        periodStart: day('2026-01-01'),
        periodEnd: day('2026-12-31'),
        limitMinor: 100_000,
        authorizationRef: 'BOARD-2026-10',
        createdById: FINANCE,
      },
    });
    expect(budget.authorizationRef).toBe('BOARD-2026-10');

    // Blank authorizationRef rejected
    await expect(
      client.projectBudget.update({ where: { id: budget.id }, data: { authorizationRef: '   ' } })
    ).rejects.toThrow(/ProjectBudget_authorizationRef_non_empty/);

    // Valid BudgetAllocationEvent
    const event = await client.budgetAllocationEvent.create({
      data: {
        id: nextId('alloc'),
        budgetId: budget.id,
        previousLimitMinor: null,
        newLimitMinor: 100_000,
        reason: 'Alocare inițială',
        authorizationRef: 'BOARD-2026-10',
        actorId: FINANCE,
      },
    });
    expect(event.newLimitMinor).toBe(100_000);

    // Blank reason & negative limit rejected
    await expect(
      client.budgetAllocationEvent.create({
        data: {
          id: nextId('alloc'),
          budgetId: budget.id,
          newLimitMinor: 50_000,
          reason: '   ',
          actorId: FINANCE,
        },
      })
    ).rejects.toThrow(/BudgetAllocationEvent_reason_non_empty/);

    await expect(
      client.budgetAllocationEvent.create({
        data: {
          id: nextId('alloc'),
          budgetId: budget.id,
          newLimitMinor: -1,
          reason: 'Invalid negative',
          actorId: FINANCE,
        },
      })
    ).rejects.toThrow(/BudgetAllocationEvent_limits_non_negative/);

    // Expense nullable budgetId + overspend justification CHECK
    const expense = await newExpense({
      budgetId: budget.id,
      budgetOverspendJustification: 'Aprobat cu depășire justificată',
    });
    expect(expense.budgetId).toBe(budget.id);

    await expect(newExpense({ budgetOverspendJustification: '   ' })).rejects.toThrow(
      /Expense_budgetOverspendJustification_non_empty/
    );
  });

  it('enforces Advance issuedMinor == requestedMinor, anti-self-approval CHECKs, and AdvanceDeadlineExtension', async () => {
    // issuedMinor !== requestedMinor rejected and mapped to 409 ADVANCE_ISSUED_AMOUNT_MISMATCH
    const mismatchErr = await client.advance
      .create({
        data: {
          id: nextId('advance'),
          authorId: AUTHOR,
          project: 'ROSDC',
          branch: Branch.CLUJ_NAPOCA,
          requestedMinor: 50_000,
          issuedMinor: 40_000,
          issuedAt: new Date(),
          issuedTransactionDate: day('2026-12-01'),
          issuedReference: 'OP-1',
          issuedById: FINANCE,
          settlementDueDate: day('2026-12-31'),
          status: AdvanceStatus.ISSUED,
          purpose: 'Mismatch test',
        },
      })
      .catch((err: unknown) => err);
    expect(String(mismatchErr)).toContain('Advance_issuedMinor_matches_requested');
    expect(mapG1ConstraintError(mismatchErr)).toMatchObject({
      status: 409,
      code: P2_ERROR_CODES.ADVANCE_ISSUED_AMOUNT_MISMATCH,
    });

    // Self-issuance rejected and mapped to 403 SELF_APPROVAL_FORBIDDEN
    const selfIssueErr = await client.advance
      .create({
        data: {
          id: nextId('advance'),
          authorId: AUTHOR,
          project: 'ROSDC',
          branch: Branch.CLUJ_NAPOCA,
          requestedMinor: 10_000,
          issuedMinor: 10_000,
          issuedAt: new Date(),
          issuedTransactionDate: day('2026-12-01'),
          issuedReference: 'OP-SELF',
          issuedById: AUTHOR,
          settlementDueDate: day('2026-12-31'),
          status: AdvanceStatus.ISSUED,
          purpose: 'Self issue test',
        },
      })
      .catch((err: unknown) => err);
    expect(String(selfIssueErr)).toContain('Advance_issuedBy_not_author');
    expect(mapG1ConstraintError(selfIssueErr)).toMatchObject({
      status: 403,
      code: ERROR_CODES.SELF_APPROVAL_FORBIDDEN,
    });

    // Self-approval rejected
    await expect(
      client.advance.create({
        data: {
          id: nextId('advance'),
          authorId: AUTHOR,
          project: 'ROSDC',
          branch: Branch.CLUJ_NAPOCA,
          requestedMinor: 10_000,
          approvedById: AUTHOR,
          status: AdvanceStatus.APPROVED,
          purpose: 'Self approve test',
        },
      })
    ).rejects.toThrow(/Advance_approvedBy_not_author/);

    // AdvanceDeadlineExtension CHECKs
    const advance = await newIssuedAdvance();
    const ext = await client.advanceDeadlineExtension.create({
      data: {
        id: nextId('ext'),
        advanceId: advance.id,
        previousDueDate: day('2026-12-31'),
        newDueDate: day('2027-01-15'),
        reason: 'Activitate prelungită',
        actorId: FINANCE,
      },
    });
    expect(ext.newDueDate.toISOString().slice(0, 10)).toBe('2027-01-15');

    await expect(
      client.advanceDeadlineExtension.create({
        data: {
          id: nextId('ext'),
          advanceId: advance.id,
          previousDueDate: day('2026-12-31'),
          newDueDate: day('2026-12-31'),
          reason: 'Data nu este strict ulterioară',
          actorId: FINANCE,
        },
      })
    ).rejects.toThrow(/AdvanceDeadlineExtension_newDueDate_after_previous/);

    await expect(
      client.advanceDeadlineExtension.create({
        data: {
          id: nextId('ext'),
          advanceId: advance.id,
          previousDueDate: day('2026-12-31'),
          newDueDate: day('2027-01-10'),
          reason: '   ',
          actorId: FINANCE,
        },
      })
    ).rejects.toThrow(/AdvanceDeadlineExtension_reason_non_empty/);
  });

  it('enforces Scenario 4 FULL_RETURN_WITHOUT_EXPENSE mode coherence, E03 partial unique indexes, and dual-mode settled snapshot', async () => {
    const advance = await newIssuedAdvance(50_000);
    const expense = await newExpense();

    // Rejects EXPENSE_RECONCILIATION with null expenseId
    await expect(
      client.advanceSettlement.create({
        data: {
          advanceId: advance.id,
          mode: AdvanceSettlementMode.EXPENSE_RECONCILIATION,
          expenseId: null,
        },
      })
    ).rejects.toThrow(/AdvanceSettlement_mode_expense_coherent/);

    // Rejects FULL_RETURN_WITHOUT_EXPENSE with non-null expenseId
    await expect(
      client.advanceSettlement.create({
        data: {
          advanceId: advance.id,
          mode: AdvanceSettlementMode.FULL_RETURN_WITHOUT_EXPENSE,
          expenseId: expense.id,
          settledAt: new Date(),
          issuedMinor: 50_000,
          justifiedMinor: 0,
          dueToVolunteerMinor: 0,
          dueToOrganizationMinor: 50_000,
          returnRecordedAt: new Date(),
          reconciliationConfirmedById: FINANCE,
          reconciliationTransactionDate: day('2026-12-12'),
          reconciliationReference: 'RET-BAD-1',
        },
      })
    ).rejects.toThrow(/AdvanceSettlement_mode_expense_coherent/);

    // Rejects unsettled FULL_RETURN_WITHOUT_EXPENSE
    await expect(
      client.advanceSettlement.create({
        data: {
          advanceId: advance.id,
          mode: AdvanceSettlementMode.FULL_RETURN_WITHOUT_EXPENSE,
          expenseId: null,
        },
      })
    ).rejects.toThrow(/AdvanceSettlement_settled_snapshot/);

    // Accepts valid Scenario 4 full return (expenseId = NULL, justifiedMinor = 0, dueToOrganizationMinor = issuedMinor)
    const fullReturn = await client.advanceSettlement.create({
      data: {
        advanceId: advance.id,
        mode: AdvanceSettlementMode.FULL_RETURN_WITHOUT_EXPENSE,
        expenseId: null,
        settledAt: new Date(),
        issuedMinor: 50_000,
        justifiedMinor: 0,
        dueToVolunteerMinor: 0,
        dueToOrganizationMinor: 50_000,
        returnRecordedAt: new Date(),
        reconciliationConfirmedById: FINANCE,
        reconciliationTransactionDate: day('2026-12-12'),
        reconciliationReference: 'RET-FULL-001',
        reconciliationNote: 'Activitate anulată',
      },
    });
    expect(fullReturn.expenseId).toBeNull();
    expect(fullReturn.mode).toBe(AdvanceSettlementMode.FULL_RETURN_WITHOUT_EXPENSE);

    // E03 still prevents a second active link on the same advance
    const duplicateAdvanceLink = await client.advanceSettlement
      .create({
        data: {
          advanceId: advance.id,
          expenseId: expense.id,
        },
      })
      .catch((err: unknown) => err);
    expect(mapG1ConstraintError(duplicateAdvanceLink)).toMatchObject({
      status: 409,
      code: ERROR_CODES.ADVANCE_ALREADY_LINKED,
    });

    // Two DIFFERENT advances can both complete Scenario 4 (expenseId = NULL does NOT collide on partial unique index!)
    const secondAdvance = await newIssuedAdvance(30_000);
    const secondFullReturn = await client.advanceSettlement.create({
      data: {
        advanceId: secondAdvance.id,
        mode: AdvanceSettlementMode.FULL_RETURN_WITHOUT_EXPENSE,
        expenseId: null,
        settledAt: new Date(),
        issuedMinor: 30_000,
        justifiedMinor: 0,
        dueToVolunteerMinor: 0,
        dueToOrganizationMinor: 30_000,
        returnRecordedAt: new Date(),
        reconciliationConfirmedById: FINANCE,
        reconciliationTransactionDate: day('2026-12-12'),
        reconciliationReference: 'RET-FULL-002',
      },
    });
    expect(secondFullReturn.expenseId).toBeNull();

    // Deleting a DRAFT expense with AdvanceSettlement history maps cleanly to 409 EXPENSE_HAS_ADVANCE_HISTORY
    const thirdAdvance = await newIssuedAdvance(20_000);
    const linked = await client.advanceSettlement.create({
      data: { advanceId: thirdAdvance.id, expenseId: expense.id },
    });
    await client.advanceSettlement.update({
      where: { id: linked.id },
      data: { unlinkedAt: new Date() },
    });
    const deleteErr = await client.expense
      .delete({ where: { id: expense.id } })
      .catch((err: unknown) => err);
    expect(mapG1ConstraintError(deleteErr)).toMatchObject({
      status: 409,
      code: P2_ERROR_CODES.EXPENSE_HAS_ADVANCE_HISTORY,
    });
  });

  it('enforces FinancialMovement, AdvanceDocument sequence & bytea revisions, and additive NotificationType values', async () => {
    const advance = await newIssuedAdvance(50_000);

    // FinancialMovement positive amount & unique idempotencyKey
    const movement = await client.financialMovement.create({
      data: {
        id: nextId('fm'),
        movementType: FinancialMovementType.ADVANCE_ISSUED,
        advanceId: advance.id,
        branch: Branch.CLUJ_NAPOCA,
        project: 'ROSDC',
        amountMinor: 50_000,
        transactionDate: day('2026-12-01'),
        reference: 'OP-ADV-TEST-001',
        confirmedById: FINANCE,
        idempotencyKey: nextId('fm-key'),
      },
    });
    expect(movement.amountMinor).toBe(50_000);

    await expect(
      client.financialMovement.create({
        data: {
          id: nextId('fm'),
          movementType: FinancialMovementType.ADVANCE_ISSUED,
          advanceId: advance.id,
          branch: Branch.CLUJ_NAPOCA,
          project: 'ROSDC',
          amountMinor: 0,
          transactionDate: day('2026-12-01'),
          reference: 'OP-ZERO',
          confirmedById: FINANCE,
          idempotencyKey: nextId('fm-key'),
        },
      })
    ).rejects.toThrow(/FinancialMovement_amountMinor_positive/);

    await expect(
      client.financialMovement.create({
        data: {
          id: nextId('fm'),
          movementType: FinancialMovementType.ADVANCE_ISSUED,
          advanceId: advance.id,
          branch: Branch.CLUJ_NAPOCA,
          project: 'ROSDC',
          amountMinor: 1_000,
          transactionDate: day('2026-12-01'),
          reference: '   ',
          confirmedById: FINANCE,
          idempotencyKey: nextId('fm-key'),
        },
      })
    ).rejects.toThrow(/FinancialMovement_reference_non_empty/);

    // PostgreSQL sequence advance_document_number_seq allocation & AdvanceDocumentRevision bytea
    const [s1] = await client.$queryRaw<Array<{ nextval: bigint }>>`
      SELECT nextval('advance_document_number_seq')
    `;
    const [s2] = await client.$queryRaw<Array<{ nextval: bigint }>>`
      SELECT nextval('advance_document_number_seq')
    `;
    expect(s2!.nextval).toBeGreaterThan(s1!.nextval);

    const docNumber = formatAdvanceDocumentNumber(2026, s1!.nextval);
    const doc = await client.advanceDocument.create({
      data: {
        id: nextId('adoc'),
        advanceId: advance.id,
        kind: AdvanceDocumentKind.ADVANCE_ISSUANCE,
        documentNumber: docNumber,
        revisions: {
          create: {
            id: nextId('arev'),
            revision: 1,
            advanceRowVersionAtGeneration: 1,
            templateVersion: 'adv-v1',
            generatedById: FINANCE,
            fullPdfBytes: Buffer.from('%PDF-adv-full'),
            redactedPdfBytes: Buffer.from('%PDF-adv-redacted'),
            fullSha256: 'a'.repeat(64),
            redactedSha256: 'b'.repeat(64),
          },
        },
      },
      include: { revisions: true },
    });
    expect(doc.documentNumber).toMatch(/^ADV-2026-\d{6}$/);
    expect(doc.revisions).toHaveLength(1);

    // Invalid SHA-256 rejected by CHECK
    await expect(
      client.advanceDocumentRevision.create({
        data: {
          id: nextId('arev'),
          advanceDocumentId: doc.id,
          revision: 2,
          advanceRowVersionAtGeneration: 1,
          templateVersion: 'adv-v1',
          generatedById: FINANCE,
          fullPdfBytes: Buffer.from('%PDF'),
          redactedPdfBytes: Buffer.from('%PDF'),
          fullSha256: 'not-a-sha',
          redactedSha256: 'b'.repeat(64),
        },
      })
    ).rejects.toThrow(/AdvanceDocumentRevision_sha256_format/);

    // Additive NotificationType values accepted by PostgreSQL enum
    const notif = await client.notification.create({
      data: {
        recipientId: AUTHOR,
        type: NotificationType.ADVANCE_OVERDUE,
        entity: 'Advance',
        entityId: advance.id,
        eventKey: `${run}:overdue`,
      },
    });
    expect(notif.type).toBe(NotificationType.ADVANCE_OVERDUE);
  });
});
