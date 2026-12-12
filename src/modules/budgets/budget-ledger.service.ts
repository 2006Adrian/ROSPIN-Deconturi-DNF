/**
 * Append-only Budget Ledger & Balance Engine (#96 / P2-04, ADR-0005 §§3, 5).
 *
 * Enforces:
 * - Integer minor units (bani) with `BigInt` overflow guards; NEVER floating-point math.
 * - `availableMinor = B - R - S - A` displayed honestly (never clamped to 0).
 * - Explicit `NOT_CONFIGURED` when no inclusive budget period matches (never treated as 0 RON).
 * - Append-only `BudgetEntry` writes protected by `ProjectBudget FOR UPDATE` lock and unique
 *   `idempotencyKey` (`createMany({ skipDuplicates: true })`) so retries NEVER double-count.
 * - Immutable `Expense.budgetId` / `Advance.budgetId` binding at first reservation; subsequent
 *   releases/settlements post against the exact bound `budgetId` even after `periodEnd` expires.
 * - Canonical lock ordering (`Project -> ProjectBudget -> Advance -> Expense`) via `budget-locks.ts`.
 */

import {
  AdvanceStatus,
  BudgetEntryKind,
  BudgetEntrySourceType,
  type Branch,
  type BudgetEntry,
  type Prisma,
  type PrismaClient,
  type ProjectBudget,
} from '@prisma/client';
import { prisma } from '@/infrastructure/db/prisma';
import { assertCanViewBudget, getVisibleBudgetBranches } from '@/modules/auth/rbac';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import { AppError, ERROR_CODES, P2_ERROR_CODES } from '@/shared/contracts/errors';
import { assertFeatureEnabled, getP2FinancialConfig } from '@/shared/contracts/feature-flags';
import {
  P2_MAX_BUDGET_LIMIT_MINOR,
  P2_NOT_CONFIGURED_STATUS,
  type P2BudgetLookupStatus,
} from '@/shared/contracts/p2-contracts';
import {
  computeBudgetBalance,
  toBudgetEntryDto,
  type BudgetBalanceDto,
  type BudgetEntryDto,
} from '@/shared/dto/budget-dto';
import { isValidIsoCalendarDate, PG_INT4_MAX } from '@/shared/validation/expense-schemas';
import type { BudgetEntriesQuery } from '@/shared/validation/p2-budget-schemas';
import { lockAdvanceRow, lockExpenseRow, lockProjectBudgetRow } from './budget-locks';

export type BudgetDbClient = Prisma.TransactionClient | PrismaClient;

export type ActiveProjectBudget = ProjectBudget & {
  readonly project: {
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly active: boolean;
  };
};

export interface PostBudgetEntryInput {
  readonly budgetId: string;
  readonly sourceType: BudgetEntrySourceType;
  readonly sourceId: string;
  readonly sourceVersion: number;
  readonly kind: BudgetEntryKind;
  readonly reservedDeltaMinor?: number;
  readonly spentDeltaMinor?: number;
  readonly advanceDeltaMinor?: number;
  readonly idempotencyKey: string;
  readonly actorId: string;
  readonly env?: Record<string, string | undefined>;
}

export interface PostBudgetEntryResult {
  readonly created: boolean;
  readonly entry: BudgetEntry;
  readonly balance: BudgetBalanceDto;
}

export interface BudgetEntriesPageDto {
  readonly budgetId: string;
  readonly entries: readonly BudgetEntryDto[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export interface BudgetLedgerOperationResult {
  readonly status: P2BudgetLookupStatus;
  readonly budgetId: string | null;
  readonly created: boolean;
  readonly entry: BudgetEntry | null;
  readonly balance: BudgetBalanceDto | null;
}

export interface ReserveExpenseBudgetInput {
  readonly expenseId: string;
  readonly expenseContentVersion: number;
  readonly projectCode: string;
  readonly branch: Branch;
  readonly expenseTotalMinor: number;
  readonly referenceDateIso: string;
  readonly actorId: string;
  readonly existingBudgetId?: string | null;
  readonly linkedAdvanceId?: string | null;
  readonly linkedAdvanceBudgetId?: string | null;
  readonly linkedAdvanceIssuedMinor?: number | null;
  readonly bindExpenseBudgetId?: boolean;
  readonly env?: Record<string, string | undefined>;
}

export interface ReserveExpenseBudgetResult extends BudgetLedgerOperationResult {
  readonly reservedDeltaMinor: number;
}

export interface ReleaseExpenseReservationInput {
  readonly expenseId: string;
  readonly expenseContentVersion: number;
  readonly actorId: string;
  readonly budgetId?: string | null;
  readonly env?: Record<string, string | undefined>;
}

export interface ReleaseExpenseReservationResult extends BudgetLedgerOperationResult {
  readonly releasedMinor: number;
}

export interface FinalizeExpenseSpendInput {
  readonly expenseId: string;
  readonly expenseContentVersion: number;
  readonly expenseTotalMinor: number;
  readonly actorId: string;
  readonly budgetId?: string | null;
  readonly linkedAdvance?: {
    readonly advanceId: string;
    readonly settlementId?: string;
    readonly issuedMinor: number;
    readonly budgetId?: string | null;
  } | null;
  readonly env?: Record<string, string | undefined>;
}

export interface ReserveAdvanceBudgetInput {
  readonly advanceId: string;
  readonly advanceVersion: number;
  readonly projectCode: string;
  readonly branch: Branch;
  readonly requestedMinor: number;
  readonly referenceDateIso: string;
  readonly actorId: string;
  readonly existingBudgetId?: string | null;
  readonly bindAdvanceBudgetId?: boolean;
  readonly env?: Record<string, string | undefined>;
}

export interface ReserveAdvanceBudgetResult extends BudgetLedgerOperationResult {
  readonly reservedDeltaMinor: number;
}

export interface ReleaseAdvanceReservationInput {
  readonly advanceId: string;
  readonly advanceVersion: number;
  readonly actorId: string;
  readonly budgetId?: string | null;
  readonly env?: Record<string, string | undefined>;
}

export interface ReleaseAdvanceReservationResult extends BudgetLedgerOperationResult {
  readonly releasedMinor: number;
}

export interface IssueAdvanceBudgetInput {
  readonly advanceId: string;
  readonly advanceVersion: number;
  readonly issuedMinor: number;
  readonly actorId: string;
  readonly budgetId?: string | null;
  readonly env?: Record<string, string | undefined>;
}

export interface FullReturnAdvanceBudgetInput {
  readonly advanceId: string;
  readonly advanceVersion: number;
  readonly issuedMinor: number;
  readonly actorId: string;
  readonly settlementId?: string;
  readonly budgetId?: string | null;
  readonly env?: Record<string, string | undefined>;
}

export interface FullReturnAdvanceBudgetResult extends BudgetLedgerOperationResult {
  readonly returnedMinor: number;
}

// ==============================================================================
// Pure integer, BigInt & deterministic idempotency-key helpers
// ==============================================================================

const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MAX_DELTA_MINOR = P2_MAX_BUDGET_LIMIT_MINOR;

/**
 * Validates that a signed ledger delta is a safe integer within `[-P2_MAX_BUDGET_LIMIT_MINOR, P2_MAX_BUDGET_LIMIT_MINOR]`
 * (strictly inside PostgreSQL signed 32-bit `INT4` bounds). Rejects floats/NaN/overflow with `400 VALIDATION_ERROR`.
 */
export function assertValidMinorDelta(value: number, fieldName: string): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    !Number.isSafeInteger(value) ||
    value < -MAX_DELTA_MINOR ||
    value > MAX_DELTA_MINOR
  ) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      `Câmpul ${fieldName} trebuie să fie un număr întreg de bani între ${-MAX_DELTA_MINOR} și ${MAX_DELTA_MINOR}.`,
      { field: fieldName }
    );
  }
  return value;
}

