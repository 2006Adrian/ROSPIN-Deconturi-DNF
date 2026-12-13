/**
 * CSRF-aware client API wrapper for Coordinator, Finance & Expense Detail views (#14 / G0-09).
 *
 * Security invariants:
 * - [DECISION] E08: Fetches session-bound `X-CSRF-Token` via `GET /api/csrf` (`cache: 'no-store'`)
 *   and attaches it on every mutating request (approve, reject, verify, pay, E01 actions, PDF generate, logout).
 * - [V2] §9: Strictly in-memory CSRF token cache — ZERO `localStorage` or `sessionStorage` usage;
 *   cache is cleared on logout.
 */

import type { ExpenseDto, ViewerSessionDto } from '@/shared/dto/expense-dto';
import type { SettlementConfirmationInput } from '@/shared/validation/p2-advance-schemas';
import type { ExpenseDocumentRegistryDto } from './staff-domain';

export class StaffApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'StaffApiError';
    this.status = status;
    this.code = code;
  }
}

export interface StaffApiClientOptions {
  readonly fetchFn?: typeof fetch;
}

export class StaffApiClient {
  private readonly fetchFn: typeof fetch;
  private cachedCsrfToken: string | null = null;

  constructor(options: StaffApiClientOptions = {}) {
    this.fetchFn = options.fetchFn ?? ((...args) => fetch(...args));
  }

  clearClientCache(): void {
    this.cachedCsrfToken = null;
  }

  async fetchCsrfToken(forceRefresh: boolean = false): Promise<string> {
    if (!forceRefresh && this.cachedCsrfToken) {
      return this.cachedCsrfToken;
    }
    let response: Response;
    try {
      response = await this.fetchFn('/api/csrf', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      });
    } catch {
      throw new StaffApiError(0, 'NETWORK_ERROR', 'Network error while fetching CSRF token.');
    }

    if (!response.ok) {
      throw await this.parseError(response);
    }

    const body = (await response.json()) as { token?: string };
    if (!body.token || typeof body.token !== 'string') {
      throw new StaffApiError(500, 'INTERNAL_ERROR', 'Missing CSRF token in /api/csrf response.');
    }

