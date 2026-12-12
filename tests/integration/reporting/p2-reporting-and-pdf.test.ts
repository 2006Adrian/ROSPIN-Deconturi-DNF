import { createHash, randomUUID } from 'node:crypto';
import {
  AdvanceDocumentKind,
  AdvanceSettlementMode,
  AdvanceStatus,
  AttachmentClassificationSource,
  AttachmentSensitivityStatus,
  Branch,
  BudgetEntryKind,
  BudgetEntrySourceType,
  DocumentType,
  ExpenseStatus,
  FinancialMovementType,
  PrismaClient,
  Role,
} from '@prisma/client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { read, utils } from 'xlsx';
import { GET as getAdvanceDocumentDownload } from '@/app/api/advance-documents/[id]/route';
import {
  GET as getAdvanceDocuments,
  POST as postGenerateAdvanceDocument,
} from '@/app/api/advances/[id]/documents/route';
import { POST as postGenerateExpenseDocument } from '@/app/api/expenses/[id]/documents/route';
import { GET as getExpenseDocumentDownload } from '@/app/api/documents/[id]/route';
import { GET as getReportsExport } from '@/app/api/reports/export/route';
import { GET as getReportSummary } from '@/app/api/reports/summary/route';
import type { AuditService } from '@/modules/audit/audit.service';
import { loadViewerById } from '@/modules/auth/session';
import { exportAccountingWorkbook } from '@/modules/reporting/export/xlsx-export.service';
import { AdvancePdfDocumentService } from '@/modules/reporting/pdf/advance-pdf-document.service';
import { ERROR_CODES, P2_ERROR_CODES } from '@/shared/contracts/errors';
import { P2_OPERATIONAL_DOCUMENT_DISCLAIMER_RO } from '@/shared/contracts/p2-contracts';
import type { AdvanceDocumentRegistryDto } from '@/shared/dto/advance-dto';
import { runSeed } from '../../../prisma/seed';
import { extractPdfText } from '../../unit/reporting/pdf/pdf-text-extract';
import { loginAs } from '../expenses/helpers';

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL?.trim());
const describePg = hasDatabaseUrl ? describe : describe.skip;

const DEMO_IBAN = 'RO49TEST0000000000008765';
const MASKED_DEMO_IBAN = 'RO49 **** 8765';

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

