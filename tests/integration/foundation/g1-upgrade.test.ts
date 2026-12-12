/**
 * REG-02 / E14: real `prisma migrate deploy` runs, each in its own throwaway PostgreSQL schema of
 * the test database. The public schema used by the other suites is never modified.
 */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { G0_DEMO_PROJECTS } from '@/shared/contracts/projects';
import { runSeed } from '../../../prisma/seed';

const describePg = process.env.DATABASE_URL?.trim() ? describe : describe.skip;

const execFileAsync = promisify(execFile);
const root = resolve(__dirname, '../../..');
const V1_MIGRATION = '20261212000000_init_g0_foundation';
const G1_MIGRATION = '20261212120000_g1_additive_schema';
const HASH_MIGRATION = '20261212130000_g1_attachment_perceptual_hash';
const G2_MIGRATION = '20261212140000_g2_revisions_notifications';
const G2_RETENTION_MIGRATION = '20261212143000_g2_revision_attachment_retention';
const G1_09_MIGRATION = '20261212160000_g1_09_mentor_contracts';
const P2_MIGRATION = '20261213000000_p2_financial_operations';
const V1_TABLES = [
  'Attachment',
  'AuditLog',
  'Expense',
  'ExpenseDocument',
  'ExpenseDocumentRevision',
  'ExpenseLine',
  'PointTransaction',
  'User',
  'UserRole',
];
const G1_TABLES = [
  ...V1_TABLES,
  'Advance',
  'AdvanceSettlement',
  'AttachmentPerceptualHash',
  'BudgetEntry',
  'DuplicateReview',
  'Project',
  'ProjectBudget',
  'ReceiptExtraction',
].sort();
const ALL_TABLES = [
  ...G1_TABLES,
  'AdvanceDeadlineExtension',
  'AdvanceDocument',
  'AdvanceDocumentRevision',
  'BudgetAllocationEvent',
  'ExpenseRevision',
  'ExpenseRevisionAttachment',
  'FinancialMovement',
  'Notification',
].sort();

function urlForSchema(schema: string): string {
  const url = new URL(process.env.DATABASE_URL!);
  url.searchParams.set('schema', schema);
  return url.toString();
}

async function migrateDeploy(schema: string, prismaDir: string): Promise<string> {
  const cli = join(root, 'node_modules/prisma/build/index.js');
  const { stdout } = await execFileAsync(
    process.execPath,
    [cli, 'migrate', 'deploy', '--schema', join(prismaDir, 'schema.prisma')],
    { cwd: root, env: { ...process.env, DATABASE_URL: urlForSchema(schema) } }
  );
  return stdout;
}

async function tableNames(db: PrismaClient, schema: string): Promise<string[]> {
  const rows = await db.$queryRaw<Array<{ table_name: string }>>`
    SELECT table_name::text FROM information_schema.tables
    WHERE table_schema = ${schema} AND table_name <> '_prisma_migrations'
  `;
  return rows.map((row) => row.table_name).sort();
}

/** CHECK and EXCLUDE constraints plus partial indexes: everything Prisma cannot express. */
async function manualConstraints(db: PrismaClient, schema: string): Promise<string[]> {
  const rows = await db.$queryRaw<Array<{ name: string }>>`
    SELECT c.conname::text AS name FROM pg_constraint c
      JOIN pg_namespace n ON n.oid = c.connamespace
      WHERE n.nspname = ${schema} AND c.contype IN ('c', 'x')
    UNION ALL
    SELECT indexname::text FROM pg_indexes
      WHERE schemaname = ${schema} AND indexdef LIKE '% WHERE %'
  `;
  return rows.map((row) => row.name);
}

type JsonRow = { row: Record<string, unknown> };

async function v1Rows(db: PrismaClient, schema: string): Promise<Record<string, JsonRow[]>> {
  const result: Record<string, JsonRow[]> = {};
  for (const table of V1_TABLES) {
    result[table] = await db.$queryRawUnsafe<JsonRow[]>(
      `SELECT to_jsonb(t) AS row FROM "${schema}"."${table}" t ORDER BY t."id"`
    );
  }
  return result;
}

/** Verifies every V1 row and every V1 column value survived additive column upgrades intact. */
function expectPreservedV1Rows(
  after: Record<string, JsonRow[]>,
  before: Record<string, JsonRow[]>,
  options: { allowExtraRows?: boolean } = {}
): void {
  for (const table of V1_TABLES) {
    const expected = before[table]!.map((entry) => ({
      row: expect.objectContaining(entry.row),
    }));
    if (options.allowExtraRows) {
      expect(after[table], table).toEqual(expect.arrayContaining(expected));
    } else {
      expect(after[table], table).toEqual(expected);
    }
  }
}