export function assertValidPositiveMinorAmount(value: number, fieldName: string): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > MAX_DELTA_MINOR
  ) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      `Câmpul ${fieldName} trebuie să fie un număr întreg strict pozitiv (cel mult ${MAX_DELTA_MINOR} bani).`,
      { field: fieldName }
    );
  }
  return value;
}

export function assertValidNonNegativeMinorAmount(value: number, fieldName: string): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > MAX_DELTA_MINOR
  ) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      `Câmpul ${fieldName} trebuie să fie un număr întreg nenegativ (cel mult ${MAX_DELTA_MINOR} bani).`,
      { field: fieldName }
    );
  }
  return value;
}

export function assertValidSourceVersion(sourceVersion: number): number {
  if (
    typeof sourceVersion !== 'number' ||
    !Number.isInteger(sourceVersion) ||
    !Number.isSafeInteger(sourceVersion) ||
    sourceVersion < 1 ||
    sourceVersion > PG_INT4_MAX
  ) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Versiunea sursei trebuie să fie un număr întreg pozitiv valid.',
      { field: 'sourceVersion' }
    );
  }
  return sourceVersion;
}

/**
 * Converts a PostgreSQL `SUM(...)` aggregate (`bigint | number | string | null`) into a safe JS integer
 * using `BigInt` overflow validation against `[Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]`.
 */
export function parseBigIntSumToSafeMinor(
  raw: bigint | number | string | null | undefined,
  label: string
): number {
  if (raw === null || raw === undefined) {
    return 0;
  }

  let big: bigint;
  if (typeof raw === 'bigint') {
    big = raw;
  } else if (typeof raw === 'number') {
    if (!Number.isInteger(raw) || !Number.isSafeInteger(raw)) {
      throw new AppError(
        400,
        ERROR_CODES.VALIDATION_ERROR,
        `Agregatul ${label} nu este un întreg valid.`,
        { field: label }
      );
    }
    big = BigInt(raw);
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!/^-?\d+$/.test(trimmed)) {
      throw new AppError(
        400,
        ERROR_CODES.VALIDATION_ERROR,
        `Agregatul ${label} nu este un întreg valid.`,
        { field: label }
      );
    }
    big = BigInt(trimmed);
  } else {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      `Agregatul ${label} are un tip nesuportat.`,
      { field: label }
    );
  }

  if (big < MIN_SAFE_BIGINT || big > MAX_SAFE_BIGINT) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      `Depășire de precizie BigInt pentru ${label}.`,
      { field: label }
    );
  }

  return Number(big);
}

/**
 * Computes the net additional budget reservation delta for an expense (`E`), accounting for an
 * optional linked issued advance (`A`): `max(E - A, 0)` so `A` is NEVER double-counted in `R`.
 */
export function computeLinkedExpenseNetDeltaMinor(
  expenseTotalMinor: number,
  linkedAdvanceIssuedMinor: number | null | undefined
): number {
  assertValidNonNegativeMinorAmount(expenseTotalMinor, 'expenseTotalMinor');
  if (linkedAdvanceIssuedMinor === null || linkedAdvanceIssuedMinor === undefined) {
    return expenseTotalMinor;
  }
  assertValidNonNegativeMinorAmount(linkedAdvanceIssuedMinor, 'linkedAdvanceIssuedMinor');
  const diff = BigInt(expenseTotalMinor) - BigInt(linkedAdvanceIssuedMinor);
  return diff > 0n ? Number(diff) : 0;
}

function assertNonEmptyId(value: string, fieldName: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (trimmed.length === 0 || trimmed.length > 256) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      `Câmpul ${fieldName} este obligatoriu și trebuie să fie valid.`,
      { field: fieldName }
    );
  }
  return trimmed;
}

export function buildExpenseReserveIdempotencyKey(
  expenseId: string,
  expenseContentVersion: number
): string {
  const id = assertNonEmptyId(expenseId, 'expenseId');
  const version = assertValidSourceVersion(expenseContentVersion);
  return `expense:${id}:v${version}:approve:reserve`;
}

export function buildExpenseReleaseIdempotencyKey(
  expenseId: string,
  expenseContentVersion: number
): string {
  const id = assertNonEmptyId(expenseId, 'expenseId');
  const version = assertValidSourceVersion(expenseContentVersion);
  return `expense:${id}:v${version}:reject:release`;
}

export function buildExpenseSpendIdempotencyKey(
  expenseId: string,
  expenseContentVersion: number
): string {
  const id = assertNonEmptyId(expenseId, 'expenseId');
  const version = assertValidSourceVersion(expenseContentVersion);
  return `expense:${id}:v${version}:pay:spend`;
}

export function buildAdvanceReserveIdempotencyKey(
  advanceId: string,
  advanceVersion: number
): string {
  const id = assertNonEmptyId(advanceId, 'advanceId');
  const version = assertValidSourceVersion(advanceVersion);
  return `advance:${id}:v${version}:approve:reserve`;
}

export function buildAdvanceReleaseIdempotencyKey(
  advanceId: string,
  advanceVersion: number
): string {
  const id = assertNonEmptyId(advanceId, 'advanceId');
  const version = assertValidSourceVersion(advanceVersion);
  return `advance:${id}:v${version}:reject:release`;
}

