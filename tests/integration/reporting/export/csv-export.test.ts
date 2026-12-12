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
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { read, utils } from 'xlsx';
import { POST as postApprove } from '@/app/api/expenses/[id]/approve/route';
import { POST as postPay } from '@/app/api/expenses/[id]/pay/route';
import { POST as postSubmit } from '@/app/api/expenses/[id]/submit/route';
import { POST as postVerify } from '@/app/api/expenses/[id]/verify/route';
import { GET as getReportsExport } from '@/app/api/reports/export/route';
import type { AuditService } from '@/modules/audit/audit.service';
import { loadViewerById } from '@/modules/auth/session';
import { CsvExportService } from '@/modules/reporting/export';
import { ERROR_CODES } from '@/shared/contracts/errors';
import { SEED_IDS, runSeed } from '../../../../prisma/seed';
import { loginAs } from '../../expenses/helpers';

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL?.trim());
const describePg = hasDatabaseUrl ? describe : describe.skip;

const TEST_IBAN = 'RO49TEST0000000000009876';
const MASKED_TEST_IBAN = 'RO49 **** 9876';

describePg(
  'G0-07 Monthly CSV Export, Bucharest Boundaries, RBAC, Formula Safety & Privacy (real PostgreSQL)',
  () => {
    const client = new PrismaClient();
    const createdUserIds: string[] = [];
    const createdExpenseIds: string[] = [];

    let finClujUserId: string;
    let finGlobalUserId: string;
    let coordClujUserId: string;
    let volClujUserId: string;
    let volBucUserId: string;
    let formulaAuthorUserId: string;
    let adminOnlyUserId: string;

    async function createIsolatedUser(
      name: string,
      roles: Array<{ role: Role; branch: Branch | null }>,
      profileBranch: Branch | null = Branch.CLUJ_NAPOCA
    ): Promise<string> {
      const id = `test-csv-user-${randomUUID()}`;
      await client.user.create({
        data: {
          id,
          email: `${id}@example.com`,
          name,
          branch: profileBranch,
          roles: {
            create: roles.map((r) => ({
              id: `test-csv-role-${randomUUID()}`,
              role: r.role,
              branch: r.branch,
            })),
          },
        },
      });
      createdUserIds.push(id);
      return id;
    }

    async function createPaidOrScopedExpense(params: {
      authorId: string;
      project: string;
      branch: Branch;
      status: ExpenseStatus;
      totalMinor: number;
      paidAt: Date | null;
      iban?: string;
    }): Promise<string> {
      const id = `test-csv-exp-${randomUUID()}`;
      await client.expense.create({
        data: {
          id,
          authorId: params.authorId,
          project: params.project,
          branch: params.branch,
          status: params.status,
          iban: params.iban ?? TEST_IBAN,
          totalMinor: params.totalMinor,
          version: 1,
          expenseContentVersion: 1,
          submittedAt:
            params.status === ExpenseStatus.DRAFT ? null : new Date('2045-06-01T08:00:00Z'),
          approvedAt:
            params.status === ExpenseStatus.APPROVED ||
            params.status === ExpenseStatus.VERIFIED ||
            params.status === ExpenseStatus.PAID
              ? new Date('2045-06-02T08:00:00Z')
              : null,
          verifiedAt:
            params.status === ExpenseStatus.VERIFIED || params.status === ExpenseStatus.PAID
              ? new Date('2045-06-03T08:00:00Z')
              : null,
          paidAt: params.paidAt,
        },
      });
      createdExpenseIds.push(id);
      return id;
    }

    it('serves typed XLSX cells with the same paid scope and a private audited response', async () => {
      vi.stubEnv('XLSX_EXPORT_ENABLED', 'true');
      vi.stubEnv('ADVANCES_ENABLED', 'false');
      vi.stubEnv('PROJECT_BUDGETS_ENABLED', 'false');
      try {
        const expenseId = await createPaidOrScopedExpense({
          authorId: formulaAuthorUserId,
          project: 'ROSDC',
          branch: Branch.CLUJ_NAPOCA,
          status: ExpenseStatus.PAID,
          totalMinor: 4550,
          paidAt: new Date('2048-06-03T08:00:00Z'),
        });
        const outOfScope = await createPaidOrScopedExpense({
          authorId: volBucUserId,
          project: 'ROSDC',
          branch: Branch.BUCURESTI,
          status: ExpenseStatus.PAID,
          totalMinor: 9899,
          paidAt: new Date('2048-06-03T08:00:00Z'),
        });
        await client.expenseLine.create({
          data: {
            expenseId,
            date: new Date('2048-06-01T00:00:00Z'),
            supplier: '=1+2',
            documentType: DocumentType.FISCAL_RECEIPT,
            documentNumber: TEST_IBAN,
            amountMinor: 4550,
          },
        });
        const url =
          'http://localhost:3000/api/reports/export?month=2048-06&project=ROSDC&format=xlsx';
        const auth = await loginAs(finClujUserId);
        const response = await getReportsExport(
          new Request(url, { headers: { cookie: auth.cookie } })
        );
        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toContain('no-store');
        const workbook = read(await response.arrayBuffer());
        expect(workbook.SheetNames).toEqual(['Expenses', 'ExpenseLines', 'Definitions']);
        const expenses = utils.sheet_to_json(workbook.Sheets.Expenses!, { header: 1 });
        const lines = utils.sheet_to_json(workbook.Sheets.ExpenseLines!, { header: 1 });
        expect(expenses[1]).toEqual(expect.arrayContaining([expenseId, 45.5]));
        expect(JSON.stringify(expenses)).not.toContain(outOfScope);
        expect(JSON.stringify(lines)).not.toContain(TEST_IBAN);
        expect(workbook.Sheets.ExpenseLines!.C2).toMatchObject({ t: 's', v: "'=1+2" });
        expect(workbook.Sheets.ExpenseLines!.C2!.f).toBeUndefined();
        const audit = await client.auditLog.findFirstOrThrow({
          where: { entityId: 'xlsx:ROSDC:2048-06', actorId: finClujUserId },
        });
        expect(audit.details).toMatchObject({ format: 'xlsx', rowCount: 1 });
        expect(JSON.stringify(audit.details)).not.toContain(TEST_IBAN);
        const volunteer = await loginAs(volClujUserId);
        expect(
          (await getReportsExport(new Request(url, { headers: { cookie: volunteer.cookie } })))
            .status
        ).toBe(403);
        vi.stubEnv('XLSX_EXPORT_ENABLED', 'false');
        expect(
          (await getReportsExport(new Request(url, { headers: { cookie: auth.cookie } }))).status
        ).toBe(403);
        expect(
          (
            await getReportsExport(
              new Request(
                'http://localhost:3000/api/reports/export?month=2048-06&format=csv&format=xlsx',
                { headers: { cookie: auth.cookie } }
              )
            )
          ).status
        ).toBe(400);
        expect(
          (
            await getReportsExport(
              new Request('http://localhost:3000/api/reports/export?month=2048-06&format=pdf', {
                headers: { cookie: auth.cookie },
              })
            )
          ).status
        ).toBe(400);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    beforeAll(async () => {
      await runSeed(client);

      finClujUserId = await createIsolatedUser(
        'Test Financiar Cluj CSV',
        [{ role: Role.FINANCIAR, branch: Branch.CLUJ_NAPOCA }],
        Branch.CLUJ_NAPOCA
      );
      finGlobalUserId = await createIsolatedUser(
        'Test Financiar Global CSV',
        [{ role: Role.FINANCIAR, branch: null }],
        Branch.BUCURESTI
      );
      coordClujUserId = await createIsolatedUser(
        'Test Coordonator Cluj CSV',
        [{ role: Role.COORDONATOR_FILIALA, branch: Branch.CLUJ_NAPOCA }],
        Branch.CLUJ_NAPOCA
      );
      volClujUserId = await createIsolatedUser(
        'Test Voluntar Cluj CSV',
        [{ role: Role.VOLUNTAR, branch: Branch.CLUJ_NAPOCA }],
        Branch.CLUJ_NAPOCA
      );
      volBucUserId = await createIsolatedUser(
        'Test Voluntar Bucuresti CSV',
        [{ role: Role.VOLUNTAR, branch: Branch.BUCURESTI }],
        Branch.BUCURESTI
      );
      formulaAuthorUserId = await createIsolatedUser(
        '=HYPERLINK("http://evil.example","Click"), "Demo"',
        [{ role: Role.VOLUNTAR, branch: Branch.CLUJ_NAPOCA }],
        Branch.CLUJ_NAPOCA
      );
      adminOnlyUserId = await createIsolatedUser(
        'Test Admin Without Financiar CSV',
        [{ role: Role.ADMIN, branch: null }],
        Branch.BUCURESTI
      );
    });

    afterAll(async () => {
      if (createdUserIds.length > 0 || createdExpenseIds.length > 0) {
        await client.auditLog.deleteMany({
          where: {
            OR: [
              ...(createdUserIds.length > 0 ? [{ actorId: { in: createdUserIds } }] : []),
              ...(createdExpenseIds.length > 0
                ? [{ entity: 'Expense', entityId: { in: createdExpenseIds } }]
                : []),
            ],
          },
        });
      }
      if (createdExpenseIds.length > 0) {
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

    it('AC-2: exports workflow-paid 150.00 RON expense, omits IBAN, excludes unpaid/other-month/other-project/out-of-scope-branch, and writes AuditLog', async () => {
      const vol = await loginAs(volClujUserId);
      const coord = await loginAs(coordClujUserId);
      const finCluj = await loginAs(finClujUserId);
      const finGlobal = await loginAs(finGlobalUserId);

      // 1. Run full AC-2 workflow (45.50 + 104.50 = 150.00 RON)
      const ac2Id = `test-csv-ac2-${randomUUID()}`;
      await client.expense.create({
        data: {
          id: ac2Id,
          authorId: volClujUserId,
          project: 'ROSDC',
          branch: Branch.CLUJ_NAPOCA,
          status: ExpenseStatus.DRAFT,
          iban: TEST_IBAN,
          totalMinor: 15000,
          version: 1,
          expenseContentVersion: 1,
          lines: {
            create: [
              {
                date: new Date('2026-12-10T00:00:00Z'),
                supplier: 'Papetărie Demo SRL',
                documentType: DocumentType.FISCAL_RECEIPT,
                documentNumber: `BF-${randomUUID().slice(0, 6)}`,
                amountMinor: 4550,
                attachments: {
                  create: {
                    storageKey: `test-csv-att-${randomUUID()}.png`,
                    originalName: 'bon-1.png',
                    mimeType: 'image/png',
                    sizeBytes: 512,
                    sensitivityStatus: AttachmentSensitivityStatus.STANDARD,
                    classificationSource: AttachmentClassificationSource.UPLOADER_ATTESTATION,
                  },
                },
              },
              {
                date: new Date('2026-12-10T00:00:00Z'),
                supplier: 'Transport Demo SA',
                documentType: DocumentType.INVOICE,
                documentNumber: `FAC-${randomUUID().slice(0, 6)}`,
                amountMinor: 10450,
                attachments: {
                  create: {
                    storageKey: `test-csv-att-${randomUUID()}.pdf`,
                    originalName: 'factura-2.pdf',
                    mimeType: 'application/pdf',
                    sizeBytes: 1024,
                    sensitivityStatus: AttachmentSensitivityStatus.STANDARD,
                    classificationSource: AttachmentClassificationSource.UPLOADER_ATTESTATION,
                  },
                },
              },
            ],
          },
        },
      });
      createdExpenseIds.push(ac2Id);

      expect(
        (
          await postSubmit(
            new Request(`http://localhost:3000/api/expenses/${ac2Id}/submit`, {
              method: 'POST',
              headers: vol.jsonHeaders(),
              body: JSON.stringify({ version: 1 }),
            }),
            { params: Promise.resolve({ id: ac2Id }) }
          )
        ).status
      ).toBe(200);
      expect(
        (
          await postApprove(
            new Request(`http://localhost:3000/api/expenses/${ac2Id}/approve`, {
              method: 'POST',
              headers: coord.jsonHeaders(),
              body: JSON.stringify({ version: 2 }),
            }),
            { params: Promise.resolve({ id: ac2Id }) }
          )
        ).status
      ).toBe(200);
      expect(
        (
          await postVerify(
            new Request(`http://localhost:3000/api/expenses/${ac2Id}/verify`, {
              method: 'POST',
              headers: finCluj.jsonHeaders(),
              body: JSON.stringify({ version: 3 }),
            }),
            { params: Promise.resolve({ id: ac2Id }) }
          )
        ).status
      ).toBe(200);
      const payRes = await postPay(
        new Request(`http://localhost:3000/api/expenses/${ac2Id}/pay`, {
          method: 'POST',
          headers: finCluj.jsonHeaders(),
          body: JSON.stringify({ version: 4 }),
        }),
        { params: Promise.resolve({ id: ac2Id }) }
      );
      expect(payRes.status).toBe(200);

      // Determine current Europe/Bucharest YYYY-MM for the just-paid AC-2 record
      const paidRow = await client.expense.findUniqueOrThrow({ where: { id: ac2Id } });
      const parts = Object.fromEntries(
        new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Europe/Bucharest',
          year: 'numeric',
          month: '2-digit',
        })
          .formatToParts(paidRow.paidAt!)
          .map((p) => [p.type, p.value])
      );
      const currentBucharestMonth = `${parts.year}-${parts.month}`;

      const ac2Res = await getReportsExport(
        new Request(
          `http://localhost:3000/api/reports/export?project=ROSDC&month=${currentBucharestMonth}`,
          { headers: { cookie: finCluj.cookie } }
        )
      );
      expect(ac2Res.status).toBe(200);
      expect(ac2Res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
      expect(ac2Res.headers.get('cache-control')).toContain('private');
      expect(ac2Res.headers.get('cache-control')).toContain('no-store');
      expect(ac2Res.headers.get('x-content-type-options')).toBe('nosniff');

      const ac2Csv = await ac2Res.text();
      expect(ac2Csv).toContain(ac2Id);
      expect(ac2Csv).toContain('150.00');
      expect(ac2Csv).toContain('ROSDC');
      expect(ac2Csv).toContain('CLUJ_NAPOCA');
      expect(ac2Csv).toContain('PAID');
      expect(ac2Csv).not.toContain(TEST_IBAN);
      expect(ac2Csv).not.toContain(MASKED_TEST_IBAN);
      expect(ac2Csv.toLowerCase()).not.toContain('iban');

      // 2. Isolated month 2045-06 for strict inclusion & exclusion assertions
      const paidTargetId = await createPaidOrScopedExpense({
        authorId: volClujUserId,
        project: 'ROSDC',
        branch: Branch.CLUJ_NAPOCA,
        status: ExpenseStatus.PAID,
        totalMinor: 15000,
        paidAt: new Date('2045-06-15T10:00:00Z'),
      });
      const otherProjectPaidId = await createPaidOrScopedExpense({
        authorId: volClujUserId,
        project: 'MASTERCLASS',
        branch: Branch.CLUJ_NAPOCA,
        status: ExpenseStatus.PAID,
        totalMinor: 25000,
        paidAt: new Date('2045-06-16T10:00:00Z'),
      });
      const otherMonthPaidId = await createPaidOrScopedExpense({
        authorId: volClujUserId,
        project: 'ROSDC',
        branch: Branch.CLUJ_NAPOCA,
        status: ExpenseStatus.PAID,
        totalMinor: 35000,
        paidAt: new Date('2045-05-15T10:00:00Z'),
      });
      const outOfScopeBranchPaidId = await createPaidOrScopedExpense({
        authorId: volBucUserId,
        project: 'ROSDC',
        branch: Branch.BUCURESTI,
        status: ExpenseStatus.PAID,
        totalMinor: 45000,
        paidAt: new Date('2045-06-17T10:00:00Z'),
      });

      const unpaidIds: string[] = [];
      for (const unpaidStatus of [
        ExpenseStatus.DRAFT,
        ExpenseStatus.SUBMITTED,
        ExpenseStatus.APPROVED,
        ExpenseStatus.VERIFIED,
        ExpenseStatus.REJECTED,
      ]) {
        unpaidIds.push(
          await createPaidOrScopedExpense({
            authorId: volClujUserId,
            project: 'ROSDC',
            branch: Branch.CLUJ_NAPOCA,
            status: unpaidStatus,
            totalMinor: 9900,
            paidAt:
              unpaidStatus === ExpenseStatus.REJECTED ? null : new Date('2045-06-18T10:00:00Z'),
          })
        );
      }

      // Scoped Cluj FINANCIAR with project=ROSDC&month=2045-06
      const filteredRes = await getReportsExport(
        new Request('http://localhost:3000/api/reports/export?project=ROSDC&month=2045-06', {
          headers: { cookie: finCluj.cookie },
        })
      );
      expect(filteredRes.status).toBe(200);
      const filteredCsv = await filteredRes.text();
      expect(filteredCsv).toContain(paidTargetId);
      expect(filteredCsv).toContain('150.00');
      expect(filteredCsv).not.toContain(otherProjectPaidId);
      expect(filteredCsv).not.toContain(otherMonthPaidId);
      expect(filteredCsv).not.toContain(outOfScopeBranchPaidId);
      for (const uid of unpaidIds) {
        expect(filteredCsv).not.toContain(uid);
      }
      expect(filteredCsv).not.toContain(TEST_IBAN);

      // Finance UI "All projects" mode (`project` omitted): ?month=2045-06 includes ROSDC + MASTERCLASS in Cluj scope
      const allProjRes = await getReportsExport(
        new Request('http://localhost:3000/api/reports/export?month=2045-06', {
          headers: { cookie: finCluj.cookie },
        })
      );
      expect(allProjRes.status).toBe(200);
      const allProjCsv = await allProjRes.text();
      expect(allProjCsv).toContain(paidTargetId);
      expect(allProjCsv).toContain(otherProjectPaidId);
      expect(allProjCsv).not.toContain(outOfScopeBranchPaidId);

      // Global FINANCIAR sees both CLUJ_NAPOCA and BUCURESTI
      const globalRes = await getReportsExport(
        new Request('http://localhost:3000/api/reports/export?project=ROSDC&month=2045-06', {
          headers: { cookie: finGlobal.cookie },
        })
      );
      expect(globalRes.status).toBe(200);
      const globalCsv = await globalRes.text();
      expect(globalCsv).toContain(paidTargetId);
      expect(globalCsv).toContain(outOfScopeBranchPaidId);

      // Local Cluj FINANCIAR requesting BUCURESTI branch -> 403 BRANCH_NOT_ALLOWED
      const wrongBranchRes = await getReportsExport(
        new Request(
          `http://localhost:3000/api/reports/export?project=ROSDC&month=2045-06&branch=${Branch.BUCURESTI}`,
          { headers: { cookie: finCluj.cookie } }
        )
      );
      expect(wrongBranchRes.status).toBe(403);
      expect(((await wrongBranchRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.BRANCH_NOT_ALLOWED
      );

      // Verify atomic AuditLog entry records filter + rowCount ONLY (no IBAN / row contents)
      const exportAudits = await client.auditLog.findMany({
        where: {
          actorId: finClujUserId,
          action: 'decont.exported',
          entity: 'Report',
          entityId: 'csv:ROSDC:2045-06',
        },
      });
      expect(exportAudits).toHaveLength(1);
      const auditDetails = exportAudits[0]!.details as Record<string, unknown>;
      expect(auditDetails).toEqual({
        format: 'csv',
        month: '2045-06',
        project: 'ROSDC',
        scopedBranches: [Branch.CLUJ_NAPOCA],
        rowCount: 1,
        timezone: 'Europe/Bucharest',
      });
      const auditSerialized = JSON.stringify(exportAudits);
      expect(auditSerialized).not.toContain(TEST_IBAN);
      expect(auditSerialized).not.toContain(paidTargetId);
    });

    it('enforces Europe/Bucharest month boundary in PostgreSQL (2026-12-31T22:30:00Z belongs to 2027-01)', async () => {
      const finCluj = await loginAs(finClujUserId);

      const decLateId = await createPaidOrScopedExpense({
        authorId: volClujUserId,
        project: 'ROSPIN_ACADEMY',
        branch: Branch.CLUJ_NAPOCA,
        status: ExpenseStatus.PAID,
        totalMinor: 5000,
        paidAt: new Date('2026-12-31T21:59:59.000Z'), // 23:59:59 Bucharest -> 2026-12
      });
      const janBoundaryId = await createPaidOrScopedExpense({
        authorId: volClujUserId,
        project: 'ROSPIN_ACADEMY',
        branch: Branch.CLUJ_NAPOCA,
        status: ExpenseStatus.PAID,
        totalMinor: 7500,
        paidAt: new Date('2026-12-31T22:30:00.000Z'), // 2027-01-01 00:30:00 Bucharest -> 2027-01
      });

      const decRes = await getReportsExport(
        new Request(
          'http://localhost:3000/api/reports/export?project=ROSPIN_ACADEMY&month=2026-12',
          {
            headers: { cookie: finCluj.cookie },
          }
        )
      );
      expect(decRes.status).toBe(200);
      const decCsv = await decRes.text();
      expect(decCsv).toContain(decLateId);
      expect(decCsv).not.toContain(janBoundaryId);

      const janRes = await getReportsExport(
        new Request(
          'http://localhost:3000/api/reports/export?project=ROSPIN_ACADEMY&month=2027-01',
          {
            headers: { cookie: finCluj.cookie },
          }
        )
      );
      expect(janRes.status).toBe(200);
      const janCsv = await janRes.text();
      expect(janCsv).toContain(janBoundaryId);
      expect(janCsv).toContain('2027-01-01T00:30:00+02:00');
      expect(janCsv).not.toContain(decLateId);
    });

    it('neutralizes formula-injection payloads in persisted DB fields when exporting CSV', async () => {
      const finCluj = await loginAs(finClujUserId);

      const injExpId = await createPaidOrScopedExpense({
        authorId: formulaAuthorUserId,
        project: 'MASTERCLASS',
        branch: Branch.CLUJ_NAPOCA,
        status: ExpenseStatus.PAID,
        totalMinor: 12345,
        paidAt: new Date('2046-02-10T12:00:00Z'),
      });

      const res = await getReportsExport(
        new Request('http://localhost:3000/api/reports/export?project=MASTERCLASS&month=2046-02', {
          headers: { cookie: finCluj.cookie },
        })
      );
      expect(res.status).toBe(200);
      const csv = await res.text();
      expect(csv).toContain(injExpId);
      expect(csv).toContain('123.45');
      expect(csv).toContain(`"'=HYPERLINK(""http://evil.example"",""Click""), ""Demo"""`);
      expect(csv).not.toContain(',=HYPERLINK(');
    });

    it('enforces 401 UNAUTHENTICATED, 403 FORBIDDEN for non-FINANCIAR (including ADMIN), and 400 INVALID_QUERY', async () => {
      // Unauthenticated -> 401
      const unauthRes = await getReportsExport(
        new Request('http://localhost:3000/api/reports/export?project=ROSDC&month=2026-12')
      );
      expect(unauthRes.status).toBe(401);
      expect(((await unauthRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.UNAUTHENTICATED
      );

      // Non-FINANCIAR roles -> 403 FORBIDDEN (including ADMIN without FINANCIAR and Coordinator)
      for (const nonFinId of [
        adminOnlyUserId,
        coordClujUserId,
        volClujUserId,
        SEED_IDS.users.admin,
        SEED_IDS.users.coordinatorCluj,
        SEED_IDS.users.participant,
      ]) {
        const auth = await loginAs(nonFinId);
        const res = await getReportsExport(
          new Request('http://localhost:3000/api/reports/export?project=ROSDC&month=2026-12', {
            headers: { cookie: auth.cookie },
          })
        );
        expect(res.status).toBe(403);
        expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
          ERROR_CODES.FORBIDDEN
        );
      }

      // Malformed queries by authorized FINANCIAR -> 400 INVALID_QUERY
      const finCluj = await loginAs(finClujUserId);
      for (const badQs of [
        '',
        '?project=ROSDC',
        '?project=ROSDC&month=2026-13',
        '?project=ROSDC&month=not-a-month',
        '?project=UNKNOWN_PROJECT&month=2026-12',
        '?project=&month=2026-12',
        '?month=2026-12&unknown=1',
      ]) {
        const badRes = await getReportsExport(
          new Request(`http://localhost:3000/api/reports/export${badQs}`, {
            headers: { cookie: finCluj.cookie },
          })
        );
        expect(badRes.status).toBe(400);
        expect(badRes.headers.get('cache-control')).toContain('no-store');
        expect(((await badRes.json()) as { error: { code: string } }).error.code).toBe(
          ERROR_CODES.INVALID_QUERY
        );
      }
    });

    it('rolls back completely when AuditLog insert fails (E14)', async () => {
      const finViewer = await loadViewerById(finClujUserId, client);
      expect(finViewer).not.toBeNull();

      const failingAudit: AuditService = {
        async log() {
          throw new Error('INJECTED_EXPORT_AUDIT_FAILURE');
        },
      };

      const faultyExportService = new CsvExportService({ db: client, audit: failingAudit });
      await expect(
        faultyExportService.exportCsv(finViewer!, { project: 'ROSDC', month: '2047-01' })
      ).rejects.toThrow('INJECTED_EXPORT_AUDIT_FAILURE');

      const audits = await client.auditLog.findMany({
        where: {
          actorId: finClujUserId,
          action: 'decont.exported',
          entityId: 'csv:ROSDC:2047-01',
        },
      });
      expect(audits).toHaveLength(0);
    });

    it('exports additive Google Form and foreign-currency columns on XLSX ExpenseLines while preserving G0 CSV AC-2 headers and IBAN/formula safety', async () => {
      vi.stubEnv('XLSX_EXPORT_ENABLED', 'true');
      vi.stubEnv('ADVANCES_ENABLED', 'false');
      vi.stubEnv('PROJECT_BUDGETS_ENABLED', 'false');
      try {
        const paidAt = new Date('2049-07-15T10:00:00Z');
        const expenseId = await createPaidOrScopedExpense({
          authorId: volClujUserId,
          project: 'ROSPIN_SAT_1',
          branch: Branch.CLUJ_NAPOCA,
          status: ExpenseStatus.PAID,
          totalMinor: 59750,
          paidAt,
        });

        await client.expenseLine.createMany({
          data: [
            {
              id: `test-xlsx-line-${randomUUID()}`,
              expenseId,
              date: new Date('2049-07-01T00:00:00Z'),
              supplier: 'ESA Store GmbH',
              supplierCui: '+DE123456789',
              description: '=HYPERLINK("http://evil.example")',
              documentType: DocumentType.INVOICE,
              documentNumber: 'INV-49-1',
              amountMinor: 49750,
              originalCurrency: 'EUR',
              originalAmountMinor: 10000,
              exchangeRateMicros: 4_975_000,
              exchangeRateDate: new Date('2049-07-01T00:00:00Z'),
              exchangeRateSource: 'BNR',
              createdAt: new Date('2049-07-01T00:00:00Z'),
            },
            {
              id: `test-xlsx-line-${randomUUID()}`,
              expenseId,
              date: new Date('2049-07-02T00:00:00Z'),
              supplier: 'Papetărie Științifică SRL',
              supplierCui: null,
              description: `Notă cu IBAN accidental ${TEST_IBAN}`,
              documentType: DocumentType.FISCAL_RECEIPT,
              documentNumber: 'BF-49-2',
              amountMinor: 10000,
              createdAt: new Date('2049-07-01T00:01:00Z'),
            },
          ],
        });

        const finCluj = await loginAs(finClujUserId);
        const xlsxRes = await getReportsExport(
          new Request(
            'http://localhost:3000/api/reports/export?month=2049-07&project=ROSPIN_SAT_1&format=xlsx',
            { headers: { cookie: finCluj.cookie } }
          )
        );
        expect(xlsxRes.status).toBe(200);
        expect(xlsxRes.headers.get('cache-control')).toContain('no-store');

        const workbook = read(await xlsxRes.arrayBuffer(), { cellNF: true });
        expect(workbook.SheetNames).toEqual(['Expenses', 'ExpenseLines', 'Definitions']);

        const lineSheet = workbook.Sheets.ExpenseLines!;
        const lineRows = utils.sheet_to_json(lineSheet, { header: 1 }) as unknown[][];
        expect(lineRows[0]).toEqual([
          'expenseId',
          'documentDate',
          'supplier',
          'documentType',
          'documentNumber',
          'amountRon',
          'supplierCui',
          'description',
          'originalCurrency',
          'originalAmount',
          'exchangeRate',
          'exchangeRateDate',
        ]);

        // Row 1 (foreign currency + formula neutralization)
        expect(lineRows[1]).toEqual([
          expenseId,
          '2049-07-01',
          'ESA Store GmbH',
          'INVOICE',
          'INV-49-1',
          497.5,
          "'+DE123456789",
          '\'=HYPERLINK("http://evil.example")',
          'EUR',
          100,
          4.975,
          '2049-07-01',
        ]);
        expect(lineSheet.G2).toMatchObject({ t: 's', v: "'+DE123456789" });
        expect(lineSheet.G2!.f).toBeUndefined();
        expect(lineSheet.H2).toMatchObject({ t: 's', v: '\'=HYPERLINK("http://evil.example")' });
        expect(lineSheet.H2!.f).toBeUndefined();
        expect(lineSheet.J2).toMatchObject({ t: 'n', v: 100, w: '100.00', z: '0.00' });
        expect(lineSheet.K2).toMatchObject({ t: 'n', v: 4.975, w: '4.9750', z: '0.0000' });

        // Row 2 (RON-only + IBAN scrubbed from description)
        expect(lineRows[2]).toEqual([
          expenseId,
          '2049-07-02',
          'Papetărie Științifică SRL',
          'FISCAL_RECEIPT',
          'BF-49-2',
          100,
          '',
          '',
          '',
          undefined,
          undefined,
          '',
        ]);
        expect(JSON.stringify(lineRows)).not.toContain(TEST_IBAN);

        // Default G0 CSV format keeps exact AC-2 summary columns and Europe/Bucharest paidAt
        const csvRes = await getReportsExport(
          new Request(
            'http://localhost:3000/api/reports/export?month=2049-07&project=ROSPIN_SAT_1',
            { headers: { cookie: finCluj.cookie } }
          )
        );
        expect(csvRes.status).toBe(200);
        const csvText = await csvRes.text();
        const csvLines = csvText.trimEnd().split('\r\n');
        expect(csvLines[0]).toBe('expenseId,project,branch,authorName,paidAt,totalRon,status');
        expect(csvLines[1]).toContain(`${expenseId},ROSPIN_SAT_1,CLUJ_NAPOCA,`);
        expect(csvLines[1]).toContain('2049-07-15T13:00:00+03:00,597.50,PAID');
        expect(csvText).not.toContain(TEST_IBAN);
      } finally {
        vi.unstubAllEnvs();
      }
    });
  }
);
