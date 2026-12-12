/**
 * Budget read/write client (#24 / P2-08) for the contract frozen in #95 (docs/api-contract.md §7).
 *
 * Request and response shapes come from the shared DTOs and Zod schemas as types only, so neither
 * Prisma nor Zod reaches the browser. CSRF tokens stay in memory: nothing is written to
 * localStorage or sessionStorage.
 */

import { StaffApiClient } from '@/components/expense-detail/staff-api';
import type { BudgetDto, BudgetEntryDto, BudgetSummaryDto } from '@/shared/dto/budget-dto';
import type {
  BudgetCreateInput,
  BudgetImpactQuery,
  BudgetListQuery,
  BudgetPatchInput,
} from '@/shared/validation/p2-budget-schemas';

export type {
  BudgetDto,
  BudgetEntryDto,
  BudgetImpactDto,
  BudgetSummaryDto,
} from '@/shared/dto/budget-dto';

export interface BudgetProject {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly active: boolean;
}

export interface BudgetList {
  readonly budgets: readonly BudgetDto[];
  /** One summary per project, over the viewer's branches only. */
  readonly consolidated?: readonly BudgetSummaryDto[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export interface BudgetEntryPage {
  readonly entries: readonly BudgetEntryDto[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

/** Builds a URL and leaves out empty filters, because the server rejects empty query values. */
export function withQuery(
  path: string,
  query: Readonly<Record<string, string | number | boolean | null | undefined>>
): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '' && value !== false) {
      params.set(key, String(value));
    }
  }
  return params.size ? `${path}?${params}` : path;
}

export interface BudgetFilters {
  readonly projectCode: string;
  readonly branch: string;
  readonly date: string;
}

export function budgetListUrl(filters: BudgetFilters, page: number): string {
  const paging = {
    includeConsolidated: true,
    page,
    pageSize: 10,
  } satisfies Partial<BudgetListQuery>;
  return withQuery('/api/budgets', { ...filters, ...paging });
}

export function budgetEntriesUrl(budgetId: string, page: number): string {
  return withQuery(`/api/budgets/${encodeURIComponent(budgetId)}/entries`, { page, pageSize: 10 });
}

export function budgetImpactUrl(query: BudgetImpactQuery): string {
  return withQuery('/api/budgets/impact', query);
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
    body?: unknown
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
  async createBudget(payload: BudgetCreateInput): Promise<void> {
    await this.send('POST', '/api/budgets', payload);
  }

  async updateBudget(id: string, payload: BudgetPatchInput): Promise<void> {
    await this.send('PATCH', `/api/budgets/${encodeURIComponent(id)}`, payload);
  }
}

export const defaultBudgetsApiClient = new BudgetsApiClient();