export function buildAdvanceIssueIdempotencyKey(advanceId: string, advanceVersion: number): string {
  const id = assertNonEmptyId(advanceId, 'advanceId');
  const version = assertValidSourceVersion(advanceVersion);
  return `advance:${id}:v${version}:issue:advance_issue`;
}

export function buildAdvanceFullReturnIdempotencyKey(
  advanceId: string,
  advanceVersion: number
): string {
  const id = assertNonEmptyId(advanceId, 'advanceId');
  const version = assertValidSourceVersion(advanceVersion);
  return `advance:${id}:v${version}:full_return:advance_settle`;
}

function parseIsoDateToUtcMidnight(isoDate: string): Date {
  if (!isValidIsoCalendarDate(isoDate)) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Data de referință trebuie să fie o dată calendaristică validă în formatul YYYY-MM-DD.',
      { field: 'isoDate' }
    );
  }
  return new Date(`${isoDate}T00:00:00.000Z`);
}

// ==============================================================================
// Core Period Lookup, Balance Aggregation & Idempotent Append-Only Posting
// ==============================================================================

/**
 * Finds the configured `ProjectBudget` covering `(projectCode, branch, isoDate)` inclusively
 * (`periodStart <= isoDate <= periodEnd`), or returns `null` (`NOT_CONFIGURED`).
 */
export async function findActiveBudgetForDate(
  tx: BudgetDbClient,
  projectCode: string,
  branch: Branch,
  isoDate: string
): Promise<ActiveProjectBudget | null> {
  const normalizedCode = assertNonEmptyId(projectCode, 'projectCode');
  const targetDate = parseIsoDateToUtcMidnight(isoDate);

  return tx.projectBudget.findFirst({
    where: {
      branch,
      periodStart: { lte: targetDate },
      periodEnd: { gte: targetDate },
      project: { code: normalizedCode },
    },
    include: {
      project: {
        select: { id: true, code: true, name: true, active: true },
      },
    },
    orderBy: [{ periodStart: 'desc' }, { id: 'asc' }],
  });
}

/**
 * Computes the live `B / R / S / A` balance for `budgetId` via PostgreSQL `SUM(...)` aggregates
 * with `BigInt` overflow validation and honest negative `availableMinor` (never clamped to 0).
 */
export async function getBudgetBalanceInTx(
  tx: BudgetDbClient,
  budgetId: string,
  env: Record<string, string | undefined> = process.env
): Promise<BudgetBalanceDto> {
  const normalizedBudgetId = assertNonEmptyId(budgetId, 'budgetId');
  const budget = await tx.projectBudget.findUnique({
    where: { id: normalizedBudgetId },
    select: { id: true, limitMinor: true },
  });
  if (!budget) {
    throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Bugetul nu a fost găsit.');
  }

  const [sums] = await tx.$queryRaw<
    Array<{
      reserved: bigint | number | string | null;
      spent: bigint | number | string | null;
      advance: bigint | number | string | null;
    }>
  >`
    SELECT
      COALESCE(SUM("reservedDeltaMinor"), 0)::bigint AS "reserved",
      COALESCE(SUM("spentDeltaMinor"), 0)::bigint AS "spent",
      COALESCE(SUM("advanceDeltaMinor"), 0)::bigint AS "advance"
    FROM "BudgetEntry"
    WHERE "budgetId" = ${normalizedBudgetId}
  `;

  const reservedMinor = parseBigIntSumToSafeMinor(sums?.reserved, 'reservedMinor');
  const spentMinor = parseBigIntSumToSafeMinor(sums?.spent, 'spentMinor');
  const advanceMinor = parseBigIntSumToSafeMinor(sums?.advance, 'advanceMinor');
  const { BUDGET_WARNING_THRESHOLDS } = getP2FinancialConfig(env);

  return computeBudgetBalance(
    {
      limitMinor: budget.limitMinor,
      reservedMinor,
      spentMinor,
      advanceMinor,
    },
    BUDGET_WARNING_THRESHOLDS
  );
}

/**
 * Appends a single immutable `BudgetEntry` row inside `tx`:
 * - Validates integer minor deltas & `sourceVersion` (rejects floats/overflow with `400 VALIDATION_ERROR`).
 * - Acquires `ProjectBudget` `FOR UPDATE` row lock before writing.
 * - Inserts with `createMany({ skipDuplicates: true })` on unique `idempotencyKey` so duplicate
 *   retries are safe no-ops inside the enclosing PostgreSQL transaction and NEVER double-count.
 * - Returns `{ created, entry, balance }`.
 */
export async function postBudgetEntryIdempotent(
  tx: Prisma.TransactionClient,
  input: PostBudgetEntryInput
): Promise<PostBudgetEntryResult> {
  const budgetId = assertNonEmptyId(input.budgetId, 'budgetId');
  const sourceId = assertNonEmptyId(input.sourceId, 'sourceId');
  const actorId = assertNonEmptyId(input.actorId, 'actorId');
  const idempotencyKey = assertNonEmptyId(input.idempotencyKey, 'idempotencyKey');
  const sourceVersion = assertValidSourceVersion(input.sourceVersion);
  const reservedDeltaMinor = assertValidMinorDelta(
    input.reservedDeltaMinor ?? 0,
    'reservedDeltaMinor'
  );
  const spentDeltaMinor = assertValidMinorDelta(input.spentDeltaMinor ?? 0, 'spentDeltaMinor');
  const advanceDeltaMinor = assertValidMinorDelta(
    input.advanceDeltaMinor ?? 0,
    'advanceDeltaMinor'
  );

  const lockedBudgetId = await lockProjectBudgetRow(tx, budgetId);
  if (!lockedBudgetId) {
    throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Bugetul nu a fost găsit.');
  }

  const inserted = await tx.budgetEntry.createMany({
    data: [
      {
        budgetId: lockedBudgetId,
        sourceType: input.sourceType,
        sourceId,
        sourceVersion,
        kind: input.kind,
        reservedDeltaMinor,
        spentDeltaMinor,
        advanceDeltaMinor,
        idempotencyKey,
        actorId,
      },
    ],
    skipDuplicates: true,
  });

  const entry = await tx.budgetEntry.findUnique({
    where: { idempotencyKey },
  });
  if (!entry) {
    throw new AppError(
      500,
      ERROR_CODES.INTERNAL_ERROR,
      'Nu s-a putut încărca înregistrarea din registrul bugetului.'
    );
  }

  const balance = await getBudgetBalanceInTx(tx, entry.budgetId, input.env);

  return {
    created: inserted.count === 1,
    entry,
    balance,
  };
}

// ==============================================================================
// Internal Active-Bucket Queries (called under ProjectBudget FOR UPDATE lock)
// ==============================================================================

