/**
 * P2 Budget Management Service (#19 / P2-03, ADR-0005).
 *
 * Implements:
 * - Persistent `Project` catalog reads (`GET /api/projects`)
 * - Scoped `ProjectBudget` list, detail, and national/multi-branch consolidated rollups
 * - `FINANCIAR`-only `ProjectBudget` create & patch with canonical row-locking order
 *   (`Project` -> `ProjectBudget` `FOR UPDATE`), optimistic locking (`version`),
 *   downward-limit commitment warning guard (`409 ALLOCATION_REDUCTION_REASON_REQUIRED`),
 *   append-only `BudgetAllocationEvent`, atomic `AuditLog` (`E14`), and deterministic
 *   `E02` overlap mapping (`409 BUDGET_PERIOD_OVERLAP`, zero deadlocks).
 */

import { Prisma, Role, type Branch, type PrismaClient } from '@prisma/client';
import { mapG1ConstraintError } from '@/infrastructure/db/constraint-errors';
import { prisma } from '@/infrastructure/db/prisma';
import { auditService, type AuditService } from '@/modules/audit/audit.service';
import { ALL_BRANCHES, resolveRoleScope } from '@/modules/auth/branch-scope';
import {
  assertCanListBudgets,
  assertCanManageBudget,
  assertCanViewBudget,
  getVisibleBudgetBranches,
} from '@/modules/auth/rbac';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import { AppError, ERROR_CODES, P2_ERROR_CODES } from '@/shared/contracts/errors';
import { assertFeatureEnabled, getP2FinancialConfig } from '@/shared/contracts/feature-flags';
import {
  P2_NOT_CONFIGURED_STATUS,
  type P2BudgetLookupStatus,
} from '@/shared/contracts/p2-contracts';
import { toBudgetDto, type BudgetDto, type BudgetSummaryDto } from '@/shared/dto/budget-dto';
import {
  BudgetIdParamsSchema,
  parseBudgetCreateInput,
  parseBudgetPatchInput,
  type BudgetListQuery,
} from '@/shared/validation/p2-budget-schemas';
import {
  consolidateBudgetsForViewer,
  consolidateProjectBudgets,
} from './budget-consolidation.service';

export interface ProjectDto {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly active: boolean;
  readonly createdAt: string;
}

export interface ProjectSource {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly active: boolean;
  readonly createdAt: Date;
}

export function toProjectDto(project: ProjectSource): ProjectDto {
  return {
    id: project.id,
    code: project.code,
    name: project.name,
    active: project.active,
    createdAt: project.createdAt.toISOString(),
  };
}

export interface BudgetBalanceAggregates {
  readonly reservedMinor: number;
  readonly spentMinor: number;
  readonly advanceMinor: number;
}

export interface BudgetBalanceReader {
  getBalances(
    budgetIds: readonly string[],
    tx?: Prisma.TransactionClient
  ): Promise<ReadonlyMap<string, BudgetBalanceAggregates>>;
}