/** One coherent PAID expense touching every G0 table, with a project code outside the catalog. */
async function populateV1(db: PrismaClient, schema: string): Promise<void> {
  await db.user.create({
    data: {
      id: 'v1-author',
      email: 'v1.author@example.com',
      name: 'Demo Voluntar V1',
      birthDate: new Date(Date.UTC(2000, 0, 2)),
      branch: 'CLUJ_NAPOCA',
      roles: { create: { role: 'VOLUNTAR', branch: 'CLUJ_NAPOCA' } },
    },
  });
  await db.user.create({
    data: {
      id: 'v1-finance',
      email: 'v1.finance@example.com',
      name: 'Demo Financiar V1',
      roles: { create: { role: 'FINANCIAR' } },
    },
  });
  // Insert V1 Expense, ExpenseDocument, ExpenseDocumentRevision, ExpenseLine & Attachment using
  // strictly V1 columns so populateV1 works cleanly before #69 and #95 additive migrations run.
  await db.$executeRawUnsafe(
    `INSERT INTO "${schema}"."Expense" ("id", "authorId", "project", "branch", "status", "iban", "totalMinor", "version", "expenseContentVersion", "paidAt", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4::"${schema}"."Branch", $5::"${schema}"."ExpenseStatus", $6, $7, $8, $9, $10, NOW(), NOW())`,
    'v1-paid',
    'v1-author',
    'PROIECT_ISTORIC_V1',
    'CLUJ_NAPOCA',
    'PAID',
    'RO00TEST0000000000001234',
    15_000,
    5,
    2,
    new Date(Date.UTC(2026, 10, 30, 22, 30))
  );
  await db.expenseDocument.create({
    data: {
      expenseId: 'v1-paid',
      documentNumber: 'DEMO-V1-0001',
      expenseContentVersion: 2,
      revisions: {
        create: {
          revision: 1,
          kind: 'FINAL',
          statusAtGeneration: 'PAID',
          expenseRowVersionAtGeneration: 5,
          templateVersion: 'v1',
          generatedById: 'v1-finance',
          fullPdfBytes: Buffer.from('%PDF-demo-full'),
          redactedPdfBytes: Buffer.from('%PDF-demo-redacted'),
          fullSha256: 'd'.repeat(64),
          redactedSha256: 'e'.repeat(64),
        },
      },
    },
  });
  await db.$executeRawUnsafe(
    `INSERT INTO "${schema}"."ExpenseLine" ("id", "expenseId", "date", "supplier", "documentType", "documentNumber", "amountMinor", "createdAt", "updatedAt")
     VALUES ($1, $2, $3::date, $4, $5::"${schema}"."DocumentType", $6, $7, NOW(), NOW())`,
    'v1-line-1',
    'v1-paid',
    '2026-11-20',
    'Furnizor Demo SRL',
    'INVOICE',
    'FAC-V1-1',
    15_000
  );
  await db.$executeRawUnsafe(
    `INSERT INTO "${schema}"."Attachment" ("id", "expenseLineId", "storageKey", "originalName", "mimeType", "sizeBytes", "sha256", "sensitivityStatus", "classificationSource", "classifiedById", "createdAt")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::"${schema}"."AttachmentSensitivityStatus", $9::"${schema}"."AttachmentClassificationSource", $10, NOW())`,
    'v1-att-1',
    'v1-line-1',
    'v1/key-1',
    'factura-demo.pdf',
    'application/pdf',
    2048,
    'c'.repeat(64),
    'STANDARD',
    'UPLOADER_ATTESTATION',
    'v1-finance'
  );
  await db.$executeRawUnsafe(
    `INSERT INTO "${schema}"."Expense" ("id", "authorId", "branch", "status", "totalMinor", "version", "expenseContentVersion", "createdAt", "updatedAt")
     VALUES ($1, $2, $3::"${schema}"."Branch", 'DRAFT'::"${schema}"."ExpenseStatus", 0, 1, 1, NOW(), NOW())`,
    'v1-draft',
    'v1-author',
    'CLUJ_NAPOCA'
  );
  await db.auditLog.create({
    data: {
      actorId: 'v1-finance',
      action: 'decont.paid',
      entity: 'Expense',
      entityId: 'v1-paid',
      details: { from: 'VERIFIED', to: 'PAID' },
    },
  });
  await db.pointTransaction.create({
    data: {
      userId: 'v1-author',
      points: 5,
      reason: 'demo',
      source: 'events',
      sourceId: 'v1',
      idempotencyKey: 'events:v1:v1-author',
    },
  });
}