async function getActiveExpenseReservedMinorInTx(
  tx: Prisma.TransactionClient,
  budgetId: string,
  expenseId: string,
  settlementId?: string
): Promise<number> {
  const settlementRef = settlementId ?? expenseId;
  const [row] = await tx.$queryRaw<Array<{ activeReserved: bigint | number | string | null }>>`
    SELECT COALESCE(SUM("reservedDeltaMinor"), 0)::bigint AS "activeReserved"
    FROM "BudgetEntry"
    WHERE "budgetId" = ${budgetId}
      AND (
        ("sourceType" = 'EXPENSE'::"BudgetEntrySourceType" AND "sourceId" = ${expenseId})
        OR ("sourceType" = 'ADVANCE_SETTLEMENT'::"BudgetEntrySourceType" AND "sourceId" IN (${expenseId}, ${settlementRef}))
      )
  `;
  return parseBigIntSumToSafeMinor(row?.activeReserved, 'activeExpenseReservedMinor');
}

async function getActiveAdvanceReservedMinorInTx(
  tx: Prisma.TransactionClient,
  budgetId: string,
  advanceId: string
): Promise<number> {
  const [row] = await tx.$queryRaw<Array<{ activeReserved: bigint | number | string | null }>>`
    SELECT COALESCE(SUM("reservedDeltaMinor"), 0)::bigint AS "activeReserved"
    FROM "BudgetEntry"
    WHERE "budgetId" = ${budgetId}
      AND "sourceType" = 'ADVANCE'::"BudgetEntrySourceType"
      AND "sourceId" = ${advanceId}
  `;
  return parseBigIntSumToSafeMinor(row?.activeReserved, 'activeAdvanceReservedMinor');
}

async function getActiveAdvanceIssuedMinorInTx(
  tx: Prisma.TransactionClient,
  budgetId: string,
  advanceId: string,
  settlementRefs: readonly string[] = []
): Promise<number> {
  const refs = [advanceId, ...settlementRefs].filter((ref) => ref.length > 0);
  const [row] = await tx.$queryRaw<Array<{ activeAdvance: bigint | number | string | null }>>`
    SELECT COALESCE(SUM("advanceDeltaMinor"), 0)::bigint AS "activeAdvance"
    FROM "BudgetEntry"
    WHERE "budgetId" = ${budgetId}
      AND (
        ("sourceType" = 'ADVANCE'::"BudgetEntrySourceType" AND "sourceId" = ${advanceId})
        OR ("sourceType" = 'ADVANCE_SETTLEMENT'::"BudgetEntrySourceType" AND "sourceId" = ANY(${refs}::text[]))
      )
  `;
  return parseBigIntSumToSafeMinor(row?.activeAdvance, 'activeAdvanceIssuedMinor');
}

// ==============================================================================
// High-Level Transactional Helpers (Wave 3 #98 WorkflowHook-ready)
// ==============================================================================

/**
 * Reserves budget on Expense `APPROVED`:
 * - Ordinary expense: `+E` to `R`.
 * - Linked-advance expense: `+max(E - A, 0)` to `R` (never double-counts `A`), binding to
 *   `Advance.budgetId` when configured so `A`, `R`, and `S` settle cleanly on one budget.
 * - Binds `Expense.budgetId` once at first reservation (immutable thereafter).
 * - Returns `status: 'NOT_CONFIGURED'` with zero ledger entries if no budget covers the date.
 */
