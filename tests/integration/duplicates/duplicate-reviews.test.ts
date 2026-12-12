import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AttachmentSensitivityStatus,
  Branch,
  DocumentType,
  ExpenseStatus,
  PrismaClient,
  Role,
} from '@prisma/client';
import jpeg from 'jpeg-js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as postResolve } from '@/app/api/duplicate-reviews/[id]/resolve/route';
import { GET as getReviews } from '@/app/api/expenses/[id]/duplicate-reviews/route';
import { localDiskStorageProvider } from '@/infrastructure/storage/local-disk-storage.provider';
import type { AuditService } from '@/modules/audit/audit.service';
import { loadViewerById } from '@/modules/auth/session';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import {
  DuplicateReviewService,
  type DuplicateReviewDto,
  type DuplicateReviewListDto,
} from '@/modules/duplicates/duplicate-review.service';
import { MAX_DECODES_PER_REQUEST } from '@/modules/duplicates/page-hash-store';
import type { GrayscaleImage, ReceiptImageDecoder } from '@/modules/duplicates/perceptual-hash';
import type { StorageProvider } from '@/shared/contracts/storage';
import {
  blankPage,
  createRandom,
  randomSpec,
  reencode,
  renderReceipt,
} from '../../unit/duplicates/synthetic-receipts';
import { loginAs } from '../expenses/helpers';

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL?.trim());
const describePg = hasDatabaseUrl ? describe : describe.skip;

const { CLUJ_NAPOCA, BUCURESTI } = Branch;
const RUN = randomUUID().slice(0, 8);
const user = (name: string): string => `dup-${RUN}-${name}`;

const USERS: Record<string, Array<[Role, Branch | null]>> = {
  ana: [[Role.VOLUNTAR, null]],
  dan: [[Role.VOLUNTAR, null]],
  coordCluj: [[Role.COORDONATOR_FILIALA, CLUJ_NAPOCA]],
  coordCluj2: [[Role.COORDONATOR_FILIALA, CLUJ_NAPOCA]],
  coordBucuresti: [[Role.COORDONATOR_FILIALA, BUCURESTI]],
  financeGlobal: [[Role.FINANCIAR, null]],
  financeCluj: [[Role.FINANCIAR, CLUJ_NAPOCA]],
  dual: [
    [Role.VOLUNTAR, CLUJ_NAPOCA],
    [Role.COORDONATOR_FILIALA, CLUJ_NAPOCA],
  ],
  admin: [[Role.ADMIN, null]],
};

