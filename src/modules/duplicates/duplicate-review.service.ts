/**
 * Persistence and resolution of duplicate reviews (#22, V2 §5, ADR-0001 choice 8, E14, E15).
 *
 * - Pairs are evaluated when a viewer opens the list, not when a file is uploaded: an upload that also
 *   searched other people's documents could reveal a match through its duration or its errors.
 * - The viewer's scope is part of every query, before any LIMIT. Pairs outside it are never loaded,
 *   counted or written, so rows created for staff cannot change what a volunteer receives.
 * - There is one current row per unordered pair. When its inputs or the rules change, the row is
 *   superseded and a new one is inserted. A human decision never disappears silently: it is returned as
 *   `previousDecision`, and if the documents no longer match, the row stays current as `outdated`.
 * - Resolving records a decision and its AuditLog in one transaction. It NEVER changes `Expense.status`.
 */

import {
  AttachmentSensitivityStatus,
  Prisma,
  type DuplicateResolution,
  type PrismaClient,
} from '@prisma/client';
import { prisma } from '@/infrastructure/db/prisma';
import { localDiskStorageProvider } from '@/infrastructure/storage/local-disk-storage.provider';
import { auditService, type AuditService } from '@/modules/audit/audit.service';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import { LocalReceiptImageDecoder } from '@/modules/ocr/image-decoder';
import type {
  DuplicateMetadataField,
  DuplicateSignal,
  PageHashes,
} from '@/shared/contracts/duplicates';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import { assertFeatureEnabled } from '@/shared/contracts/feature-flags';
import type { StorageProvider } from '@/shared/contracts/storage';
import { assertNoForbiddenIbanInFreeText } from '@/shared/privacy/iban-detector';
import {
  DuplicateSignalsSchema,
  ResolveDuplicateReviewInputSchema,
  type ResolveDuplicateReviewInput,
} from '@/shared/validation/g1-schemas';
import { missingMetadataFields, normalizeMetadata } from './normalization';
import { PageHashStore } from './page-hash-store';
import type { ReceiptImageDecoder } from './perceptual-hash';
import {
  canonicalPair,
  computeInputFingerprint,
  DUPLICATE_RULES_VERSION,
  evaluateDuplicatePair,
  type ComparableEvaluation,
  type DuplicateDocumentInput,
} from './rule-engine';
import {
  assertCanResolveDuplicatePair,
  requireDuplicateCandidateScope,
  type DuplicateCandidateScope,
} from './scope-policy';

/** Upper bounds per request; reaching one sets `truncated` in the response. */
const MAX_SUBJECT_ATTACHMENTS = 300;
const MAX_CANDIDATES_PER_SIGNAL = 200;
const MAX_STORED_REVIEWS = 500;

const ATTACHMENT_SELECT = {
  id: true,
  sha256: true,
  storageKey: true,
  mimeType: true,
  sensitivityStatus: true,
  expenseLineId: true,
  expenseLine: {
    select: {
      supplier: true,
      date: true,
      documentType: true,
      documentNumber: true,
      amountMinor: true,
      expense: { select: { id: true, authorId: true, branch: true, status: true } },
    },
  },
} satisfies Prisma.AttachmentSelect;

const REVIEW_INCLUDE = {
  attachment: { select: ATTACHMENT_SELECT },
  candidateAttachment: { select: ATTACHMENT_SELECT },
} satisfies Prisma.DuplicateReviewInclude;

type AttachmentRow = Prisma.AttachmentGetPayload<{ select: typeof ATTACHMENT_SELECT }>;
type ReviewRow = Prisma.DuplicateReviewGetPayload<{ include: typeof REVIEW_INCLUDE }>;

interface Page<T> {
  readonly rows: T[];
  readonly truncated: boolean;
}

interface EvaluatedPair {
  readonly evaluation: ComparableEvaluation;
  readonly inputFingerprint: string;
}

export interface DuplicateSideDto {
  readonly attachmentId: string;
  readonly expenseId: string;
  readonly expenseLineId: string;
}

/** `reason` and `reviewedById` are present only for staff: the text may mention other documents. */
export interface DuplicateDecisionDto {
  readonly resolution: DuplicateResolution;
  readonly reviewedAt: string;
  readonly reason?: string;
  readonly reviewedById?: string;
}