export async function reserveExpenseBudget(
  tx: Prisma.TransactionClient,
  input: ReserveExpenseBudgetInput
): Promise<ReserveExpenseBudgetResult> {
  const expenseId = assertNonEmptyId(input.expenseId, 'expenseId');
  const actorId = assertNonEmptyId(input.actorId, 'actorId');
  const expenseContentVersion = assertValidSourceVersion(input.expenseContentVersion);
  const expenseTotalMinor = assertValidPositiveMinorAmount(
    input.expenseTotalMinor,
    'expenseTotalMinor'
  );

  let linkedAdvanceIssuedMinor = input.linkedAdvanceIssuedMinor ?? null;
  if (linkedAdvanceIssuedMinor !== null) {
    assertValidPositiveMinorAmount(linkedAdvanceIssuedMinor, 'linkedAdvanceIssuedMinor');
  }

  // Non-locking discovery of candidate budgetId & linked advance state before acquiring canonical locks
  const expenseSnap = await tx.expense.findUnique({
    where: { id: expenseId },
    select: { id: true, budgetId: true },
  });
  const expenseBudgetId: string | null = input.existingBudgetId ?? expenseSnap?.budgetId ?? null;
  let advanceBudgetId: string | null = input.linkedAdvanceBudgetId ?? null;

  if (input.linkedAdvanceId) {
    const advanceSnap = await tx.advance.findUnique({
      where: { id: input.linkedAdvanceId },
      select: { budgetId: true, issuedMinor: true, status: true },
    });
    if (!advanceSnap) {
      throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Avansul asociat nu a fost găsit.');
    }
    if (advanceSnap.status === AdvanceStatus.SETTLED) {
      throw new AppError(
        409,
        P2_ERROR_CODES.ADVANCE_ALREADY_SETTLED,
        'Avansul asociat a fost deja decontat.'
      );
    }
    if (advanceSnap.status !== AdvanceStatus.ISSUED || advanceSnap.issuedMinor === null) {
      throw new AppError(
        409,
        P2_ERROR_CODES.ADVANCE_NOT_ISSUED,
        'Doar avansurile în starea ISSUED pot fi luate în calcul la rezervarea bugetului.'
      );
    }
    if (linkedAdvanceIssuedMinor !== null && linkedAdvanceIssuedMinor !== advanceSnap.issuedMinor) {
      throw new AppError(
        409,
        ERROR_CODES.CONFLICT,
        'Suma emisă a avansului asociat nu coincide cu starea curentă din baza de date.'
      );
    }
    linkedAdvanceIssuedMinor = advanceSnap.issuedMinor;
    if (
      advanceBudgetId !== null &&
      advanceSnap.budgetId !== null &&
      advanceBudgetId !== advanceSnap.budgetId
    ) {
      throw new AppError(
        409,
        ERROR_CODES.CONFLICT,
        'Bugetul asociat avansului nu coincide cu bugetul transmis.'
      );
    }
    advanceBudgetId = advanceBudgetId ?? advanceSnap.budgetId;
  }

  if (expenseBudgetId !== null && advanceBudgetId !== null && expenseBudgetId !== advanceBudgetId) {
    throw new AppError(
      409,
      ERROR_CODES.CONFLICT,
      'Decontul și avansul asociat sunt legate de bugete diferite și nu pot împărți rezervarea.'
    );
  }

  let targetBudgetId: string | null = advanceBudgetId ?? expenseBudgetId;

  if (!targetBudgetId) {
    const activeBudget = await findActiveBudgetForDate(
      tx,
      input.projectCode,
      input.branch,
      input.referenceDateIso
    );
    targetBudgetId = activeBudget?.id ?? null;
  }

  if (!targetBudgetId) {
    return {
      status: P2_NOT_CONFIGURED_STATUS,
      budgetId: null,
      created: false,
      entry: null,
      balance: null,
      reservedDeltaMinor: 0,
    };
  }

  // Acquire locks strictly in P2_CANONICAL_LOCK_ORDER: ProjectBudget -> Advance -> Expense
  const lockedBudgetId = await lockProjectBudgetRow(tx, targetBudgetId);
  if (!lockedBudgetId) {
    throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Bugetul nu a fost găsit.');
  }
  if (input.linkedAdvanceId) {
    await lockAdvanceRow(tx, input.linkedAdvanceId);
  }
  const lockedExpenseId = await lockExpenseRow(tx, expenseId);

  if (lockedExpenseId && input.bindExpenseBudgetId !== false) {
    const currentExpense = await tx.expense.findUnique({
      where: { id: lockedExpenseId },
      select: { budgetId: true },
    });
    if (currentExpense && currentExpense.budgetId === null) {
      await tx.expense.update({
        where: { id: lockedExpenseId },
        data: { budgetId: lockedBudgetId },
      });
    } else if (currentExpense && currentExpense.budgetId !== lockedBudgetId) {
      throw new AppError(
        409,
        ERROR_CODES.CONFLICT,
        'Bugetul asociat decontului este imuabil și nu poate fi schimbat.'
      );
    }
  }

  const netDeltaMinor = computeLinkedExpenseNetDeltaMinor(
    expenseTotalMinor,
    linkedAdvanceIssuedMinor
  );
  if (netDeltaMinor === 0) {
    const balance = await getBudgetBalanceInTx(tx, lockedBudgetId, input.env);
    return {
      status: 'CONFIGURED',
      budgetId: lockedBudgetId,
      created: false,
      entry: null,
      balance,
      reservedDeltaMinor: 0,
    };
  }

  const idempotencyKey = buildExpenseReserveIdempotencyKey(expenseId, expenseContentVersion);
  const posted = await postBudgetEntryIdempotent(tx, {
    budgetId: lockedBudgetId,
    sourceType: BudgetEntrySourceType.EXPENSE,
    sourceId: expenseId,
    sourceVersion: expenseContentVersion,
    kind: BudgetEntryKind.RESERVE,
    reservedDeltaMinor: netDeltaMinor,
    spentDeltaMinor: 0,
    advanceDeltaMinor: 0,
    idempotencyKey,
    actorId,
    env: input.env,
  });

  return {
    status: 'CONFIGURED',
    budgetId: lockedBudgetId,
    created: posted.created,
    entry: posted.entry,
    balance: posted.balance,
    reservedDeltaMinor: netDeltaMinor,
  };
}

/**
 * Releases active expense reservation (`-activeReserved`) on `APPROVED`/`VERIFIED -> REJECTED`
 * against the immutable bound `Expense.budgetId` (even after `periodEnd` has passed).
 * Rejecting an expense with zero active reservation (e.g. from `SUBMITTED` or linked `E <= A`)
 * writes zero ledger entries.
 */
export async function releaseExpenseReservation(
  tx: Prisma.TransactionClient,
  input: ReleaseExpenseReservationInput
): Promise<ReleaseExpenseReservationResult> {
  const expenseId = assertNonEmptyId(input.expenseId, 'expenseId');
  const actorId = assertNonEmptyId(input.actorId, 'actorId');
  const expenseContentVersion = assertValidSourceVersion(input.expenseContentVersion);

  const boundBudgetId =
    input.budgetId ??
    (
      await tx.expense.findUnique({
        where: { id: expenseId },
        select: { budgetId: true },
      })
    )?.budgetId ??
    null;

  if (!boundBudgetId) {
    return {
      status: P2_NOT_CONFIGURED_STATUS,
      budgetId: null,
      created: false,
      entry: null,
      balance: null,
      releasedMinor: 0,
    };
  }

  // Canonical order: ProjectBudget -> Expense
  const lockedBudgetId = await lockProjectBudgetRow(tx, boundBudgetId);
  if (!lockedBudgetId) {
    throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Bugetul nu a fost găsit.');
  }
  await lockExpenseRow(tx, expenseId);

  const idempotencyKey = buildExpenseReleaseIdempotencyKey(expenseId, expenseContentVersion);
  const existing = await tx.budgetEntry.findUnique({ where: { idempotencyKey } });
  if (existing) {
    const balance = await getBudgetBalanceInTx(tx, existing.budgetId, input.env);
    return {
      status: 'CONFIGURED',
      budgetId: existing.budgetId,
      created: false,
      entry: existing,
      balance,
      releasedMinor: -existing.reservedDeltaMinor,
    };
  }

  const activeReserved = await getActiveExpenseReservedMinorInTx(tx, lockedBudgetId, expenseId);
  if (activeReserved <= 0) {
    const balance = await getBudgetBalanceInTx(tx, lockedBudgetId, input.env);
    return {
      status: 'CONFIGURED',
      budgetId: lockedBudgetId,
      created: false,
      entry: null,
      balance,
      releasedMinor: 0,
    };
  }

  const posted = await postBudgetEntryIdempotent(tx, {
    budgetId: lockedBudgetId,
    sourceType: BudgetEntrySourceType.EXPENSE,
    sourceId: expenseId,
    sourceVersion: expenseContentVersion,
    kind: BudgetEntryKind.RELEASE,
    reservedDeltaMinor: -activeReserved,
    spentDeltaMinor: 0,
    advanceDeltaMinor: 0,
    idempotencyKey,
    actorId,
    env: input.env,
  });

  return {
    status: 'CONFIGURED',
    budgetId: lockedBudgetId,
    created: posted.created,
    entry: posted.entry,
    balance: posted.balance,
    releasedMinor: activeReserved,
  };
}

/**
 * Finalizes expenditure on Expense `PAID`:
 * - Ordinary expense: `-R` (active reservation), `+E` to `S`.
 * - Advance-linked expense: `-A` (issued advance), `-max(E - A, 0)` (active additional reservation),
 *   `+E` (gross justified expenditure) to `S`, against the immutable bound `budgetId`.
 */
