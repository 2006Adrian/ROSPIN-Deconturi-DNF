import { randomUUID } from 'node:crypto';
import {
  AttachmentClassificationSource,
  AttachmentSensitivityStatus,
  Branch,
  DocumentLifecycleStatus,
  DocumentType,
  ExpenseStatus,
  PrismaClient,
} from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as postApprove } from '@/app/api/expenses/[id]/approve/route';
import { POST as postPay } from '@/app/api/expenses/[id]/pay/route';
import { POST as postReject } from '@/app/api/expenses/[id]/reject/route';
import { POST as postSubmit } from '@/app/api/expenses/[id]/submit/route';
import { POST as postVerify } from '@/app/api/expenses/[id]/verify/route';
import type { AuditService } from '@/modules/audit/audit.service';
import { loadViewerById } from '@/modules/auth/session';
import { WorkflowService } from '@/modules/workflow/workflow.service';
import { ERROR_CODES } from '@/shared/contracts/errors';
import type { ExpenseDto } from '@/shared/dto/expense-dto';
import { SEED_IDS, runSeed } from '../../../prisma/seed';
import { loginAs } from '../expenses/helpers';

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL?.trim());
const describePg = hasDatabaseUrl ? describe : describe.skip;

const TEST_IBAN = 'RO00TEST0000000000001234';