export interface DuplicateReviewDto {
  readonly id: string;
  readonly version: number;
  /** Signals use `page` for `attachment` and `candidatePage` for `candidate`. */
  readonly attachment: DuplicateSideDto;
  readonly candidate: DuplicateSideDto;
  readonly signals: readonly DuplicateSignal[];
  readonly differingFields: readonly DuplicateMetadataField[];
  readonly resolution: DuplicateResolution;
  readonly decision: DuplicateDecisionDto | null;
  /** Decision taken on an earlier version of the documents; this version needs its own review. */
  readonly previousDecision: DuplicateDecisionDto | null;
  /** The documents changed and no longer match; the row is kept because a human decided on it. */
  readonly outdated: boolean;
  readonly canResolve: boolean;
}

export interface DuplicateReviewListDto {
  readonly reviews: readonly DuplicateReviewDto[];
  /** "Semnal insuficient": attachments of this expense that cannot be compared by metadata. */
  readonly insufficientMetadata: ReadonlyArray<{
    readonly attachmentId: string;
    readonly missingFields: readonly DuplicateMetadataField[];
  }>;
  /** More exact or metadata candidates exist than were compared. */
  readonly truncated: boolean;
  /**
   * How far the visual comparison went, so that "no warning" is not read as "unique document".
   * PARTIAL: some documents are not processed yet or only the most recent ones were compared.
   */
  readonly visualComparison: 'COMPLETE' | 'PARTIAL' | 'UNAVAILABLE';
}

export interface DuplicateReviewServiceDeps {
  readonly db?: PrismaClient;
  readonly audit?: AuditService;
  readonly storage?: StorageProvider;
  /** Without a decoder the visual signal is unavailable; the other signals still work. */
  readonly decoder?: ReceiptImageDecoder;
}

function toDocument(
  row: AttachmentRow,
  pageHashes: ReadonlyMap<string, PageHashes>
): DuplicateDocumentInput {
  return {
    attachmentId: row.id,
    expenseLineId: row.expenseLineId,
    sha256: row.sha256,
    pageHashes: pageHashes.get(row.id) ?? [],
    metadata: row.expenseLine,
  };
}

function pairKey(attachmentIdA: string, attachmentIdB: string): string {
  const { firstAttachmentId, secondAttachmentId } = canonicalPair(attachmentIdA, attachmentIdB);
  return `${firstAttachmentId}:${secondAttachmentId}`;
}

const reviewKey = (row: ReviewRow): string => pairKey(row.attachmentId, row.candidateAttachmentId);

function evaluate(a: DuplicateDocumentInput, b: DuplicateDocumentInput): EvaluatedPair | null {
  const evaluation = evaluateDuplicatePair(a, b);
  return evaluation.comparable
    ? { evaluation, inputFingerprint: computeInputFingerprint(a, b) }
    : null;
}

/** Cheap check before the full evaluation: a pair that fails it cannot produce a warning. */
function mayMatch(a: DuplicateDocumentInput, b: DuplicateDocumentInput): boolean {
  return (
    (a.sha256 !== null && a.sha256 === b.sha256) ||
    (a.metadata.amountMinor !== null && a.metadata.amountMinor === b.metadata.amountMinor) ||
    (a.pageHashes.length > 0 && b.pageHashes.length > 0)
  );
}

function isFresh(row: ReviewRow, pair: EvaluatedPair): boolean {
  return (
    row.ruleVersion === DUPLICATE_RULES_VERSION && row.inputFingerprint === pair.inputFingerprint
  );
}

function toExpenseWhere(scope: DuplicateCandidateScope): Prisma.ExpenseWhereInput {
  const conditions: Prisma.ExpenseWhereInput[] = [];
  if (scope.branches.length > 0) conditions.push({ branch: { in: [...scope.branches] } });
  if (scope.ownAuthorId !== null) conditions.push({ authorId: scope.ownAuthorId });
  return conditions.length === 1 ? conditions[0]! : { OR: conditions };
}

function notFound(): AppError {
  return new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
}

function conflict(): AppError {
  return new AppError(
    409,
    ERROR_CODES.CONFLICT,
    'Semnalul de duplicat s-a schimbat între timp. Reîncarcă lista.'
  );
}

