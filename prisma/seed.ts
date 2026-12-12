/**
 * Idempotent fictional demo seed for ROSPIN Platform — Module 3: Deconturi.
 *
 * [PDF] pp. 3–5:
 * - Strictly fictional data ONLY (`@example.com` emails, obviously fake `TEST` IBANs, zero real PII).
 * - One user per each of the 9 official ROSPIN roles.
 * - Two minor fixtures: 15-year-old (with E04 synthetic parental consent marker, zero real parent data)
 *   and 17-year-old.
 * [V1] §4.1 & [DECISION] E01, E04, E15:
 * - Dual-role VOLUNTAR + COORDONATOR_FILIALA user + pre-seeded SUBMITTED expense for AC-3 curl/UI tests.
 * - Second-branch coordinator (BUCURESTI) for cross-branch negative tests.
 * - Multi-branch volunteer & global volunteer fixtures for E15 branch-scope tests.
 * - Fictional STANDARD & RESTRICTED_SENSITIVE (DEMO_FIXTURE) attachments for E01 privacy tests.
 * [V2] §6.1 (#18): persistent `Project` rows copied from the static fictional catalog.
 * - Repeatable: re-running produces ZERO duplicate rows.
 */

import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import {
  AttachmentClassificationSource,
  AttachmentSensitivityStatus,
  Branch,
  DocumentType,
  ExpenseStatus,
  PrismaClient,
  Role,
} from '@prisma/client';
import { checkMinorAccountEligibility } from '../src/shared/contracts/minor-eligibility';
import { G0_DEMO_PROJECTS } from '../src/shared/contracts/projects';

const prisma = new PrismaClient();

// Minimal valid synthetic demo receipt fixtures provisioned idempotently into
// `ATTACHMENTS_STORAGE_DIR/objects/demo-fixtures/` so pre-seeded attachments download cleanly.
const SEED_STANDARD_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);
const SEED_STANDARD_PNG_SHA256 = createHash('sha256').update(SEED_STANDARD_PNG_BYTES).digest('hex');

const SEED_RESTRICTED_PDF_BYTES = Buffer.from(
  'JVBERi0xLjQNCjEgMCBvYmoNCjw8IC9UeXBlIC9DYXRhbG9nIC9QYWdlcyAyIDAgUiA+Pg0KZW5kb2JqDQoyIDAgb2JqDQo8PCAvVHlwZSAvUGFnZXMgL0tpZHMgWzMgMCBSXSAvQ291bnQgMSA+Pg0KZW5kb2JqDQozIDAgb2JqDQo8PCAvVHlwZSAvUGFnZSAvUGFyZW50IDIgMCBSIC9NZWRpYUJveCBbMCAwIDIwMCAyMDBdID4+DQplbmRvYmoNCnhyZWYNCjAgNA0KMDAwMDAwMDAwMCA2NTUzNSBmIA0KMDAwMDAwMDAwOSAwMDAwMCBuIA0KMDAwMDAwMDA1OCAwMDAwMCBuIA0KMDAwMDAwMDExNSAwMDAwMCBuIA0KdHJhaWxlcg0KPDwgL1NpemUgNCAvUm9vdCAxIDAgUiA+Pg0Kc3RhcnR4cmVmDQoxOTANCiUlRU9GDQo=',
  'base64'
);
const SEED_RESTRICTED_PDF_SHA256 = createHash('sha256')
  .update(SEED_RESTRICTED_PDF_BYTES)
  .digest('hex');

async function ensureSeedDemoAttachmentFiles(): Promise<void> {
  const configured = process.env.ATTACHMENTS_STORAGE_DIR?.trim();
  const baseDir = resolve(
    configured && configured.length > 0 ? configured : join(process.cwd(), 'storage', 'attachments')
  );
  const objectsDir = join(baseDir, 'objects');
  const files: ReadonlyArray<{ readonly relPath: string; readonly bytes: Buffer }> = [
    { relPath: 'demo-fixtures/standard-receipt-001.png', bytes: SEED_STANDARD_PNG_BYTES },
    { relPath: 'demo-fixtures/restricted-invoice-002.pdf', bytes: SEED_RESTRICTED_PDF_BYTES },
  ];
  for (const file of files) {
    const destPath = resolve(objectsDir, ...file.relPath.split('/'));
    await mkdir(dirname(destPath), { recursive: true });
    await writeFile(destPath, file.bytes);
  }
}