describePg(
  'P2-10 Financial Reporting (XLSX/Summary) & Advance/Settlement PDFs Integration (real PostgreSQL)',
  () => {
    const client = new PrismaClient();
    const prefix = `p2-rep-${randomUUID().slice(0, 8)}`;

    const createdUserIds: string[] = [];
    const createdExpenseIds: string[] = [];
    const createdAdvanceIds: string[] = [];
    const createdBudgetIds: string[] = [];

    let volClujId: string;
    let coordClujId: string;
    let finClujId: string;
    let finBucId: string;
    let adminId: string;
    let volBucId: string;
    let rosdcProjectId: string;
    let masterclassProjectId: string;

    async function createUser(
      label: string,
      roles: Array<{ role: Role; branch: Branch | null }>,
      branch: Branch | null
    ): Promise<string> {
      const id = `${prefix}-u-${randomUUID()}`;
      await client.user.create({
        data: {
          id,
          email: `${id}@example.com`,
          name: label,
          branch,
          roles: {
            create: roles.map((r) => ({
              id: `${prefix}-r-${randomUUID()}`,
              role: r.role,
              branch: r.branch,
            })),
          },
        },
      });
      createdUserIds.push(id);
      return id;
    }

    beforeAll(async () => {
      await runSeed(client);

      const rosdc = await client.project.findUniqueOrThrow({ where: { code: 'ROSDC' } });
      const masterclass = await client.project.findUniqueOrThrow({
        where: { code: 'MASTERCLASS' },
      });
      rosdcProjectId = rosdc.id;
      masterclassProjectId = masterclass.id;

      volClujId = await createUser(
        'Ștefan Țăranu Împăratul',
        [{ role: Role.VOLUNTAR, branch: Branch.CLUJ_NAPOCA }],
        Branch.CLUJ_NAPOCA
      );
      coordClujId = await createUser(
        'Coordonator Cluj P2',
        [{ role: Role.COORDONATOR_FILIALA, branch: Branch.CLUJ_NAPOCA }],
        Branch.CLUJ_NAPOCA
      );
      finClujId = await createUser(
        'Financiar Cluj P2',
        [{ role: Role.FINANCIAR, branch: Branch.CLUJ_NAPOCA }],
        Branch.CLUJ_NAPOCA
      );
      finBucId = await createUser(
        'Financiar București P2',
        [{ role: Role.FINANCIAR, branch: Branch.BUCURESTI }],
        Branch.BUCURESTI
      );
      volBucId = await createUser(
        'Voluntar București P2',
        [{ role: Role.VOLUNTAR, branch: Branch.BUCURESTI }],
        Branch.BUCURESTI
      );
      adminId = await createUser(
        'Admin Oversight P2',
        [{ role: Role.ADMIN, branch: null }],
        Branch.BUCURESTI
      );
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    afterAll(async () => {
      try {
        if (createdAdvanceIds.length > 0) {
          const advDocs = await client.advanceDocument.findMany({
            where: { advanceId: { in: createdAdvanceIds } },
            select: { id: true },
          });
          const advDocIds = advDocs.map((d) => d.id);
          if (advDocIds.length > 0) {
            await client.auditLog.deleteMany({
              where: { entity: 'AdvanceDocument', entityId: { in: advDocIds } },
            });
            await client.advanceDocumentRevision.deleteMany({
              where: { advanceDocumentId: { in: advDocIds } },
            });
            await client.advanceDocument.deleteMany({
              where: { id: { in: advDocIds } },
            });
          }
          await client.financialMovement.deleteMany({
            where: { advanceId: { in: createdAdvanceIds } },
          });
          await client.advanceSettlement.deleteMany({
            where: { advanceId: { in: createdAdvanceIds } },
          });
          await client.advanceDeadlineExtension.deleteMany({
            where: { advanceId: { in: createdAdvanceIds } },
          });
        }

        if (createdExpenseIds.length > 0) {
          const expDocs = await client.expenseDocument.findMany({
            where: { expenseId: { in: createdExpenseIds } },
            select: { id: true },
          });
          const expDocIds = expDocs.map((d) => d.id);
          if (expDocIds.length > 0) {
            await client.auditLog.deleteMany({
              where: { entity: 'ExpenseDocument', entityId: { in: expDocIds } },
            });
            await client.expenseDocumentRevision.deleteMany({
              where: { expenseDocumentId: { in: expDocIds } },
            });
            await client.expenseDocument.deleteMany({
              where: { id: { in: expDocIds } },
            });
          }
        }

        if (createdBudgetIds.length > 0) {
          await client.budgetEntry.deleteMany({
            where: { budgetId: { in: createdBudgetIds } },
          });
          await client.budgetAllocationEvent.deleteMany({
            where: { budgetId: { in: createdBudgetIds } },
          });
        }

        if (createdExpenseIds.length > 0) {
          await client.auditLog.deleteMany({
            where: { entity: 'Expense', entityId: { in: createdExpenseIds } },
          });
          await client.expense.deleteMany({
            where: { id: { in: createdExpenseIds } },
          });
        }

        if (createdAdvanceIds.length > 0) {
          await client.advance.deleteMany({
            where: { id: { in: createdAdvanceIds } },
          });
        }

        if (createdBudgetIds.length > 0) {
          await client.projectBudget.deleteMany({
            where: { id: { in: createdBudgetIds } },
          });
        }

        if (createdUserIds.length > 0) {
          await client.auditLog.deleteMany({
            where: { actorId: { in: createdUserIds } },
          });
          await client.user.deleteMany({
            where: { id: { in: createdUserIds } },
          });
        }
      } finally {
        await client.$disconnect();
      }
    });

    it('reconciles XLSX, Summary, Expense PDF, and Advance PDFs in exact bani across 1000/300/450 and Scenarios 1–4 with zero double counting and strict branch isolation', async () => {
      // Isolated synthetic month 2051-03
      const month = '2051-03';

      // 1. Create scoped Cluj budget (1000.00 RON for ROSDC) + overspent budget (200.00 RON for MASTERCLASS) + out-of-scope BUCURESTI budget
      const canonBudgetId = `${prefix}-bud-canon`;
      const overspentBudgetId = `${prefix}-bud-over`;
      const bucBudgetId = `${prefix}-bud-buc`;

      await client.projectBudget.create({
        data: {
          id: canonBudgetId,
          projectId: rosdcProjectId,
          branch: Branch.CLUJ_NAPOCA,
          periodStart: new Date('2051-03-01T00:00:00.000Z'),
          periodEnd: new Date('2051-03-31T00:00:00.000Z'),
          limitMinor: 100000, // 1000.00 RON
          authorizationRef: '=AUTH-BOARD-2051',
          createdById: finClujId,
        },
      });
      await client.projectBudget.create({
        data: {
          id: overspentBudgetId,
          projectId: masterclassProjectId,
          branch: Branch.CLUJ_NAPOCA,
          periodStart: new Date('2051-03-01T00:00:00.000Z'),
          periodEnd: new Date('2051-03-31T00:00:00.000Z'),
          limitMinor: 20000, // 200.00 RON
          authorizationRef: 'AUTH-MC-2051',
          createdById: finClujId,
        },
      });
      await client.projectBudget.create({
        data: {
          id: bucBudgetId,
          projectId: rosdcProjectId,
          branch: Branch.BUCURESTI,
          periodStart: new Date('2051-03-01T00:00:00.000Z'),
          periodEnd: new Date('2051-03-31T00:00:00.000Z'),
          limitMinor: 99900,
          authorizationRef: 'AUTH-BUC-SECRET',
          createdById: finBucId,
        },
      });
      createdBudgetIds.push(canonBudgetId, overspentBudgetId, bucBudgetId);

      // Helper to insert a PAID expense with 1 line & STANDARD attachment
      async function createPaidExpense(opts: {
        id: string;
        authorId: string;
        branch: Branch;
        project: string;
        totalMinor: number;
        paidAt: Date;
        supplier: string;
        budgetId?: string | null;
      }) {
        await client.expense.create({
          data: {
            id: opts.id,
            authorId: opts.authorId,
            branch: opts.branch,
            project: opts.project,
            status: ExpenseStatus.PAID,
            iban: DEMO_IBAN,
            totalMinor: opts.totalMinor,
            version: 5,
            expenseContentVersion: 1,
            budgetId: opts.budgetId ?? null,
            submittedAt: new Date('2051-03-05T09:00:00.000Z'),
            approvedAt: new Date('2051-03-06T09:00:00.000Z'),
            verifiedAt: new Date('2051-03-07T09:00:00.000Z'),
            paidAt: opts.paidAt,
            lines: {
              create: {
                id: `${opts.id}-line-1`,
                date: new Date('2051-03-04T00:00:00.000Z'),
                supplier: opts.supplier,
                documentType: DocumentType.INVOICE,
                documentNumber: `FAC-${opts.id.slice(-4)}`,
                amountMinor: opts.totalMinor,
                attachments: {
                  create: {
                    id: `${opts.id}-att-1`,
                    storageKey: `${opts.id}-att.png`,
                    originalName: 'factura.png',
                    mimeType: 'image/png',
                    sizeBytes: 512,
                    sensitivityStatus: AttachmentSensitivityStatus.STANDARD,
                    classificationSource: AttachmentClassificationSource.UPLOADER_ATTESTATION,
                  },
                },
              },
            },
          },
        });
        createdExpenseIds.push(opts.id);
      }

      // Helper to insert a SETTLED advance
      async function createSettledAdvance(opts: {
        id: string;
        authorId: string;
        branch: Branch;
        project: string;
        amountMinor: number;
        purpose: string;
        issuedTxDate: Date;
        settledAt: Date;
        issuedById: string;
        approvedById: string;
        budgetId?: string | null;
        issuedRef: string;
      }) {
        await client.advance.create({
          data: {
            id: opts.id,
            authorId: opts.authorId,
            branch: opts.branch,
            project: opts.project,
            budgetId: opts.budgetId ?? null,
            requestedMinor: opts.amountMinor,
            issuedMinor: opts.amountMinor,
            purpose: opts.purpose,
            status: AdvanceStatus.SETTLED,
            version: 4,
            submittedAt: new Date('2051-03-01T08:00:00.000Z'),
            approvedAt: new Date('2051-03-02T08:00:00.000Z'),
            approvedById: opts.approvedById,
            issuedAt: opts.issuedTxDate,
            issuedById: opts.issuedById,
            issuedTransactionDate: opts.issuedTxDate,
            issuedReference: opts.issuedRef,
            settlementDueDate: new Date('2051-04-02T00:00:00.000Z'),
            settledAt: opts.settledAt,
          },
        });
        createdAdvanceIds.push(opts.id);
      }

      // 2. Canonical Scenario 1 (1000 / 300 / 450) on ROSDC Cluj
      const expCanonId = `${prefix}-exp-canon`;
      const advCanonId = `${prefix}-adv-canon`;
      const setCanonId = `${prefix}-set-canon`;
      await createPaidExpense({
        id: expCanonId,
        authorId: volClujId,
        branch: Branch.CLUJ_NAPOCA,
        project: 'ROSDC',
        totalMinor: 45000,
        paidAt: new Date('2051-03-15T10:00:00.000Z'),
        supplier: '=HYPERLINK("http://evil.example","Furnizor Canon")',
        budgetId: canonBudgetId,
      });
      await createSettledAdvance({
        id: advCanonId,
        authorId: volClujId,
        branch: Branch.CLUJ_NAPOCA,
        project: 'ROSDC',
        amountMinor: 30000,
        purpose: '+Avans canonic laborator ăâîșțȘȚ',
        issuedTxDate: new Date('2051-03-03T00:00:00.000Z'),
        settledAt: new Date('2051-03-15T10:00:00.000Z'),
        issuedById: finClujId,
        approvedById: coordClujId,
        budgetId: canonBudgetId,
        issuedRef: 'OP-CANON-300',
      });
      await client.advanceSettlement.create({
        data: {
          id: setCanonId,
          advanceId: advCanonId,
          expenseId: expCanonId,
          mode: AdvanceSettlementMode.EXPENSE_RECONCILIATION,
          expenseVersion: 5,
          issuedMinor: 30000,
          justifiedMinor: 45000,
          dueToVolunteerMinor: 15000,
          dueToOrganizationMinor: 0,
          settledAt: new Date('2051-03-15T10:00:00.000Z'),
          reconciliationConfirmedById: finClujId,
          reconciliationTransactionDate: new Date('2051-03-15T00:00:00.000Z'),
          reconciliationReference: '@OP-CANON-150',
          reconciliationNote: 'Rambursare diferență 150 RON',
        },
      });
      await client.financialMovement.createMany({
        data: [
          {
            id: `${prefix}-mov-canon-iss`,
            movementType: FinancialMovementType.ADVANCE_ISSUED,
            advanceId: advCanonId,
            branch: Branch.CLUJ_NAPOCA,
            project: 'ROSDC',
            amountMinor: 30000,
            transactionDate: new Date('2051-03-03T00:00:00.000Z'),
            reference: 'OP-CANON-300',
            confirmedById: finClujId,
            idempotencyKey: `${prefix}:mov:canon:iss`,
          },
          {
            id: `${prefix}-mov-canon-add`,
            movementType: FinancialMovementType.ADVANCE_ADDITIONAL_REIMBURSEMENT,
            advanceId: advCanonId,
            expenseId: expCanonId,
            settlementId: setCanonId,
            branch: Branch.CLUJ_NAPOCA,
            project: 'ROSDC',
            amountMinor: 15000,
            transactionDate: new Date('2051-03-15T00:00:00.000Z'),
            reference: '@OP-CANON-150',
            confirmedById: finClujId,
            idempotencyKey: `${prefix}:mov:canon:add`,
          },
        ],
      });
      // Canonical 1000/300/450 budget ledger entries: net R=0, S=45000, A=0, available=55000
      await client.budgetEntry.createMany({
        data: [
          {
            id: `${prefix}-be-1`,
            budgetId: canonBudgetId,
            sourceType: BudgetEntrySourceType.ADVANCE,
            sourceId: advCanonId,
            sourceVersion: 2,
            kind: BudgetEntryKind.RESERVE,
            reservedDeltaMinor: 30000,
            spentDeltaMinor: 0,
            advanceDeltaMinor: 0,
            idempotencyKey: `${prefix}:be:1`,
            actorId: coordClujId,
          },
          {
            id: `${prefix}-be-2`,
            budgetId: canonBudgetId,
            sourceType: BudgetEntrySourceType.ADVANCE,
            sourceId: advCanonId,
            sourceVersion: 3,
            kind: BudgetEntryKind.ADVANCE_ISSUE,
            reservedDeltaMinor: -30000,
            spentDeltaMinor: 0,
            advanceDeltaMinor: 30000,
            idempotencyKey: `${prefix}:be:2`,
            actorId: finClujId,
          },
          {
            id: `${prefix}-be-3`,
            budgetId: canonBudgetId,
            sourceType: BudgetEntrySourceType.EXPENSE,
            sourceId: expCanonId,
            sourceVersion: 3,
            kind: BudgetEntryKind.RESERVE,
            reservedDeltaMinor: 15000,
            spentDeltaMinor: 0,
            advanceDeltaMinor: 0,
            idempotencyKey: `${prefix}:be:3`,
            actorId: coordClujId,
          },
          {
            id: `${prefix}-be-4`,
            budgetId: canonBudgetId,
            sourceType: BudgetEntrySourceType.ADVANCE_SETTLEMENT,
            sourceId: setCanonId,
            sourceVersion: 5,
            kind: BudgetEntryKind.ADVANCE_SETTLE,
            reservedDeltaMinor: -15000,
            spentDeltaMinor: 45000,
            advanceDeltaMinor: -30000,
            idempotencyKey: `${prefix}:be:4`,
            actorId: finClujId,
          },
        ],
      });

      // 3. Scenario 2 (E == A: 500 / 500 — ZERO settlement FinancialMovement!)
      const expS2Id = `${prefix}-exp-s2`;
      const advS2Id = `${prefix}-adv-s2`;
      const setS2Id = `${prefix}-set-s2`;
      await createPaidExpense({
        id: expS2Id,
        authorId: volClujId,
        branch: Branch.CLUJ_NAPOCA,
        project: 'ROSDC',
        totalMinor: 50000,
        paidAt: new Date('2051-03-16T10:00:00.000Z'),
        supplier: 'Furnizor Scen2 SRL',
      });
      await createSettledAdvance({
        id: advS2Id,
        authorId: volClujId,
        branch: Branch.CLUJ_NAPOCA,
        project: 'ROSDC',
        amountMinor: 50000,
        purpose: 'Avans scenariul 2 exact',
        issuedTxDate: new Date('2051-03-04T00:00:00.000Z'),
        settledAt: new Date('2051-03-16T10:00:00.000Z'),
        issuedById: finClujId,
        approvedById: coordClujId,
        issuedRef: 'OP-S2-500',
      });
      await client.advanceSettlement.create({
        data: {
          id: setS2Id,
          advanceId: advS2Id,
          expenseId: expS2Id,
          mode: AdvanceSettlementMode.EXPENSE_RECONCILIATION,
          expenseVersion: 5,
          issuedMinor: 50000,
          justifiedMinor: 50000,
          dueToVolunteerMinor: 0,
          dueToOrganizationMinor: 0,
          settledAt: new Date('2051-03-16T10:00:00.000Z'),
          reconciliationConfirmedById: finClujId,
          reconciliationNote: 'Reconciliere zero diferență',
        },
      });
      await client.financialMovement.create({
        data: {
          id: `${prefix}-mov-s2-iss`,
          movementType: FinancialMovementType.ADVANCE_ISSUED,
          advanceId: advS2Id,
          branch: Branch.CLUJ_NAPOCA,
          project: 'ROSDC',
          amountMinor: 50000,
          transactionDate: new Date('2051-03-04T00:00:00.000Z'),
          reference: 'OP-S2-500',
          confirmedById: finClujId,
          idempotencyKey: `${prefix}:mov:s2:iss`,
        },
      });

      // 4. Scenario 3 (E < A: 500 / 350 -> 150 RON surplus returned)
      const expS3Id = `${prefix}-exp-s3`;
      const advS3Id = `${prefix}-adv-s3`;
      const setS3Id = `${prefix}-set-s3`;
      await createPaidExpense({
        id: expS3Id,
        authorId: volClujId,
        branch: Branch.CLUJ_NAPOCA,
        project: 'ROSDC',
        totalMinor: 35000,
        paidAt: new Date('2051-03-17T10:00:00.000Z'),
        supplier: 'Furnizor Scen3 SRL',
      });
      await createSettledAdvance({
        id: advS3Id,
        authorId: volClujId,
        branch: Branch.CLUJ_NAPOCA,
        project: 'ROSDC',
        amountMinor: 50000,
        purpose: 'Avans scenariul 3 surplus',
        issuedTxDate: new Date('2051-03-05T00:00:00.000Z'),
        settledAt: new Date('2051-03-17T10:00:00.000Z'),
        issuedById: finClujId,
        approvedById: coordClujId,
        issuedRef: 'OP-S3-500',
      });
      await client.advanceSettlement.create({
        data: {
          id: setS3Id,
          advanceId: advS3Id,
          expenseId: expS3Id,
          mode: AdvanceSettlementMode.EXPENSE_RECONCILIATION,
          expenseVersion: 5,
          issuedMinor: 50000,
          justifiedMinor: 35000,
          dueToVolunteerMinor: 0,
          dueToOrganizationMinor: 15000,
          returnRecordedAt: new Date('2051-03-17T10:00:00.000Z'),
          settledAt: new Date('2051-03-17T10:00:00.000Z'),
          reconciliationConfirmedById: finClujId,
          reconciliationTransactionDate: new Date('2051-03-17T00:00:00.000Z'),
          reconciliationReference: 'RET-S3-150',
        },
      });
      await client.financialMovement.createMany({
        data: [
          {
            id: `${prefix}-mov-s3-iss`,
            movementType: FinancialMovementType.ADVANCE_ISSUED,
            advanceId: advS3Id,
            branch: Branch.CLUJ_NAPOCA,
            project: 'ROSDC',
            amountMinor: 50000,
            transactionDate: new Date('2051-03-05T00:00:00.000Z'),
            reference: 'OP-S3-500',
            confirmedById: finClujId,
            idempotencyKey: `${prefix}:mov:s3:iss`,
          },
          {
            id: `${prefix}-mov-s3-ret`,
            movementType: FinancialMovementType.ADVANCE_SURPLUS_RETURN,
            advanceId: advS3Id,
            expenseId: expS3Id,
            settlementId: setS3Id,
            branch: Branch.CLUJ_NAPOCA,
            project: 'ROSDC',
            amountMinor: 15000,
            transactionDate: new Date('2051-03-17T00:00:00.000Z'),
            reference: 'RET-S3-150',
            confirmedById: finClujId,
            idempotencyKey: `${prefix}:mov:s3:ret`,
          },
        ],
      });

      // 5. Scenario 4 (A = 500 FULL_RETURN_WITHOUT_EXPENSE -> expenseId = null)
      const advS4Id = `${prefix}-adv-s4`;
      const setS4Id = `${prefix}-set-s4`;
      await createSettledAdvance({
        id: advS4Id,
        authorId: volClujId,
        branch: Branch.CLUJ_NAPOCA,
        project: 'ROSDC',
        amountMinor: 50000,
        purpose: 'Activitate anulată — restituire integrală fără decont',
        issuedTxDate: new Date('2051-03-06T00:00:00.000Z'),
        settledAt: new Date('2051-03-18T10:00:00.000Z'),
        issuedById: finClujId,
        approvedById: coordClujId,
        issuedRef: 'OP-S4-500',
      });
      await client.advanceSettlement.create({
        data: {
          id: setS4Id,
          advanceId: advS4Id,
          expenseId: null,
          mode: AdvanceSettlementMode.FULL_RETURN_WITHOUT_EXPENSE,
          expenseVersion: null,
          issuedMinor: 50000,
          justifiedMinor: 0,
          dueToVolunteerMinor: 0,
          dueToOrganizationMinor: 50000,
          returnRecordedAt: new Date('2051-03-18T10:00:00.000Z'),
          settledAt: new Date('2051-03-18T10:00:00.000Z'),
          reconciliationConfirmedById: finClujId,
          reconciliationTransactionDate: new Date('2051-03-18T00:00:00.000Z'),
          reconciliationReference: 'RET-S4-500',
          reconciliationNote: 'Restituire completă activitate anulată',
        },
      });
      await client.financialMovement.createMany({
        data: [
          {
            id: `${prefix}-mov-s4-iss`,
            movementType: FinancialMovementType.ADVANCE_ISSUED,
            advanceId: advS4Id,
            branch: Branch.CLUJ_NAPOCA,
            project: 'ROSDC',
            amountMinor: 50000,
            transactionDate: new Date('2051-03-06T00:00:00.000Z'),
            reference: 'OP-S4-500',
            confirmedById: finClujId,
            idempotencyKey: `${prefix}:mov:s4:iss`,
          },
          {
            id: `${prefix}-mov-s4-ret`,
            movementType: FinancialMovementType.ADVANCE_FULL_RETURN,
            advanceId: advS4Id,
            expenseId: null,
            settlementId: setS4Id,
            branch: Branch.CLUJ_NAPOCA,
            project: 'ROSDC',
            amountMinor: 50000,
            transactionDate: new Date('2051-03-18T00:00:00.000Z'),
            reference: 'RET-S4-500',
            confirmedById: finClujId,
            idempotencyKey: `${prefix}:mov:s4:ret`,
          },
        ],
      });

      // 6. Overspent MASTERCLASS budget entry (200 limit - 350 spent = -150 honest negative)
      const expMcId = `${prefix}-exp-mc`;
      await createPaidExpense({
        id: expMcId,
        authorId: volClujId,
        branch: Branch.CLUJ_NAPOCA,
        project: 'MASTERCLASS',
        totalMinor: 35000,
        paidAt: new Date('2051-03-19T10:00:00.000Z'),
        supplier: 'Masterclass Furnizor SRL',
        budgetId: overspentBudgetId,
      });
      await client.budgetEntry.create({
        data: {
          id: `${prefix}-be-mc`,
          budgetId: overspentBudgetId,
          sourceType: BudgetEntrySourceType.EXPENSE,
          sourceId: expMcId,
          sourceVersion: 5,
          kind: BudgetEntryKind.SPEND,
          reservedDeltaMinor: 0,
          spentDeltaMinor: 35000,
          advanceDeltaMinor: 0,
          idempotencyKey: `${prefix}:be:mc`,
          actorId: finClujId,
        },
      });

      // 7. Out-of-scope BUCURESTI expense & advance (must NEVER appear for Cluj FINANCIAR)
      const expBucId = `${prefix}-exp-buc`;
      await createPaidExpense({
        id: expBucId,
        authorId: volBucId,
        branch: Branch.BUCURESTI,
        project: 'ROSDC',
        totalMinor: 88800,
        paidAt: new Date('2051-03-15T10:00:00.000Z'),
        supplier: 'București Secret SRL',
        budgetId: bucBudgetId,
      });

      const finCluj = await loginAs(finClujId);

      // A. G0/G2 parity when P2 flags are OFF
      vi.stubEnv('XLSX_EXPORT_ENABLED', 'true');
      vi.stubEnv('ADVANCES_ENABLED', 'false');
      vi.stubEnv('PROJECT_BUDGETS_ENABLED', 'false');

      const offXlsxRes = await getReportsExport(
        new Request(
          `http://localhost:3000/api/reports/export?month=${month}&project=ROSDC&format=xlsx`,
          { headers: { cookie: finCluj.cookie } }
        )
      );
      expect(offXlsxRes.status).toBe(200);
      const offBook = read(await offXlsxRes.arrayBuffer());
      expect(offBook.SheetNames).toEqual(['Expenses', 'ExpenseLines', 'Definitions']);
      expect(utils.sheet_to_json<string[]>(offBook.Sheets.Expenses!, { header: 1 })[0]).toEqual([
        'expenseId',
        'project',
        'branch',
        'authorName',
        'paidAt',
        'grossRon',
        'status',
      ]);

      const offSummaryRes = await getReportSummary(
        new Request(`http://localhost:3000/api/reports/summary?month=${month}&project=ROSDC`, {
          headers: { cookie: finCluj.cookie },
        })
      );
      expect(offSummaryRes.status).toBe(200);
      const offSummary = (await offSummaryRes.json()) as Record<string, unknown>;
      expect(offSummary.grossPaidMinor).toBe(45000 + 50000 + 35000); // 1300.00 RON
      expect(offSummary.netReimbursedMinor).toBe(130000);
      expect(offSummary.advanceCashFlow).toBeUndefined();

      // B. Full P2 ON (`PROJECT_BUDGETS_ENABLED=true`, `ADVANCES_ENABLED=true`)
      vi.stubEnv('ADVANCES_ENABLED', 'true');
      vi.stubEnv('PROJECT_BUDGETS_ENABLED', 'true');

      const p2SummaryRes = await getReportSummary(
        new Request(`http://localhost:3000/api/reports/summary?month=${month}&project=ROSDC`, {
          headers: { cookie: finCluj.cookie },
        })
      );
      expect(p2SummaryRes.status).toBe(200);
      const p2Summary = (await p2SummaryRes.json()) as {
        grossPaidMinor: number;
        netReimbursedMinor: number;
        advanceCashFlow: {
          ordinaryPaidMinor: number;
          settledJustifiedMinor: number;
          paidToVolunteerAtSettlementMinor: number;
          returnedToOrganizationMinor: number;
          advanceIssuedMinor: number;
          additionalReimbursedMinor: number;
          surplusReturnedMinor: number;
          fullReturnedMinor: number;
          zeroDifferenceSettlementCount: number;
          fullReturnSettlementCount: number;
          netCashOutflowMinor: number;
        };
      };
      // ROSDC Cluj totals across Scenarios 1-4:
      // Gross E = 450 + 500 + 350 + 0 = 1300.00 RON (130,000 bani)
      // Advances issued A = 300 + 500 + 500 + 500 = 1800.00 RON (180,000 bani)
      // Additional reimbursement = 150.00 RON (15,000 bani)
      // Surplus return = 150.00 RON (15,000 bani), Full return = 500.00 RON (50,000 bani) -> Total returned = 65,000
      // Net settlement cash = 15,000 - 65,000 = -50,000
      // Net actual cash outflow = 0 + 180,000 + 15,000 - 15,000 - 50,000 = 130,000 === grossPaidMinor!
      expect(p2Summary.grossPaidMinor).toBe(130000);
      expect(p2Summary.netReimbursedMinor).toBe(-50000);
      expect(p2Summary.advanceCashFlow).toEqual({
        ordinaryPaidMinor: 0,
        settledJustifiedMinor: 130000,
        paidToVolunteerAtSettlementMinor: 15000,
        returnedToOrganizationMinor: 65000,
        advanceIssuedMinor: 180000,
        additionalReimbursedMinor: 15000,
        surplusReturnedMinor: 15000,
        fullReturnedMinor: 50000,
        zeroDifferenceSettlementCount: 1,
        fullReturnSettlementCount: 1,
        netCashOutflowMinor: 130000,
      });

      // Full XLSX export (all projects in Cluj scope)
      const fullXlsxRes = await getReportsExport(
        new Request(`http://localhost:3000/api/reports/export?month=${month}&format=xlsx`, {
          headers: { cookie: finCluj.cookie },
        })
      );
      expect(fullXlsxRes.status).toBe(200);
      expect(fullXlsxRes.headers.get('cache-control')).toContain('no-store');
      const fullBook = read(await fullXlsxRes.arrayBuffer(), { cellNF: true });
      expect(fullBook.SheetNames).toEqual([
        'Expenses',
        'ExpenseLines',
        'Definitions',
        'Advances',
        'Settlements',
        'FinancialMovements',
        'Budgets',
        'BudgetLedger',
      ]);

      // Verify zero formulas, zero IBANs, and zero BUCURESTI rows anywhere in the workbook
      for (const sheet of Object.values(fullBook.Sheets)) {
        for (const [addr, cell] of Object.entries(sheet)) {
          if (!addr.startsWith('!')) {
            expect((cell as { f?: string }).f, addr).toBeUndefined();
            const val = String((cell as { v?: unknown }).v ?? '');
            expect(val).not.toContain(DEMO_IBAN);
            expect(val).not.toContain(expBucId);
            expect(val).not.toContain(bucBudgetId);
            expect(val).not.toContain('AUTH-BUC-SECRET');
          }
        }
      }

      const expRows = utils.sheet_to_json<Record<string, unknown>>(fullBook.Sheets.Expenses!);
      const rosdcExpRows = expRows.filter((r) => r.project === 'ROSDC');
      const xlsxRosdcGrossMinor = rosdcExpRows.reduce(
        (sum, r) => sum + Math.round(Number(r.grossRon) * 100),
        0
      );
      expect(xlsxRosdcGrossMinor).toBe(p2Summary.grossPaidMinor);
      expect(rosdcExpRows.find((r) => r.expenseId === expCanonId)).toMatchObject({
        grossRon: 450,
        advanceIssuedRon: 300,
        paidToVolunteerRon: 150,
        dueToOrganizationRon: 0,
      });
      expect(rosdcExpRows.find((r) => r.expenseId === expS3Id)).toMatchObject({
        grossRon: 350,
        advanceIssuedRon: 500,
        paidToVolunteerRon: 0,
        dueToOrganizationRon: 150,
      });

      // Settlements & FinancialMovements exact reconciliation
      const settlementRows = utils.sheet_to_json<Record<string, unknown>>(
        fullBook.Sheets.Settlements!
      );
      expect(settlementRows).toHaveLength(4);
      expect(settlementRows.find((s) => s.settlementId === setS2Id)).toMatchObject({
        scenario: 'ZERO_DIFFERENCE',
        externalMovementRequired: 'NO',
        dueToVolunteerRon: 0,
        dueToOrganizationRon: 0,
      });
      expect(settlementRows.find((s) => s.settlementId === setS4Id)).toMatchObject({
        mode: 'FULL_RETURN_WITHOUT_EXPENSE',
        scenario: 'FULL_RETURN_WITHOUT_EXPENSE',
        justifiedRon: 0,
        dueToOrganizationRon: 500,
      });

      const movRows = utils.sheet_to_json<Record<string, unknown>>(
        fullBook.Sheets.FinancialMovements!
      );
      // 4 ADVANCE_ISSUED + 1 ADDITIONAL_REIMBURSEMENT + 1 SURPLUS_RETURN + 1 FULL_RETURN = 7 (ZERO for Scenario 2!)
      expect(movRows).toHaveLength(7);
      expect(movRows.some((m) => m.settlementId === setS2Id)).toBe(false);
      const netMovementsSignedMinor = movRows.reduce(
        (sum, m) => sum + Math.round(Number(m.signedCashImpactRon) * 100),
        0
      );
      // Signed cash impact from ROSDC advance movements = -(1800 + 150) + (150 + 500) = -1300.00 RON outflow = -grossPaidMinor!
      expect(-netMovementsSignedMinor).toBe(p2Summary.grossPaidMinor);

      // Budgets & BudgetLedger exact reconciliation (1000/300/450 -> available 550; MASTERCLASS -> -150 honest negative)
      const budgetRows = utils.sheet_to_json<Record<string, unknown>>(fullBook.Sheets.Budgets!);
      expect(budgetRows.find((b) => b.budgetId === canonBudgetId)).toMatchObject({
        limitRon: 1000,
        reservedRon: 0,
        spentRon: 450,
        advanceRon: 0,
        availableRon: 550,
        authorizationRef: "'=AUTH-BOARD-2051",
      });
      expect(budgetRows.find((b) => b.budgetId === overspentBudgetId)).toMatchObject({
        limitRon: 200,
        spentRon: 350,
        availableRon: -150,
      });

      const ledgerRows = utils.sheet_to_json<Record<string, unknown>>(
        fullBook.Sheets.BudgetLedger!
      );
      expect(ledgerRows.filter((l) => l.budgetId === canonBudgetId)).toHaveLength(4);

      const defs = Object.fromEntries(
        utils
          .sheet_to_json<Record<string, string>>(fullBook.Sheets.Definitions!)
          .map((row) => [row.Term, row.Definition])
      );
      expect(defs['Operational notice']).toBe(P2_OPERATIONAL_DOCUMENT_DISCLAIMER_RO);

      // C. Generate Expense PDF (with linked advance reconciliation) and Advance Settlement PDFs (Canon + Scenario 4)
      // Verify PDF totals match XLSX in exact bani
      const expPdfGen = await postGenerateExpenseDocument(
        new Request(`http://localhost:3000/api/expenses/${expCanonId}/documents`, {
          method: 'POST',
          headers: finCluj.jsonHeaders(),
          body: JSON.stringify({ version: 5 }),
        }),
        { params: Promise.resolve({ id: expCanonId }) }
      );
      expect(expPdfGen.status).toBe(201);
      const expDoc = ((await expPdfGen.json()) as { document: { id: string } }).document;
      const expPdfDl = await getExpenseDocumentDownload(
        new Request(`http://localhost:3000/api/documents/${expDoc.id}?variant=redacted`, {
          headers: { cookie: finCluj.cookie },
        }),
        { params: Promise.resolve({ id: expDoc.id }) }
      );
      expect(expPdfDl.status).toBe(200);
      const expPdfText = (
        await extractPdfText(new Uint8Array(await expPdfDl.arrayBuffer()))
      ).text.replace(/\s+/g, ' ');
      expect(expPdfText).toContain('RECONCILIERE AVANS DE TREZORERIE');
      expect(expPdfText).toContain('450.00 RON');
      expect(expPdfText).toContain('300.00 RON');
      expect(expPdfText).toContain('150.00 RON');
      expect(expPdfText).not.toContain(DEMO_IBAN);

      // Generate Advance Settlement PDF for canonical advance & Scenario 4 advance
      const advCanonPdfGen = await postGenerateAdvanceDocument(
        new Request(`http://localhost:3000/api/advances/${advCanonId}/documents`, {
          method: 'POST',
          headers: finCluj.jsonHeaders(),
          body: JSON.stringify({ kind: AdvanceDocumentKind.ADVANCE_SETTLEMENT }),
        }),
        { params: Promise.resolve({ id: advCanonId }) }
      );
      expect(advCanonPdfGen.status).toBe(201);
      const advCanonDoc = (
        (await advCanonPdfGen.json()) as {
          document: AdvanceDocumentRegistryDto;
        }
      ).document;
      expect(advCanonDoc.documentNumber).toMatch(/^ADV-\d{4}-\d{6,}$/);

      const advS4PdfGen = await postGenerateAdvanceDocument(
        new Request(`http://localhost:3000/api/advances/${advS4Id}/documents`, {
          method: 'POST',
          headers: finCluj.jsonHeaders(),
          body: JSON.stringify({ kind: AdvanceDocumentKind.ADVANCE_SETTLEMENT }),
        }),
        { params: Promise.resolve({ id: advS4Id }) }
      );
      expect(advS4PdfGen.status).toBe(201);
      const advS4Doc = (
        (await advS4PdfGen.json()) as {
          document: AdvanceDocumentRegistryDto;
        }
      ).document;
      expect(advS4Doc.documentNumber).toMatch(/^ADV-\d{4}-\d{6,}$/);
      expect(advS4Doc.documentNumber).not.toBe(advCanonDoc.documentNumber);

      // Verify Scenario 4 PDF content
      const advS4Dl = await getAdvanceDocumentDownload(
        new Request(`http://localhost:3000/api/advance-documents/${advS4Doc.id}?variant=redacted`, {
          headers: { cookie: finCluj.cookie },
        }),
        { params: Promise.resolve({ id: advS4Doc.id }) }
      );
      expect(advS4Dl.status).toBe(200);
      expect(advS4Dl.headers.get('cache-control')).toContain('no-store');
      const s4Text = (
        await extractPdfText(new Uint8Array(await advS4Dl.arrayBuffer()))
      ).text.replace(/\s+/g, ' ');
      expect(s4Text).toContain('Scenariul 4');
      expect(s4Text).toContain('500.00 RON');
      expect(s4Text).toContain('0.00 RON');
      expect(s4Text).toContain('OMFP 2634/2015');
    });

    it('enforces Advance PDF feature flag, CSRF, RBAC, AC-4 full/redacted separation, byte-exact re-download, and atomic AuditLog rollback', async () => {
      const advId = `${prefix}-adv-sec`;
      await client.advance.create({
        data: {
          id: advId,
          authorId: volClujId,
          branch: Branch.CLUJ_NAPOCA,
          project: 'ROSDC',
          requestedMinor: 25000,
          issuedMinor: 25000,
          purpose: 'Achiziție echipament securitate Cluj ăâîșțȘȚ',
          status: AdvanceStatus.ISSUED,
          version: 3,
          submittedAt: new Date('2051-04-01T09:00:00.000Z'),
          approvedAt: new Date('2051-04-02T09:00:00.000Z'),
          approvedById: coordClujId,
          issuedAt: new Date('2051-04-03T09:00:00.000Z'),
          issuedById: finClujId,
          issuedTransactionDate: new Date('2051-04-03T00:00:00.000Z'),
          issuedReference: 'OP-SEC-250',
          settlementDueDate: new Date('2051-05-03T00:00:00.000Z'),
        },
      });
      createdAdvanceIds.push(advId);

      // Link an expense with synthetic IBAN to verify AC-4 full vs redacted isolation on Advance PDF
      const linkedExpId = `${prefix}-exp-sec`;
      await client.expense.create({
        data: {
          id: linkedExpId,
          authorId: volClujId,
          branch: Branch.CLUJ_NAPOCA,
          project: 'ROSDC',
          status: ExpenseStatus.DRAFT,
          iban: DEMO_IBAN,
          totalMinor: 25000,
          version: 1,
          expenseContentVersion: 1,
        },
      });
      createdExpenseIds.push(linkedExpId);
      await client.advanceSettlement.create({
        data: {
          id: `${prefix}-set-sec`,
          advanceId: advId,
          expenseId: linkedExpId,
          mode: AdvanceSettlementMode.EXPENSE_RECONCILIATION,
        },
      });

      const volCluj = await loginAs(volClujId);
      const coordCluj = await loginAs(coordClujId);
      const finCluj = await loginAs(finClujId);
      const finBuc = await loginAs(finBucId);
      const admin = await loginAs(adminId);

      // 1. Flag disabled -> 403 FEATURE_DISABLED
      vi.stubEnv('ADVANCES_ENABLED', 'false');
      const disabledPost = await postGenerateAdvanceDocument(
        new Request(`http://localhost:3000/api/advances/${advId}/documents`, {
          method: 'POST',
          headers: finCluj.jsonHeaders(),
          body: JSON.stringify({ kind: AdvanceDocumentKind.ADVANCE_ISSUANCE }),
        }),
        { params: Promise.resolve({ id: advId }) }
      );
      expect(disabledPost.status).toBe(403);
      expect(((await disabledPost.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.FEATURE_DISABLED
      );

      const disabledList = await getAdvanceDocuments(
        new Request(`http://localhost:3000/api/advances/${advId}/documents`, {
          headers: { cookie: finCluj.cookie },
        }),
        { params: Promise.resolve({ id: advId }) }
      );
      expect(disabledList.status).toBe(403);

      // 2. Enable flag
      vi.stubEnv('ADVANCES_ENABLED', 'true');

      // Missing CSRF -> 403 CSRF_INVALID
      const noCsrf = await postGenerateAdvanceDocument(
        new Request(`http://localhost:3000/api/advances/${advId}/documents`, {
          method: 'POST',
          headers: finCluj.jsonHeaders(false),
          body: JSON.stringify({ kind: AdvanceDocumentKind.ADVANCE_ISSUANCE }),
        }),
        { params: Promise.resolve({ id: advId }) }
      );
      expect(noCsrf.status).toBe(403);
      expect(((await noCsrf.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.CSRF_INVALID
      );

      // Non-FINANCIAR roles cannot generate -> 403 FORBIDDEN
      for (const actor of [volCluj, coordCluj, admin]) {
        const res = await postGenerateAdvanceDocument(
          new Request(`http://localhost:3000/api/advances/${advId}/documents`, {
            method: 'POST',
            headers: actor.jsonHeaders(),
            body: JSON.stringify({ kind: AdvanceDocumentKind.ADVANCE_ISSUANCE }),
          }),
          { params: Promise.resolve({ id: advId }) }
        );
        expect(res.status).toBe(403);
        expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
          ERROR_CODES.FORBIDDEN
        );
      }

      // Out-of-scope FINANCIAR (BUCURESTI) -> 404 RESOURCE_NOT_FOUND
      const outOfScopeGen = await postGenerateAdvanceDocument(
        new Request(`http://localhost:3000/api/advances/${advId}/documents`, {
          method: 'POST',
          headers: finBuc.jsonHeaders(),
          body: JSON.stringify({ kind: AdvanceDocumentKind.ADVANCE_ISSUANCE }),
        }),
        { params: Promise.resolve({ id: advId }) }
      );
      expect(outOfScopeGen.status).toBe(404);

      // Settlement PDF on ISSUED (not yet SETTLED) advance -> 409 ADVANCE_INVALID_STATUS
      const notSettledGen = await postGenerateAdvanceDocument(
        new Request(`http://localhost:3000/api/advances/${advId}/documents`, {
          method: 'POST',
          headers: finCluj.jsonHeaders(),
          body: JSON.stringify({ kind: AdvanceDocumentKind.ADVANCE_SETTLEMENT }),
        }),
        { params: Promise.resolve({ id: advId }) }
      );
      expect(notSettledGen.status).toBe(409);
      expect(((await notSettledGen.json()) as { error: { code: string } }).error.code).toBe(
        P2_ERROR_CODES.ADVANCE_INVALID_STATUS
      );

      // 3. Scoped FINANCIAR generates ADVANCE_ISSUANCE -> 201 + ADV-YYYY-NNNNNN + AuditLog
      const gen1 = await postGenerateAdvanceDocument(
        new Request(`http://localhost:3000/api/advances/${advId}/documents`, {
          method: 'POST',
          headers: finCluj.jsonHeaders(),
          body: JSON.stringify({ kind: AdvanceDocumentKind.ADVANCE_ISSUANCE }),
        }),
        { params: Promise.resolve({ id: advId }) }
      );
      expect(gen1.status).toBe(201);
      const doc1 = ((await gen1.json()) as { document: AdvanceDocumentRegistryDto }).document;
      expect(doc1.documentNumber).toMatch(/^ADV-\d{4}-\d{6,}$/);
      expect(doc1.latestRevision?.revision).toBe(1);

      // Idempotent second POST at same Advance.version returns 200 without renumbering
      const genRepeat = await postGenerateAdvanceDocument(
        new Request(`http://localhost:3000/api/advances/${advId}/documents`, {
          method: 'POST',
          headers: finCluj.jsonHeaders(),
          body: JSON.stringify({ kind: AdvanceDocumentKind.ADVANCE_ISSUANCE }),
        }),
        { params: Promise.resolve({ id: advId }) }
      );
      expect(genRepeat.status).toBe(200);
      const docRepeat = ((await genRepeat.json()) as { document: AdvanceDocumentRegistryDto })
        .document;
      expect(docRepeat.id).toBe(doc1.id);
      expect(docRepeat.documentNumber).toBe(doc1.documentNumber);
      expect(docRepeat.latestRevision?.revision).toBe(1);

      // List returns metadata only (no PDF bytes)
      const listRes = await getAdvanceDocuments(
        new Request(`http://localhost:3000/api/advances/${advId}/documents`, {
          headers: { cookie: volCluj.cookie },
        }),
        { params: Promise.resolve({ id: advId }) }
      );
      expect(listRes.status).toBe(200);
      const listed = ((await listRes.json()) as { documents: AdvanceDocumentRegistryDto[] })
        .documents;
      expect(listed).toHaveLength(1);
      expect(listed[0]?.documentNumber).toBe(doc1.documentNumber);

      // 4. Download RBAC & AC-4 full vs redacted byte-exact stability
      for (const actor of [volCluj, coordCluj, admin]) {
        const fullDenied = await getAdvanceDocumentDownload(
          new Request(`http://localhost:3000/api/advance-documents/${doc1.id}?variant=full`, {
            headers: { cookie: actor.cookie },
          }),
          { params: Promise.resolve({ id: doc1.id }) }
        );
        expect(fullDenied.status).toBe(403);
        expect(((await fullDenied.json()) as { error: { code: string } }).error.code).toBe(
          ERROR_CODES.FORBIDDEN
        );
      }

      const outOfScopeDl = await getAdvanceDocumentDownload(
        new Request(`http://localhost:3000/api/advance-documents/${doc1.id}?variant=redacted`, {
          headers: { cookie: finBuc.cookie },
        }),
        { params: Promise.resolve({ id: doc1.id }) }
      );
      expect(outOfScopeDl.status).toBe(404);

      const fullDl1 = await getAdvanceDocumentDownload(
        new Request(`http://localhost:3000/api/advance-documents/${doc1.id}?variant=full`, {
          headers: { cookie: finCluj.cookie },
        }),
        { params: Promise.resolve({ id: doc1.id }) }
      );
      expect(fullDl1.status).toBe(200);
      expect(fullDl1.headers.get('cache-control')).toContain('no-store');
      expect(fullDl1.headers.get('content-disposition')).toContain(doc1.documentNumber);
      const fullBytes1 = new Uint8Array(await fullDl1.arrayBuffer());

      const fullDl2 = await getAdvanceDocumentDownload(
        new Request(`http://localhost:3000/api/advance-documents/${doc1.id}?variant=full`, {
          headers: { cookie: finCluj.cookie },
        }),
        { params: Promise.resolve({ id: doc1.id }) }
      );
      expect(fullDl2.status).toBe(200);
      const fullBytes2 = new Uint8Array(await fullDl2.arrayBuffer());
      expect(fullBytes2).toEqual(fullBytes1);
      expect(sha256Hex(fullBytes2)).toBe(doc1.latestRevision?.fullSha256);

      const fullText = await extractPdfText(fullBytes1);
      expect(fullText.text).toContain(DEMO_IBAN);

      // Redacted download by author (VOLUNTAR) has masked IBAN and zero raw IBAN
      const redDl = await getAdvanceDocumentDownload(
        new Request(`http://localhost:3000/api/advance-documents/${doc1.id}?variant=redacted`, {
          headers: { cookie: volCluj.cookie },
        }),
        { params: Promise.resolve({ id: doc1.id }) }
      );
      expect(redDl.status).toBe(200);
      const redBytes = new Uint8Array(await redDl.arrayBuffer());
      expect(sha256Hex(redBytes)).toBe(doc1.latestRevision?.redactedSha256);
      const redText = await extractPdfText(redBytes);
      expect(redText.text).toContain(MASKED_DEMO_IBAN);
      expect(redText.text).not.toContain(DEMO_IBAN);
      expect(redText.decodedStreams).not.toContain(DEMO_IBAN);
      expect(Buffer.from(redBytes).toString('latin1')).not.toContain(DEMO_IBAN);

      // Verify AuditLog exists and contains ZERO IBAN
      const advAudits = await client.auditLog.findMany({
        where: { entity: 'AdvanceDocument', entityId: doc1.id },
      });
      expect(advAudits).toHaveLength(1);
      expect(advAudits[0]?.action).toBe('advance.document_generated');
      expect(JSON.stringify(advAudits)).not.toContain(DEMO_IBAN);

      // 5. Atomic AuditLog rollback on failure (AdvancePdfDocumentService & exportAccountingWorkbook)
      const finViewer = await loadViewerById(finClujId, client);
      expect(finViewer).not.toBeNull();

      const failingAudit: AuditService = {
        async log() {
          throw new Error('INJECTED_P2_AUDIT_FAILURE');
        },
      };

      const faultyPdfService = new AdvancePdfDocumentService({ db: client, audit: failingAudit });
      await expect(
        faultyPdfService.generateForAdvance(finViewer!, advId, {
          kind: AdvanceDocumentKind.ADVANCE_REQUEST,
        })
      ).rejects.toThrow('INJECTED_P2_AUDIT_FAILURE');

      const rolledBackDocs = await client.advanceDocument.findMany({
        where: { advanceId: advId, kind: AdvanceDocumentKind.ADVANCE_REQUEST },
      });
      expect(rolledBackDocs).toHaveLength(0);

      vi.stubEnv('XLSX_EXPORT_ENABLED', 'true');
      await expect(
        exportAccountingWorkbook(finViewer!, new URLSearchParams('month=2052-01&project=ROSDC'), {
          db: client,
          audit: failingAudit,
        })
      ).rejects.toThrow('INJECTED_P2_AUDIT_FAILURE');

      const rolledBackExportAudits = await client.auditLog.findMany({
        where: { actorId: finClujId, entityId: 'xlsx:ROSDC:2052-01' },
      });
      expect(rolledBackExportAudits).toHaveLength(0);
    });
  }
);
