import { randomUUID } from 'node:crypto';
import {
  AttachmentClassificationSource,
  AttachmentSensitivityStatus,
  Branch,
  DocumentType,
  ExpenseStatus,
  PrismaClient,
  Role,
} from '@prisma/client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { POST as postApprove } from '@/app/api/expenses/[id]/approve/route';
import { POST as postLine } from '@/app/api/expenses/[id]/lines/route';
import { PATCH as patchLine } from '@/app/api/expenses/[id]/lines/[lineId]/route';
import { POST as postVerifyCurrency } from '@/app/api/expenses/[id]/lines/[lineId]/verify-exchange-rate/route';
import { POST as postPay } from '@/app/api/expenses/[id]/pay/route';
import { GET as getRevisions } from '@/app/api/expenses/[id]/revisions/route';
import { GET as getExpense } from '@/app/api/expenses/[id]/route';
import { POST as postSubmit } from '@/app/api/expenses/[id]/submit/route';
import { POST as postVerify } from '@/app/api/expenses/[id]/verify/route';
import { POST as createExpense } from '@/app/api/expenses/route';
import type { AuditService } from '@/modules/audit/audit.service';
import { loadViewerById } from '@/modules/auth/session';
import { ExpenseService } from '@/modules/expenses/expense.service';
import { ERROR_CODES } from '@/shared/contracts/errors';
import type { ExpenseDto } from '@/shared/dto/expense-dto';
import { SEED_IDS, runSeed } from '../../../prisma/seed';
import { loginAs } from './helpers';

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL?.trim());
const describePg = hasDatabaseUrl ? describe : describe.skip;

const TEST_IBAN = 'RO00TEST0000000000001234';