export async function finalizeExpenseSpend(
  tx: Prisma.TransactionClient,
  input: FinalizeExpenseSpendInput
): Promise<BudgetLedgerOperationResult> {
  const expenseId = assertNonEmptyId(input.expenseId, 'expenseId');
  const actorId = assertNonEmptyId(input.actorId, 'actorId');
  const expenseContentVersion = assertValidSourceVersion(input.expenseContentVersion);
  const expenseTotalMinor = assertValidPositiveMinorAmount(
    input.expenseTotalMinor,
    'expenseTotalMinor'
  );

  if (input.linkedAdvance) {
    assertNonEmptyId(input.linkedAdvance.advanceId, 'linkedAdvance.advanceId');
    assertValidPositiveMinorAmount(input.linkedAdvance.issuedMinor, 'linkedAdvance.issuedMinor');
  }

  const expenseSnap = await tx.expense.findUnique({
    where: { id: expenseId },
    select: { budgetId: true },
  });
  const expenseBudgetId: string | null = input.budgetId ?? expenseSnap?.budgetId ?? null;

  let advanceBudgetId: string | null = input.linkedAdvance?.budgetId ?? null;
  if (input.linkedAdvance) {
    const advanceSnap = await tx.advance.findUnique({
      where: { id: input.linkedAdvance.advanceId },
      select: { budgetId: true },
    });
    if (
      advanceBudgetId !== null &&
      advanceSnap?.budgetId != null &&
      advanceBudgetId !== advanceSnap.budgetId
    ) {
      throw new AppError(
        409,
        ERROR_CODES.CONFLICT,
        'Bugetul asociat avansului nu coincide cu starea curentă din baza de date.'
      );
    }
    advanceBudgetId = advanceBudgetId ?? advanceSnap?.budgetId ?? null;
  }

  if (expenseBudgetId !== null && advanceBudgetId !== null && expenseBudgetId !== advanceBudgetId) {
    throw new AppError(
      409,
      ERROR_CODES.CONFLICT,
      'Decontul și avansul asociat sunt legate de bugete diferite și nu pot fi decontate încrucișat.'
    );
  }

  const boundBudgetId: string | null = advanceBudgetId ?? expenseBudgetId;

  if (!boundBudgetId) {
    return {
      status: P2_NOT_CONFIGURED_STATUS,
      budgetId: null,
      created: false,
      entry: null,
      balance: null,
    };
  }

  // Canonical order: ProjectBudget -> Advance -> Expense
  const lockedBudgetId = await lockProjectBudgetRow(tx, boundBudgetId);
  if (!lockedBudgetId) {
    throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Bugetul nu a fost găsit.');
  }
  if (input.linkedAdvance) {
    await lockAdvanceRow(tx, input.linkedAdvance.advanceId);
  }
  await lockExpenseRow(tx, expenseId);

  const idempotencyKey = buildExpenseSpendIdempotencyKey(expenseId, expenseContentVersion);
  const existing = await tx.budgetEntry.findUnique({ where: { idempotencyKey } });
  if (existing) {
    const balance = await getBudgetBalanceInTx(tx, existing.budgetId, input.env);
    return {
      status: 'CONFIGURED',
      budgetId: existing.budgetId,
      created: false,
      entry: existing,
      balance,
    };
  }

  const settlementId = input.linkedAdvance?.settlementId;
  const activeReserved = await getActiveExpenseReservedMinorInTx(
    tx,
    lockedBudgetId,
    expenseId,
    settlementId
  );
  const reservedDeltaMinor = activeReserved > 0 ? -activeReserved : 0;

  let advanceDeltaMinor = 0;
  if (input.linkedAdvance) {
    const activeAdvance = await getActiveAdvanceIssuedMinorInTx(
      tx,
      lockedBudgetId,
      input.linkedAdvance.advanceId,
      [expenseId, ...(settlementId ? [settlementId] : [])]
    );
    if (activeAdvance > 0) {
      advanceDeltaMinor = -Math.min(activeAdvance, input.linkedAdvance.issuedMinor);
    }
  }

  const posted = await postBudgetEntryIdempotent(tx, {
    budgetId: lockedBudgetId,
    sourceType: input.linkedAdvance
      ? BudgetEntrySourceType.ADVANCE_SETTLEMENT
      : BudgetEntrySourceType.EXPENSE,
    sourceId: input.linkedAdvance ? (settlementId ?? expenseId) : expenseId,
    sourceVersion: expenseContentVersion,
    kind: input.linkedAdvance ? BudgetEntryKind.ADVANCE_SETTLE : BudgetEntryKind.SPEND,
    reservedDeltaMinor,
    spentDeltaMinor: expenseTotalMinor,
    advanceDeltaMinor,
    idempotencyKey,
    actorId,
    env: input.env,
  });

  return {
    status: 'CONFIGURED',
    budgetId: lockedBudgetId,
    created: posted.created,
    entry: posted.entry,
    balance: posted.balance,
  };
}

/**
 * Reserves budget on Advance `APPROVED` (`+requestedMinor` to `R`) and immutably binds
 * `Advance.budgetId` at first reservation.
 */