describePg(
  'G0-04 Workflow State Machine, AC-2/AC-3, E01/E05/E06/E14 Integration (real PostgreSQL)',
  () => {
    const client = new PrismaClient();
    const createdExpenseIds: string[] = [];

    async function createReadyDraftExpense(authorId: string, branch: Branch = Branch.CLUJ_NAPOCA) {
      const expense = await client.expense.create({
        data: {
          authorId,
          project: 'ROSDC',
          branch,
          status: ExpenseStatus.DRAFT,
          iban: TEST_IBAN,
          totalMinor: 15000,
          version: 1,
          expenseContentVersion: 1,
          lines: {
            create: [
              {
                date: new Date(Date.UTC(2026, 11, 10)),
                supplier: 'Papetărie Demo SRL',
                documentType: DocumentType.FISCAL_RECEIPT,
                documentNumber: 'BF-WF-1',
                amountMinor: 4550,
                attachments: {
                  create: {
                    storageKey: `test-${randomUUID()}.png`,
                    originalName: 'bon-1.png',
                    mimeType: 'image/png',
                    sizeBytes: 1024,
                    sensitivityStatus: AttachmentSensitivityStatus.STANDARD,
                    classificationSource: AttachmentClassificationSource.UPLOADER_ATTESTATION,
                  },
                },
              },
              {
                date: new Date(Date.UTC(2026, 11, 10)),
                supplier: 'Transport Demo SA',
                documentType: DocumentType.INVOICE,
                documentNumber: 'FAC-WF-2',
                amountMinor: 10450,
                attachments: {
                  create: {
                    storageKey: `test-${randomUUID()}.pdf`,
                    originalName: 'factura-2.pdf',
                    mimeType: 'application/pdf',
                    sizeBytes: 2048,
                    sensitivityStatus: AttachmentSensitivityStatus.STANDARD,
                    classificationSource: AttachmentClassificationSource.UPLOADER_ATTESTATION,
                  },
                },
              },
            ],
          },
        },
      });
      createdExpenseIds.push(expense.id);
      return expense;
    }

    beforeAll(async () => {
      await runSeed(client);
    });

    afterAll(async () => {
      if (createdExpenseIds.length > 0) {
        await client.auditLog.deleteMany({
          where: { entity: 'Expense', entityId: { in: createdExpenseIds } },
        });
        await client.expenseDocument.deleteMany({
          where: { expenseId: { in: createdExpenseIds } },
        });
        await client.expense.deleteMany({
          where: { id: { in: createdExpenseIds } },
        });
      }
      await client.$disconnect();
    });

    it('completes full AC-2 lifecycle DRAFT -> SUBMITTED -> APPROVED -> VERIFIED -> PAID with atomic AuditLog entries', async () => {
      const vol = await loginAs(SEED_IDS.users.voluntarCluj);
      const coord = await loginAs(SEED_IDS.users.coordinatorCluj);
      const fin = await loginAs(SEED_IDS.users.financiarCluj);

      const draft = await createReadyDraftExpense(SEED_IDS.users.voluntarCluj);

      // 1. Submit
      const submitRes = await postSubmit(
        new Request(`http://localhost:3000/api/expenses/${draft.id}/submit`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: 1 }),
        }),
        { params: Promise.resolve({ id: draft.id }) }
      );
      expect(submitRes.status).toBe(200);
      expect(submitRes.headers.get('cache-control')).toContain('no-store');
      const submitted = ((await submitRes.json()) as { expense: ExpenseDto }).expense;
      expect(submitted.status).toBe(ExpenseStatus.SUBMITTED);
      expect(submitted.totalMinor).toBe(15000);
      expect(submitted.version).toBe(2);

      // 2. Approve
      const approveRes = await postApprove(
        new Request(`http://localhost:3000/api/expenses/${draft.id}/approve`, {
          method: 'POST',
          headers: coord.jsonHeaders(),
          body: JSON.stringify({ version: 2 }),
        }),
        { params: Promise.resolve({ id: draft.id }) }
      );
      expect(approveRes.status).toBe(200);
      const approved = ((await approveRes.json()) as { expense: ExpenseDto }).expense;
      expect(approved.status).toBe(ExpenseStatus.APPROVED);
      expect(approved.version).toBe(3);

      // 3. Verify
      const verifyRes = await postVerify(
        new Request(`http://localhost:3000/api/expenses/${draft.id}/verify`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: 3 }),
        }),
        { params: Promise.resolve({ id: draft.id }) }
      );
      expect(verifyRes.status).toBe(200);
      const verified = ((await verifyRes.json()) as { expense: ExpenseDto }).expense;
      expect(verified.status).toBe(ExpenseStatus.VERIFIED);
      expect(verified.version).toBe(4);
      expect(verified.iban).toBe(TEST_IBAN);

      // 4. Pay (terminal)
      const payRes = await postPay(
        new Request(`http://localhost:3000/api/expenses/${draft.id}/pay`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: 4 }),
        }),
        { params: Promise.resolve({ id: draft.id }) }
      );
      expect(payRes.status).toBe(200);
      const paid = ((await payRes.json()) as { expense: ExpenseDto }).expense;
      expect(paid.status).toBe(ExpenseStatus.PAID);
      expect(paid.version).toBe(5);
      expect(paid.paidAt).not.toBeNull();

      // PAID is terminal -> reject returns 409 CONFLICT
      const rejectPaidRes = await postReject(
        new Request(`http://localhost:3000/api/expenses/${draft.id}/reject`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: 5, reason: 'Încercare respingere după plată' }),
        }),
        { params: Promise.resolve({ id: draft.id }) }
      );
      expect(rejectPaidRes.status).toBe(409);

      const audits = await client.auditLog.findMany({
        where: { entity: 'Expense', entityId: draft.id },
        orderBy: { createdAt: 'asc' },
      });
      expect(audits.map((a) => a.action)).toEqual([
        'decont.submitted',
        'decont.approved',
        'decont.verified',
        'decont.paid',
      ]);
      expect(JSON.stringify(audits)).not.toContain(TEST_IBAN);
    });

    it('rejects incomplete submit with 422 EXPENSE_INCOMPLETE without changing status or writing submit audit', async () => {
      const vol = await loginAs(SEED_IDS.users.voluntarCluj);
      const incomplete = await client.expense.create({
        data: {
          authorId: SEED_IDS.users.voluntarCluj,
          branch: Branch.CLUJ_NAPOCA,
          status: ExpenseStatus.DRAFT,
          totalMinor: 0,
          version: 1,
          expenseContentVersion: 1,
        },
      });
      createdExpenseIds.push(incomplete.id);

      const res = await postSubmit(
        new Request(`http://localhost:3000/api/expenses/${incomplete.id}/submit`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: 1 }),
        }),
        { params: Promise.resolve({ id: incomplete.id }) }
      );
      expect(res.status).toBe(422);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.EXPENSE_INCOMPLETE
      );

      const row = await client.expense.findUniqueOrThrow({ where: { id: incomplete.id } });
      expect(row.status).toBe(ExpenseStatus.DRAFT);
      expect(row.version).toBe(1);

      const audits = await client.auditLog.findMany({
        where: { entity: 'Expense', entityId: incomplete.id, action: 'decont.submitted' },
      });
      expect(audits).toHaveLength(0);
    });

    it('handles reject + resubmit (clearing timestamps & incrementing expenseContentVersion), E06 IBAN check, and E05 VOIDED on VERIFIED -> REJECTED', async () => {
      const vol = await loginAs(SEED_IDS.users.voluntarCluj);
      const coord = await loginAs(SEED_IDS.users.coordinatorCluj);
      const fin = await loginAs(SEED_IDS.users.financiarCluj);

      const exp = await createReadyDraftExpense(SEED_IDS.users.voluntarCluj);

      // Submit -> Approve -> Verify
      await postSubmit(
        new Request(`http://localhost:3000/api/expenses/${exp.id}/submit`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: 1 }),
        }),
        { params: Promise.resolve({ id: exp.id }) }
      );

      // Reject with short/empty reason -> 400
      const shortReasonRes = await postReject(
        new Request(`http://localhost:3000/api/expenses/${exp.id}/reject`, {
          method: 'POST',
          headers: coord.jsonHeaders(),
          body: JSON.stringify({ version: 2, reason: 'no' }),
        }),
        { params: Promise.resolve({ id: exp.id }) }
      );
      expect(shortReasonRes.status).toBe(400);

      // Reject with forbidden IBAN in reason (E06) -> 400 SENSITIVE_DATA_FORBIDDEN_IN_TEXT, IBAN never echoed
      const ibanReasonRes = await postReject(
        new Request(`http://localhost:3000/api/expenses/${exp.id}/reject`, {
          method: 'POST',
          headers: coord.jsonHeaders(),
          body: JSON.stringify({
            version: 2,
            reason: `Te rog corecteaza contul ${TEST_IBAN} in campul dedicat`,
          }),
        }),
        { params: Promise.resolve({ id: exp.id }) }
      );
      expect(ibanReasonRes.status).toBe(400);
      const ibanReasonRaw = await ibanReasonRes.text();
      expect(ibanReasonRaw).not.toContain(TEST_IBAN);
      expect((JSON.parse(ibanReasonRaw) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT
      );

      // Approve (v2->v3) & Verify (v3->v4)
      await postApprove(
        new Request(`http://localhost:3000/api/expenses/${exp.id}/approve`, {
          method: 'POST',
          headers: coord.jsonHeaders(),
          body: JSON.stringify({ version: 2 }),
        }),
        { params: Promise.resolve({ id: exp.id }) }
      );
      await postVerify(
        new Request(`http://localhost:3000/api/expenses/${exp.id}/verify`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: 3 }),
        }),
        { params: Promise.resolve({ id: exp.id }) }
      );

      // Insert an ACTIVE ExpenseDocument to verify E05 VOIDED transition on VERIFIED -> REJECTED
      const doc = await client.expenseDocument.create({
        data: {
          expenseId: exp.id,
          documentNumber: `TEST-${randomUUID().slice(0, 8)}`,
          expenseContentVersion: 1,
          lifecycleStatus: DocumentLifecycleStatus.ACTIVE,
        },
      });

      // Reject from VERIFIED (v4->v5)
      const rejectVerifiedRes = await postReject(
        new Request(`http://localhost:3000/api/expenses/${exp.id}/reject`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: 4, reason: 'Lipsește data corectă pe factură' }),
        }),
        { params: Promise.resolve({ id: exp.id }) }
      );
      expect(rejectVerifiedRes.status).toBe(200);

      // Verify document marked VOIDED and row retained (E05)
      const voidedDoc = await client.expenseDocument.findUniqueOrThrow({ where: { id: doc.id } });
      expect(voidedDoc.lifecycleStatus).toBe(DocumentLifecycleStatus.VOIDED);
      expect(voidedDoc.voidedAt).not.toBeNull();

      // Resubmit (v5->v6) clears approvedAt/verifiedAt/rejectionReason & increments expenseContentVersion
      const resubmitRes = await postSubmit(
        new Request(`http://localhost:3000/api/expenses/${exp.id}/submit`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: 5 }),
        }),
        { params: Promise.resolve({ id: exp.id }) }
      );
      expect(resubmitRes.status).toBe(200);
      const resubmitted = ((await resubmitRes.json()) as { expense: ExpenseDto }).expense;
      expect(resubmitted.status).toBe(ExpenseStatus.SUBMITTED);
      expect(resubmitted.approvedAt).toBeNull();
      expect(resubmitted.verifiedAt).toBeNull();
      expect(resubmitted.rejectionReason).toBeNull();
      expect(resubmitted.expenseContentVersion).toBe(2);
    });

    it('enforces AC-3 anti-self-approval, E08 CSRF distinction, cross-branch 404, and E01 attachment gate', async () => {
      const dual = await loginAs(SEED_IDS.users.dualVolunteerCoordinatorCluj);
      const coordCluj = await loginAs(SEED_IDS.users.coordinatorCluj);
      const coordBuc = await loginAs(SEED_IDS.users.coordinatorBucuresti);
      const volCluj = await loginAs(SEED_IDS.users.voluntarCluj);

      // Without CSRF -> 403 CSRF_INVALID (distinct from SELF_APPROVAL_FORBIDDEN per E08)
      const noCsrfRes = await postApprove(
        new Request(
          `http://localhost:3000/api/expenses/${SEED_IDS.expenses.ac3SelfApproval}/approve`,
          {
            method: 'POST',
            headers: dual.jsonHeaders(false),
            body: JSON.stringify({ version: 1 }),
          }
        ),
        { params: Promise.resolve({ id: SEED_IDS.expenses.ac3SelfApproval }) }
      );
      expect(noCsrfRes.status).toBe(403);
      expect(((await noCsrfRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.CSRF_INVALID
      );

      // AC-3: Dual-role author with valid cookie + valid CSRF -> 403 SELF_APPROVAL_FORBIDDEN
      const selfApproveRes = await postApprove(
        new Request(
          `http://localhost:3000/api/expenses/${SEED_IDS.expenses.ac3SelfApproval}/approve`,
          {
            method: 'POST',
            headers: dual.jsonHeaders(),
            body: JSON.stringify({ version: 1 }),
          }
        ),
        { params: Promise.resolve({ id: SEED_IDS.expenses.ac3SelfApproval }) }
      );
      expect(selfApproveRes.status).toBe(403);
      expect(((await selfApproveRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.SELF_APPROVAL_FORBIDDEN
      );

      const ac3Row = await client.expense.findUniqueOrThrow({
        where: { id: SEED_IDS.expenses.ac3SelfApproval },
      });
      expect(ac3Row.status).toBe(ExpenseStatus.SUBMITTED);
      const ac3ApproveAudits = await client.auditLog.findMany({
        where: {
          entity: 'Expense',
          entityId: SEED_IDS.expenses.ac3SelfApproval,
          action: 'decont.approved',
        },
      });
      expect(ac3ApproveAudits).toHaveLength(0);

      // Cross-branch coordinator -> 404 RESOURCE_NOT_FOUND
      const crossBranchRes = await postApprove(
        new Request(
          `http://localhost:3000/api/expenses/${SEED_IDS.expenses.ac3SelfApproval}/approve`,
          {
            method: 'POST',
            headers: coordBuc.jsonHeaders(),
            body: JSON.stringify({ version: 1 }),
          }
        ),
        { params: Promise.resolve({ id: SEED_IDS.expenses.ac3SelfApproval }) }
      );
      expect(crossBranchRes.status).toBe(404);

      // Non-author volunteer trying to approve -> 404 (not visible)
      const volApproveRes = await postApprove(
        new Request(
          `http://localhost:3000/api/expenses/${SEED_IDS.expenses.ac3SelfApproval}/approve`,
          {
            method: 'POST',
            headers: volCluj.jsonHeaders(),
            body: JSON.stringify({ version: 1 }),
          }
        ),
        { params: Promise.resolve({ id: SEED_IDS.expenses.ac3SelfApproval }) }
      );
      expect(volApproveRes.status).toBe(404);

      // E01: Coordinator approving expense with unverified RESTRICTED_SENSITIVE attachment -> 409 ATTACHMENT_REVIEW_REQUIRED
      const e01Res = await postApprove(
        new Request(
          `http://localhost:3000/api/expenses/${SEED_IDS.expenses.restrictedFixture}/approve`,
          {
            method: 'POST',
            headers: coordCluj.jsonHeaders(),
            body: JSON.stringify({ version: 1 }),
          }
        ),
        { params: Promise.resolve({ id: SEED_IDS.expenses.restrictedFixture }) }
      );
      expect(e01Res.status).toBe(409);
      expect(((await e01Res.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.ATTACHMENT_REVIEW_REQUIRED
      );
      const restrictedRow = await client.expense.findUniqueOrThrow({
        where: { id: SEED_IDS.expenses.restrictedFixture },
      });
      expect(restrictedRow.status).toBe(ExpenseStatus.SUBMITTED);

      // E01 combined submit + approve: UNCLASSIFIED with BOTH redactedStorageKey + redactionVerifiedAt succeeds
      const verifiedUnclass = await client.expense.create({
        data: {
          authorId: SEED_IDS.users.voluntarCluj,
          project: 'ROSDC',
          branch: Branch.CLUJ_NAPOCA,
          status: ExpenseStatus.DRAFT,
          iban: TEST_IBAN,
          totalMinor: 5000,
          version: 1,
          expenseContentVersion: 1,
          lines: {
            create: [
              {
                date: new Date(Date.UTC(2026, 11, 10)),
                supplier: 'Papetărie Demo SRL',
                documentType: DocumentType.FISCAL_RECEIPT,
                documentNumber: 'BF-E01-OK',
                amountMinor: 5000,
                attachments: {
                  create: {
                    storageKey: `test-unclass-orig-${randomUUID()}.png`,
                    originalName: 'unclassified-verified.png',
                    mimeType: 'image/png',
                    sizeBytes: 1024,
                    sensitivityStatus: AttachmentSensitivityStatus.UNCLASSIFIED,
                    classificationSource: AttachmentClassificationSource.UPLOADER_ATTESTATION,
                    redactedStorageKey: `test-unclass-redacted-${randomUUID()}.png`,
                    redactionVerifiedById: SEED_IDS.users.financiarCluj,
                    redactionVerifiedAt: new Date(Date.UTC(2026, 11, 11, 12, 0, 0)),
                  },
                },
              },
            ],
          },
        },
      });
      createdExpenseIds.push(verifiedUnclass.id);

      const submitVerifiedUnclass = await postSubmit(
        new Request(`http://localhost:3000/api/expenses/${verifiedUnclass.id}/submit`, {
          method: 'POST',
          headers: volCluj.jsonHeaders(),
          body: JSON.stringify({ version: 1 }),
        }),
        { params: Promise.resolve({ id: verifiedUnclass.id }) }
      );
      expect(submitVerifiedUnclass.status).toBe(200);
      const submitUnclassBody = (await submitVerifiedUnclass.json()) as { expense: ExpenseDto };
      expect(submitUnclassBody.expense.lines?.[0]?.attachments?.[0]?.hasVerifiedRedaction).toBe(
        true
      );

      const approveVerifiedUnclass = await postApprove(
        new Request(`http://localhost:3000/api/expenses/${verifiedUnclass.id}/approve`, {
          method: 'POST',
          headers: coordCluj.jsonHeaders(),
          body: JSON.stringify({ version: 2 }),
        }),
        { params: Promise.resolve({ id: verifiedUnclass.id }) }
      );
      expect(approveVerifiedUnclass.status).toBe(200);

      // E01 negative: RESTRICTED_SENSITIVE with redactionVerifiedAt set WITHOUT redactedStorageKey MUST fail approve (409) and report hasVerifiedRedaction=false
      const missingKeySubmitted = await client.expense.create({
        data: {
          authorId: SEED_IDS.users.voluntarCluj,
          project: 'ROSDC',
          branch: Branch.CLUJ_NAPOCA,
          status: ExpenseStatus.SUBMITTED,
          iban: TEST_IBAN,
          totalMinor: 5000,
          version: 1,
          expenseContentVersion: 1,
          submittedAt: new Date(Date.UTC(2026, 11, 11, 10, 0, 0)),
          lines: {
            create: [
              {
                date: new Date(Date.UTC(2026, 11, 10)),
                supplier: 'Papetărie Demo SRL',
                documentType: DocumentType.FISCAL_RECEIPT,
                documentNumber: 'BF-E01-NOKEY',
                amountMinor: 5000,
                attachments: {
                  create: {
                    storageKey: `test-nokey-orig-${randomUUID()}.png`,
                    originalName: 'restricted-no-redacted-file.png',
                    mimeType: 'image/png',
                    sizeBytes: 1024,
                    sensitivityStatus: AttachmentSensitivityStatus.RESTRICTED_SENSITIVE,
                    classificationSource: AttachmentClassificationSource.FINANCE_REVIEW,
                    redactedStorageKey: null,
                    redactionVerifiedById: SEED_IDS.users.financiarCluj,
                    redactionVerifiedAt: new Date(Date.UTC(2026, 11, 11, 12, 0, 0)),
                  },
                },
              },
            ],
          },
        },
      });
      createdExpenseIds.push(missingKeySubmitted.id);

      const approveMissingKey = await postApprove(
        new Request(`http://localhost:3000/api/expenses/${missingKeySubmitted.id}/approve`, {
          method: 'POST',
          headers: coordCluj.jsonHeaders(),
          body: JSON.stringify({ version: 1 }),
        }),
        { params: Promise.resolve({ id: missingKeySubmitted.id }) }
      );
      expect(approveMissingKey.status).toBe(409);
      expect(((await approveMissingKey.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.ATTACHMENT_REVIEW_REQUIRED
      );
    });

    it('prevents concurrent duplicate approvals (one 200, one 409, one audit) and rolls back on AuditLog failure (E14)', async () => {
      const vol = await loginAs(SEED_IDS.users.voluntarCluj);
      const coord = await loginAs(SEED_IDS.users.coordinatorCluj);

      // Concurrency test
      const exp = await createReadyDraftExpense(SEED_IDS.users.voluntarCluj);
      await postSubmit(
        new Request(`http://localhost:3000/api/expenses/${exp.id}/submit`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: 1 }),
        }),
        { params: Promise.resolve({ id: exp.id }) }
      );

      const [resA, resB] = await Promise.all([
        postApprove(
          new Request(`http://localhost:3000/api/expenses/${exp.id}/approve`, {
            method: 'POST',
            headers: coord.jsonHeaders(),
            body: JSON.stringify({ version: 2 }),
          }),
          { params: Promise.resolve({ id: exp.id }) }
        ),
        postApprove(
          new Request(`http://localhost:3000/api/expenses/${exp.id}/approve`, {
            method: 'POST',
            headers: coord.jsonHeaders(),
            body: JSON.stringify({ version: 2 }),
          }),
          { params: Promise.resolve({ id: exp.id }) }
        ),
      ]);

      expect([resA.status, resB.status].sort((a, b) => a - b)).toEqual([200, 409]);

      const approveAudits = await client.auditLog.findMany({
        where: { entity: 'Expense', entityId: exp.id, action: 'decont.approved' },
      });
      expect(approveAudits).toHaveLength(1);

      // Fault-injected AuditLog failure rolls back Expense.status completely
      const expRollback = await createReadyDraftExpense(SEED_IDS.users.voluntarCluj);
      await postSubmit(
        new Request(`http://localhost:3000/api/expenses/${expRollback.id}/submit`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: 1 }),
        }),
        { params: Promise.resolve({ id: expRollback.id }) }
      );

      const coordViewer = await loadViewerById(SEED_IDS.users.coordinatorCluj, client);
      const failingAudit: AuditService = {
        async log() {
          throw new Error('INJECTED_WORKFLOW_AUDIT_FAILURE');
        },
      };
      const faultyWorkflow = new WorkflowService({ db: client, audit: failingAudit });

      await expect(
        faultyWorkflow.approve(coordViewer!, expRollback.id, { version: 2 })
      ).rejects.toThrow('INJECTED_WORKFLOW_AUDIT_FAILURE');

      const rolledBack = await client.expense.findUniqueOrThrow({ where: { id: expRollback.id } });
      expect(rolledBack.status).toBe(ExpenseStatus.SUBMITTED);
      expect(rolledBack.version).toBe(2);
      expect(rolledBack.approvedAt).toBeNull();
    });
  }
);