describePg(
  'G1-12 Foreign-Currency BNR Conversion & Additive ROSPIN Form Backend (PostgreSQL)',
  () => {
    const client = new PrismaClient();
    const createdExpenseIds: string[] = [];
    const createdUserIds: string[] = [];

    beforeAll(async () => {
      await runSeed(client);
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    afterAll(async () => {
      if (createdExpenseIds.length > 0) {
        await client.notification.deleteMany({
          where: { entityId: { in: createdExpenseIds } },
        });
        await client.expenseRevisionAttachment.deleteMany({
          where: { expenseRevision: { expenseId: { in: createdExpenseIds } } },
        });
        await client.expenseRevision.deleteMany({
          where: { expenseId: { in: createdExpenseIds } },
        });
        await client.auditLog.deleteMany({
          where: { entity: 'Expense', entityId: { in: createdExpenseIds } },
        });
        await client.expense.deleteMany({
          where: { id: { in: createdExpenseIds } },
        });
      }
      if (createdUserIds.length > 0) {
        await client.user.deleteMany({
          where: { id: { in: createdUserIds } },
        });
      }
      await client.$disconnect();
    });

    it('persists supplierCui, description, and BigInt foreign-currency RON totals while blocking E06 IBANs and tampering', async () => {
      const vol = await loginAs(SEED_IDS.users.voluntarCluj);

      // Reject IBAN inside description on create (E06)
      const badCreateRes = await createExpense(
        new Request('http://localhost:3000/api/expenses', {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({
            project: 'ROSPIN_SAT_1',
            lines: [
              {
                description: `Cont personal ${TEST_IBAN}`,
                amountMinor: 1000,
              },
            ],
          }),
        })
      );
      expect(badCreateRes.status).toBe(400);
      const badCreateRaw = await badCreateRes.text();
      expect(badCreateRaw).not.toContain(TEST_IBAN);
      expect((JSON.parse(badCreateRaw) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT
      );

      // Tampered client amountMinor=1 alongside EUR conversion fails closed with 400 VALIDATION_ERROR
      const tamperedCreateRes = await createExpense(
        new Request('http://localhost:3000/api/expenses', {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({
            project: 'ROSPIN_SAT_1',
            iban: TEST_IBAN,
            lines: [
              {
                date: '2026-12-10',
                supplier: 'ESA Store GmbH',
                supplierCui: 'DE123456789',
                description: 'Componente antenă satelit',
                documentType: DocumentType.INVOICE,
                documentNumber: 'INV-EUR-1',
                amountMinor: 1,
                originalCurrency: 'eur',
                originalAmountMinor: 10_000,
                exchangeRateMicros: 4_975_000,
                exchangeRateDate: '2026-12-10',
                exchangeRateSource: 'BNR_MANUAL',
              },
            ],
          }),
        })
      );
      expect(tamperedCreateRes.status).toBe(400);
      expect(((await tamperedCreateRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.VALIDATION_ERROR
      );

      // Create draft with official ROSPIN project, supplierCui, description, and EUR line (server computes exact 49750 RON minor units)
      const createRes = await createExpense(
        new Request('http://localhost:3000/api/expenses', {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({
            project: 'ROSPIN_SAT_1',
            iban: TEST_IBAN,
            lines: [
              {
                date: '2026-12-10',
                supplier: 'ESA Store GmbH',
                supplierCui: 'DE123456789',
                description: 'Componente antenă satelit',
                documentType: DocumentType.INVOICE,
                documentNumber: 'INV-EUR-1',
                originalCurrency: 'eur',
                originalAmountMinor: 10_000,
                exchangeRateMicros: 4_975_000,
                exchangeRateDate: '2026-12-10',
                exchangeRateSource: 'BNR_MANUAL',
              },
            ],
          }),
        })
      );
      expect(createRes.status).toBe(201);
      const created = ((await createRes.json()) as { expense: ExpenseDto }).expense;
      createdExpenseIds.push(created.id);

      expect(created.project).toBe('ROSPIN_SAT_1');
      expect(created.totalMinor).toBe(49_750);
      expect(created.lines).toHaveLength(1);
      expect(created.lines![0]).toMatchObject({
        supplierCui: 'DE123456789',
        description: 'Componente antenă satelit',
        originalCurrency: 'EUR',
        originalAmountMinor: 10_000,
        exchangeRateMicros: 4_975_000,
        exchangeRateDate: '2026-12-10',
        exchangeRateSource: 'BNR_MANUAL',
        amountMinor: 49_750,
      });

      // Add a RON line and verify mixed RON + EUR server-side total
      const addRonRes = await postLine(
        new Request(`http://localhost:3000/api/expenses/${created.id}/lines`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({
            version: 1,
            date: '2026-12-10',
            supplier: 'Papetărie Demo SRL',
            supplierCui: 'RO12345678',
            description: 'Ambalaje transport',
            documentType: DocumentType.FISCAL_RECEIPT,
            documentNumber: 'BF-20',
            amountMinor: 4550,
          }),
        }),
        { params: Promise.resolve({ id: created.id }) }
      );
      expect(addRonRes.status).toBe(201);
      const afterRon = ((await addRonRes.json()) as { expense: ExpenseDto }).expense;
      expect(afterRon.totalMinor).toBe(49_750 + 4_550);
      expect(afterRon.version).toBe(2);

      const eurLineId = afterRon.lines![0]!.id;

      // Reject IBAN in description on PATCH line (E06)
      const badPatchRes = await patchLine(
        new Request(`http://localhost:3000/api/expenses/${created.id}/lines/${eurLineId}`, {
          method: 'PATCH',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({
            version: 2,
            description: `IBAN ${TEST_IBAN}`,
          }),
        }),
        { params: Promise.resolve({ id: created.id, lineId: eurLineId }) }
      );
      expect(badPatchRes.status).toBe(400);
      const badPatchRaw = await badPatchRes.text();
      expect(badPatchRaw).not.toContain(TEST_IBAN);
      expect((JSON.parse(badPatchRaw) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT
      );

      // Reject incomplete foreign-currency addLine (missing exchangeRateMicros/Date/Source)
      const incompleteAddRes = await postLine(
        new Request(`http://localhost:3000/api/expenses/${created.id}/lines`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({
            version: 2,
            originalCurrency: 'USD',
            originalAmountMinor: 5000,
          }),
        }),
        { params: Promise.resolve({ id: created.id }) }
      );
      expect(incompleteAddRes.status).toBe(400);

      // Partial PATCH updating only exchangeRateMicros on EUR line recalculates amountMinor & totalMinor
      const patchRateRes = await patchLine(
        new Request(`http://localhost:3000/api/expenses/${created.id}/lines/${eurLineId}`, {
          method: 'PATCH',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({
            version: 2,
            exchangeRateMicros: 5_000_000,
          }),
        }),
        { params: Promise.resolve({ id: created.id, lineId: eurLineId }) }
      );
      expect(patchRateRes.status).toBe(200);
      const afterRatePatch = ((await patchRateRes.json()) as { expense: ExpenseDto }).expense;
      expect(afterRatePatch.lines![0]!.amountMinor).toBe(50_000);
      expect(afterRatePatch.totalMinor).toBe(54_550);
      expect(afterRatePatch.version).toBe(3);

      // Switching EUR line back to RON clears foreign metadata cleanly in DB
      const switchRonRes = await patchLine(
        new Request(`http://localhost:3000/api/expenses/${created.id}/lines/${eurLineId}`, {
          method: 'PATCH',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({
            version: 3,
            originalCurrency: 'RON',
            amountMinor: 10_000,
          }),
        }),
        { params: Promise.resolve({ id: created.id, lineId: eurLineId }) }
      );
      expect(switchRonRes.status).toBe(200);
      const afterSwitch = ((await switchRonRes.json()) as { expense: ExpenseDto }).expense;
      expect(afterSwitch.lines![0]).toMatchObject({
        originalCurrency: 'RON',
        originalAmountMinor: null,
        exchangeRateMicros: null,
        exchangeRateDate: null,
        exchangeRateSource: null,
        amountMinor: 10_000,
      });
      expect(afterSwitch.totalMinor).toBe(14_550);
    });

    it('preserves immutable historical conversion snapshots across submit/revisions and enforces Finance verify-currency RBAC, AC-3, concurrency & rollback', async () => {
      vi.stubEnv('NOTIFICATIONS_ENABLED', 'true');

      // Ephemeral dual-role user (VOLUNTAR + FINANCIAR Cluj) to test AC-3 self-verification
      const dualFinAuthorId = `g112-dualfin-${randomUUID()}`;
      const bucFinId = `g112-bucfin-${randomUUID()}`;
      createdUserIds.push(dualFinAuthorId, bucFinId);

      await client.user.create({
        data: {
          id: dualFinAuthorId,
          email: `${dualFinAuthorId}@example.com`,
          name: 'Dual Voluntar Financiar Test',
          roles: {
            create: [
              { role: Role.VOLUNTAR, branch: Branch.CLUJ_NAPOCA },
              { role: Role.FINANCIAR, branch: Branch.CLUJ_NAPOCA },
            ],
          },
        },
      });
      await client.user.create({
        data: {
          id: bucFinId,
          email: `${bucFinId}@example.com`,
          name: 'Financiar Bucuresti Test',
          roles: {
            create: [{ role: Role.FINANCIAR, branch: Branch.BUCURESTI }],
          },
        },
      });

      const dualAuth = await loginAs(dualFinAuthorId);
      const bucFinAuth = await loginAs(bucFinId);
      const coordCluj = await loginAs(SEED_IDS.users.coordinatorCluj);
      const finCluj = await loginAs(SEED_IDS.users.financiarCluj);

      const expId = `g112-exp-${randomUUID()}`;
      createdExpenseIds.push(expId);

      const created = await client.expense.create({
        data: {
          id: expId,
          authorId: dualFinAuthorId,
          project: 'ROSPIN_SAT_1',
          branch: Branch.CLUJ_NAPOCA,
          status: ExpenseStatus.DRAFT,
          iban: TEST_IBAN,
          totalMinor: 59_750,
          version: 1,
          expenseContentVersion: 1,
          lines: {
            create: [
              {
                date: new Date(Date.UTC(2026, 11, 10)),
                supplier: 'ESA Store GmbH',
                supplierCui: 'DE123456789',
                description: 'Senzori telemetrie',
                documentType: DocumentType.INVOICE,
                documentNumber: 'INV-SAT-1',
                amountMinor: 49_750,
                originalCurrency: 'EUR',
                originalAmountMinor: 10_000,
                exchangeRateMicros: 4_975_000,
                exchangeRateDate: new Date(Date.UTC(2026, 11, 10)),
                exchangeRateSource: 'BNR_MANUAL',
                attachments: {
                  create: {
                    storageKey: `g112-att-${randomUUID()}.png`,
                    originalName: 'eur-invoice.png',
                    mimeType: 'image/png',
                    sizeBytes: 1024,
                    sensitivityStatus: AttachmentSensitivityStatus.STANDARD,
                    classificationSource: AttachmentClassificationSource.UPLOADER_ATTESTATION,
                  },
                },
              },
              {
                date: new Date(Date.UTC(2026, 11, 10)),
                supplier: 'Papetărie Demo SRL',
                documentType: DocumentType.FISCAL_RECEIPT,
                documentNumber: 'BF-RON-2',
                amountMinor: 10_000,
                attachments: {
                  create: {
                    storageKey: `g112-att-${randomUUID()}.png`,
                    originalName: 'ron-receipt.png',
                    mimeType: 'image/png',
                    sizeBytes: 1024,
                    sensitivityStatus: AttachmentSensitivityStatus.STANDARD,
                    classificationSource: AttachmentClassificationSource.UPLOADER_ATTESTATION,
                  },
                },
              },
            ],
          },
        },
        include: { lines: { orderBy: { createdAt: 'asc' } } },
      });

      const eurLineId = created.lines.find((l) => l.originalCurrency === 'EUR')!.id;
      const ronLineId = created.lines.find((l) => l.originalCurrency === null)!.id;

      // Cannot verify currency while DRAFT -> 409 CONFLICT
      const draftVerifyRes = await postVerifyCurrency(
        new Request(
          `http://localhost:3000/api/expenses/${expId}/lines/${eurLineId}/verify-exchange-rate`,
          {
            method: 'POST',
            headers: finCluj.jsonHeaders(),
            body: JSON.stringify({ version: 1 }),
          }
        ),
        { params: Promise.resolve({ id: expId, lineId: eurLineId }) }
      );
      expect(draftVerifyRes.status).toBe(409);

      // Submit (v1 -> v2) writes ExpenseRevision snapshot with additive & foreign-currency metadata
      const submitRes = await postSubmit(
        new Request(`http://localhost:3000/api/expenses/${expId}/submit`, {
          method: 'POST',
          headers: dualAuth.jsonHeaders(),
          body: JSON.stringify({ version: 1 }),
        }),
        { params: Promise.resolve({ id: expId }) }
      );
      expect(submitRes.status).toBe(200);

      const revRes = await getRevisions(
        new Request(`http://localhost:3000/api/expenses/${expId}/revisions`, {
          headers: { cookie: dualAuth.cookie },
        }),
        { params: Promise.resolve({ id: expId }) }
      );
      expect(revRes.status).toBe(200);
      const revBody = (await revRes.json()) as {
        revisions: Array<{
          expenseVersion: number;
          snapshot: {
            totalMinor: number;
            lines: Array<Record<string, unknown>>;
          };
        }>;
      };
      expect(revBody.revisions).toHaveLength(1);
      expect(revBody.revisions[0]!.snapshot.totalMinor).toBe(59_750);
      const revEurLine = revBody.revisions[0]!.snapshot.lines.find(
        (l) => l.originalCurrency === 'EUR'
      );
      expect(revEurLine).toMatchObject({
        supplierCui: 'DE123456789',
        description: 'Senzori telemetrie',
        originalCurrency: 'EUR',
        originalAmountMinor: 10_000,
        exchangeRateMicros: 4_975_000,
        exchangeRateDate: '2026-12-10',
        exchangeRateSource: 'BNR_MANUAL',
        amountMinor: 49_750,
      });
      expect(JSON.stringify(revBody)).not.toContain(TEST_IBAN);

      // Approve (v2 -> v3)
      const approveRes = await postApprove(
        new Request(`http://localhost:3000/api/expenses/${expId}/approve`, {
          method: 'POST',
          headers: coordCluj.jsonHeaders(),
          body: JSON.stringify({ version: 2 }),
        }),
        { params: Promise.resolve({ id: expId }) }
      );
      expect(approveRes.status).toBe(200);

      // Missing CSRF -> 403 CSRF_INVALID
      const noCsrfRes = await postVerifyCurrency(
        new Request(
          `http://localhost:3000/api/expenses/${expId}/lines/${eurLineId}/verify-exchange-rate`,
          {
            method: 'POST',
            headers: finCluj.jsonHeaders(false),
            body: JSON.stringify({ version: 3 }),
          }
        ),
        { params: Promise.resolve({ id: expId, lineId: eurLineId }) }
      );
      expect(noCsrfRes.status).toBe(403);
      expect(((await noCsrfRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.CSRF_INVALID
      );

      // AC-3: Dual-role author with FINANCIAR role attempting self-verification -> 403 SELF_APPROVAL_FORBIDDEN
      const selfVerifyRes = await postVerifyCurrency(
        new Request(
          `http://localhost:3000/api/expenses/${expId}/lines/${eurLineId}/verify-exchange-rate`,
          {
            method: 'POST',
            headers: dualAuth.jsonHeaders(),
            body: JSON.stringify({ version: 3 }),
          }
        ),
        { params: Promise.resolve({ id: expId, lineId: eurLineId }) }
      );
      expect(selfVerifyRes.status).toBe(403);
      expect(((await selfVerifyRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.SELF_APPROVAL_FORBIDDEN
      );

      // Cross-branch FINANCIAR -> 404 RESOURCE_NOT_FOUND
      const crossBranchRes = await postVerifyCurrency(
        new Request(
          `http://localhost:3000/api/expenses/${expId}/lines/${eurLineId}/verify-exchange-rate`,
          {
            method: 'POST',
            headers: bucFinAuth.jsonHeaders(),
            body: JSON.stringify({ version: 3 }),
          }
        ),
        { params: Promise.resolve({ id: expId, lineId: eurLineId }) }
      );
      expect(crossBranchRes.status).toBe(404);

      // Coordinator (non-FINANCIAR) -> 403 FORBIDDEN
      const coordRes = await postVerifyCurrency(
        new Request(
          `http://localhost:3000/api/expenses/${expId}/lines/${eurLineId}/verify-exchange-rate`,
          {
            method: 'POST',
            headers: coordCluj.jsonHeaders(),
            body: JSON.stringify({ version: 3 }),
          }
        ),
        { params: Promise.resolve({ id: expId, lineId: eurLineId }) }
      );
      expect(coordRes.status).toBe(403);
      expect(((await coordRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.FORBIDDEN
      );

      // Verifying a RON-only line -> 409 CONFLICT
      const ronVerifyRes = await postVerifyCurrency(
        new Request(
          `http://localhost:3000/api/expenses/${expId}/lines/${ronLineId}/verify-exchange-rate`,
          {
            method: 'POST',
            headers: finCluj.jsonHeaders(),
            body: JSON.stringify({ version: 3 }),
          }
        ),
        { params: Promise.resolve({ id: expId, lineId: ronLineId }) }
      );
      expect(ronVerifyRes.status).toBe(409);

      // Fault-injected AuditLog failure rolls back verifyLineCurrency completely (E14)
      const finViewer = await loadViewerById(SEED_IDS.users.financiarCluj, client);
      const failingAudit: AuditService = {
        async log() {
          throw new Error('INJECTED_CURRENCY_VERIFY_AUDIT_FAILURE');
        },
      };
      const faultyService = new ExpenseService({ db: client, audit: failingAudit });
      await expect(
        faultyService.verifyLineCurrency(finViewer!, expId, eurLineId, { version: 3 })
      ).rejects.toThrow('INJECTED_CURRENCY_VERIFY_AUDIT_FAILURE');

      const afterRollback = await client.expenseLine.findUniqueOrThrow({
        where: { id: eurLineId },
      });
      expect(afterRollback.exchangeRateVerifiedById).toBeNull();
      expect(afterRollback.exchangeRateVerifiedAt).toBeNull();

      // Concurrent Finance verify-currency calls for version=3 -> one 200, one 409, single audit log
      const [verA, verB] = await Promise.all([
        postVerifyCurrency(
          new Request(
            `http://localhost:3000/api/expenses/${expId}/lines/${eurLineId}/verify-exchange-rate`,
            {
              method: 'POST',
              headers: finCluj.jsonHeaders(),
              body: JSON.stringify({ version: 3 }),
            }
          ),
          { params: Promise.resolve({ id: expId, lineId: eurLineId }) }
        ),
        postVerifyCurrency(
          new Request(
            `http://localhost:3000/api/expenses/${expId}/lines/${eurLineId}/verify-exchange-rate`,
            {
              method: 'POST',
              headers: finCluj.jsonHeaders(),
              body: JSON.stringify({ version: 3 }),
            }
          ),
          { params: Promise.resolve({ id: expId, lineId: eurLineId }) }
        ),
      ]);
      expect([verA.status, verB.status].sort((a, b) => a - b)).toEqual([200, 409]);

      const okRes = verA.status === 200 ? verA : verB;
      const verifiedExpense = ((await okRes.json()) as { expense: ExpenseDto }).expense;
      expect(verifiedExpense.version).toBe(4);
      expect(verifiedExpense.totalMinor).toBe(59_750);
      const verifiedEurLine = verifiedExpense.lines!.find((l) => l.id === eurLineId)!;
      expect(verifiedEurLine).toMatchObject({
        originalCurrency: 'EUR',
        originalAmountMinor: 10_000,
        exchangeRateMicros: 4_975_000,
        exchangeRateDate: '2026-12-10',
        exchangeRateSource: 'BNR_MANUAL',
        amountMinor: 49_750,
        exchangeRateVerifiedById: SEED_IDS.users.financiarCluj,
      });
      expect(verifiedEurLine.exchangeRateVerifiedAt).toBeTruthy();

      const verifyCurrencyAudits = await client.auditLog.findMany({
        where: {
          entity: 'Expense',
          entityId: expId,
          action: 'decont.currency_conversion_verified',
        },
      });
      expect(verifyCurrencyAudits).toHaveLength(1);
      expect(JSON.stringify(verifyCurrencyAudits)).not.toContain(TEST_IBAN);

      // Complete Finance workflow Verify (v4->v5) -> Pay (v5->v6) and verify historical immutability
      expect(
        (
          await postVerify(
            new Request(`http://localhost:3000/api/expenses/${expId}/verify`, {
              method: 'POST',
              headers: finCluj.jsonHeaders(),
              body: JSON.stringify({ version: 4 }),
            }),
            { params: Promise.resolve({ id: expId }) }
          )
        ).status
      ).toBe(200);
      expect(
        (
          await postPay(
            new Request(`http://localhost:3000/api/expenses/${expId}/pay`, {
              method: 'POST',
              headers: finCluj.jsonHeaders(),
              body: JSON.stringify({ version: 5 }),
            }),
            { params: Promise.resolve({ id: expId }) }
          )
        ).status
      ).toBe(200);

      const finalRead = await getExpense(
        new Request(`http://localhost:3000/api/expenses/${expId}`, {
          headers: { cookie: dualAuth.cookie },
        }),
        { params: Promise.resolve({ id: expId }) }
      );
      expect(finalRead.status).toBe(200);
      const finalDto = ((await finalRead.json()) as { expense: ExpenseDto }).expense;
      expect(finalDto.status).toBe(ExpenseStatus.PAID);
      expect(finalDto.totalMinor).toBe(59_750);
      expect(finalDto.lines!.find((l) => l.id === eurLineId)).toMatchObject({
        originalCurrency: 'EUR',
        originalAmountMinor: 10_000,
        exchangeRateMicros: 4_975_000,
        exchangeRateDate: '2026-12-10',
        exchangeRateSource: 'BNR_MANUAL',
        amountMinor: 49_750,
      });

      // PAID is terminal: verify-currency returns 409 CONFLICT
      const paidVerifyRes = await postVerifyCurrency(
        new Request(
          `http://localhost:3000/api/expenses/${expId}/lines/${eurLineId}/verify-exchange-rate`,
          {
            method: 'POST',
            headers: finCluj.jsonHeaders(),
            body: JSON.stringify({ version: finalDto.version }),
          }
        ),
        { params: Promise.resolve({ id: expId, lineId: eurLineId }) }
      );
      expect(paidVerifyRes.status).toBe(409);
    });

    it('rejects submit with 422 EXPENSE_INCOMPLETE if DB foreign-currency amountMinor is stale/mismatched and clears rate verification when a REJECTED line rate is edited', async () => {
      const vol = await loginAs(SEED_IDS.users.voluntarCluj);
      const fin = await loginAs(SEED_IDS.users.financiarCluj);

      const expId = `g112-stale-${randomUUID()}`;
      createdExpenseIds.push(expId);

      const staleExp = await client.expense.create({
        data: {
          id: expId,
          authorId: SEED_IDS.users.voluntarCluj,
          project: 'ROSPIN_SAT_1',
          branch: Branch.CLUJ_NAPOCA,
          status: ExpenseStatus.DRAFT,
          iban: TEST_IBAN,
          totalMinor: 1000,
          lines: {
            create: {
              date: new Date(Date.UTC(2026, 11, 10)),
              supplier: 'ESA Store GmbH',
              documentType: DocumentType.INVOICE,
              documentNumber: 'INV-STALE-1',
              amountMinor: 1000, // mismatched vs 10000 * 4.975
              originalCurrency: 'EUR',
              originalAmountMinor: 10_000,
              exchangeRateMicros: 4_975_000,
              exchangeRateDate: new Date(Date.UTC(2026, 11, 10)),
              exchangeRateSource: 'BNR_MANUAL',
              attachments: {
                create: {
                  storageKey: `g112-stale-${randomUUID()}.png`,
                  originalName: 'invoice.png',
                  mimeType: 'image/png',
                  sizeBytes: 512,
                  sensitivityStatus: AttachmentSensitivityStatus.STANDARD,
                  classificationSource: AttachmentClassificationSource.UPLOADER_ATTESTATION,
                },
              },
            },
          },
        },
        include: { lines: true },
      });

      const staleLineId = staleExp.lines[0]!.id;

      // Submit with mismatched amountMinor -> 422 EXPENSE_INCOMPLETE
      const badSubmitRes = await postSubmit(
        new Request(`http://localhost:3000/api/expenses/${expId}/submit`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: 1 }),
        }),
        { params: Promise.resolve({ id: expId }) }
      );
      expect(badSubmitRes.status).toBe(422);
      expect(((await badSubmitRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.EXPENSE_INCOMPLETE
      );

      // Fix rate via PATCH line -> server sets exact 49750, submit -> verify-currency -> reject -> edit rate clears verification
      const fixRes = await patchLine(
        new Request(`http://localhost:3000/api/expenses/${expId}/lines/${staleLineId}`, {
          method: 'PATCH',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: 1, exchangeRateMicros: 4_975_000 }),
        }),
        { params: Promise.resolve({ id: expId, lineId: staleLineId }) }
      );
      expect(fixRes.status).toBe(200);
      expect(((await fixRes.json()) as { expense: ExpenseDto }).expense.totalMinor).toBe(49_750);

      expect(
        (
          await postSubmit(
            new Request(`http://localhost:3000/api/expenses/${expId}/submit`, {
              method: 'POST',
              headers: vol.jsonHeaders(),
              body: JSON.stringify({ version: 2 }),
            }),
            { params: Promise.resolve({ id: expId }) }
          )
        ).status
      ).toBe(200);

      const verRes = await postVerifyCurrency(
        new Request(
          `http://localhost:3000/api/expenses/${expId}/lines/${staleLineId}/verify-exchange-rate`,
          {
            method: 'POST',
            headers: fin.jsonHeaders(),
            body: JSON.stringify({ version: 3 }),
          }
        ),
        { params: Promise.resolve({ id: expId, lineId: staleLineId }) }
      );
      expect(verRes.status).toBe(200);

      // Simulate rejection back to REJECTED, then author updates exchangeRateMicros -> verification cleared
      await client.expense.update({
        where: { id: expId },
        data: { status: ExpenseStatus.REJECTED, rejectionReason: 'Actualizează cursul BNR' },
      });

      const editAfterRejectRes = await patchLine(
        new Request(`http://localhost:3000/api/expenses/${expId}/lines/${staleLineId}`, {
          method: 'PATCH',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: 4, exchangeRateMicros: 4_980_000 }),
        }),
        { params: Promise.resolve({ id: expId, lineId: staleLineId }) }
      );
      expect(editAfterRejectRes.status).toBe(200);
      const updatedDto = ((await editAfterRejectRes.json()) as { expense: ExpenseDto }).expense;
      expect(updatedDto.lines![0]!.amountMinor).toBe(49_800);
      expect(updatedDto.lines![0]!.exchangeRateVerifiedById).toBeNull();
      expect(updatedDto.lines![0]!.exchangeRateVerifiedAt).toBeNull();
    });

    it('emits non-blocking INFO/WARNING beneficiaryCui indicator in revisions checklist (45667935)', async () => {
      const vol = await loginAs(SEED_IDS.users.voluntarCluj);
      const coord = await loginAs(SEED_IDS.users.coordinatorCluj);

      const expId = `g112-cui-${randomUUID()}`;
      const attId = `g112-cui-att-${randomUUID()}`;
      const extractionId = `g112-cui-ocr-${randomUUID()}`;
      createdExpenseIds.push(expId);

      await client.expense.create({
        data: {
          id: expId,
          authorId: SEED_IDS.users.voluntarCluj,
          project: 'ROSPIN_SAT_1',
          branch: Branch.CLUJ_NAPOCA,
          status: ExpenseStatus.DRAFT,
          iban: TEST_IBAN,
          totalMinor: 4550,
          lines: {
            create: {
              date: new Date(Date.UTC(2026, 11, 10)),
              supplier: 'Furnizor Test SRL',
              documentType: DocumentType.INVOICE,
              documentNumber: 'FAC-CUI-1',
              amountMinor: 4550,
              attachments: {
                create: {
                  id: attId,
                  storageKey: `g112-cui-${randomUUID()}.png`,
                  originalName: 'invoice.png',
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

      // Without OCR extraction -> no BENEFICIARY_CUI checklist entry
      const baselineRes = await getRevisions(
        new Request(`http://localhost:3000/api/expenses/${expId}/revisions`, {
          headers: { cookie: vol.cookie },
        }),
        { params: Promise.resolve({ id: expId }) }
      );
      expect(baselineRes.status).toBe(200);
      const baselineBody = (await baselineRes.json()) as {
        checklist: Array<{ code: string; level: string; passed: boolean }>;
      };
      expect(baselineBody.checklist.some((item) => item.code === 'BENEFICIARY_CUI')).toBe(false);

      // Matching official ROSPIN CUI (with RO prefix) -> INFO & passed: true
      await client.receiptExtraction.create({
        data: {
          id: extractionId,
          attachmentId: attId,
          contentHash: 'a'.repeat(64),
          engineVersion: 'tesseract-7',
          parserVersion: 'parser-2',
          status: 'SUCCEEDED',
          suggestions: {
            supplier: 'Furnizor Test SRL',
            documentDate: '2026-12-10',
            documentType: 'INVOICE',
            documentNumber: 'FAC-CUI-1',
            amountMinor: 4550,
            beneficiaryCui: 'RO 45667935',
            warnings: [],
            evidence: {},
          },
        },
      });

      const matchRes = await getRevisions(
        new Request(`http://localhost:3000/api/expenses/${expId}/revisions`, {
          headers: { cookie: vol.cookie },
        }),
        { params: Promise.resolve({ id: expId }) }
      );
      const matchBody = (await matchRes.json()) as {
        checklist: Array<{ code: string; level: string; passed: boolean }>;
      };
      expect(matchBody.checklist).toContainEqual({
        code: 'BENEFICIARY_CUI',
        level: 'INFO',
        passed: true,
      });

      // Mismatched beneficiaryCui -> WARNING (NEVER BLOCKING) & submit/approve still succeed
      await client.receiptExtraction.update({
        where: { id: extractionId },
        data: {
          suggestions: {
            supplier: 'Furnizor Test SRL',
            documentDate: '2026-12-10',
            documentType: 'INVOICE',
            documentNumber: 'FAC-CUI-1',
            amountMinor: 4550,
            beneficiaryCui: '9999901017',
            warnings: [],
            evidence: {},
          },
        },
      });

      const mismatchRes = await getRevisions(
        new Request(`http://localhost:3000/api/expenses/${expId}/revisions`, {
          headers: { cookie: vol.cookie },
        }),
        { params: Promise.resolve({ id: expId }) }
      );
      const mismatchBody = (await mismatchRes.json()) as {
        checklist: Array<{ code: string; level: string; passed: boolean }>;
      };
      expect(mismatchBody.checklist).toContainEqual({
        code: 'BENEFICIARY_CUI',
        level: 'WARNING',
        passed: false,
      });

      expect(
        (
          await postSubmit(
            new Request(`http://localhost:3000/api/expenses/${expId}/submit`, {
              method: 'POST',
              headers: vol.jsonHeaders(),
              body: JSON.stringify({ version: 1 }),
            }),
            { params: Promise.resolve({ id: expId }) }
          )
        ).status
      ).toBe(200);
      expect(
        (
          await postApprove(
            new Request(`http://localhost:3000/api/expenses/${expId}/approve`, {
              method: 'POST',
              headers: coord.jsonHeaders(),
              body: JSON.stringify({ version: 2 }),
            }),
            { params: Promise.resolve({ id: expId }) }
          )
        ).status
      ).toBe(200);

      // E01 privacy guard: restricted original extraction MUST NOT leak BENEFICIARY_CUI to non-Finance viewers
      await client.attachment.update({
        where: { id: attId },
        data: {
          sha256: 'a'.repeat(64),
          sensitivityStatus: AttachmentSensitivityStatus.RESTRICTED_SENSITIVE,
          redactedStorageKey: null,
          redactedSha256: null,
          redactionVerifiedAt: null,
        },
      });
      const coordRestrictedRes = await getRevisions(
        new Request(`http://localhost:3000/api/expenses/${expId}/revisions`, {
          headers: { cookie: coord.cookie },
        }),
        { params: Promise.resolve({ id: expId }) }
      );
      const coordRestrictedBody = (await coordRestrictedRes.json()) as {
        checklist: Array<{ code: string; level: string; passed: boolean }>;
      };
      expect(coordRestrictedBody.checklist.some((item) => item.code === 'BENEFICIARY_CUI')).toBe(
        false
      );
    });

    it('enforces E08 CSRF-before-auth on verify-exchange-rate and rejects tampered amountMinor on foreign PATCH', async () => {
      // Unauthenticated POST without CSRF must fail with 403 CSRF_INVALID (E08)
      const noCsrfRes = await postVerifyCurrency(
        new Request('http://localhost:3000/api/expenses/exp-x/lines/line-x/verify-exchange-rate', {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
          body: JSON.stringify({ version: 1 }),
        }),
        { params: Promise.resolve({ id: 'exp-x', lineId: 'line-x' }) }
      );
      expect(noCsrfRes.status).toBe(403);
      expect(((await noCsrfRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.CSRF_INVALID
      );

      const vol = await loginAs(SEED_IDS.users.voluntarCluj);
      const createRes = await createExpense(
        new Request('http://localhost:3000/api/expenses', {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({
            project: 'ROSPIN_SAT_1',
            lines: [
              {
                date: '2026-12-10',
                supplier: 'Cloud EUR SRL',
                documentType: 'INVOICE',
                documentNumber: 'EUR-TAMPER-1',
                originalCurrency: 'EUR',
                originalAmountMinor: 10_000,
                exchangeRateMicros: 4_975_000,
                exchangeRateDate: '2026-12-10',
                exchangeRateSource: 'BNR_MANUAL',
              },
            ],
          }),
        })
      );
      expect(createRes.status).toBe(201);
      const created = ((await createRes.json()) as { expense: ExpenseDto }).expense;
      createdExpenseIds.push(created.id);
      const lineId = created.lines![0]!.id;

      // Tampering with mismatched amountMinor on a foreign-currency line PATCH must fail 400
      const tamperRes = await patchLine(
        new Request(`http://localhost:3000/api/expenses/${created.id}/lines/${lineId}`, {
          method: 'PATCH',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({
            version: created.version,
            amountMinor: 12_345,
          }),
        }),
        { params: Promise.resolve({ id: created.id, lineId }) }
      );
      expect(tamperRes.status).toBe(400);
      expect(((await tamperRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.VALIDATION_ERROR
      );
    });
  }
);