export const SEED_IDS = {
  users: {
    admin: 'seed-user-admin',
    coordinatorCluj: 'seed-user-coord-cluj',
    coordinatorBucuresti: 'seed-user-coord-bucuresti',
    dualVolunteerCoordinatorCluj: 'seed-user-dual-cluj',
    responsabilVoluntari: 'seed-user-resp-voluntari',
    financiarGlobal: 'seed-user-financiar-global',
    financiarCluj: 'seed-user-financiar-cluj',
    editorCurs: 'seed-user-editor-curs',
    editorStiri: 'seed-user-editor-stiri',
    staffEveniment: 'seed-user-staff-eveniment',
    voluntarCluj: 'seed-user-voluntar-cluj',
    voluntarMultiBranch: 'seed-user-voluntar-multi',
    voluntarGlobal: 'seed-user-voluntar-global',
    participant: 'seed-user-participant',
    minor15: 'seed-user-minor-15',
    minor17: 'seed-user-minor-17',
  },
  expenses: {
    ac3SelfApproval: 'seed-expense-ac3-self-approval',
    restrictedFixture: 'seed-expense-restricted-fixture',
    draftVolunteer: 'seed-expense-draft-volunteer',
  },
  lines: {
    ac3Line1: 'seed-line-ac3-1',
    restrictedLine1: 'seed-line-restricted-1',
  },
  attachments: {
    standardFixture: 'seed-attachment-standard',
    restrictedFixture: 'seed-attachment-restricted',
  },
} as const;

interface SeedUserSpec {
  id: string;
  email: string;
  name: string;
  birthDate?: Date;
  branch?: Branch | null;
  syntheticParentalConsentRecorded?: boolean;
  roles: Array<{ id: string; role: Role; branch: Branch | null }>;
}