export function parseResolveDuplicateReviewInput(raw: unknown): ResolveDuplicateReviewInput {
  // Before the schema, so that an IBAN gets its own E06 error code.
  if (typeof raw === 'object' && raw !== null && 'reason' in raw) {
    const { reason } = raw;
    if (typeof reason === 'string') assertNoForbiddenIbanInFreeText(reason, 'reason');
  }
  const parsed = ResolveDuplicateReviewInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Rezoluția este invalidă.', {
      issues: parsed.error.issues,
    });
  }
  return parsed.data;
}

export class DuplicateReviewService {
  private readonly db: PrismaClient;
  private readonly audit: AuditService;
  private readonly pageHashes: PageHashStore;

  constructor(deps: DuplicateReviewServiceDeps = {}) {
    this.db = deps.db ?? prisma;
    this.audit = deps.audit ?? auditService;
    this.pageHashes = new PageHashStore(
      this.db,
      deps.storage ?? localDiskStorageProvider,
      deps.decoder ?? null
    );
  }

  /** Evaluates the attachments of one expense within the viewer's scope and returns the warnings. */
  async listForExpense(
    viewer: AuthenticatedViewer,
    expenseId: string
  ): Promise<DuplicateReviewListDto> {
    assertFeatureEnabled('DUPLICATE_REVIEW_ENABLED');

    const expense = await this.db.expense.findUnique({
      where: { id: expenseId },
      select: { id: true, authorId: true, branch: true, status: true },
    });
    if (!expense) throw notFound();
    const inScope = toExpenseWhere(requireDuplicateCandidateScope(viewer, expense));

    const subjectRows = await this.db.attachment.findMany({
      where: { expenseLine: { expenseId } },
      select: ATTACHMENT_SELECT,
      orderBy: { id: 'asc' },
      take: MAX_SUBJECT_ATTACHMENTS + 1,
    });
    const subjectAttachments = subjectRows.slice(0, MAX_SUBJECT_ATTACHMENTS);
    if (subjectAttachments.length === 0) {
      return {
        reviews: [],
        insufficientMetadata: [],
        truncated: false,
        visualComparison: this.pageHashes.isAvailable ? 'COMPLETE' : 'UNAVAILABLE',
      };
    }
    const subjectIds = subjectAttachments.map((s) => s.id);

    const [exact, sameMetadata, recent, current, decided] = await Promise.all([
      this.findExactCandidates(expenseId, subjectAttachments, inScope),
      this.findMetadataCandidates(expenseId, subjectAttachments, inScope),
      this.findVisualCandidates(expenseId, inScope),
      this.findReviews(subjectIds, inScope, { supersededAt: null }),
      this.findReviews(subjectIds, inScope, {
        supersededAt: { not: null },
        reviewedAt: { not: null },
      }),
    ]);

    // In order of priority for decoding: this expense, stored pairs, likely matches, then the rest.
    const attachments = new Map<string, AttachmentRow>();
    for (const row of [
      ...subjectAttachments,
      ...current.rows.flatMap((review) => [review.attachment, review.candidateAttachment]),
      ...exact.rows,
      ...sameMetadata.rows,
      ...recent.rows,
    ]) {
      attachments.set(row.id, row);
    }
    // Keep visual evidence consistent across reviewers without decoding restricted originals.
    const visualAttachments = [...attachments.values()].filter(
      (row) => row.sensitivityStatus === AttachmentSensitivityStatus.STANDARD
    );
    const pageHashes = await this.pageHashes.readOrCompute(visualAttachments);
    const documents = new Map(
      [...attachments].map(([id, row]) => [id, toDocument(row, pageHashes)] as const)
    );
    const subjects = subjectIds.map((id) => documents.get(id)!);

    const pairs = new Map<string, EvaluatedPair>();
    // Stored pairs are evaluated again even if they produce no warning any more.
    for (const row of current.rows) {
      const pair = evaluate(
        documents.get(row.attachmentId)!,
        documents.get(row.candidateAttachmentId)!
      );
      if (pair) pairs.set(reviewKey(row), pair);
    }
    for (const subject of subjects) {
      for (const candidate of documents.values()) {
        if (subject.attachmentId === candidate.attachmentId || !mayMatch(subject, candidate)) {
          continue;
        }
        const key = pairKey(subject.attachmentId, candidate.attachmentId);
        if (pairs.has(key)) continue;
        const evaluation = evaluateDuplicatePair(subject, candidate);
        if (evaluation.comparable && evaluation.hasWarning) {
          pairs.set(key, {
            evaluation,
            inputFingerprint: computeInputFingerprint(subject, candidate),
          });
        }
      }
    }

    const previous = new Map<string, ReviewRow>();
    for (const row of decided.rows) {
      const key = reviewKey(row);
      if (!previous.has(key)) previous.set(key, row);
    }

    const changed = await this.synchronise(pairs, current.rows, previous);
    const stored = changed
      ? (await this.findReviews(subjectIds, inScope, { supersededAt: null })).rows
      : current.rows;

    // A decided row that was replaced just now is the latest earlier decision.
    const currentIds = new Set(stored.map((row) => row.id));
    for (const row of current.rows) {
      if (row.reviewedAt !== null && !currentIds.has(row.id)) previous.set(reviewKey(row), row);
    }

    const reviews: DuplicateReviewDto[] = [];
    for (const row of stored) {
      const key = reviewKey(row);
      const pair = pairs.get(key);
      if (pair) reviews.push(toDto(viewer, row, pair, previous.get(key) ?? null));
    }

    return {
      reviews,
      insufficientMetadata: subjects.flatMap(({ attachmentId, metadata }) => {
        const missingFields = missingMetadataFields(normalizeMetadata(metadata));
        return missingFields.length > 0 ? [{ attachmentId, missingFields }] : [];
      }),
      truncated:
        subjectRows.length > MAX_SUBJECT_ATTACHMENTS ||
        [exact, sameMetadata, current, decided].some((result) => result.truncated),
      visualComparison: !this.pageHashes.isAvailable
        ? 'UNAVAILABLE'
        : recent.truncated || [...attachments.keys()].some((id) => !pageHashes.has(id))
          ? 'PARTIAL'
          : 'COMPLETE',
    };
  }

