import { randomUUID } from 'node:crypto';
import { Branch, DuplicateResolution, Prisma, PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mapG1ConstraintError } from '@/infrastructure/db/constraint-errors';
import { G0_DEMO_PROJECTS } from '@/shared/contracts/projects';
import { SEED_IDS, runSeed } from '../../../prisma/seed';

const describePg = process.env.DATABASE_URL?.trim() ? describe : describe.skip;

const run = `g1-${randomUUID().slice(0, 8)}`;
const AUTHOR = SEED_IDS.users.voluntarCluj;
const REVIEWER = SEED_IDS.users.coordinatorCluj;
const FINANCE = SEED_IDS.users.financiarGlobal;
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describePg('G1-01 PostgreSQL integrity constraints (E02, E03, E14)', () => {
  const client = new PrismaClient();
  const other = new PrismaClient();
  let sequence = 0;

  const nextId = (kind: string) => `${run}-${kind}-${++sequence}`;

  const newProject = () => {
    const id = nextId('project');
    return client.project.create({ data: { id, code: id, name: 'Proiect demo test' } });
  };

  const budgetData = (projectId: string, start: string, end: string, branch?: Branch) => ({
    id: nextId('budget'),
    projectId,
    branch: branch ?? Branch.CLUJ_NAPOCA,
    periodStart: day(start),
    periodEnd: day(end),
    limitMinor: 100_000,
  });

  const newExpense = () =>
    client.expense.create({
      data: { id: nextId('expense'), authorId: AUTHOR, branch: Branch.CLUJ_NAPOCA },
    });

  const newAdvance = () =>
    client.advance.create({
      data: {
        id: nextId('advance'),
        authorId: AUTHOR,
        project: 'ROSDC',
        branch: Branch.CLUJ_NAPOCA,
        requestedMinor: 10_000,
        issuedMinor: 10_000,
        issuedAt: new Date(),
        issuedTransactionDate: day('2026-12-01'),
        issuedReference: 'OP-G1-TEST-001',
        issuedById: FINANCE,
        settlementDueDate: day('2026-12-31'),
        status: 'ISSUED',
        purpose: 'Avans demo',
      },
    });

  const newAttachment = async () => {
    const expense = await newExpense();
    return client.attachment.create({
      data: {
        id: nextId('attachment'),
        storageKey: nextId('key'),
        originalName: 'bon-demo.png',
        mimeType: 'image/png',
        sizeBytes: 10,
        expenseLine: { create: { id: nextId('line'), expenseId: expense.id } },
      },
    });
  };

  beforeAll(async () => {
    await runSeed(client);
  });

  afterAll(async () => {
    const mine = { startsWith: run };
    await client.advanceSettlement.deleteMany({ where: { advanceId: mine } });
    await client.advance.deleteMany({ where: { id: mine } });
    await client.budgetEntry.deleteMany({ where: { budgetId: mine } });
    await client.projectBudget.deleteMany({ where: { id: mine } });
    await client.project.deleteMany({ where: { id: mine } });
    await client.expense.deleteMany({ where: { id: mine } });
    await client.$disconnect();
    await other.$disconnect();
  });

  describe('Project catalog seed', () => {
    it('mirrors the static catalog, is idempotent and keeps a manual deactivation', async () => {
      const codes = G0_DEMO_PROJECTS.map((p) => p.code);
      const read = () =>
        client.project.findMany({ where: { code: { in: codes } }, orderBy: { code: 'asc' } });

      const before = await read();
      expect(before.map(({ code, name }) => ({ code, name }))).toEqual(
        [...G0_DEMO_PROJECTS]
          .sort((a, b) => (a.code < b.code ? -1 : 1))
          .map((p) => ({ code: p.code, name: p.nameRo }))
      );

      const target = { code: 'ROSPIN_ACADEMY' };
      const original = before.find((p) => p.code === target.code)!;
      await client.project.update({ where: target, data: { active: false } });
      try {
        await runSeed(client);
        const after = await read();
        expect(after.map((p) => p.id)).toEqual(before.map((p) => p.id));
        expect(after.find((p) => p.code === target.code)!.active).toBe(false);
      } finally {
        await client.project.update({ where: target, data: { active: original.active } });
      }
    });

    it('keeps Expense.project a plain string without a foreign key to Project', async () => {
      const expense = await client.expense.create({
        data: {
          id: nextId('expense'),
          authorId: AUTHOR,
          branch: Branch.CLUJ_NAPOCA,
          project: 'COD_ISTORIC_NECATALOGAT',
        },
      });
      expect(expense.project).toBe('COD_ISTORIC_NECATALOGAT');
    });
  });

  describe('E02 ProjectBudget periods', () => {
    it('accepts adjacent periods, and equal periods on another project or branch', async () => {
      const [first, second] = [await newProject(), await newProject()];
      const create = (data: ReturnType<typeof budgetData>) => client.projectBudget.create({ data });
      await create(budgetData(first.id, '2026-01-01', '2026-06-30'));
      await create(budgetData(first.id, '2026-07-01', '2026-12-31'));
      await create(budgetData(first.id, '2026-01-01', '2026-06-30', Branch.BUCURESTI));
      await create(budgetData(second.id, '2026-01-01', '2026-06-30'));
      expect(
        await client.projectBudget.count({ where: { projectId: { in: [first.id, second.id] } } })
      ).toBe(4);
    });

    it('rejects an overlap of a single shared day on insert and on update', async () => {
      const project = await newProject();
      await client.projectBudget.create({
        data: budgetData(project.id, '2026-01-01', '2026-01-31'),
      });
      const error = await client.projectBudget
        .create({ data: budgetData(project.id, '2026-01-31', '2026-02-28') })
        .catch((err: unknown) => err);
      expect(mapG1ConstraintError(error)).toMatchObject({
        status: 409,
        code: 'BUDGET_PERIOD_OVERLAP',
      });

      const february = await client.projectBudget.create({
        data: budgetData(project.id, '2026-02-01', '2026-02-28'),
      });
      await expect(
        client.projectBudget.update({
          where: { id: february.id },
          data: { periodStart: day('2026-01-15') },
        })
      ).rejects.toThrow(/ProjectBudget_no_overlapping_periods/);
    });

    it('rejects periodStart > periodEnd, a negative limit and nullable key columns', async () => {
      const project = await newProject();
      await expect(
        client.projectBudget.create({ data: budgetData(project.id, '2026-02-01', '2026-01-01') })
      ).rejects.toThrow(/ProjectBudget_period_valid/);
      await expect(
        client.projectBudget.create({
          data: { ...budgetData(project.id, '2026-01-01', '2026-02-01'), limitMinor: -1 },
        })
      ).rejects.toThrow(/ProjectBudget_limitMinor_non_negative/);

      for (const column of ['projectId', 'branch', 'periodStart', 'periodEnd']) {
        const [row] = await client.$queryRaw<Array<{ is_nullable: string }>>`
          SELECT is_nullable FROM information_schema.columns
          WHERE table_schema = current_schema() AND table_name = 'ProjectBudget' AND column_name = ${column}
        `;
        expect(row?.is_nullable, column).toBe('NO');
      }
    });

    it('rejects an insert that overlaps another transaction which is still open', async () => {
      const project = await newProject();
      let second: Promise<unknown> | undefined;
      await client.$transaction(async (tx) => {
        await tx.projectBudget.create({ data: budgetData(project.id, '2026-01-01', '2026-03-31') });
        second = other.projectBudget
          .create({ data: budgetData(project.id, '2026-03-01', '2026-04-30') })
          .catch((err: unknown) => err);
        // The second insert must wait for this transaction instead of passing unnoticed.
        const state = await Promise.race([second.then(() => 'finished'), pause(400)]);
        expect(state).toBeUndefined();
      });
      expect(mapG1ConstraintError(await second)).toMatchObject({ code: 'BUDGET_PERIOD_OVERLAP' });
      expect(await client.projectBudget.count({ where: { projectId: project.id } })).toBe(1);
    });

    it('lets at most one of several simultaneous overlapping inserts succeed', async () => {
      const project = await newProject();
      const insert = (db: PrismaClient) =>
        db.projectBudget.create({ data: budgetData(project.id, '2026-05-01', '2026-05-31') });
      const results = await Promise.allSettled([client, other, client].map(insert));
      expect(results.filter((r) => r.status === 'fulfilled').length).toBeLessThanOrEqual(1);
      expect(
        await client.projectBudget.count({ where: { projectId: project.id } })
      ).toBeLessThanOrEqual(1);
      // PostgreSQL may need several one-second deadlock checks to sort the losers out.
    }, 20_000);
  });

  describe('E02 with the project row locked first (pattern for #19)', () => {
    it('gives every losing concurrent insert a clean BUDGET_PERIOD_OVERLAP instead of a deadlock', async () => {
      const project = await newProject();
      const insert = (db: PrismaClient) =>
        db.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "Project" WHERE "id" = ${project.id} FOR UPDATE`;
          return tx.projectBudget.create({
            data: budgetData(project.id, '2026-05-01', '2026-05-31'),
          });
        });
      const results = await Promise.allSettled([client, other, client, other].map(insert));
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      for (const result of results) {
        if (result.status === 'rejected') {
          expect(mapG1ConstraintError(result.reason)).toMatchObject({
            status: 409,
            code: 'BUDGET_PERIOD_OVERLAP',
          });
        }
      }
    });
  });

  describe('BudgetEntry ledger', () => {
    it('refuses a repeated idempotencyKey and protects a budget that has entries', async () => {
      const project = await newProject();
      const budget = await client.projectBudget.create({
        data: budgetData(project.id, '2026-01-01', '2026-12-31'),
      });
      const entry = {
        budgetId: budget.id,
        sourceType: 'EXPENSE' as const,
        sourceId: 'demo',
        sourceVersion: 1,
        kind: 'RESERVE' as const,
        reservedDeltaMinor: 15_000,
        idempotencyKey: nextId('entry'),
        actorId: REVIEWER,
      };
      await client.budgetEntry.create({ data: entry });
      await expect(client.budgetEntry.create({ data: entry })).rejects.toMatchObject({
        code: 'P2002',
      });
      await expect(client.projectBudget.delete({ where: { id: budget.id } })).rejects.toThrow(
        /BudgetEntry_budgetId_fkey|Foreign key constraint|restrict/i
      );
      expect(await client.projectBudget.count({ where: { id: budget.id } })).toBe(1);
    });
  });

  describe('E03 AdvanceSettlement lifecycle', () => {
    const link = async (advanceId?: string, expenseId?: string) =>
      client.advanceSettlement.create({
        data: {
          advanceId: advanceId ?? (await newAdvance()).id,
          expenseId: expenseId ?? (await newExpense()).id,
        },
      });

    it('keeps the unlinked row as history and permits a relink', async () => {
      const advance = await newAdvance();
      const first = await link(advance.id);
      await client.advanceSettlement.update({
        where: { id: first.id },
        data: { unlinkedAt: new Date() },
      });
      const second = await link(advance.id);

      const history = await client.advanceSettlement.findMany({
        where: { advanceId: advance.id },
        orderBy: { linkedAt: 'asc' },
      });
      expect(history.map((row) => [row.id, row.unlinkedAt !== null])).toEqual([
        [first.id, true],
        [second.id, false],
      ]);
    });

    it('maps a second active link on the same advance or expense to ADVANCE_ALREADY_LINKED', async () => {
      const active = await link();
      for (const attempt of [
        () => link(active.advanceId, undefined),
        () => link(undefined, active.expenseId!),
      ]) {
        const error = await attempt().catch((err: unknown) => err);
        expect(mapG1ConstraintError(error)).toMatchObject({
          status: 409,
          code: 'ADVANCE_ALREADY_LINKED',
        });
      }
    });

    it('lets exactly one concurrent link win for one advance and for one expense', async () => {
      const race = (pairs: Array<{ advanceId: string; expenseId: string }>) =>
        Promise.allSettled(
          pairs.map((data, i) => (i % 2 ? other : client).advanceSettlement.create({ data }))
        );

      const advance = await newAdvance();
      const expenses = await Promise.all([1, 2, 3, 4].map(newExpense));
      const sameAdvance = await race(
        expenses.map((expense) => ({ advanceId: advance.id, expenseId: expense.id }))
      );
      expect(sameAdvance.filter((r) => r.status === 'fulfilled')).toHaveLength(1);

      const expense = await newExpense();
      const advances = await Promise.all([1, 2, 3, 4].map(newAdvance));
      const sameExpense = await race(
        advances.map((item) => ({ advanceId: item.id, expenseId: expense.id }))
      );
      expect(sameExpense.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    });

    it('cannot both unlink and settle one link, even concurrently', async () => {
      const { id } = await link();
      const race = await Promise.allSettled([
        client.advanceSettlement.update({
          where: { id },
          data: {
            settledAt: new Date(),
            expenseVersion: 1,
            issuedMinor: 10_000,
            justifiedMinor: 15_000,
            dueToVolunteerMinor: 5_000,
            dueToOrganizationMinor: 0,
          },
        }),
        other.advanceSettlement.update({ where: { id }, data: { unlinkedAt: new Date() } }),
      ]);
      const reasons = race.flatMap((r) => (r.status === 'rejected' ? [String(r.reason)] : []));
      expect(reasons).toHaveLength(1);
      expect(reasons[0]).toContain('AdvanceSettlement_unlinked_not_settled');
    });

    it('requires a complete and arithmetically correct snapshot when settling', async () => {
      const { id } = await link();
      const settle = (data: Prisma.AdvanceSettlementUpdateInput) =>
        client.advanceSettlement.update({
          where: { id },
          data: { settledAt: new Date(), ...data },
        });
      const amounts = { expenseVersion: 1, issuedMinor: 20_000, justifiedMinor: 15_000 };

      await expect(settle({})).rejects.toThrow(/AdvanceSettlement_settled_snapshot/);
      await expect(
        settle({ ...amounts, dueToVolunteerMinor: 5_000, dueToOrganizationMinor: 0 })
      ).rejects.toThrow(/AdvanceSettlement_settled_snapshot/);
      const settled = await settle({
        ...amounts,
        dueToVolunteerMinor: 0,
        dueToOrganizationMinor: 5_000,
      });
      expect(settled.settledAt).not.toBeNull();
    });

    it('never deletes settlement history through its advance or expense', async () => {
      const row = await link();
      await client.advanceSettlement.update({
        where: { id: row.id },
        data: { unlinkedAt: new Date() },
      });
      await expect(client.advance.delete({ where: { id: row.advanceId } })).rejects.toThrow();
      await expect(client.expense.delete({ where: { id: row.expenseId! } })).rejects.toThrow();
      expect(await client.advanceSettlement.count({ where: { id: row.id } })).toBe(1);
    });

    it('rejects an ISSUED advance without the issued amount', async () => {
      const advance = await newAdvance();
      await expect(
        client.advance.update({ where: { id: advance.id }, data: { issuedMinor: null } })
      ).rejects.toThrow(/Advance_issued_consistent/);
    });
  });

  describe('ReceiptExtraction', () => {
    const versions = { engineVersion: 'test-engine-1', parserVersion: 'test-parser-1' };
    const suggestions = {
      supplier: 'Papetărie Demo SRL',
      documentDate: '2026-12-10',
      documentType: 'FISCAL_RECEIPT',
      documentNumber: 'BF-DEMO-0001',
      amountMinor: 7500,
      beneficiaryCui: null,
      warnings: [],
      evidence: {
        amountMinor: [{ page: 1, snippet: 'TOTAL 75,00', ruleId: 'total', confidence: 'HIGH' }],
      },
    };

    const store = (attachmentId: string, value: Prisma.InputJsonValue) =>
      client.receiptExtraction.create({
        data: {
          attachmentId,
          contentHash: HASH_A,
          ...versions,
          status: 'SUCCEEDED',
          suggestions: value,
        },
      });

    it('stores one row per attachment, content and version, deleted with the attachment', async () => {
      const [attachment, sameFile] = [await newAttachment(), await newAttachment()];
      await store(attachment.id, suggestions);
      await store(sameFile.id, suggestions);
      await expect(store(attachment.id, suggestions)).rejects.toMatchObject({ code: 'P2002' });

      await client.attachment.delete({ where: { id: attachment.id } });
      const left = await client.receiptExtraction.findMany({
        where: { attachmentId: { in: [attachment.id, sameFile.id] } },
      });
      expect(left.map((row) => row.attachmentId)).toEqual([sameFile.id]);
    });

    it('refuses IBANs, raw text keys, oversized and non-object suggestions', async () => {
      const { id } = await newAttachment();
      for (const iban of [
        'RO00TEST0000000000001234',
        'ro00 test 0000 0000 0000 1234',
        'Cont:\nRO00TEST0000000000001234\nBanca',
      ]) {
        const evidence = { supplier: [{ page: 1, snippet: iban, ruleId: 'x', confidence: 'LOW' }] };
        await expect(store(id, { ...suggestions, evidence })).rejects.toThrow(
          /ReceiptExtraction_suggestions_no_iban/
        );
      }
      for (const bad of [
        { ...suggestions, rawText: 'tot textul bonului' },
        { ...suggestions, supplier: 'x'.repeat(20_000) },
        ['not-an-object'],
      ]) {
        await expect(store(id, bad)).rejects.toThrow(/ReceiptExtraction_suggestions_shape/);
      }
    });

    it('ties suggestions and errorCode to the attempt status', async () => {
      const { id } = await newAttachment();
      const base = { attachmentId: id, contentHash: HASH_A, ...versions };
      const create = (data: Partial<Prisma.ReceiptExtractionUncheckedCreateInput>) =>
        client.receiptExtraction.create({ data: { ...base, ...data } });

      await expect(create({ status: 'SUCCEEDED' })).rejects.toThrow(/_state_consistent/);
      await expect(create({ status: 'FAILED' })).rejects.toThrow(/_state_consistent/);
      await expect(
        create({ status: 'FAILED', errorCode: 'Textul brut al bonului' })
      ).rejects.toThrow(/_errorCode_format/);
      await expect(create({ contentHash: 'not-a-hash' })).rejects.toThrow(/_contentHash_format/);

      // A timed-out attempt can be retried in place.
      const row = await create({ status: 'TIMED_OUT', errorCode: 'OCR_TIMEOUT' });
      const retried = await client.receiptExtraction.update({
        where: { id: row.id },
        data: { status: 'SUCCEEDED', errorCode: null, suggestions },
      });
      expect(retried.suggestions).toEqual(suggestions);
    });
  });

  describe('AttachmentPerceptualHash', () => {
    const PAGE_HASH = `dct24-v1:${'0f'.repeat(72)}`;
    const store = (
      attachmentId: string,
      pageHashes: Prisma.InputJsonValue,
      extra: Partial<Prisma.AttachmentPerceptualHashUncheckedCreateInput> = {}
    ) =>
      client.attachmentPerceptualHash.create({
        data: {
          attachmentId,
          contentHash: HASH_A,
          algorithmVersion: 'dct24-v1',
          pageHashes,
          ...extra,
        },
      });

    it('round-trips page hashes, null pages, an empty list and the 10 page maximum', async () => {
      for (const pages of [
        [],
        [null],
        [null, null],
        [PAGE_HASH, null, PAGE_HASH],
        Array<string>(10).fill(PAGE_HASH),
      ]) {
        const { id } = await newAttachment();
        const row = await store(id, pages as Prisma.InputJsonValue);
        expect(row.pageHashes).toEqual(pages);
      }
    });

    it('rejects more than 10 pages, free text, unbounded strings and other JSON types', async () => {
      const { id } = await newAttachment();
      for (const bad of [
        Array<string>(11).fill(PAGE_HASH),
        [PAGE_HASH, 'TOTAL 75,00 LEI'],
        [''],
        [`dct24-v1:${'0'.repeat(193)}`],
        [`${'v'.repeat(33)}:${'0'.repeat(144)}`],
        [`${PAGE_HASH}\n`],
        [42],
        [true],
        [[PAGE_HASH]],
        [{ hash: PAGE_HASH }],
        { 0: PAGE_HASH },
        PAGE_HASH,
      ]) {
        await expect(store(id, bad), JSON.stringify(bad)).rejects.toThrow(
          /AttachmentPerceptualHash_pageHashes_shape/
        );
      }
      await expect(store(id, [], { contentHash: HASH_A.toUpperCase() })).rejects.toThrow(
        /AttachmentPerceptualHash_contentHash_format/
      );
      await expect(store(id, [], { algorithmVersion: '' })).rejects.toThrow(
        /AttachmentPerceptualHash_algorithmVersion_format/
      );
      expect(await client.attachmentPerceptualHash.count({ where: { attachmentId: id } })).toBe(0);
    });

    it('keeps one row per attachment, content and version, deleted with the attachment', async () => {
      const [attachment, sameFile] = [await newAttachment(), await newAttachment()];
      await store(attachment.id, [PAGE_HASH]);
      await expect(store(attachment.id, [null])).rejects.toMatchObject({ code: 'P2002' });
      await store(attachment.id, [PAGE_HASH], { contentHash: HASH_B });
      await store(attachment.id, [PAGE_HASH], { algorithmVersion: 'dct24-v2' });
      await store(sameFile.id, [PAGE_HASH]);

      await client.attachment.delete({ where: { id: attachment.id } });
      const left = await client.attachmentPerceptualHash.findMany({
        where: { attachmentId: { in: [attachment.id, sameFile.id] } },
      });
      expect(left.map((row) => row.attachmentId)).toEqual([sameFile.id]);
    });

    it('stores exactly one row when the same document is hashed concurrently', async () => {
      const { id } = await newAttachment();
      const data = {
        attachmentId: id,
        contentHash: HASH_A,
        algorithmVersion: 'dct24-v1',
        pageHashes: [PAGE_HASH],
      };
      const results = await Promise.all(
        [client, other, client, other].map((db) =>
          db.attachmentPerceptualHash.createMany({ data: [data], skipDuplicates: true })
        )
      );
      expect(results.reduce((sum, r) => sum + r.count, 0)).toBe(1);
    });
  });

  describe('DuplicateReview', () => {
    const pair = (attachmentId: string, candidateAttachmentId: string) => ({
      attachmentId,
      candidateAttachmentId,
      signals: [{ type: 'EXACT_SHA256' }],
      ruleVersion: 'test-rules-1',
      inputFingerprint: HASH_A,
    });

    it('keeps one current row per unordered pair and the superseded decision as history', async () => {
      const [a, b] = [await newAttachment(), await newAttachment()];
      const first = await client.duplicateReview.create({ data: pair(a.id, b.id) });
      expect(first.resolution).toBe(DuplicateResolution.NEEDS_REVIEW);
      await expect(client.duplicateReview.create({ data: pair(b.id, a.id) })).rejects.toThrow();
      // ON CONFLICT DO NOTHING is the safe way to record a pair concurrently.
      const skipped = await client.duplicateReview.createMany({
        data: [pair(b.id, a.id)],
        skipDuplicates: true,
      });
      expect(skipped.count).toBe(0);

      await client.duplicateReview.update({
        where: { id: first.id },
        data: {
          resolution: 'DISMISSED',
          reason: 'Bonuri diferite',
          reviewedById: REVIEWER,
          reviewedAt: new Date(),
          supersededAt: new Date(),
        },
      });
      const second = await client.duplicateReview.create({
        data: { ...pair(b.id, a.id), inputFingerprint: HASH_B },
      });
      const rows = await client.duplicateReview.findMany({
        where: { id: { in: [first.id, second.id] } },
        orderBy: { createdAt: 'asc' },
      });
      expect(rows.map((row) => row.resolution)).toEqual(['DISMISSED', 'NEEDS_REVIEW']);
    });

    it('rejects a self pair, empty signals and an incomplete resolution', async () => {
      const [a, b] = [await newAttachment(), await newAttachment()];
      await expect(client.duplicateReview.create({ data: pair(a.id, a.id) })).rejects.toThrow(
        /DuplicateReview_distinct_attachments/
      );
      await expect(
        client.duplicateReview.create({ data: { ...pair(a.id, b.id), signals: [] } })
      ).rejects.toThrow(/DuplicateReview_signals_non_empty_array/);

      const review = await client.duplicateReview.create({ data: pair(a.id, b.id) });
      for (const reason of [null, '   ']) {
        await expect(
          client.duplicateReview.update({
            where: { id: review.id },
            data: {
              resolution: 'CONFIRMED_DUPLICATE',
              reason,
              reviewedById: REVIEWER,
              reviewedAt: new Date(),
            },
          })
        ).rejects.toThrow(/DuplicateReview_review_consistent/);
      }
    });

    it('lets either owner delete their attachment without being blocked by the pair', async () => {
      const [a, b] = [await newAttachment(), await newAttachment()];
      const review = await client.duplicateReview.create({ data: pair(a.id, b.id) });
      await client.attachment.delete({ where: { id: b.id } });
      expect(await client.duplicateReview.count({ where: { id: review.id } })).toBe(0);
      expect(await client.attachment.count({ where: { id: a.id } })).toBe(1);
    });
  });
});