export interface BudgetListResult {
  readonly status: P2BudgetLookupStatus;
  readonly budgets: readonly BudgetDto[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly summary?: BudgetSummaryDto;
  readonly consolidated?: readonly BudgetSummaryDto[];
}

export interface BudgetServiceOptions {
  readonly db?: PrismaClient;
  readonly audit?: AuditService;
  readonly balanceReader?: BudgetBalanceReader;
  readonly env?: Record<string, string | undefined>;
}

const ZERO_AGGREGATES: BudgetBalanceAggregates = {
  reservedMinor: 0,
  spentMinor: 0,
  advanceMinor: 0,
};

const BUDGET_LIST_INCLUDE = {
  project: {
    select: {
      id: true,
      code: true,
      name: true,
      active: true,
    },
  },
} satisfies Prisma.ProjectBudgetInclude;

const BUDGET_DETAIL_INCLUDE = {
  project: {
    select: {
      id: true,
      code: true,
      name: true,
      active: true,
    },
  },
  allocationEvents: {
    orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
    include: {
      actor: {
        select: {
          id: true,
          name: true,
        },
      },
    },
  },
} satisfies Prisma.ProjectBudgetInclude;

interface RawBalanceAggregateRow {
  readonly budgetId: string;
  readonly reservedMinor: bigint | number | string | null;
  readonly spentMinor: bigint | number | string | null;
  readonly advanceMinor: bigint | number | string | null;
}

interface LockedProjectRow {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly active: boolean;
}

interface LockedBudgetRow {
  readonly id: string;
  readonly projectId: string;
  readonly branch: Branch;
  readonly periodStart: Date;
  readonly periodEnd: Date;
  readonly limitMinor: number;
  readonly authorizationRef: string | null;
  readonly version: number;
}

function toSafeAggregateNumber(value: bigint | number | string | null, label: string): number {
  if (value === null || value === undefined) {
    return 0;
  }
  const big = typeof value === 'bigint' ? value : BigInt(value);
  if (big < BigInt(Number.MIN_SAFE_INTEGER) || big > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError(`Budget aggregate overflow in ${label}`);
  }
  return Number(big);
}

function toIsoDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function parseIsoDateOnlyStrict(isoDate: string): Date {
  const parsed = new Date(`${isoDate}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== isoDate) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      `Dată calendaristică invalidă: ${isoDate}`
    );
  }
  return parsed;
}

function parseBudgetIdOrNotFound(rawId: string): string {
  const parsed = BudgetIdParamsSchema.safeParse({ id: rawId });
  if (!parsed.success) {
    throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
  }
  return parsed.data.id;
}

function isValidBranchValue(value: unknown): value is Branch {
  return typeof value === 'string' && ALL_BRANCHES.includes(value as Branch);
}

/**
 * Verifies that the viewer holds an authorized `FINANCIAR` role grant before reading/validating
 * mutating budget payloads (`ADMIN`, `COORDONATOR_FILIALA`, `VOLUNTAR` -> `403 FORBIDDEN`).
 */
export function assertHasBudgetManageRole(viewer: AuthenticatedViewer): readonly Branch[] {
  const scope = resolveRoleScope(viewer, Role.FINANCIAR);
  if (!scope.hasRole || scope.allowedBranches.length === 0) {
    throw new AppError(
      403,
      ERROR_CODES.FORBIDDEN,
      'Crearea sau modificarea bugetelor este permisă exclusiv pentru rolul FINANCIAR în scope.'
    );
  }
  return scope.allowedBranches;
}

/**
 * Default PostgreSQL `BudgetEntry` aggregate reader using exact `BIGINT` sums (never float).
 */
export class PrismaBudgetBalanceReader implements BudgetBalanceReader {
  private readonly db: PrismaClient;

  constructor(db: PrismaClient = prisma) {
    this.db = db;
  }

  async getBalances(
    budgetIds: readonly string[],
    tx?: Prisma.TransactionClient
  ): Promise<ReadonlyMap<string, BudgetBalanceAggregates>> {
    const result = new Map<string, BudgetBalanceAggregates>();
    if (budgetIds.length === 0) {
      return result;
    }

    const uniqueIds = [...new Set(budgetIds)];
    const client = tx ?? this.db;
    const rows = await client.$queryRaw<RawBalanceAggregateRow[]>`
      SELECT
        "budgetId",
        COALESCE(SUM("reservedDeltaMinor"), 0)::bigint AS "reservedMinor",
        COALESCE(SUM("spentDeltaMinor"), 0)::bigint AS "spentMinor",
        COALESCE(SUM("advanceDeltaMinor"), 0)::bigint AS "advanceMinor"
      FROM "BudgetEntry"
      WHERE "budgetId" IN (${Prisma.join(uniqueIds)})
      GROUP BY "budgetId"
    `;

    for (const row of rows) {
      result.set(row.budgetId, {
        reservedMinor: toSafeAggregateNumber(row.reservedMinor, 'reservedMinor'),
        spentMinor: toSafeAggregateNumber(row.spentMinor, 'spentMinor'),
        advanceMinor: toSafeAggregateNumber(row.advanceMinor, 'advanceMinor'),
      });
    }

    return result;
  }
}

export class BudgetService {
  private readonly db: PrismaClient;
  private readonly audit: AuditService;
  private readonly balanceReader: BudgetBalanceReader;
  private readonly env?: Record<string, string | undefined>;

  constructor(options: BudgetServiceOptions = {}) {
    this.db = options.db ?? prisma;
    this.audit = options.audit ?? auditService;
    this.balanceReader = options.balanceReader ?? new PrismaBudgetBalanceReader(this.db);
    this.env = options.env;
  }

  private getThresholds(): readonly number[] {
    return getP2FinancialConfig(this.env ?? process.env).BUDGET_WARNING_THRESHOLDS;
  }

  private assertEnabled(): void {
    assertFeatureEnabled('PROJECT_BUDGETS_ENABLED', this.env ?? process.env);
  }

  /**
   * Lists persistent `Project` catalog rows ordered by `code` ascending.
   * Defaults to active projects only unless `includeInactive` is `true`.
   */
  async listProjects(
    options: { readonly includeInactive?: boolean } = {}
  ): Promise<readonly ProjectDto[]> {
    this.assertEnabled();
    const rows = await this.db.project.findMany({
      where: options.includeInactive ? {} : { active: true },
      orderBy: [{ code: 'asc' }],
    });
    return rows.map(toProjectDto);
  }

  /**
   * Lists scoped `ProjectBudget` records with live `B/R/S/A` balances from `BudgetEntry`.
   *
   * - Enforces `assertCanListBudgets` (`VOLUNTAR` -> `403 FORBIDDEN`, out-of-scope branch ->
   *   `403 BRANCH_NOT_ALLOWED`).
   * - When `projectCode` is queried and no matching budget exists in scope, returns explicit
   *   `status: 'NOT_CONFIGURED'` with `summary.balance = null` (never `0 RON`).
   * - When `includeConsolidated=true`, returns `consolidated` aggregated strictly across
   *   authorized branch allocations in viewer scope (never invents a shared national pool).
   */
  async list(viewer: AuthenticatedViewer, query: BudgetListQuery): Promise<BudgetListResult> {
    this.assertEnabled();
    const allowedBranches = assertCanListBudgets(viewer, query.branch);
    const filterDate = query.date ? parseIsoDateOnlyStrict(query.date) : null;
    const thresholds = this.getThresholds();

    const where: Prisma.ProjectBudgetWhereInput = {
      branch: { in: [...allowedBranches] },
      ...(query.projectCode ? { project: { code: query.projectCode } } : {}),
      ...(filterDate
        ? {
            periodStart: { lte: filterDate },
            periodEnd: { gte: filterDate },
          }
        : {}),
    };

    const orderBy: Prisma.ProjectBudgetOrderByWithRelationInput[] = [
      { project: { code: 'asc' } },
      { branch: 'asc' },
      { periodStart: 'asc' },
      { id: 'asc' },
    ];

    const needsFullRollup = Boolean(query.includeConsolidated || query.projectCode);

    return this.db.$transaction(
      async (tx) => {
        if (needsFullRollup) {
          const [allRows, projectMeta] = await Promise.all([
            tx.projectBudget.findMany({
              where,
              include: BUDGET_LIST_INCLUDE,
              orderBy,
            }),
            query.projectCode
              ? tx.project.findUnique({
                  where: { code: query.projectCode },
                  select: { id: true, code: true, name: true },
                })
              : Promise.resolve(null),
          ]);

          const balances = await this.balanceReader.getBalances(
            allRows.map((row) => row.id),
            tx
          );
          const allDtos = allRows.map((row) =>
            toBudgetDto(row, balances.get(row.id) ?? ZERO_AGGREGATES, thresholds)
          );

          const startIndex = (query.page - 1) * query.pageSize;
          const pageBudgets = allDtos.slice(startIndex, startIndex + query.pageSize);
          const total = allDtos.length;
          const status: P2BudgetLookupStatus = total > 0 ? 'CONFIGURED' : P2_NOT_CONFIGURED_STATUS;

          const summary = query.projectCode
            ? consolidateProjectBudgets({
                projectCode: query.projectCode,
                budgets: allDtos,
                allowedBranches,
                requestedBranch: query.branch,
                projectMeta: projectMeta
                  ? { id: projectMeta.id, code: projectMeta.code, name: projectMeta.name }
                  : null,
                thresholds,
              })
            : undefined;

          const consolidated = query.includeConsolidated
            ? consolidateBudgetsForViewer(viewer, allDtos, {
                requestedBranch: query.branch,
                projectCode: query.projectCode,
                projectMeta: projectMeta
                  ? { id: projectMeta.id, code: projectMeta.code, name: projectMeta.name }
                  : null,
                thresholds,
              })
            : undefined;

          return {
            status,
            budgets: pageBudgets,
            total,
            page: query.page,
            pageSize: query.pageSize,
            ...(summary ? { summary } : {}),
            ...(consolidated ? { consolidated } : {}),
          };
        }

        const [total, pageRows] = await Promise.all([
          tx.projectBudget.count({ where }),
          tx.projectBudget.findMany({
            where,
            include: BUDGET_LIST_INCLUDE,
            orderBy,
            skip: (query.page - 1) * query.pageSize,
            take: query.pageSize,
          }),
        ]);

        const balances = await this.balanceReader.getBalances(
          pageRows.map((row) => row.id),
          tx
        );
        const budgets = pageRows.map((row) =>
          toBudgetDto(row, balances.get(row.id) ?? ZERO_AGGREGATES, thresholds)
        );

        return {
          status: total > 0 ? 'CONFIGURED' : P2_NOT_CONFIGURED_STATUS,
          budgets,
          total,
          page: query.page,
          pageSize: query.pageSize,
        };
      },
      { isolationLevel: 'RepeatableRead' }
    );
  }

  /**
   * Returns a single scoped `BudgetDto` with live `B/R/S/A` balance and `allocationEvents`.
   * Denies `VOLUNTAR` with `403 FORBIDDEN` and missing/out-of-scope budgets with `404 RESOURCE_NOT_FOUND`.
   */
  async get(viewer: AuthenticatedViewer, rawId: string): Promise<BudgetDto> {
    this.assertEnabled();
    const visibleBranches = getVisibleBudgetBranches(viewer);
    if (visibleBranches.length === 0) {
      throw new AppError(
        403,
        ERROR_CODES.FORBIDDEN,
        'Vizualizarea bugetelor este permisă doar rolurilor FINANCIAR, COORDONATOR_FILIALA sau ADMIN.'
      );
    }

    const id = parseBudgetIdOrNotFound(rawId);
    const budget = await this.db.projectBudget.findUnique({
      where: { id },
      include: BUDGET_DETAIL_INCLUDE,
    });
    if (!budget) {
      throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
    }

    assertCanViewBudget(viewer, budget.branch);

    const balances = await this.balanceReader.getBalances([budget.id]);
    return toBudgetDto(budget, balances.get(budget.id) ?? ZERO_AGGREGATES, this.getThresholds());
  }

  /**
   * Creates a new `ProjectBudget` allocation (`FINANCIAR` in branch scope ONLY).
   *
   * Inside ONE `prisma.$transaction`:
   * 1. Locks parent `Project` row (`FOR UPDATE`, canonical lock order)
   * 2. Creates `ProjectBudget` (mapping E02 overlap -> `409 BUDGET_PERIOD_OVERLAP`)
   * 3. Appends `BudgetAllocationEvent`
   * 4. Writes atomic `AuditLog` (`budget.created`)
   */
  async create(viewer: AuthenticatedViewer, rawInput: unknown): Promise<BudgetDto> {
    this.assertEnabled();
    assertHasBudgetManageRole(viewer);

    // Enforce E15 branch scope before Zod payload validation when a valid Branch enum is provided.
    if (rawInput && typeof rawInput === 'object' && 'branch' in rawInput) {
      const candidateBranch = (rawInput as { branch?: unknown }).branch;
      if (isValidBranchValue(candidateBranch)) {
        assertCanManageBudget(viewer, candidateBranch);
      }
    }

    const input = parseBudgetCreateInput(rawInput);
    assertCanManageBudget(viewer, input.branch);

    const periodStart = parseIsoDateOnlyStrict(input.periodStart);
    const periodEnd = parseIsoDateOnlyStrict(input.periodEnd);
    if (periodStart.getTime() > periodEnd.getTime()) {
      throw new AppError(
        400,
        ERROR_CODES.VALIDATION_ERROR,
        'Data de final a perioadei trebuie să fie >= data de început.'
      );
    }

    const authorizationRef = input.authorizationRef ?? null;
    const thresholds = this.getThresholds();

    try {
      return await this.db.$transaction(async (tx) => {
        // Canonical lock order (P2_CANONICAL_LOCK_ORDER): lock parent Project row FIRST.
        const lockedProjects = await tx.$queryRaw<LockedProjectRow[]>`
          SELECT "id", "code", "name", "active"
          FROM "Project"
          WHERE "code" = ${input.projectCode}
          FOR UPDATE
        `;
        const project = lockedProjects[0];
        if (!project) {
          throw new AppError(
            404,
            ERROR_CODES.RESOURCE_NOT_FOUND,
            'Proiectul specificat nu există în catalog.'
          );
        }

        const created = await tx.projectBudget.create({
          data: {
            projectId: project.id,
            branch: input.branch,
            periodStart,
            periodEnd,
            limitMinor: input.limitMinor,
            authorizationRef,
            createdById: viewer.id,
          },
        });

        const allocationEvent = await tx.budgetAllocationEvent.create({
          data: {
            budgetId: created.id,
            previousLimitMinor: null,
            newLimitMinor: created.limitMinor,
            reason: input.reason,
            authorizationRef,
            actorId: viewer.id,
          },
          include: {
            actor: {
              select: {
                id: true,
                name: true,
              },
            },
          },
        });

        await this.audit.log(tx, {
          actorId: viewer.id,
          action: 'budget.created',
          entity: 'ProjectBudget',
          entityId: created.id,
          details: {
            projectId: project.id,
            projectCode: project.code,
            branch: created.branch,
            periodStart: input.periodStart,
            periodEnd: input.periodEnd,
            limitMinor: created.limitMinor,
            reason: input.reason,
            authorizationRef,
            version: created.version,
          },
        });

        return toBudgetDto(
          {
            ...created,
            project,
            allocationEvents: [allocationEvent],
          },
          ZERO_AGGREGATES,
          thresholds
        );
      });
    } catch (err) {
      throw mapG1ConstraintError(err);
    }
  }

  /**
   * Updates an existing `ProjectBudget` (`FINANCIAR` in branch scope ONLY; out-of-scope -> `404`).
   *
   * Inside ONE `prisma.$transaction`:
   * 1. Locks parent `Project` THEN `ProjectBudget` (`FOR UPDATE`, canonical lock order)
   * 2. Verifies optimistic `version` (`409 CONFLICT`)
   * 3. Computes live `R + S + A` from `BudgetEntry`; if `new limitMinor < R + S + A` and
   *    `confirmBelowCommitments !== true`, throws `409 ALLOCATION_REDUCTION_REASON_REQUIRED`
   * 4. Updates `ProjectBudget` (incrementing `version`), appends `BudgetAllocationEvent`,
   *    writes atomic `AuditLog` (`budget.updated`), and maps E02 overlap -> `409 BUDGET_PERIOD_OVERLAP`.
   */
  async update(viewer: AuthenticatedViewer, rawId: string, rawInput: unknown): Promise<BudgetDto> {
    this.assertEnabled();
    assertHasBudgetManageRole(viewer);

    const id = parseBudgetIdOrNotFound(rawId);

    // Pre-check resource existence & branch scope BEFORE Zod validation (Requirement 1).
    const existingPreview = await this.db.projectBudget.findUnique({
      where: { id },
      select: { id: true, projectId: true, branch: true },
    });
    if (!existingPreview) {
      throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
    }
    assertCanManageBudget(viewer, existingPreview.branch, { isExistingResource: true });

    const input = parseBudgetPatchInput(rawInput);
    const parsedStart =
      input.periodStart !== undefined ? parseIsoDateOnlyStrict(input.periodStart) : undefined;
    const parsedEnd =
      input.periodEnd !== undefined ? parseIsoDateOnlyStrict(input.periodEnd) : undefined;
    const thresholds = this.getThresholds();

    try {
      return await this.db.$transaction(async (tx) => {
        // Canonical lock order (P2_CANONICAL_LOCK_ORDER): lock Project FIRST, then ProjectBudget.
        await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id"
          FROM "Project"
          WHERE "id" = ${existingPreview.projectId}
          FOR UPDATE
        `;

        const lockedBudgets = await tx.$queryRaw<LockedBudgetRow[]>`
          SELECT "id", "projectId", "branch", "periodStart", "periodEnd", "limitMinor", "authorizationRef", "version"
          FROM "ProjectBudget"
          WHERE "id" = ${id}
          FOR UPDATE
        `;
        const locked = lockedBudgets[0];
        if (!locked) {
          throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
        }

        // Re-verify scope under lock against TOCTOU.
        assertCanManageBudget(viewer, locked.branch, { isExistingResource: true });

        if (locked.version !== input.version) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Bugetul a fost modificat între timp. Reîncarcă datele și încearcă din nou.'
          );
        }