  /** Records a human decision. Both expenses must be in scope and neither may belong to the actor. */
  async resolve(
    viewer: AuthenticatedViewer,
    reviewId: string,
    rawBody: unknown
  ): Promise<DuplicateReviewDto> {
    assertFeatureEnabled('DUPLICATE_REVIEW_ENABLED');
    const input = parseResolveDuplicateReviewInput(rawBody);

    return this.db.$transaction(async (tx) => {
      const row = await tx.duplicateReview.findUnique({
        where: { id: reviewId },
        include: REVIEW_INCLUDE,
      });
      if (!row) throw notFound();
      const sides = [row.attachment, row.candidateAttachment] as const;
      assertCanResolveDuplicatePair(
        viewer,
        sides[0].expenseLine.expense,
        sides[1].expenseLine.expense
      );
      const pageHashes = await this.pageHashes.read(
        sides.filter((side) => side.sensitivityStatus === AttachmentSensitivityStatus.STANDARD),
        tx
      );
      const first = toDocument(sides[0], pageHashes);
      const second = toDocument(sides[1], pageHashes);

      const pair = evaluate(first, second);
      // The reviewer must decide on the documents as they are now. The exception is a decided row kept
      // only as a reminder: it has no newer row to review, so its decision can still be changed.
      const mustReload =
        pair === null ||
        (!isFresh(row, pair) && (pair.evaluation.hasWarning || row.reviewedAt === null));
      if (
        row.supersededAt !== null ||
        mustReload ||
        (input.version !== undefined && input.version !== row.version)
      ) {
        throw conflict();
      }

      const decision = {
        resolution: input.resolution,
        reason: input.reason,
        reviewedById: viewer.id,
        reviewedAt: new Date(),
      };
      const updated = await tx.duplicateReview.updateMany({
        where: { id: reviewId, version: row.version, supersededAt: null },
        data: { ...decision, version: { increment: 1 } },
      });
      if (updated.count !== 1) throw conflict();

      await this.audit.log(tx, {
        actorId: viewer.id,
        action: 'decont.duplicate_resolved',
        entity: 'DuplicateReview',
        entityId: reviewId,
        details: {
          resolution: input.resolution,
          previousResolution: row.resolution,
          reason: input.reason,
          version: row.version + 1,
          ruleVersion: row.ruleVersion,
          signals: DuplicateSignalsSchema.parse(row.signals).map((signal) => signal.type),
          attachmentId: row.attachmentId,
          candidateAttachmentId: row.candidateAttachmentId,
          expenseId: sides[0].expenseLine.expense.id,
          candidateExpenseId: sides[1].expenseLine.expense.id,
        },
      });

      const ids = [row.attachmentId, row.candidateAttachmentId];
      const previous = await tx.duplicateReview.findFirst({
        where: {
          attachmentId: { in: ids },
          candidateAttachmentId: { in: ids },
          supersededAt: { not: null },
          reviewedAt: { not: null },
        },
        include: REVIEW_INCLUDE,
        orderBy: { reviewedAt: 'desc' },
      });
      return toDto(viewer, { ...row, ...decision, version: row.version + 1 }, pair, previous);
    });
  }