const SEED_USERS: SeedUserSpec[] = [
  {
    id: SEED_IDS.users.admin,
    email: 'admin.demo@example.com',
    name: 'Demo Admin ROSPIN',
    branch: Branch.BUCURESTI,
    roles: [{ id: 'seed-role-admin', role: Role.ADMIN, branch: null }],
  },
  {
    id: SEED_IDS.users.coordinatorCluj,
    email: 'coordonator.cluj@example.com',
    name: 'Demo Coordonator Cluj',
    branch: Branch.CLUJ_NAPOCA,
    roles: [
      { id: 'seed-role-coord-cluj', role: Role.COORDONATOR_FILIALA, branch: Branch.CLUJ_NAPOCA },
    ],
  },
  {
    id: SEED_IDS.users.coordinatorBucuresti,
    email: 'coordonator.bucuresti@example.com',
    name: 'Demo Coordonator București',
    branch: Branch.BUCURESTI,
    roles: [
      { id: 'seed-role-coord-bucuresti', role: Role.COORDONATOR_FILIALA, branch: Branch.BUCURESTI },
    ],
  },
  {
    id: SEED_IDS.users.dualVolunteerCoordinatorCluj,
    email: 'dual.coord.voluntar@example.com',
    name: 'Demo Coordonator-Voluntar Cluj (AC-3)',
    branch: Branch.CLUJ_NAPOCA,
    roles: [
      { id: 'seed-role-dual-voluntar', role: Role.VOLUNTAR, branch: Branch.CLUJ_NAPOCA },
      { id: 'seed-role-dual-coord', role: Role.COORDONATOR_FILIALA, branch: Branch.CLUJ_NAPOCA },
    ],
  },
  {
    id: SEED_IDS.users.responsabilVoluntari,
    email: 'responsabil.voluntari@example.com',
    name: 'Demo Responsabil Voluntari',
    branch: Branch.CLUJ_NAPOCA,
    roles: [
      { id: 'seed-role-resp-vol', role: Role.RESPONSABIL_VOLUNTARI, branch: Branch.CLUJ_NAPOCA },
    ],
  },
  {
    id: SEED_IDS.users.financiarGlobal,
    email: 'financiar.global@example.com',
    name: 'Demo Financiar Global',
    branch: Branch.BUCURESTI,
    roles: [{ id: 'seed-role-fin-global', role: Role.FINANCIAR, branch: null }],
  },
  {
    id: SEED_IDS.users.financiarCluj,
    email: 'financiar.cluj@example.com',
    name: 'Demo Financiar Cluj',
    branch: Branch.CLUJ_NAPOCA,
    roles: [{ id: 'seed-role-fin-cluj', role: Role.FINANCIAR, branch: Branch.CLUJ_NAPOCA }],
  },
  {
    id: SEED_IDS.users.editorCurs,
    email: 'editor.curs@example.com',
    name: 'Demo Editor Curs',
    branch: Branch.TIMISOARA,
    roles: [{ id: 'seed-role-editor-curs', role: Role.EDITOR_CURS, branch: null }],
  },
  {
    id: SEED_IDS.users.editorStiri,
    email: 'editor.stiri@example.com',
    name: 'Demo Editor Știri',
    branch: Branch.PITESTI,
    roles: [{ id: 'seed-role-editor-stiri', role: Role.EDITOR_STIRI, branch: null }],
  },
  {
    id: SEED_IDS.users.staffEveniment,
    email: 'staff.eveniment@example.com',
    name: 'Demo Staff Eveniment',
    branch: Branch.BUZAU,
    roles: [{ id: 'seed-role-staff-ev', role: Role.STAFF_EVENIMENT, branch: Branch.BUZAU }],
  },
  {
    id: SEED_IDS.users.voluntarCluj,
    email: 'voluntar.cluj@example.com',
    name: 'Demo Voluntar Cluj',
    branch: Branch.CLUJ_NAPOCA,
    roles: [{ id: 'seed-role-vol-cluj', role: Role.VOLUNTAR, branch: Branch.CLUJ_NAPOCA }],
  },
  {
    id: SEED_IDS.users.voluntarMultiBranch,
    email: 'voluntar.multi@example.com',
    name: 'Demo Voluntar Multi-Filială (E15)',
    branch: null,
    roles: [
      { id: 'seed-role-vol-multi-cj', role: Role.VOLUNTAR, branch: Branch.CLUJ_NAPOCA },
      { id: 'seed-role-vol-multi-tm', role: Role.VOLUNTAR, branch: Branch.TIMISOARA },
    ],
  },
  {
    id: SEED_IDS.users.voluntarGlobal,
    email: 'voluntar.global@example.com',
    name: 'Demo Voluntar Global (E15)',
    branch: null,
    roles: [{ id: 'seed-role-vol-global', role: Role.VOLUNTAR, branch: null }],
  },
  {
    id: SEED_IDS.users.participant,
    email: 'participant.demo@example.com',
    name: 'Demo Participant',
    branch: Branch.CLUJ_NAPOCA,
    roles: [{ id: 'seed-role-participant', role: Role.PARTICIPANT, branch: Branch.CLUJ_NAPOCA }],
  },
  // [PDF] p. 4 & [DECISION] E04 — 15-year-old minor with synthetic parental consent marker
  {
    id: SEED_IDS.users.minor15,
    email: 'minor15.demo@example.com',
    name: 'Demo Elev Minor 15 ani (Acord Sintetic)',
    birthDate: new Date(Date.UTC(2011, 5, 15)),
    branch: Branch.CLUJ_NAPOCA,
    syntheticParentalConsentRecorded: true,
    roles: [{ id: 'seed-role-minor-15', role: Role.VOLUNTAR, branch: Branch.CLUJ_NAPOCA }],
  },
  // [PDF] p. 4 & [DECISION] E04 — 17-year-old minor (>= 16 threshold)
  {
    id: SEED_IDS.users.minor17,
    email: 'minor17.demo@example.com',
    name: 'Demo Elev Minor 17 ani',
    birthDate: new Date(Date.UTC(2009, 5, 15)),
    branch: Branch.CLUJ_NAPOCA,
    syntheticParentalConsentRecorded: false,
    roles: [{ id: 'seed-role-minor-17', role: Role.VOLUNTAR, branch: Branch.CLUJ_NAPOCA }],
  },
];