describePg('G1-05 duplicate reviews (real PostgreSQL)', () => {
  const client = new PrismaClient();
  let sequence = 0;

  const sha = (seed: string): string => createHash('sha256').update(`${RUN}:${seed}`).digest('hex');

  interface Receipt {
    readonly expenseId: string;
    readonly lineId: string;
    readonly attachmentId: string;
  }

  /** One SUBMITTED expense with one line and one attachment; unrelated to every other by default. */
  async function receipt(
    author: string,
    branch: Branch,
    options: {
      readonly sha256?: string;
      readonly documentNumber?: string | null;
      readonly amountMinor?: number;
      readonly supplier?: string;
    } = {}
  ): Promise<Receipt> {
    sequence += 1;
    const amountMinor = options.amountMinor ?? 1000 + sequence;
    const expense = await client.expense.create({
      data: {
        authorId: user(author),
        branch,
        status: ExpenseStatus.SUBMITTED,
        totalMinor: amountMinor,
        lines: {
          create: {
            date: new Date('2026-11-05T00:00:00.000Z'),
            supplier: options.supplier ?? 'Papetărie Demo SRL',
            documentType: DocumentType.FISCAL_RECEIPT,
            documentNumber:
              options.documentNumber === undefined
                ? `BF ${RUN} ${sequence}`
                : options.documentNumber,
            amountMinor,
            attachments: {
              create: {
                storageKey: `${RUN}-${sequence}`,
                originalName: `secret-name-${sequence}.png`,
                mimeType: 'image/png',
                sizeBytes: 1,
                sha256: options.sha256 ?? sha(`unique-${sequence}`),
                sensitivityStatus: AttachmentSensitivityStatus.STANDARD,
              },
            },
          },
        },
      },
      include: { lines: { include: { attachments: true } } },
    });
    const line = expense.lines[0]!;
    return { expenseId: expense.id, lineId: line.id, attachmentId: line.attachments[0]!.id };
  }

  async function get(name: string, expenseId: string): Promise<Response> {
    const auth = await loginAs(user(name));
    return getReviews(
      new Request(`http://localhost:3000/api/expenses/${expenseId}/duplicate-reviews`, {
        headers: { cookie: auth.cookie },
      }),
      { params: Promise.resolve({ id: expenseId }) }
    );
  }

  async function list(name: string, expenseId: string): Promise<DuplicateReviewListDto> {
    const res = await get(name, expenseId);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    return (await res.json()) as DuplicateReviewListDto;
  }

  async function onlyReview(name: string, expenseId: string): Promise<DuplicateReviewDto> {
    const { reviews } = await list(name, expenseId);
    expect(reviews).toHaveLength(1);
    return reviews[0]!;
  }

  async function resolve(
    name: string,
    reviewId: string,
    body: unknown,
    includeCsrf = true
  ): Promise<{ status: number; body: { error?: { code: string }; review?: DuplicateReviewDto } }> {
    const auth = await loginAs(user(name));
    const res = await postResolve(
      new Request(`http://localhost:3000/api/duplicate-reviews/${reviewId}/resolve`, {
        method: 'POST',
        headers: auth.jsonHeaders(includeCsrf),
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ id: reviewId }) }
    );
    expect(res.headers.get('cache-control')).toContain('no-store');
    return { status: res.status, body: await res.json() };
  }

  async function expectError(
    result: Promise<{ status: number; body: { error?: { code: string } } }>,
    status: number,
    code: string
  ): Promise<void> {
    const { status: actual, body } = await result;
    expect({ status: actual, code: body.error?.code }).toEqual({ status, code });
  }

  const rowsOf = (attachmentId: string) =>
    client.duplicateReview.findMany({
      where: { OR: [{ attachmentId }, { candidateAttachmentId: attachmentId }] },
      orderBy: { createdAt: 'asc' },
    });

  const viewerOf = async (name: string): Promise<AuthenticatedViewer> =>
    (await loadViewerById(user(name), client))!;

  beforeAll(async () => {
    for (const [name, roles] of Object.entries(USERS)) {
      await client.user.create({
        data: {
          id: user(name),
          email: `${user(name)}@example.com`,
          name: `Demo ${name}`,
          roles: { create: roles.map(([role, branch]) => ({ role, branch })) },
        },
      });
    }
  });

  beforeEach(() => {
    vi.stubEnv('DUPLICATE_REVIEW_ENABLED', 'true');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    const mine = { startsWith: `dup-${RUN}-` };
    await client.auditLog.deleteMany({ where: { actorId: mine } });
    await client.expense.deleteMany({ where: { authorId: mine } });
    await client.user.deleteMany({ where: { id: mine } });
    await client.$disconnect();
  });

  describe('signals (DUP-01)', () => {
    it('detects an identical file and stores one row for both directions', async () => {
      const a = await receipt('ana', CLUJ_NAPOCA, { sha256: sha('same') });
      const b = await receipt('dan', CLUJ_NAPOCA, { sha256: sha('same') });

      const fromA = await onlyReview('coordCluj', a.expenseId);
      const fromB = await onlyReview('financeGlobal', b.expenseId);
      expect(fromA.signals).toEqual([{ type: 'EXACT_SHA256' }]);
      expect(fromA.resolution).toBe('NEEDS_REVIEW');
      expect([fromA.attachment.expenseId, fromA.candidate.expenseId].sort()).toEqual(
        [a.expenseId, b.expenseId].sort()
      );
      expect(fromB.id).toBe(fromA.id);
      expect(await rowsOf(a.attachmentId)).toHaveLength(1);
    });

    it('detects the same metadata on different files, not an equal amount alone', async () => {
      const common = { documentNumber: `F ${RUN}`, amountMinor: 777_001 };
      const a = await receipt('ana', CLUJ_NAPOCA, common);
      const same = await receipt('dan', CLUJ_NAPOCA, {
        ...common,
        supplier: 'S.C. PAPETARIE DEMO S.R.L.',
      });
      await receipt('dan', CLUJ_NAPOCA, { ...common, documentNumber: 'other' });

      const review = await onlyReview('coordCluj', a.expenseId);
      expect(review.signals.map((s) => s.type)).toEqual(['METADATA_MATCH']);
      expect([review.attachment.attachmentId, review.candidate.attachmentId]).toContain(
        same.attachmentId
      );
    });

    it('never flags an attachment with itself or with another file on the same line', async () => {
      const a = await receipt('ana', CLUJ_NAPOCA, { sha256: sha('reupload') });
      await client.attachment.create({
        data: {
          expenseLineId: a.lineId,
          storageKey: `${RUN}-reupload`,
          originalName: 'again.png',
          mimeType: 'image/png',
          sizeBytes: 1,
          sha256: sha('reupload'),
        },
      });
      expect((await list('ana', a.expenseId)).reviews).toEqual([]);
      expect(await rowsOf(a.attachmentId)).toEqual([]);
    });

    it('detects duplicate files attached to two different lines of the same expense', async () => {
      const sharedHash = sha('same-expense-two-lines');
      const a = await receipt('ana', CLUJ_NAPOCA, { sha256: sharedHash });
      const secondLine = await client.expenseLine.create({
        data: {
          expenseId: a.expenseId,
          date: new Date('2026-11-05T00:00:00.000Z'),
          supplier: 'Alt Furnizor Demo SRL',
          documentType: DocumentType.FISCAL_RECEIPT,
          documentNumber: `BF-${RUN}-LINE2`,
          amountMinor: 5500,
          attachments: {
            create: {
              storageKey: `${RUN}-same-expense-line2`,
              originalName: 'duplicate-on-line2.png',
              mimeType: 'image/png',
              sizeBytes: 1,
              sha256: sharedHash,
              sensitivityStatus: AttachmentSensitivityStatus.STANDARD,
            },
          },
        },
        include: { attachments: true },
      });
      const review = await onlyReview('ana', a.expenseId);
      expect(review.signals).toEqual([{ type: 'EXACT_SHA256' }]);
      expect([review.attachment.attachmentId, review.candidate.attachmentId].sort()).toEqual(
        [a.attachmentId, secondLine.attachments[0]!.id].sort()
      );
    });

    it('reports incomplete metadata and the missing visual comparison honestly', async () => {
      const a = await receipt('ana', CLUJ_NAPOCA, { documentNumber: null });
      expect(await list('ana', a.expenseId)).toEqual({
        reviews: [],
        insufficientMetadata: [{ attachmentId: a.attachmentId, missingFields: ['documentNumber'] }],
        truncated: false,
        visualComparison: 'PARTIAL',
      });
    });

    it('is repeatable, and concurrent requests store a single row', async () => {
      const a = await receipt('ana', CLUJ_NAPOCA, { sha256: sha('parallel') });
      const b = await receipt('dan', CLUJ_NAPOCA, { sha256: sha('parallel') });
      const results = await Promise.all(
        [a, b, a, b, a, b].map((r) => onlyReview('coordCluj', r.expenseId))
      );
      expect(new Set(results.map((r) => r.id)).size).toBe(1);
      expect(await rowsOf(a.attachmentId)).toHaveLength(1);
    });
  });

  describe('scope and privacy', () => {
    it('a volunteer gets the same response before and after staff rows exist for the pair', async () => {
      const own = await receipt('ana', CLUJ_NAPOCA, { sha256: sha('leak') });
      const before = await (await get('ana', own.expenseId)).text();

      const foreignSameBranch = await receipt('dan', CLUJ_NAPOCA, { sha256: sha('leak') });
      await receipt('dan', BUCURESTI, { sha256: sha('leak') });
      expect(await (await get('ana', own.expenseId)).text()).toBe(before);
      // Her request must not even have written a row about the foreign documents.
      expect(await rowsOf(own.attachmentId)).toEqual([]);

      expect((await list('financeGlobal', own.expenseId)).reviews).toHaveLength(2);
      const staffRow = (await list('coordCluj', own.expenseId)).reviews[0]!;
      await resolve('coordCluj', staffRow.id, {
        resolution: 'CONFIRMED_DUPLICATE',
        reason: 'Același bon',
      });

      expect(await (await get('ana', own.expenseId)).text()).toBe(before);
      expect(JSON.parse(before)).toMatchObject({ reviews: [], truncated: false });
      // The staff rows survived her request unchanged.
      expect(await rowsOf(own.attachmentId)).toHaveLength(2);

      // The same refusal for a real foreign review and for one that does not exist.
      const body = { resolution: 'DISMISSED', reason: 'x' };
      const real = await resolve('ana', staffRow.id, body);
      const missing = await resolve('ana', 'does-not-exist', body);
      expect(real).toEqual(missing);
      expect(real.status).toBe(404);
      expect((await get('ana', foreignSameBranch.expenseId)).status).toBe(404);
    });

    it('a volunteer sees own pairs across branches, without the staff reason or reviewer', async () => {
      const a = await receipt('ana', CLUJ_NAPOCA, { sha256: sha('own') });
      const b = await receipt('ana', BUCURESTI, { sha256: sha('own') });
      const review = await onlyReview('ana', a.expenseId);
      expect(review.canResolve).toBe(false);
      await expectError(
        resolve('ana', review.id, { resolution: 'DISMISSED', reason: 'al meu' }),
        403,
        'SELF_APPROVAL_FORBIDDEN'
      );

      const resolved = await resolve('financeGlobal', review.id, {
        resolution: 'CONFIRMED_DUPLICATE',
        reason: 'Vezi și decontul lui Dan',
      });
      expect(resolved.status).toBe(200);
      const res = await (await get('ana', b.expenseId)).text();
      expect(res).toContain('CONFIRMED_DUPLICATE');
      expect(res).not.toContain('Dan');
      expect(res).not.toContain(user('financeGlobal'));
    });

    it('limits staff to pairs whose both sides are in their scope', async () => {
      const cluj = await receipt('ana', CLUJ_NAPOCA, { sha256: sha('branches') });
      const bucuresti = await receipt('dan', BUCURESTI, { sha256: sha('branches') });
      const review = await onlyReview('financeGlobal', cluj.expenseId);

      for (const name of ['coordCluj', 'financeCluj']) {
        expect((await list(name, cluj.expenseId)).reviews).toEqual([]);
        expect((await get(name, bucuresti.expenseId)).status).toBe(404);
        await expectError(
          resolve(name, review.id, { resolution: 'DISMISSED', reason: 'x' }),
          404,
          'RESOURCE_NOT_FOUND'
        );
      }
      expect((await list('coordBucuresti', bucuresti.expenseId)).reviews).toEqual([]);
    });

    it('a coordinator who is also the author sees the pair but cannot resolve it', async () => {
      const own = await receipt('dual', CLUJ_NAPOCA, { sha256: sha('dual') });
      await receipt('ana', CLUJ_NAPOCA, { sha256: sha('dual') });
      const review = await onlyReview('dual', own.expenseId);
      expect(review.canResolve).toBe(false);
      await expectError(
        resolve('dual', review.id, { resolution: 'DISMISSED', reason: 'x' }),
        403,
        'SELF_APPROVAL_FORBIDDEN'
      );
      expect((await onlyReview('coordCluj', own.expenseId)).canResolve).toBe(true);
    });

    it('refuses ADMIN, unauthenticated, missing CSRF and a disabled flag', async () => {
      const a = await receipt('ana', CLUJ_NAPOCA, { sha256: sha('guards') });
      await receipt('dan', CLUJ_NAPOCA, { sha256: sha('guards') });
      const { id } = await onlyReview('coordCluj', a.expenseId);
      const body = { resolution: 'DISMISSED', reason: 'Bonuri diferite' };

      const adminRes = await get('admin', a.expenseId);
      expect(adminRes.status).toBe(403);
      expect(await adminRes.json()).toMatchObject({ error: { code: 'FORBIDDEN' } });
      await expectError(resolve('admin', id, body), 404, 'RESOURCE_NOT_FOUND');

      const anonymous = await getReviews(
        new Request(`http://localhost:3000/api/expenses/${a.expenseId}/duplicate-reviews`),
        { params: Promise.resolve({ id: a.expenseId }) }
      );
      expect(anonymous.status).toBe(401);
      await expectError(resolve('coordCluj', id, body, false), 403, 'CSRF_INVALID');

      vi.stubEnv('DUPLICATE_REVIEW_ENABLED', 'false');
      const disabled = await get('coordCluj', a.expenseId);
      expect(disabled.status).toBe(403);
      expect(await disabled.json()).toMatchObject({ error: { code: 'FEATURE_DISABLED' } });
      await expectError(resolve('coordCluj', id, body), 403, 'FEATURE_DISABLED');
      expect((await rowsOf(a.attachmentId))[0]!.reviewedAt).toBeNull();
    });

    it('never returns document values, file names or fingerprints', async () => {
      const common = { sha256: sha('values'), documentNumber: `V ${RUN}`, amountMinor: 654_321 };
      const a = await receipt('ana', CLUJ_NAPOCA, common);
      const b = await receipt('dan', CLUJ_NAPOCA, common);
      const text = await (await get('coordCluj', a.expenseId)).text();
      const row = (await rowsOf(a.attachmentId))[0]!;
      expect(text).toContain(b.attachmentId);
      for (const value of [
        'Papet',
        `V ${RUN}`,
        '654321',
        'secret-name',
        common.sha256,
        row.inputFingerprint,
        user('dan'),
      ]) {
        expect(text).not.toContain(value);
      }
    });
  });

  describe('resolution (Gate D2, E14)', () => {
    async function pendingReview(
      name: string
    ): Promise<{ a: Receipt; review: DuplicateReviewDto }> {
      const a = await receipt('ana', CLUJ_NAPOCA, { sha256: sha(name) });
      await receipt('dan', CLUJ_NAPOCA, { sha256: sha(name) });
      return { a, review: await onlyReview('coordCluj', a.expenseId) };
    }
    const auditOf = (reviewId: string) =>
      client.auditLog.findMany({ where: { entity: 'DuplicateReview', entityId: reviewId } });

    it('records the decision with its AuditLog and leaves the expenses untouched', async () => {
      const { a, review } = await pendingReview('audit');
      const expenseIds = [review.attachment.expenseId, review.candidate.expenseId];
      const expenses = () =>
        client.expense.findMany({ where: { id: { in: expenseIds } }, orderBy: { id: 'asc' } });
      const before = await expenses();

      const { status, body } = await resolve('coordCluj', review.id, {
        resolution: 'CONFIRMED_DUPLICATE',
        reason: '  Același bon fotografiat de doi voluntari ',
        version: review.version,
      });
      expect(status).toBe(200);
      expect(body.review).toMatchObject({
        id: review.id,
        version: review.version + 1,
        resolution: 'CONFIRMED_DUPLICATE',
        decision: {
          reason: 'Același bon fotografiat de doi voluntari',
          reviewedById: user('coordCluj'),
        },
        outdated: false,
      });
      expect(await onlyReview('coordCluj', a.expenseId)).toEqual(body.review);

      const audit = await auditOf(review.id);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        actorId: user('coordCluj'),
        action: 'decont.duplicate_resolved',
        details: {
          resolution: 'CONFIRMED_DUPLICATE',
          previousResolution: 'NEEDS_REVIEW',
          signals: ['EXACT_SHA256'],
        },
      });
      expect(await expenses()).toEqual(before);
    });

    it('rolls the resolution back when the AuditLog cannot be written', async () => {
      const { a, review } = await pendingReview('rollback');
      const audit: AuditService = {
        async log(tx) {
          // The update is already visible inside the transaction, so the rollback is real.
          const row = await tx.duplicateReview.findUniqueOrThrow({ where: { id: review.id } });
          expect(row.resolution).toBe('DISMISSED');
          throw new Error('INJECTED_AUDIT_FAILURE');
        },
      };
      const service = new DuplicateReviewService({ db: client, audit });
      await expect(
        service.resolve(await viewerOf('coordCluj'), review.id, {
          resolution: 'DISMISSED',
          reason: 'Bonuri diferite',
        })
      ).rejects.toThrow('INJECTED_AUDIT_FAILURE');
      expect((await rowsOf(a.attachmentId))[0]).toMatchObject({
        resolution: 'NEEDS_REVIEW',
        reason: null,
        reviewedAt: null,
        version: 1,
      });
      expect(await auditOf(review.id)).toEqual([]);
    });

    it('lets exactly one of two concurrent resolutions win', async () => {
      const { review } = await pendingReview('race');
      const results = await Promise.all([
        resolve('coordCluj', review.id, {
          resolution: 'CONFIRMED_DUPLICATE',
          reason: 'A',
          version: 1,
        }),
        resolve('coordCluj2', review.id, { resolution: 'DISMISSED', reason: 'B', version: 1 }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const audit = await auditOf(review.id);
      expect(audit).toHaveLength(1);
      const winner = results.find((r) => r.status === 200)!.body.review!;
      expect(audit[0]!.details).toMatchObject({ resolution: winner.resolution });
    });

    it('rejects a stale version and allows an audited change of decision', async () => {
      const { review } = await pendingReview('change');
      const decide = (resolution: string, version: number) =>
        resolve('coordCluj', review.id, { resolution, reason: 'motiv', version });
      expect((await decide('DISMISSED', 1)).status).toBe(200);
      await expectError(decide('CONFIRMED_DUPLICATE', 1), 409, 'CONFLICT');
      expect((await decide('CONFIRMED_DUPLICATE', 2)).status).toBe(200);
      expect(await auditOf(review.id)).toHaveLength(2);
    });

    it.each([
      [{ resolution: 'DISMISSED' }, 'VALIDATION_ERROR'],
      [{ resolution: 'DISMISSED', reason: '   ' }, 'VALIDATION_ERROR'],
      [{ resolution: 'FRAUD', reason: 'x' }, 'VALIDATION_ERROR'],
      [{ resolution: 'DISMISSED', reason: 'x', status: 'REJECTED' }, 'VALIDATION_ERROR'],
      [
        { resolution: 'DISMISSED', reason: 'cont RO49AAAA1B31007593840000' },
        'SENSITIVE_DATA_FORBIDDEN_IN_TEXT',
      ],
    ])('rejects the body %j', async (body, code) => {
      await expectError(resolve('coordCluj', 'any-id', body), 400, code);
    });
  });

  describe('re-evaluation', () => {
    const setNumber = (receiptToChange: Receipt, documentNumber: string) =>
      client.expenseLine.update({
        where: { id: receiptToChange.lineId },
        data: { documentNumber },
      });

    async function matchingPair(name: string): Promise<{ a: Receipt; b: Receipt }> {
      sequence += 1;
      const common = { documentNumber: `${name} 1`, amountMinor: 500_000 + sequence };
      return {
        a: await receipt('ana', CLUJ_NAPOCA, common),
        b: await receipt('dan', CLUJ_NAPOCA, common),
      };
    }

    it('drops an undecided warning once the documents no longer match', async () => {
      const { a, b } = await matchingPair('drop');
      const review = await onlyReview('coordCluj', a.expenseId);
      await setNumber(b, 'corrected 2');
      // Deciding on documents that changed after they were listed is refused.
      await expectError(
        resolve('coordCluj', review.id, { resolution: 'DISMISSED', reason: 'x' }),
        409,
        'CONFLICT'
      );
      expect((await list('coordCluj', a.expenseId)).reviews).toEqual([]);
      expect((await rowsOf(a.attachmentId))[0]!.supersededAt).not.toBeNull();
      await expectError(
        resolve('coordCluj', review.id, { resolution: 'DISMISSED', reason: 'x' }),
        409,
        'CONFLICT'
      );
    });

    it('asks for a new review of changed documents and shows the previous decision', async () => {
      const { a, b } = await matchingPair('again');
      const first = await onlyReview('coordCluj', a.expenseId);
      await resolve('coordCluj', first.id, { resolution: 'DISMISSED', reason: 'Două exemplare' });

      await setNumber(a, 'again 7');
      await setNumber(b, 'again 7');
      const second = await onlyReview('coordCluj', a.expenseId);
      expect(second.id).not.toBe(first.id);
      expect(second).toMatchObject({
        resolution: 'NEEDS_REVIEW',
        decision: null,
        previousDecision: { resolution: 'DISMISSED', reason: 'Două exemplare' },
        canResolve: true,
      });
      const history = await rowsOf(a.attachmentId);
      expect(history.map((r) => [r.id, r.supersededAt !== null])).toEqual([
        [first.id, true],
        [second.id, false],
      ]);

      // Resolving the new row keeps the earlier decision in the response.
      const { body } = await resolve('coordCluj', second.id, {
        resolution: 'CONFIRMED_DUPLICATE',
        reason: 'Același document',
      });
      expect(body.review!.previousDecision?.resolution).toBe('DISMISSED');

      // An edit that breaks the match does not hide the confirmed decision, whoever asks.
      await setNumber(b, 'disguised 8');
      for (const name of ['coordCluj', 'financeGlobal', 'coordCluj']) {
        expect(await onlyReview(name, a.expenseId)).toMatchObject({
          id: second.id,
          resolution: 'CONFIRMED_DUPLICATE',
          outdated: true,
          differingFields: ['documentNumber'],
        });
      }
      expect(
        (await resolve('coordCluj', second.id, { resolution: 'DISMISSED', reason: 'Clarificat' }))
          .status
      ).toBe(200);
    });

    it('keeps an undecided row visible if an earlier version of the pair was decided', async () => {
      const { a, b } = await matchingPair('chain');
      const first = await onlyReview('coordCluj', a.expenseId);
      await resolve('coordCluj', first.id, {
        resolution: 'CONFIRMED_DUPLICATE',
        reason: 'Același bon',
      });
      await setNumber(a, 'chain 2');
      await setNumber(b, 'chain 2');
      await onlyReview('coordCluj', a.expenseId);
      await setNumber(b, 'chain 3');
      expect(await onlyReview('coordCluj', a.expenseId)).toMatchObject({
        resolution: 'NEEDS_REVIEW',
        outdated: true,
        canResolve: false,
        previousDecision: { resolution: 'CONFIRMED_DUPLICATE' },
      });
    });

    it('supersedes a row written by another rule version', async () => {
      const { a } = await matchingPair('rules');
      const old = await onlyReview('coordCluj', a.expenseId);
      await client.duplicateReview.update({
        where: { id: old.id },
        data: { ruleVersion: 'dup-rules-v0' },
      });
      expect((await onlyReview('coordCluj', a.expenseId)).id).not.toBe(old.id);
      expect(await rowsOf(a.attachmentId)).toHaveLength(2);
    });

    it('keeps the decision when an edit does not change the normalised content', async () => {
      const { a } = await matchingPair('typo');
      const review = await onlyReview('coordCluj', a.expenseId);
      await resolve('coordCluj', review.id, { resolution: 'DISMISSED', reason: 'ok' });
      await setNumber(a, 'TYPO-001');
      expect(await onlyReview('coordCluj', a.expenseId)).toMatchObject({
        id: review.id,
        resolution: 'DISMISSED',
        outdated: false,
      });
    });
  });

  it('distinguishes a recoded JPEG from a different receipt through the live route', async () => {
    const storageDir = await mkdtemp(join(tmpdir(), 'rospin-duplicate-jpeg-'));
    vi.stubEnv('ATTACHMENTS_STORAGE_DIR', storageDir);
    vi.stubEnv('OCR_ENABLED', 'false');
    const fixtureDir = join('tests', 'fixtures', 'ocr-benchmark', 'files');

    async function store(content: Buffer): Promise<Receipt> {
      const file = await localDiskStorageProvider.stage(content, 'image/jpeg');
      await localDiskStorageProvider.finalize(file.storageKey);
      const entry = await receipt('ana', CLUJ_NAPOCA, {
        sha256: createHash('sha256').update(content).digest('hex'),
        amountMinor: 3199,
      });
      await client.attachment.update({
        where: { id: entry.attachmentId },
        data: {
          storageKey: file.storageKey,
          mimeType: 'image/jpeg',
          sizeBytes: content.length,
        },
      });
      return entry;
    }

    try {
      const original = await readFile(join(fixtureDir, 'hold-02-clear.jpg'));
      const recoded = jpeg.encode(jpeg.decode(original), 50).data;
      expect(recoded.equals(original)).toBe(false);
      const source = await store(original);
      const copy = await store(recoded);
      await store(await readFile(join(fixtureDir, 'dev-03-clear.jpg')));

      const { reviews } = await list('ana', source.expenseId);
      expect(reviews).toHaveLength(1);
      expect(reviews[0]!.signals).toMatchObject([
        { type: 'PERCEPTUAL_SIMILARITY', page: 1, candidatePage: 1 },
      ]);
      expect([reviews[0]!.attachment.attachmentId, reviews[0]!.candidate.attachmentId]).toContain(
        copy.attachmentId
      );

      await client.attachment.update({
        where: { id: copy.attachmentId },
        data: { sensitivityStatus: AttachmentSensitivityStatus.RESTRICTED_SENSITIVE },
      });
      expect((await list('ana', source.expenseId)).reviews).toEqual([]);
    } finally {
      await rm(storageDir, { recursive: true, force: true });
    }
  });

  describe('visual signal with a fake decoder', () => {
    const random = createRandom(22);
    const photo = renderReceipt(randomSpec(random));
    const otherPhoto = renderReceipt(randomSpec(random));
    const files = new Map<string, { content: Buffer; image: GrayscaleImage | null }>();

    const storage = {
      async read(storageKey: string): Promise<Buffer> {
        const file = files.get(storageKey);
        if (!file) throw new Error('ENOENT');
        return file.content;
      },
    } as StorageProvider;

    function fakeDecoder(version: string): ReceiptImageDecoder & { calls: number } {
      return {
        version,
        calls: 0,
        async decode(content) {
          this.calls += 1;
          const entry = [...files.values()].find((f) => f.content.equals(content));
          if (!entry?.image) throw new Error('CORRUPT');
          return [entry.image];
        },
      };
    }

    async function photographed(
      author: string,
      image: GrayscaleImage | null,
      branch: Branch = CLUJ_NAPOCA
    ): Promise<Receipt> {
      const content = Buffer.from(`${RUN}-file-${sequence + 1}`);
      const created = await receipt(author, branch, {
        sha256: createHash('sha256').update(content).digest('hex'),
      });
      const { storageKey } = await client.attachment.findUniqueOrThrow({
        where: { id: created.attachmentId },
      });
      files.set(storageKey, { content, image });
      return created;
    }

    const hashRows = (attachmentId: string) =>
      client.attachmentPerceptualHash.findMany({ where: { attachmentId } });

    it('detects a re-encoded photo, caches the hashes and resolves the pair', async () => {
      const decoder = fakeDecoder(`fake-${RUN}-a`);
      const service = new DuplicateReviewService({ db: client, storage, decoder });
      const coordinator = await viewerOf('coordCluj');
      const a = await photographed('ana', photo);
      const b = await photographed('dan', reencode(photo, 50));
      const other = await photographed('dan', otherPhoto);
      const blank = await photographed('dan', blankPage());

      const { reviews } = await service.listForExpense(coordinator, a.expenseId);
      expect(reviews).toHaveLength(1);
      expect(reviews[0]!.signals).toMatchObject([
        { type: 'PERCEPTUAL_SIMILARITY', page: 1, candidatePage: 1 },
      ]);
      expect([reviews[0]!.attachment.attachmentId, reviews[0]!.candidate.attachmentId]).toContain(
        b.attachmentId
      );
      expect(reviews[0]!.differingFields).toContain('documentNumber');
      expect((await hashRows(blank.attachmentId))[0]!.pageHashes).toEqual([null]);
      expect(await hashRows(other.attachmentId)).toHaveLength(1);

      const calls = decoder.calls;
      const again = await service.listForExpense(coordinator, a.expenseId);
      expect(again.reviews).toEqual(reviews);
      expect(decoder.calls).toBe(calls);

      const resolved = await service.resolve(coordinator, reviews[0]!.id, {
        resolution: 'CONFIRMED_DUPLICATE',
        reason: 'Aceeași fotografie',
      });
      expect(resolved.outdated).toBe(false);

      // A new decoder version ignores the old hashes and computes its own.
      const next = fakeDecoder(`fake-${RUN}-b`);
      const upgraded = new DuplicateReviewService({ db: client, storage, decoder: next });
      const after = await upgraded.listForExpense(coordinator, a.expenseId);
      expect(next.calls).toBeGreaterThan(0);
      expect(after.reviews[0]).toMatchObject({ id: reviews[0]!.id, outdated: false });
      expect(await hashRows(a.attachmentId)).toHaveLength(2);
    });

    it('keeps a decision when hashes computed later bring no new evidence', async () => {
      const coordinator = await viewerOf('coordCluj');
      const a = await photographed('ana', photo);
      const b = await photographed('dan', otherPhoto);
      const line = await client.expenseLine.findUniqueOrThrow({ where: { id: a.lineId } });
      await client.expenseLine.update({
        where: { id: b.lineId },
        data: { documentNumber: line.documentNumber, amountMinor: line.amountMinor },
      });
      const withoutDecoder = new DuplicateReviewService({ db: client, storage });
      const [review] = (await withoutDecoder.listForExpense(coordinator, b.expenseId)).reviews;
      await withoutDecoder.resolve(coordinator, review!.id, {
        resolution: 'DISMISSED',
        reason: 'Exemplare diferite',
      });

      const decoder = fakeDecoder(`fake-${RUN}-late`);
      const withDecoder = new DuplicateReviewService({ db: client, storage, decoder });
      const { reviews } = await withDecoder.listForExpense(coordinator, b.expenseId);
      expect(reviews.find((r) => r.id === review!.id)).toMatchObject({
        resolution: 'DISMISSED',
        outdated: false,
      });
    });

    it('stores nothing for a file that cannot be decoded and reports a partial comparison', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const decoder = fakeDecoder(`fake-${RUN}-corrupt`);
      const service = new DuplicateReviewService({ db: client, storage, decoder });
      const a = await photographed('ana', null);
      const result = await service.listForExpense(await viewerOf('ana'), a.expenseId);
      expect(result.visualComparison).toBe('PARTIAL');
      expect(await hashRows(a.attachmentId)).toEqual([]);
      expect(warn).toHaveBeenCalled();
      expect(JSON.stringify(warn.mock.calls)).not.toContain(a.attachmentId);
      warn.mockRestore();
    });

    it('never decodes or compares documents outside the scope of a volunteer', async () => {
      const decoder = fakeDecoder(`fake-${RUN}-scope`);
      const service = new DuplicateReviewService({ db: client, storage, decoder });
      const own = await photographed('dual', photo, BUCURESTI);
      const foreign = await photographed('dan', photo, BUCURESTI);
      const result = await service.listForExpense(await viewerOf('dual'), own.expenseId);
      expect(result).toMatchObject({ reviews: [], truncated: false });
      expect(await hashRows(foreign.attachmentId)).toEqual([]);
    });

    it('limits the files decoded per request and finishes on later requests', async () => {
      await client.user.create({
        data: {
          id: user('bulk'),
          email: `${user('bulk')}@example.com`,
          name: 'Demo bulk',
          roles: { create: { role: Role.VOLUNTAR, branch: null } },
        },
      });
      const decoder = fakeDecoder(`fake-${RUN}-budget`);
      const service = new DuplicateReviewService({ db: client, storage, decoder });
      const viewer = await viewerOf('bulk');
      const receipts: Receipt[] = [];
      for (let i = 0; i < MAX_DECODES_PER_REQUEST + 2; i++) {
        receipts.push(await photographed('bulk', otherPhoto));
      }
      const first = await service.listForExpense(viewer, receipts[0]!.expenseId);
      expect(first.visualComparison).toBe('PARTIAL');
      expect(decoder.calls).toBe(MAX_DECODES_PER_REQUEST);
      const second = await service.listForExpense(viewer, receipts[0]!.expenseId);
      expect(second.visualComparison).toBe('COMPLETE');
      expect(second.reviews).toHaveLength(MAX_DECODES_PER_REQUEST + 1);
      expect(decoder.calls).toBe(MAX_DECODES_PER_REQUEST + 2);
    });

    it('short-circuits an expense with zero attachments without decoding unrelated files', async () => {
      const decoder = fakeDecoder(`fake-${RUN}-empty`);
      const service = new DuplicateReviewService({ db: client, storage, decoder });
      await photographed('ana', photo);
      const emptyDraft = await client.expense.create({
        data: {
          authorId: user('ana'),
          branch: CLUJ_NAPOCA,
          status: ExpenseStatus.DRAFT,
          totalMinor: 0,
        },
      });
      const result = await service.listForExpense(await viewerOf('ana'), emptyDraft.id);
      expect(result).toEqual({
        reviews: [],
        insufficientMetadata: [],
        truncated: false,
        visualComparison: 'COMPLETE',
      });
      expect(decoder.calls).toBe(0);
    });
  });

  it('deletes hashes and reviews with the attachment, without blocking the owner', async () => {
    const a = await receipt('ana', CLUJ_NAPOCA, { sha256: sha('delete') });
    const b = await receipt('dan', CLUJ_NAPOCA, { sha256: sha('delete') });
    await onlyReview('coordCluj', a.expenseId);
    await client.attachment.delete({ where: { id: b.attachmentId } });
    expect(await rowsOf(a.attachmentId)).toEqual([]);
    expect((await list('coordCluj', a.expenseId)).reviews).toEqual([]);
  });
});