export async function reserveAdvanceBudget(
  tx: Prisma.TransactionClient,
  input: ReserveAdvanceBudgetInput
): Promise<ReserveAdvanceBudgetResult> {
  const advanceId = assertNonEmptyId(input.advanceId, 'advanceId');
  const actorId = assertNonEmptyId(input.actorId, 'actorId');
  const advanceVersion = assertValidSourceVersion(input.advanceVersion);
  const requestedMinor = assertValidPositiveMinorAmount(input.requestedMinor, 'requestedMinor');

  const advanceSnap = await tx.advance.findUnique({
    where: { id: advanceId },
    select: { id: true, budgetId: true },
  });
  let targetBudgetId: string | null = input.existingBudgetId ?? advanceSnap?.budgetId ?? null;

  if (!targetBudgetId) {
    const activeBudget = await findActiveBudgetForDate(
      tx,
      input.projectCode,
      input.branch,
      input.referenceDateIso
    );
    targetBudgetId = activeBudget?.id ?? null;
  }

  if (!targetBudgetId) {
    return {
      status: P2_NOT_CONFIGURED_STATUS,
      budgetId: null,
      created: false,
      entry: null,
      balance: null,
      reservedDeltaMinor: 0,
    };
  }

  // Canonical order: ProjectBudget -> Advance
  const lockedBudgetId = await lockProjectBudgetRow(tx, targetBudgetId);
  if (!lockedBudgetId) {
    throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Bugetul nu a fost găsit.');
  }
  const lockedAdvanceId = await lockAdvanceRow(tx, advanceId);

  if (lockedAdvanceId && input.bindAdvanceBudgetId !== false) {
    const currentAdvance = await tx.advance.findUnique({
      where: { id: lockedAdvanceId },
      select: { budgetId: true },
    });
    if (currentAdvance && currentAdvance.budgetId === null) {
      await tx.advance.update({
        where: { id: lockedAdvanceId },
        data: { budgetId: lockedBudgetId },
      });
    } else if (currentAdvance && currentAdvance.budgetId !== lockedBudgetId) {
      throw new AppError(
        409,
        ERROR_CODES.CONFLICT,
        'Bugetul asociat avansului este imuabil și nu poate fi schimbat.'
      );
    }
  }

  const idempotencyKey = buildAdvanceReserveIdempotencyKey(advanceId, advanceVersion);
  const posted = await postBudgetEntryIdempotent(tx, {
    budgetId: lockedBudgetId,
    sourceType: BudgetEntrySourceType.ADVANCE,
    sourceId: advanceId,
    sourceVersion: advanceVersion,
    kind: BudgetEntryKind.RESERVE,
    reservedDeltaMinor: requestedMinor,
    spentDeltaMinor: 0,
    advanceDeltaMinor: 0,
    idempotencyKey,
    actorId,
    env: input.env,
  });

  return {
    status: 'CONFIGURED',
    budgetId: lockedBudgetId,
    created: posted.created,
    entry: posted.entry,
    balance: posted.balance,
    reservedDeltaMinor: requestedMinor,
  };
}

/**
 * Releases active advance reservation (`-requestedMinor` from `R`) on `APPROVED -> REJECTED`
 * before issuance against the immutable bound `Advance.budgetId`.
 */
export async function releaseAdvanceReservation(
  tx: Prisma.TransactionClient,
  input: ReleaseAdvanceReservationInput
): Promise<ReleaseAdvanceReservationResult> {
  const advanceId = assertNonEmptyId(input.advanceId, 'advanceId');
  const actorId = assertNonEmptyId(input.actorId, 'actorId');
  const advanceVersion = assertValidSourceVersion(input.advanceVersion);

  const boundBudgetId =
    input.budgetId ??
    (
      await tx.advance.findUnique({
        where: { id: advanceId },
        select: { budgetId: true },
      })
    )?.budgetId ??
    null;

  if (!boundBudgetId) {
    return {
      status: P2_NOT_CONFIGURED_STATUS,
      budgetId: null,
      created: false,
      entry: null,
      balance: null,
      releasedMinor: 0,
    };
  }

  // Canonical order: ProjectBudget -> Advance
  const lockedBudgetId = await lockProjectBudgetRow(tx, boundBudgetId);
  if (!lockedBudgetId) {
    throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Bugetul nu a fost găsit.');
  }
  await lockAdvanceRow(tx, advanceId);

  const idempotencyKey = buildAdvanceReleaseIdempotencyKey(advanceId, advanceVersion);
  const existing = await tx.budgetEntry.findUnique({ where: { idempotencyKey } });
  if (existing) {
    const balance = await getBudgetBalanceInTx(tx, existing.budgetId, input.env);
    return {
      status: 'CONFIGURED',
      budgetId: existing.budgetId,
      created: false,
      entry: existing,
      balance,
      releasedMinor: -existing.reservedDeltaMinor,
    };
  }

  const activeReserved = await getActiveAdvanceReservedMinorInTx(tx, lockedBudgetId, advanceId);
  if (activeReserved <= 0) {
    const balance = await getBudgetBalanceInTx(tx, lockedBudgetId, input.env);
    return {
      status: 'CONFIGURED',
      budgetId: lockedBudgetId,
      created: false,
      entry: null,
      balance,
      releasedMinor: 0,
    };
  }

  const posted = await postBudgetEntryIdempotent(tx, {
    budgetId: lockedBudgetId,
    sourceType: BudgetEntrySourceType.ADVANCE,
    sourceId: advanceId,
    sourceVersion: advanceVersion,
    kind: BudgetEntryKind.RELEASE,
    reservedDeltaMinor: -activeReserved,
    spentDeltaMinor: 0,
    advanceDeltaMinor: 0,
    idempotencyKey,
    actorId,
    env: input.env,
  });

  return {
    status: 'CONFIGURED',
    budgetId: lockedBudgetId,
    created: posted.created,
    entry: posted.entry,
    balance: posted.balance,
    releasedMinor: activeReserved,
  };
}

/**
 * Transitions advance obligation from `R` to `A` on `APPROVED -> ISSUED`
 * (`reservedDeltaMinor = -issuedMinor`, `advanceDeltaMinor = +issuedMinor`).
 */
export async function issueAdvanceBudget(
  tx: Prisma.TransactionClient,
  input: IssueAdvanceBudgetInput
): Promise<BudgetLedgerOperationResult> {
  const advanceId = assertNonEmptyId(input.advanceId, 'advanceId');
  const actorId = assertNonEmptyId(input.actorId, 'actorId');
  const advanceVersion = assertValidSourceVersion(input.advanceVersion);
  const issuedMinor = assertValidPositiveMinorAmount(input.issuedMinor, 'issuedMinor');

  const boundBudgetId =
    input.budgetId ??
    (
      await tx.advance.findUnique({
        where: { id: advanceId },
        select: { budgetId: true },
      })
    )?.budgetId ??
    null;

  if (!boundBudgetId) {
    return {
      status: P2_NOT_CONFIGURED_STATUS,
      budgetId: null,
      created: false,
      entry: null,
      balance: null,
    };
  }

  // Canonical order: ProjectBudget -> Advance
  const lockedBudgetId = await lockProjectBudgetRow(tx, boundBudgetId);
  if (!lockedBudgetId) {
    throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Bugetul nu a fost găsit.');
  }
  await lockAdvanceRow(tx, advanceId);

  const idempotencyKey = buildAdvanceIssueIdempotencyKey(advanceId, advanceVersion);
  const existing = await tx.budgetEntry.findUnique({ where: { idempotencyKey } });
  if (existing) {
    const balance = await getBudgetBalanceInTx(tx, existing.budgetId, input.env);
    return {
      status: 'CONFIGURED',
      budgetId: existing.budgetId,
      created: false,
      entry: existing,
      balance,
    };
  }

  const activeReserved = await getActiveAdvanceReservedMinorInTx(tx, lockedBudgetId, advanceId);
  const reservedRelease = activeReserved > 0 ? Math.min(activeReserved, issuedMinor) : 0;

  const posted = await postBudgetEntryIdempotent(tx, {
    budgetId: lockedBudgetId,
    sourceType: BudgetEntrySourceType.ADVANCE,
    sourceId: advanceId,
    sourceVersion: advanceVersion,
    kind: BudgetEntryKind.ADVANCE_ISSUE,
    reservedDeltaMinor: -reservedRelease,
    spentDeltaMinor: 0,
    advanceDeltaMinor: issuedMinor,
    idempotencyKey,
    actorId,
    env: input.env,
  });

  return {
    status: 'CONFIGURED',
    budgetId: lockedBudgetId,
    created: posted.created,
    entry: posted.entry,
    balance: posted.balance,
  };
}