    this.cachedCsrfToken = body.token;
    return body.token;
  }

  private async parseError(response: Response): Promise<StaffApiError> {
    try {
      const json = (await response.json()) as {
        error?: { code?: string; message?: string };
      };
      return new StaffApiError(
        response.status,
        json.error?.code ?? 'INTERNAL_ERROR',
        json.error?.message ?? `HTTP ${response.status}`
      );
    } catch {
      return new StaffApiError(response.status, 'INTERNAL_ERROR', `HTTP ${response.status}`);
    }
  }

  private async requestJson<T>(
    url: string,
    init: {
      method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
      body?: unknown;
      formData?: FormData;
      requiresCsrf?: boolean;
    }
  ): Promise<T> {
    const attempt = async (forceCsrfRefresh: boolean): Promise<Response> => {
      const headers: Record<string, string> = {};
      if (init.requiresCsrf) {
        const csrfToken = await this.fetchCsrfToken(forceCsrfRefresh);
        headers['X-CSRF-Token'] = csrfToken;
      }

      let bodyPayload: BodyInit | undefined;
      if (init.formData) {
        bodyPayload = init.formData;
      } else if (init.body !== undefined) {
        headers['Content-Type'] = 'application/json';
        bodyPayload = JSON.stringify(init.body);
      }

      try {
        return await this.fetchFn(url, {
          method: init.method,
          credentials: 'same-origin',
          cache: 'no-store',
          headers,
          ...(bodyPayload !== undefined ? { body: bodyPayload } : {}),
        });
      } catch {
        throw new StaffApiError(0, 'NETWORK_ERROR', 'Network request failed.');
      }
    };

    let response = await attempt(false);

    // Retry once with a fresh CSRF token if token became stale
    if (init.requiresCsrf && response.status === 403) {
      const cloned = response.clone();
      try {
        const errJson = (await cloned.json()) as { error?: { code?: string } };
        if (errJson.error?.code === 'CSRF_INVALID') {
          this.cachedCsrfToken = null;
          response = await attempt(true);
        }
      } catch {
        // Fall through to normal error handling
      }
    }

    if (!response.ok) {
      throw await this.parseError(response);
    }

    return (await response.json()) as T;
  }

  async markNotificationRead(id: string): Promise<void> {
    await this.requestJson(`/api/notifications/${encodeURIComponent(id)}/read`, {
      method: 'POST',
      requiresCsrf: true,
    });
  }

  async getSession(): Promise<ViewerSessionDto | null> {
    try {
      const data = await this.requestJson<{ user?: ViewerSessionDto }>('/api/session', {
        method: 'GET',
      });
      return data.user ?? null;
    } catch (err) {
      if (err instanceof StaffApiError && err.status === 401) {
        return null;
      }
      throw err;
    }
  }

  async logout(): Promise<void> {
    try {
      await this.requestJson<{ loggedOut?: boolean }>('/api/session', {
        method: 'DELETE',
        requiresCsrf: true,
      });
    } finally {
      this.clearClientCache();
    }
  }

  async listExpenses(status?: string): Promise<ExpenseDto[]> {
    const qs = status && status !== 'ALL' ? `?status=${encodeURIComponent(status)}` : '';
    const data = await this.requestJson<{ expenses: ExpenseDto[] }>(`/api/expenses${qs}`, {
      method: 'GET',
    });
    return data.expenses ?? [];
  }

  async getExpense(id: string): Promise<ExpenseDto> {
    const data = await this.requestJson<{ expense: ExpenseDto }>(
      `/api/expenses/${encodeURIComponent(id)}`,
      { method: 'GET' }
    );
    return data.expense;
  }

  async approveExpense(
    id: string,
    version: number,
    options?: { readonly overspendJustification?: string }
  ): Promise<ExpenseDto> {
    const body = options?.overspendJustification
      ? { version, overspendJustification: options.overspendJustification }
      : { version };
    const data = await this.requestJson<{ expense: ExpenseDto }>(
      `/api/expenses/${encodeURIComponent(id)}/approve`,
      {
        method: 'POST',
        body,
        requiresCsrf: true,
      }
    );
    return data.expense;
  }

  async rejectExpense(id: string, version: number, reason: string): Promise<ExpenseDto> {
    const data = await this.requestJson<{ expense: ExpenseDto }>(
      `/api/expenses/${encodeURIComponent(id)}/reject`,
      {
        method: 'POST',
        body: { version, reason },
        requiresCsrf: true,
      }
    );
    return data.expense;
  }

  async verifyExpense(id: string, version: number): Promise<ExpenseDto> {
    const data = await this.requestJson<{ expense: ExpenseDto }>(
      `/api/expenses/${encodeURIComponent(id)}/verify`,
      {
        method: 'POST',
        body: { version },
        requiresCsrf: true,
      }
    );
    return data.expense;
  }

  /** G1-12/G1-13 — Scoped FINANCIAR verifies a foreign-currency line conversion rate (`#72`). */
  async verifyLineCurrency(
    expenseId: string,
    lineId: string,
    version: number
  ): Promise<ExpenseDto> {
    const data = await this.requestJson<{ expense?: ExpenseDto }>(
      `/api/expenses/${encodeURIComponent(expenseId)}/lines/${encodeURIComponent(lineId)}/verify-exchange-rate`,
      {
        method: 'POST',
        body: { version },
        requiresCsrf: true,
      }
    );
    return data.expense ?? (await this.getExpense(expenseId));
  }

  async payExpense(
    id: string,
    version: number,
    options?: { readonly settlementConfirmation?: SettlementConfirmationInput }
  ): Promise<ExpenseDto> {
    const body = options?.settlementConfirmation
      ? { version, settlementConfirmation: options.settlementConfirmation }
      : { version };
    const data = await this.requestJson<{ expense: ExpenseDto }>(
      `/api/expenses/${encodeURIComponent(id)}/pay`,
      {
        method: 'POST',
        body,
        requiresCsrf: true,
      }
    );
    return data.expense;
  }

  /** E05 — Lists numbered PDF documents & revisions for an expense (`#11`). */
  async listDocuments(expenseId: string): Promise<ExpenseDocumentRegistryDto[]> {
    try {
      const data = await this.requestJson<{ documents?: ExpenseDocumentRegistryDto[] }>(
        `/api/expenses/${encodeURIComponent(expenseId)}/documents`,
        { method: 'GET' }
      );
      return data.documents ?? [];
    } catch (err) {
      if (err instanceof StaffApiError && err.status === 404) {
        return [];
      }
      throw err;
    }
  }

  /** E05 — Generates a PRE_PAYMENT or FINAL PDF revision (`#11`, CSRF-protected). */
  async generateDocument(
    expenseId: string,
    version: number
  ): Promise<{ document?: ExpenseDocumentRegistryDto }> {
    return this.requestJson<{ document?: ExpenseDocumentRegistryDto }>(
      `/api/expenses/${encodeURIComponent(expenseId)}/documents`,
      {
        method: 'POST',
        body: { version },
        requiresCsrf: true,
      }
    );
  }

  /** E05 — Returns authorized byte-exact archive download URL (never regenerates/renumbers). */
  getDocumentDownloadUrl(
    documentId: string,
    options: { variant: 'full' | 'redacted'; revision?: number }
  ): string {
    const search = new URLSearchParams();
    search.set('variant', options.variant);
    if (options.revision !== undefined) {
      search.set('revision', String(options.revision));
    }
    return `/api/documents/${encodeURIComponent(documentId)}?${search.toString()}`;
  }

  /** E01 — Finance escalates an attachment to `RESTRICTED_SENSITIVE` (`#10`, CSRF-protected). */
  async markAttachmentRestricted(attachmentId: string): Promise<void> {
    await this.requestJson<unknown>(
      `/api/attachments/${encodeURIComponent(attachmentId)}/classification`,
      {
        method: 'PATCH',
        body: { sensitivityStatus: 'RESTRICTED_SENSITIVE' },
        requiresCsrf: true,
      }
    );
  }

  /** E01 — Finance uploads and verifies a redacted copy for non-finance viewers (`#10`, CSRF multipart). */
  async uploadVerifiedRedactedCopy(attachmentId: string, file: File): Promise<void> {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('verifyRedaction', 'true');
    await this.requestJson<unknown>(
      `/api/attachments/${encodeURIComponent(attachmentId)}/redacted`,
      {
        method: 'POST',
        formData,
        requiresCsrf: true,
      }
    );
  }
}

export const defaultStaffApiClient = new StaffApiClient();