        const nextPeriodStart = parsedStart ?? locked.periodStart;
        const nextPeriodEnd = parsedEnd ?? locked.periodEnd;
        if (nextPeriodStart.getTime() > nextPeriodEnd.getTime()) {
          throw new AppError(
            400,
            ERROR_CODES.VALIDATION_ERROR,
            'Data de final a perioadei trebuie să fie >= data de început.'
          );
        }

        const balances = await this.balanceReader.getBalances([locked.id], tx);
        const aggregates = balances.get(locked.id) ?? ZERO_AGGREGATES;
        const committedTotal =
          BigInt(aggregates.reservedMinor) +
          BigInt(aggregates.spentMinor) +
          BigInt(aggregates.advanceMinor);

        const isBelowCommitments =
          input.limitMinor !== undefined && BigInt(input.limitMinor) < committedTotal;
        if (isBelowCommitments && input.confirmBelowCommitments !== true) {
          throw new AppError(
            409,
            P2_ERROR_CODES.ALLOCATION_REDUCTION_REASON_REQUIRED,
            'Noua limită a bugetului este sub obligațiile active (R + S + A). Confirmă reducerea cu confirmBelowCommitments: true.',
            {
              requestedLimitMinor: input.limitMinor,
              committedTotalMinor: toSafeAggregateNumber(committedTotal, 'committedTotalMinor'),
              reservedMinor: aggregates.reservedMinor,
              spentMinor: aggregates.spentMinor,
              advanceMinor: aggregates.advanceMinor,
            }
          );
        }