/**
 * Scenario 4 (`FULL_RETURN_WITHOUT_EXPENSE`): clears unsettled advance (`-issuedMinor` from `A`),
 * leaving `R` and `S` completely unchanged against the immutable bound `Advance.budgetId`.
 */
export async function fullReturnAdvanceBudget(
  tx: Prisma.TransactionClient,
  input: FullReturnAdvanceBudgetInput
): Promise<FullReturnAdvanceBudgetResult> {
  const advanceId = assertNonEmptyId(input.advanceId, 'advanceId');
  const actorId = assertNonEmptyId(input.actorId, 'actorId');
  const advanceVersion = assertValidSourceVersion(input.advanceVersion);
  const issuedMinor = assertValidPositiveMinorAmount(input.issuedMinor, 'issuedMinor');

  const boundBudgetId =
    input.budgetId ??
    (
      await tx.advance.findUnique({
        where: { id: advanceId },
        select: { budgetId: true },
      })
    )?.budgetId ??
    null;

  if (!boundBudgetId) {
    return {
      status: P2_NOT_CONFIGURED_STATUS,
      budgetId: null,
      created: false,
      entry: null,
      balance: null,
      returnedMinor: 0,
    };
  }

  // Canonical order: ProjectBudget -> Advance
  const lockedBudgetId = await lockProjectBudgetRow(tx, boundBudgetId);
  if (!lockedBudgetId) {
    throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Bugetul nu a fost găsit.');
  }
  await lockAdvanceRow(tx, advanceId);

  const idempotencyKey = buildAdvanceFullReturnIdempotencyKey(advanceId, advanceVersion);
  const existing = await tx.budgetEntry.findUnique({ where: { idempotencyKey } });
  if (existing) {
    const balance = await getBudgetBalanceInTx(tx, existing.budgetId, input.env);
    return {
      status: 'CONFIGURED',
      budgetId: existing.budgetId,
      created: false,
      entry: existing,
      balance,
      returnedMinor: -existing.advanceDeltaMinor,
    };
  }

  const settlementRef = input.settlementId ?? advanceId;
  const activeAdvance = await getActiveAdvanceIssuedMinorInTx(tx, lockedBudgetId, advanceId, [
    settlementRef,
  ]);
  if (activeAdvance <= 0) {
    const balance = await getBudgetBalanceInTx(tx, lockedBudgetId, input.env);
    return {
      status: 'CONFIGURED',
      budgetId: lockedBudgetId,
      created: false,
      entry: null,
      balance,
      returnedMinor: 0,
    };
  }

  const returnDelta = Math.min(activeAdvance, issuedMinor);
  const posted = await postBudgetEntryIdempotent(tx, {
    budgetId: lockedBudgetId,
    sourceType: BudgetEntrySourceType.ADVANCE_SETTLEMENT,
    sourceId: settlementRef,
    sourceVersion: advanceVersion,
    kind: BudgetEntryKind.ADVANCE_SETTLE,
    reservedDeltaMinor: 0,
    spentDeltaMinor: 0,
    advanceDeltaMinor: -returnDelta,
    idempotencyKey,
    actorId,
    env: input.env,
  });

  return {
    status: 'CONFIGURED',
    budgetId: lockedBudgetId,
    created: posted.created,
    entry: posted.entry,
    balance: posted.balance,
    returnedMinor: returnDelta,
  };
}

// ==============================================================================
// Scoped Paginated Read Service (`GET /api/budgets/:id/entries`)
// ==============================================================================

export interface ListBudgetEntriesOptions {
  readonly db?: PrismaClient;
  readonly env?: Record<string, string | undefined>;
}

/**
 * Lists paginated append-only `BudgetEntryDto[]` for a single `ProjectBudget`, ordered by
 * `createdAt desc, id desc`.
 * - Requires `PROJECT_BUDGETS_ENABLED=true`.
 * - Denies `VOLUNTAR` (and other roles without budget read access) with `403 FORBIDDEN`
 *   before checking budget existence.
 * - Denies out-of-scope staff with `404 RESOURCE_NOT_FOUND` (zero cross-branch existence leak).
 */
export async function listBudgetEntries(
  viewer: AuthenticatedViewer,
  budgetId: string,
  query: BudgetEntriesQuery,
  options: ListBudgetEntriesOptions = {}
): Promise<BudgetEntriesPageDto> {
  const db = options.db ?? prisma;
  assertFeatureEnabled('PROJECT_BUDGETS_ENABLED', options.env);

  // Deny VOLUNTAR / non-budget roles BEFORE querying DB so budget existence is never leaked
  if (getVisibleBudgetBranches(viewer).length === 0) {
    throw new AppError(
      403,
      ERROR_CODES.FORBIDDEN,
      'Vizualizarea bugetelor este permisă doar rolurilor FINANCIAR, COORDONATOR_FILIALA sau ADMIN.'
    );
  }

  const normalizedBudgetId = assertNonEmptyId(budgetId, 'budgetId');
  const budget = await db.projectBudget.findUnique({
    where: { id: normalizedBudgetId },
    select: { id: true, branch: true },
  });
  if (!budget) {
    throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
  }

  assertCanViewBudget(viewer, budget.branch);

  const where: Prisma.BudgetEntryWhereInput = {
    budgetId: budget.id,
    ...(query.kind !== undefined ? { kind: query.kind } : {}),
    ...(query.sourceType !== undefined ? { sourceType: query.sourceType } : {}),
  };

  const [total, rows] = await db.$transaction(
    [
      db.budgetEntry.count({ where }),
      db.budgetEntry.findMany({
        where,
        include: {
          actor: { select: { id: true, name: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
    ],
    { isolationLevel: 'RepeatableRead' }
  );

  return {
    budgetId: budget.id,
    entries: rows.map(toBudgetEntryDto),
    total,
    page: query.page,
    pageSize: query.pageSize,
  };
}
