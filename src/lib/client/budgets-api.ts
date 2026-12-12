/**
 * Budget read/write client (#24 / P2-08).
 *
 * The DTO types below follow the field names listed in #95 (P2-02) and ADR-0005. They are local
 * only until #95 publishes `src/shared/dto/budget-dto.ts`; after that they become re-exports.
 * CSRF tokens stay in memory: nothing is written to localStorage or sessionStorage.
 */

import { StaffApiClient } from '@/components/expense-detail/staff-api';
import type { BranchCode } from './types';

export interface BudgetTotals {
  readonly limitMinor: number;
  readonly reservedMinor: number;
  readonly spentMinor: number;
  readonly advanceMinor: number;
  /** `B - R - S - A`; negative when overspent, never clamped. */
  readonly availableMinor: number;
}

export interface BudgetProject {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly active: boolean;
}

export interface BudgetSummary extends BudgetTotals {
  readonly id: string;
  readonly projectCode: string;
  readonly projectName: string;
  readonly branch: BranchCode;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly version: number;
}

export type BudgetBranchRollup =
  | { readonly branch: BranchCode; readonly status: 'NOT_CONFIGURED' }
  | ({ readonly branch: BranchCode; readonly status: 'CONFIGURED' } & BudgetTotals);

/** Sum of the branch allocations the viewer may see; `totals` is null when none exists. */
export interface BudgetProjectRollup {
  readonly projectCode: string;
  readonly projectName: string;
  readonly totals: BudgetTotals | null;
  readonly branches: readonly BudgetBranchRollup[];
}

export interface BudgetList {
  readonly budgets: readonly BudgetSummary[];
  readonly projects: readonly BudgetProjectRollup[];
}

export const BUDGET_ENTRY_KINDS = [
  'RESERVE',
  'RELEASE',
  'SPEND',
  'ADVANCE_ISSUE',
  'ADVANCE_SETTLE',
  'CORRECTION',
] as const;

export interface BudgetEntry {
  readonly id: string;
  readonly kind: (typeof BUDGET_ENTRY_KINDS)[number];
  readonly reservedDeltaMinor: number;
  readonly spentDeltaMinor: number;
  readonly advanceDeltaMinor: number;
  readonly actorName: string;
  readonly createdAt: string;
}

export interface BudgetEntryPage {
  readonly entries: readonly BudgetEntry[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export type BudgetImpact =
  | { readonly status: 'NOT_CONFIGURED' }
  | {
      readonly status: 'CONFIGURED';
      readonly amountMinor: number;
      readonly current: BudgetTotals;
      readonly projected: BudgetTotals;
      readonly requiresOverspendJustification: boolean;
    };

export interface BudgetFilters {
  readonly project?: string;
  readonly branch?: string;
  readonly from?: string;
  readonly to?: string;
}

export interface BudgetImpactSource {
  readonly sourceType: 'EXPENSE' | 'ADVANCE';
  readonly sourceId: string;
}

export interface UpdateBudgetPayload {
  readonly version: number;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly limitMinor: number;
  readonly reason: string;
  readonly authorizationRef?: string;
  readonly confirmBelowCommitments?: true;
}

export interface CreateBudgetPayload
  extends Omit<UpdateBudgetPayload, 'version' | 'confirmBelowCommitments'> {
  readonly project: string;
  readonly branch: BranchCode;
}

export function budgetListUrl(filters: BudgetFilters): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value) query.set(key, value);
  return query.size ? `/api/budgets?${query}` : '/api/budgets';
}

export function budgetEntriesUrl(budgetId: string, page: number): string {
  return `/api/budgets/${encodeURIComponent(budgetId)}/entries?page=${page}&pageSize=10`;
}

export function budgetImpactUrl({ sourceType, sourceId }: BudgetImpactSource): string {
  return `/api/budgets/impact?${new URLSearchParams({ sourceType, sourceId })}`;
}

export class P2ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string
  ) {
    super(code);
    this.name = 'P2ApiError';
  }
}

/** Turns any thrown value into a translatable error code. */
export function apiErrorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : 'INTERNAL_ERROR';
}

async function readErrorCode(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: { code?: string } };
    return body.error?.code ?? 'INTERNAL_ERROR';
  } catch {
    return 'INTERNAL_ERROR';
  }
}

/** Mutations with the session CSRF token, refreshed once when the server reports it as stale (E08). */
export class P2MutationClient {
  private readonly csrf: StaffApiClient;

  constructor(private readonly fetchFn: typeof fetch = (...args) => fetch(...args)) {
    this.csrf = new StaffApiClient({ fetchFn });
  }

  clearClientCache(): void {
    this.csrf.clearClientCache();
  }

  protected async send<T>(
    method: 'POST' | 'PATCH' | 'DELETE',
    url: string,
    body: unknown
  ): Promise<T> {
    for (let retried = false; ; retried = true) {
      const token = await this.csrf.fetchCsrfToken(retried);
      let response: Response;
      try {
        response = await this.fetchFn(url, {
          method,
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
          body: JSON.stringify(body),
        });
      } catch {
        throw new P2ApiError(0, 'NETWORK_ERROR');
      }
      if (response.ok) return (await response.json()) as T;
      const code = await readErrorCode(response);
      if (code !== 'CSRF_INVALID' || retried) throw new P2ApiError(response.status, code);
    }
  }
}

export class BudgetsApiClient extends P2MutationClient {
  async createBudget(payload: CreateBudgetPayload): Promise<void> {
    await this.send('POST', '/api/budgets', payload);
  }

  async updateBudget(id: string, payload: UpdateBudgetPayload): Promise<void> {
    await this.send('PATCH', `/api/budgets/${encodeURIComponent(id)}`, payload);
  }
}

export const defaultBudgetsApiClient = new BudgetsApiClient();