  private async findExactCandidates(
    expenseId: string,
    subjects: readonly AttachmentRow[],
    inScope: Prisma.ExpenseWhereInput
  ): Promise<Page<AttachmentRow>> {
    const hashes = [...new Set(subjects.flatMap((s) => (s.sha256 === null ? [] : [s.sha256])))];
    if (hashes.length === 0) return { rows: [], truncated: false };
    return this.findCandidates({
      sha256: { in: hashes },
      expenseLine: { expenseId: { not: expenseId }, expense: inScope },
    });
  }

  /** Date, type and amount are compared exactly, so SQL narrows on them; the engine does the rest. */
  private async findMetadataCandidates(
    expenseId: string,
    subjects: readonly AttachmentRow[],
    inScope: Prisma.ExpenseWhereInput
  ): Promise<Page<AttachmentRow>> {
    const lines = new Map<string, Prisma.ExpenseLineWhereInput>();
    for (const { expenseLineId, expenseLine } of subjects) {
      if (missingMetadataFields(normalizeMetadata(expenseLine)).length > 0) continue;
      const { date, documentType, amountMinor } = expenseLine;
      lines.set(expenseLineId, { date, documentType, amountMinor });
    }
    if (lines.size === 0) return { rows: [], truncated: false };
    return this.findCandidates({
      expenseLine: {
        expenseId: { not: expenseId },
        expense: inScope,
        OR: [...lines.values()],
      },
    });
  }

  /** Similar images cannot be found by an index, so only the most recent documents are compared. */
  private async findVisualCandidates(
    expenseId: string,
    inScope: Prisma.ExpenseWhereInput
  ): Promise<Page<AttachmentRow>> {
    if (!this.pageHashes.isAvailable) return { rows: [], truncated: false };
    return this.findCandidates({
      expenseLine: { expenseId: { not: expenseId }, expense: inScope },
    });
  }

  private async findCandidates(where: Prisma.AttachmentWhereInput): Promise<Page<AttachmentRow>> {
    const rows = await this.db.attachment.findMany({
      where,
      select: ATTACHMENT_SELECT,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: MAX_CANDIDATES_PER_SIGNAL + 1,
    });
    return {
      rows: rows.slice(0, MAX_CANDIDATES_PER_SIGNAL),
      truncated: rows.length > MAX_CANDIDATES_PER_SIGNAL,
    };
  }

  /** Stored rows touching the subjects whose OTHER side is in scope; latest decision first. */
  private async findReviews(
    subjectIds: readonly string[],
    inScope: Prisma.ExpenseWhereInput,
    state: Prisma.DuplicateReviewWhereInput
  ): Promise<Page<ReviewRow>> {
    const subject = { in: [...subjectIds] };
    const otherSide: Prisma.AttachmentWhereInput = { expenseLine: { expense: inScope } };
    const rows = await this.db.duplicateReview.findMany({
      where: {
        AND: [
          state,
          {
            OR: [
              { attachmentId: subject, candidateAttachment: otherSide },
              { candidateAttachmentId: subject, attachment: otherSide },
            ],
          },
        ],
      },
      include: REVIEW_INCLUDE,
      orderBy: [{ reviewedAt: { sort: 'desc', nulls: 'first' } }, { id: 'asc' }],
      take: MAX_STORED_REVIEWS + 1,
    });
    return { rows: rows.slice(0, MAX_STORED_REVIEWS), truncated: rows.length > MAX_STORED_REVIEWS };
  }