describePg('G1-01 migration upgrade path (REG-02, E14)', () => {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 10);
  const emptySchema = `g1_empty_${suffix}`;
  const upgradeSchema = `g1_upgrade_${suffix}`;
  const stagedSchema = `g1_staged_${suffix}`;
  const prismaDir = join(root, 'prisma');
  const admin = new PrismaClient();
  const tempDirs: string[] = [];
  let v1Dir: string;
  let firstG1Dir: string;
  let finalG1Dir: string;

  /** A prisma directory that still knows only the given migrations. */
  const prismaDirWith = (...migrations: string[]): string => {
    const dir = mkdtempSync(join(tmpdir(), 'rospin-prisma-'));
    tempDirs.push(dir);
    cpSync(join(prismaDir, 'schema.prisma'), join(dir, 'schema.prisma'));
    for (const entry of ['migration_lock.toml', ...migrations]) {
      cpSync(join(prismaDir, 'migrations', entry), join(dir, 'migrations', entry), {
        recursive: true,
      });
    }
    return dir;
  };

  beforeAll(() => {
    v1Dir = prismaDirWith(V1_MIGRATION);
    firstG1Dir = prismaDirWith(V1_MIGRATION, G1_MIGRATION);
    finalG1Dir = prismaDirWith(V1_MIGRATION, G1_MIGRATION, HASH_MIGRATION);
  });

  afterAll(async () => {
    for (const schema of [emptySchema, upgradeSchema, stagedSchema]) {
      await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    }
    await admin.$disconnect();
    for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  });

  it('migrates an empty database with every manual constraint and is a no-op when repeated', async () => {
    await migrateDeploy(emptySchema, prismaDir);
    expect(await tableNames(admin, emptySchema)).toEqual(ALL_TABLES);
    expect(await manualConstraints(admin, emptySchema)).toEqual(
      expect.arrayContaining([
        'ProjectBudget_period_valid',
        'ProjectBudget_no_overlapping_periods',
        'AdvanceSettlement_unlinked_not_settled',
        'AdvanceSettlement_one_active_per_advance',
        'AdvanceSettlement_one_active_per_expense',
        'ReceiptExtraction_suggestions_no_iban',
        'AttachmentPerceptualHash_contentHash_format',
        'AttachmentPerceptualHash_algorithmVersion_format',
        'AttachmentPerceptualHash_pageHashes_shape',
        'DuplicateReview_one_current_per_pair',
        'ExpenseRevision_positive_expense_version',
        'ExpenseRevision_snapshot_object',
        'ExpenseRevisionAttachment_sizeBytes_positive',
        'ExpenseLine_foreign_currency_coherent',
        'ExpenseLine_exchange_rate_verification_coherent',
        'Attachment_autoRedactionDetectedKinds_safe',
        'BudgetAllocationEvent_reason_non_empty',
        'Advance_issuedMinor_matches_requested',
        'Advance_issuedBy_not_author',
        'Advance_approvedBy_not_author',
        'AdvanceDeadlineExtension_newDueDate_after_previous',
        'AdvanceSettlement_mode_expense_coherent',
        'AdvanceSettlement_settled_snapshot',
        'FinancialMovement_amountMinor_positive',
        'FinancialMovement_reference_non_empty',
        'AdvanceDocumentRevision_sha256_format',
      ])
    );
    expect(await migrateDeploy(emptySchema, prismaDir)).toContain('No pending migrations to apply');
  }, 120_000);

  it('migrates a populated V1 database and preserves every G0 row', async () => {
    await migrateDeploy(upgradeSchema, v1Dir);
    expect(await tableNames(admin, upgradeSchema)).toEqual(V1_TABLES);

    const db = new PrismaClient({ datasourceUrl: urlForSchema(upgradeSchema) });
    try {
      await populateV1(db, upgradeSchema);
      const before = await v1Rows(db, upgradeSchema);
      for (const table of V1_TABLES) {
        expect(before[table]!.length, table).toBeGreaterThan(0);
      }

      const output = await migrateDeploy(upgradeSchema, prismaDir);
      expect(output).toContain(`Applying migration \`${G1_MIGRATION}\``);
      expect(output).toContain(`Applying migration \`${HASH_MIGRATION}\``);
      expect(output).toContain(`Applying migration \`${G1_09_MIGRATION}\``);
      expect(output).toContain(`Applying migration \`${P2_MIGRATION}\``);
      expect(output).not.toContain(`Applying migration \`${V1_MIGRATION}\``);
      expect(await tableNames(admin, upgradeSchema)).toEqual(ALL_TABLES);
      expectPreservedV1Rows(await v1Rows(db, upgradeSchema), before);

      // The current seed also runs on the upgraded data and leaves the old rows alone.
      const seedStorageDir = mkdtempSync(join(tmpdir(), 'rospin-seed-storage-'));
      tempDirs.push(seedStorageDir);
      const prevStorageDir = process.env.ATTACHMENTS_STORAGE_DIR;
      process.env.ATTACHMENTS_STORAGE_DIR = seedStorageDir;
      try {
        await runSeed(db);
        await runSeed(db);
      } finally {
        if (prevStorageDir === undefined) delete process.env.ATTACHMENTS_STORAGE_DIR;
        else process.env.ATTACHMENTS_STORAGE_DIR = prevStorageDir;
      }
      expect(await db.project.count()).toBe(G0_DEMO_PROJECTS.length);
      expectPreservedV1Rows(await v1Rows(db, upgradeSchema), before, { allowExtraRows: true });
    } finally {
      await db.$disconnect();
    }
  }, 120_000);

  it('adds hashes to populated G1, then upgrades to G2 without changing the existing rows', async () => {
    await migrateDeploy(stagedSchema, firstG1Dir);
    expect(await tableNames(admin, stagedSchema)).not.toContain('AttachmentPerceptualHash');

    const db = new PrismaClient({ datasourceUrl: urlForSchema(stagedSchema) });
    try {
      await populateV1(db, stagedSchema);
      const attRows = await db.$queryRawUnsafe<Array<{ id: string }>>(
        `SELECT "id" FROM "${stagedSchema}"."Attachment" LIMIT 1`
      );
      const attachmentId = attRows[0]!.id;
      await db.receiptExtraction.create({
        data: {
          attachmentId,
          contentHash: 'c'.repeat(64),
          engineVersion: 'e1',
          parserVersion: 'p1',
        },
      });
      const v1Before = await v1Rows(db, stagedSchema);
      const extractionsBefore = await db.receiptExtraction.findMany();

      const output = await migrateDeploy(stagedSchema, finalG1Dir);
      expect(output).toContain(`Applying migration \`${HASH_MIGRATION}\``);
      expect(output).not.toContain(`Applying migration \`${G1_MIGRATION}\``);
      expect(await tableNames(admin, stagedSchema)).toEqual(G1_TABLES);
      expectPreservedV1Rows(await v1Rows(db, stagedSchema), v1Before);
      expect(await db.receiptExtraction.findMany()).toEqual(extractionsBefore);

      const hash = await db.attachmentPerceptualHash.create({
        data: {
          attachmentId,
          contentHash: 'c'.repeat(64),
          algorithmVersion: 'dct24-v1',
          pageHashes: [null],
        },
      });
      const g2Output = await migrateDeploy(stagedSchema, prismaDir);
      expect(g2Output).toContain(`Applying migration \`${G2_MIGRATION}\``);
      expect(g2Output).toContain(`Applying migration \`${G2_RETENTION_MIGRATION}\``);
      expect(g2Output).toContain(`Applying migration \`${G1_09_MIGRATION}\``);
      expect(g2Output).toContain(`Applying migration \`${P2_MIGRATION}\``);
      expect(g2Output).not.toContain(`Applying migration \`${HASH_MIGRATION}\``);
      expect(await tableNames(admin, stagedSchema)).toEqual(ALL_TABLES);
      expectPreservedV1Rows(await v1Rows(db, stagedSchema), v1Before);
      expect(await db.receiptExtraction.findMany()).toEqual(extractionsBefore);
      expect(await db.attachmentPerceptualHash.findUnique({ where: { id: hash.id } })).toEqual(
        hash
      );
      const notification = {
        recipientId: 'v1-finance',
        type: 'EXPENSE_APPROVED' as const,
        entity: 'Expense',
        entityId: 'v1-paid',
        eventKey: 'expense:v1-paid:5:EXPENSE_APPROVED',
      };
      await db.notification.create({ data: notification });
      await expect(db.notification.create({ data: notification })).rejects.toMatchObject({
        code: 'P2002',
      });
    } finally {
      await db.$disconnect();
    }
  }, 120_000);
});