        const updated = await tx.projectBudget.update({
          where: { id: locked.id },
          data: {
            ...(parsedStart !== undefined ? { periodStart: parsedStart } : {}),
            ...(parsedEnd !== undefined ? { periodEnd: parsedEnd } : {}),
            ...(input.limitMinor !== undefined ? { limitMinor: input.limitMinor } : {}),
            ...(input.authorizationRef !== undefined
              ? { authorizationRef: input.authorizationRef }
              : {}),
            version: { increment: 1 },
          },
          include: BUDGET_LIST_INCLUDE,
        });

        const eventAuthRef = input.authorizationRef ?? null;

        await tx.budgetAllocationEvent.create({
          data: {
            budgetId: updated.id,
            previousLimitMinor: locked.limitMinor,
            newLimitMinor: updated.limitMinor,
            reason: input.reason,
            authorizationRef: eventAuthRef,
            actorId: viewer.id,
          },
        });

        await this.audit.log(tx, {
          actorId: viewer.id,
          action: 'budget.updated',
          entity: 'ProjectBudget',
          entityId: updated.id,
          details: {
            projectId: updated.projectId,
            projectCode: updated.project.code,
            branch: updated.branch,
            previousLimitMinor: locked.limitMinor,
            newLimitMinor: updated.limitMinor,
            previousPeriodStart: toIsoDateOnly(locked.periodStart),
            previousPeriodEnd: toIsoDateOnly(locked.periodEnd),
            newPeriodStart: toIsoDateOnly(updated.periodStart),
            newPeriodEnd: toIsoDateOnly(updated.periodEnd),
            reason: input.reason,
            authorizationRef: eventAuthRef,
            belowCommitmentsConfirmed: isBelowCommitments
              ? Boolean(input.confirmBelowCommitments)
              : false,
            previousVersion: locked.version,
            version: updated.version,
          },
        });

        const refreshed = await tx.projectBudget.findUniqueOrThrow({
          where: { id: updated.id },
          include: BUDGET_DETAIL_INCLUDE,
        });

        return toBudgetDto(refreshed, aggregates, thresholds);
      });
    } catch (err) {
      throw mapG1ConstraintError(err);
    }
  }
}

export const budgetService = new BudgetService();