export async function runSeed(client: PrismaClient = prisma): Promise<void> {
  // Enforce E04 invariant before persisting any seeded user
  const referenceDate = new Date(Date.UTC(2026, 11, 12));
  for (const spec of SEED_USERS) {
    const eligibility = checkMinorAccountEligibility(
      spec.birthDate,
      Boolean(spec.syntheticParentalConsentRecorded),
      referenceDate
    );
    if (!eligibility.allowed) {
      throw new Error(
        `Seed invariant violation (E04): cannot seed active under-16 user without synthetic consent (${spec.email})`
      );
    }
  }

  for (const spec of SEED_USERS) {
    await client.user.upsert({
      where: { id: spec.id },
      update: {
        email: spec.email,
        name: spec.name,
        birthDate: spec.birthDate ?? null,
        branch: spec.branch ?? null,
        syntheticParentalConsentRecorded: Boolean(spec.syntheticParentalConsentRecorded),
      },
      create: {
        id: spec.id,
        email: spec.email,
        name: spec.name,
        birthDate: spec.birthDate ?? null,
        branch: spec.branch ?? null,
        syntheticParentalConsentRecorded: Boolean(spec.syntheticParentalConsentRecorded),
      },
    });

    for (const r of spec.roles) {
      await client.userRole.upsert({
        where: { id: r.id },
        update: {
          userId: spec.id,
          role: r.role,
          branch: r.branch,
        },
        create: {
          id: r.id,
          userId: spec.id,
          role: r.role,
          branch: r.branch,
        },
      });
    }
  }

  // Persistent G1 catalog. `active` is set only on creation: the seed runs at every container start
  // and must not silently reactivate a project that finance deactivated.
  for (const project of G0_DEMO_PROJECTS) {
    await client.project.upsert({
      where: { code: project.code },
      update: { name: project.nameRo },
      create: { code: project.code, name: project.nameRo, active: project.active },
    });
  }

  // Fictional SUBMITTED expense authored by dual-role coordinator for AC-3 (UI + direct curl test)
  await client.expense.upsert({
    where: { id: SEED_IDS.expenses.ac3SelfApproval },
    update: {},
    create: {
      id: SEED_IDS.expenses.ac3SelfApproval,
      authorId: SEED_IDS.users.dualVolunteerCoordinatorCluj,
      project: 'ROSDC',
      branch: Branch.CLUJ_NAPOCA,
      status: ExpenseStatus.SUBMITTED,
      // Obviously synthetic fictional IBAN (never a real account)
      iban: 'RO00TEST0000000000001234',
      totalMinor: 7500,
      version: 1,
      expenseContentVersion: 1,
      submittedAt: new Date(Date.UTC(2026, 11, 11, 10, 0, 0)),
    },
  });

  await client.expenseLine.upsert({
    where: { id: SEED_IDS.lines.ac3Line1 },
    update: {},
    create: {
      id: SEED_IDS.lines.ac3Line1,
      expenseId: SEED_IDS.expenses.ac3SelfApproval,
      date: new Date(Date.UTC(2026, 11, 10)),
      supplier: 'Papetărie Demo SRL',
      documentType: DocumentType.FISCAL_RECEIPT,
      documentNumber: 'BF-DEMO-0001',
      amountMinor: 7500,
    },
  });

  await client.attachment.upsert({
    where: { id: SEED_IDS.attachments.standardFixture },
    update: {
      sizeBytes: SEED_STANDARD_PNG_BYTES.length,
      sha256: SEED_STANDARD_PNG_SHA256,
    },
    create: {
      id: SEED_IDS.attachments.standardFixture,
      expenseLineId: SEED_IDS.lines.ac3Line1,
      storageKey: 'demo-fixtures/standard-receipt-001.png',
      originalName: 'bon-demo-standard.png',
      mimeType: 'image/png',
      sizeBytes: SEED_STANDARD_PNG_BYTES.length,
      sha256: SEED_STANDARD_PNG_SHA256,
      sensitivityStatus: AttachmentSensitivityStatus.STANDARD,
      classificationSource: AttachmentClassificationSource.DEMO_FIXTURE,
      classifiedById: SEED_IDS.users.dualVolunteerCoordinatorCluj,
      classifiedAt: new Date(Date.UTC(2026, 11, 11, 9, 55, 0)),
    },
  });

  // Fictional SUBMITTED expense with RESTRICTED_SENSITIVE attachment fixture (E01 privacy check)
  await client.expense.upsert({
    where: { id: SEED_IDS.expenses.restrictedFixture },
    update: {},
    create: {
      id: SEED_IDS.expenses.restrictedFixture,
      authorId: SEED_IDS.users.voluntarCluj,
      project: 'MASTERCLASS',
      branch: Branch.CLUJ_NAPOCA,
      status: ExpenseStatus.SUBMITTED,
      iban: 'RO00TEST0000000000005678',
      totalMinor: 12000,
      version: 1,
      expenseContentVersion: 1,
      submittedAt: new Date(Date.UTC(2026, 11, 11, 11, 0, 0)),
    },
  });

  await client.expenseLine.upsert({
    where: { id: SEED_IDS.lines.restrictedLine1 },
    update: {},
    create: {
      id: SEED_IDS.lines.restrictedLine1,
      expenseId: SEED_IDS.expenses.restrictedFixture,
      date: new Date(Date.UTC(2026, 11, 10)),
      supplier: 'Transport Demo SA',
      documentType: DocumentType.INVOICE,
      documentNumber: 'FAC-DEMO-0002',
      amountMinor: 12000,
    },
  });

  await client.attachment.upsert({
    where: { id: SEED_IDS.attachments.restrictedFixture },
    update: {
      sizeBytes: SEED_RESTRICTED_PDF_BYTES.length,
      sha256: SEED_RESTRICTED_PDF_SHA256,
    },
    create: {
      id: SEED_IDS.attachments.restrictedFixture,
      expenseLineId: SEED_IDS.lines.restrictedLine1,
      storageKey: 'demo-fixtures/restricted-invoice-002.pdf',
      originalName: 'factura-sensibila-demo.pdf',
      mimeType: 'application/pdf',
      sizeBytes: SEED_RESTRICTED_PDF_BYTES.length,
      sha256: SEED_RESTRICTED_PDF_SHA256,
      sensitivityStatus: AttachmentSensitivityStatus.RESTRICTED_SENSITIVE,
      classificationSource: AttachmentClassificationSource.DEMO_FIXTURE,
      classifiedById: SEED_IDS.users.financiarGlobal,
      classifiedAt: new Date(Date.UTC(2026, 11, 11, 11, 5, 0)),
    },
  });

  await ensureSeedDemoAttachmentFiles();

  // Partial DRAFT expense fixture (E09 — 0 lines, no IBAN, no project)
  await client.expense.upsert({
    where: { id: SEED_IDS.expenses.draftVolunteer },
    update: {},
    create: {
      id: SEED_IDS.expenses.draftVolunteer,
      authorId: SEED_IDS.users.voluntarCluj,
      project: null,
      branch: Branch.CLUJ_NAPOCA,
      status: ExpenseStatus.DRAFT,
      iban: null,
      totalMinor: 0,
      version: 1,
      expenseContentVersion: 1,
    },
  });
}

// Run when invoked directly via `tsx prisma/seed.ts`
const isMain =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  (process.argv[1].endsWith('seed.ts') || process.argv[1].endsWith('seed.js'));

if (isMain) {
  runSeed(prisma)
    .then(async () => {
      console.log('Seed completed successfully (idempotent fictional demo data).');
      await prisma.$disconnect();
    })
    .catch(async (err) => {
      console.error('Seed failed:', err);
      await prisma.$disconnect();
      process.exit(1);
    });
}