  /**
   * Supersedes rows that no longer describe their pair and inserts the missing current rows. Returns
   * whether anything had to change. Safe to run concurrently: a row resolved in the meantime has a new
   * version and is left alone, and the database keeps a single current row per pair.
   */
  private async synchronise(
    pairs: ReadonlyMap<string, EvaluatedPair>,
    currentRows: readonly ReviewRow[],
    previous: ReadonlyMap<string, ReviewRow>
  ): Promise<boolean> {
    const currentByPair = new Map(currentRows.map((row) => [reviewKey(row), row]));
    const superseded: Array<{ id: string; version: number }> = [];
    const created: Prisma.DuplicateReviewCreateManyInput[] = [];

    // Sorted, so that concurrent requests lock the same pairs in the same order.
    for (const key of [...pairs.keys()].sort()) {
      const { evaluation, inputFingerprint } = pairs.get(key)!;
      const row = currentByPair.get(key);
      if (row) {
        if (isFresh(row, pairs.get(key)!)) continue;
        const hasDecision = row.reviewedAt !== null || previous.has(key);
        if (!evaluation.hasWarning && hasDecision) continue;
        superseded.push({ id: row.id, version: row.version });
      }
      if (evaluation.hasWarning) {
        created.push({
          attachmentId: evaluation.pair.firstAttachmentId,
          candidateAttachmentId: evaluation.pair.secondAttachmentId,
          signals: DuplicateSignalsSchema.parse(
            evaluation.signals
          ) as unknown as Prisma.InputJsonValue,
          ruleVersion: evaluation.rulesVersion,
          inputFingerprint,
        });
      }
    }
    if (superseded.length === 0 && created.length === 0) return false;

    const write = this.db.$transaction(async (tx) => {
      if (superseded.length > 0) {
        await tx.duplicateReview.updateMany({
          where: { supersededAt: null, OR: superseded },
          data: { supersededAt: new Date() },
        });
      }
      if (created.length > 0) {
        await tx.duplicateReview.createMany({ data: created, skipDuplicates: true });
      }
    });
    await write.catch((err: unknown) => {
      // Foreign key: an attachment was deleted after it was read. Reloading gives the current list.
      const isDeleted = err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2003';
      throw isDeleted ? conflict() : err;
    });
    return true;
  }
}

function toSide(row: AttachmentRow): DuplicateSideDto {
  return {
    attachmentId: row.id,
    expenseId: row.expenseLine.expense.id,
    expenseLineId: row.expenseLineId,
  };
}

function toDecision(row: ReviewRow | null, isStaffView: boolean): DuplicateDecisionDto | null {
  if (row === null || row.reviewedAt === null) return null;
  return {
    resolution: row.resolution,
    reviewedAt: row.reviewedAt.toISOString(),
    ...(isStaffView && row.reason !== null && row.reviewedById !== null
      ? { reason: row.reason, reviewedById: row.reviewedById }
      : {}),
  };
}

function toDto(
  viewer: AuthenticatedViewer,
  row: ReviewRow,
  pair: EvaluatedPair,
  previous: ReviewRow | null
): DuplicateReviewDto {
  const authors = [
    row.attachment.expenseLine.expense.authorId,
    row.candidateAttachment.expenseLine.expense.authorId,
  ];
  // A visible pair that does not involve the viewer is visible through a staff role over both sides.
  const isStaffView = !authors.includes(viewer.id);
  const outdated = !isFresh(row, pair);
  return {
    id: row.id,
    version: row.version,
    attachment: toSide(row.attachment),
    candidate: toSide(row.candidateAttachment),
    signals: DuplicateSignalsSchema.parse(row.signals),
    differingFields: pair.evaluation.differingFields,
    resolution: row.resolution,
    decision: toDecision(row, isStaffView),
    previousDecision: toDecision(previous, isStaffView),
    outdated,
    canResolve: isStaffView && (!outdated || row.reviewedAt !== null),
  };
}

export const duplicateReviewService = new DuplicateReviewService({
  decoder: new LocalReceiptImageDecoder(),
});
