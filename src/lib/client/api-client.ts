/**
 * Shared CSRF-aware client API wrapper (`src/lib/client/api-client.ts`, `#13 / G0-08`).
 *
 * Security & privacy invariants:
 * - [DECISION] E08: Fetches `X-CSRF-Token` via `GET /api/csrf` (`cache: 'no-store'`, `credentials: 'same-origin'`)
 *   and sends it on login, logout, and every mutating JSON or multipart upload request.
 * - [V2] §9: NEVER writes session tokens, CSRF tokens, IBANs, or attachments to `localStorage` or `sessionStorage`.
 * - Clears in-memory CSRF token on login/logout (session boundary rotation).
 * - Sends ONLY `{ version }` on `POST /api/expenses/:id/submit` (server validates PostgreSQL snapshot).
 */

import { ERROR_CODES } from '@/shared/contracts/errors';
import type { ReceiptExtractionV2 } from '@/shared/contracts/ocr';
import type {
  DuplicateReviewDto,
  DuplicateReviewListDto,
} from '@/modules/duplicates/duplicate-review.service';
import { buildAttachmentUploadFormData } from './iban-client';
import type {
  ApiErrorEnvelope,
  ClientAttachmentDto,
  ClientExpenseLineDto,
  CreateDraftExpensePayload,
  ExpenseStatusCode,
  PatchExpensePayload,
  UploadAttachmentInput,
  UpsertLinePayload,
  ViewerSessionDto,
  VolunteerExpenseDto,
} from './types';

export class ClientApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;
  public readonly backendUnavailable: boolean;

  constructor(args: {
    status: number;
    code: string;
    message: string;
    details?: Record<string, unknown>;
    backendUnavailable?: boolean;
  }) {
    super(args.message);
    this.name = 'ClientApiError';
    this.status = args.status;
    this.code = args.code;
    this.details = args.details;
    this.backendUnavailable = Boolean(args.backendUnavailable);
  }
}

export interface VolunteerApiClient {
  clearClientCache(): void;
  getSession(): Promise<ViewerSessionDto | null>;
  login(seedUserId: string): Promise<ViewerSessionDto>;
  logout(): Promise<void>;
  listExpenses(filter?: { status?: ExpenseStatusCode }): Promise<readonly VolunteerExpenseDto[]>;
  getExpense(id: string): Promise<VolunteerExpenseDto>;
  createDraftExpense(payload: CreateDraftExpensePayload): Promise<VolunteerExpenseDto>;
  patchExpense(id: string, payload: PatchExpensePayload): Promise<VolunteerExpenseDto>;
  deleteDraftExpense(id: string, version: number): Promise<void>;
  addExpenseLine(
    expenseId: string,
    payload: UpsertLinePayload
  ): Promise<{ expense?: VolunteerExpenseDto; line?: ClientExpenseLineDto }>;
  updateExpenseLine(
    expenseId: string,
    lineId: string,
    payload: UpsertLinePayload
  ): Promise<{ expense?: VolunteerExpenseDto; line?: ClientExpenseLineDto }>;
  deleteExpenseLine(expenseId: string, lineId: string, version: number): Promise<void>;
  uploadAttachment(
    expenseId: string,
    lineId: string,
    input: UploadAttachmentInput
  ): Promise<{ attachment?: ClientAttachmentDto; expense?: VolunteerExpenseDto }>;
  deleteAttachment(attachmentId: string, version: number): Promise<void>;
  extractReceipt(attachmentId: string): Promise<ReceiptExtractionV2>;
  listDuplicateReviews(
    expenseId: string,
    options?: { readonly signal?: AbortSignal }
  ): Promise<DuplicateReviewListDto>;
  resolveDuplicateReview(
    reviewId: string,
    decision: Pick<DuplicateReviewDto, 'version' | 'resolution'> & { reason: string }
  ): Promise<{ review: DuplicateReviewDto }>;
  submitExpense(expenseId: string, version: number): Promise<VolunteerExpenseDto>;
}

type FetchLike = typeof fetch;

async function parseJsonSafe(response: Response): Promise<{ isJson: boolean; data: unknown }> {
  const contentType = response.headers.get('content-type') ?? '';
  const text = await response.text();
  if (!text.trim()) {
    return { isJson: contentType.includes('application/json'), data: null };
  }
  try {
    return { isJson: true, data: JSON.parse(text) as unknown };
  } catch {
    return { isJson: false, data: text };
  }
}

function toClientApiError(
  status: number,
  parsed: { isJson: boolean; data: unknown }
): ClientApiError {
  if (parsed.isJson && parsed.data && typeof parsed.data === 'object') {
    const envelope = parsed.data as ApiErrorEnvelope;
    if (envelope.error?.code) {
      return new ClientApiError({
        status,
        code: envelope.error.code,
        message: envelope.error.message ?? envelope.error.code,
        details: envelope.error.details,
      });
    }
  }

  // Next.js returns HTML 404/405 when a parallel backend lane (#8/#9/#10) is not mounted yet.
  if ((status === 404 || status === 405) && !parsed.isJson) {
    return new ClientApiError({
      status,
      code: 'BACKEND_NOT_READY',
      message: 'Backend endpoint not mounted yet',
      backendUnavailable: true,
    });
  }

  return new ClientApiError({
    status,
    code: status === 401 ? ERROR_CODES.UNAUTHENTICATED : ERROR_CODES.INTERNAL_ERROR,
    message: `Request failed with status ${status}`,
  });
}

function extractExpense(data: unknown): VolunteerExpenseDto {
  if (data && typeof data === 'object') {
    const rec = data as Record<string, unknown>;
    if (rec.expense && typeof rec.expense === 'object') {
      return rec.expense as VolunteerExpenseDto;
    }
    if (typeof rec.id === 'string') {
      return rec as unknown as VolunteerExpenseDto;
    }
  }
  throw new ClientApiError({
    status: 500,
    code: ERROR_CODES.INTERNAL_ERROR,
    message: 'Unexpected expense response payload',
  });
}

export function createVolunteerApiClient(
  options: { fetchImpl?: FetchLike } = {}
): VolunteerApiClient {
  const fetchFn: FetchLike = options.fetchImpl ?? ((...args) => fetch(...args));

  // Strictly in-memory CSRF token cache (NEVER stored in localStorage or sessionStorage)
  let cachedCsrfToken: string | null = null;

  function clearClientCache(): void {
    cachedCsrfToken = null;
  }

  async function fetchCsrfToken(forceRefresh = false): Promise<string> {
    if (cachedCsrfToken && !forceRefresh) {
      return cachedCsrfToken;
    }

    let response: Response;
    try {
      response = await fetchFn('/api/csrf', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });
    } catch {
      throw new ClientApiError({
        status: 0,
        code: 'NETWORK_ERROR',
        message: 'Failed to fetch CSRF token',
      });
    }

    const parsed = await parseJsonSafe(response);
    if (!response.ok) {
      throw toClientApiError(response.status, parsed);
    }

    const token =
      parsed.data && typeof parsed.data === 'object'
        ? (parsed.data as { token?: unknown }).token
        : undefined;

    if (typeof token !== 'string' || !token) {
      throw new ClientApiError({
        status: 500,
        code: ERROR_CODES.CSRF_INVALID,
        message: 'Missing CSRF token in /api/csrf response',
      });
    }

    cachedCsrfToken = token;
    return token;
  }

  async function requestJson<T>(
    url: string,
    init: {
      method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
      body?: unknown;
      requiresCsrf?: boolean;
      forceFreshCsrf?: boolean;
      signal?: AbortSignal;
    }
  ): Promise<T> {
    const attempt = async (retryOnCsrf: boolean): Promise<T> => {
      const headers: Record<string, string> = {
        Accept: 'application/json',
      };

      if (init.body !== undefined) {
        headers['Content-Type'] = 'application/json';
      }

      if (init.requiresCsrf) {
        headers['X-CSRF-Token'] = await fetchCsrfToken(init.forceFreshCsrf || !retryOnCsrf);
      }

      let response: Response;
      try {
        response = await fetchFn(url, {
          method: init.method,
          credentials: 'same-origin',
          cache: 'no-store',
          headers,
          ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
          ...(init.signal ? { signal: init.signal } : {}),
        });
      } catch {
        throw new ClientApiError({
          status: 0,
          code: 'NETWORK_ERROR',
          message: 'Network request failed',
        });
      }

      const parsed = await parseJsonSafe(response);
      if (!response.ok) {
        const apiError = toClientApiError(response.status, parsed);
        if (init.requiresCsrf && retryOnCsrf && apiError.code === ERROR_CODES.CSRF_INVALID) {
          cachedCsrfToken = null;
          return attempt(false);
        }
        throw apiError;
      }

      return parsed.data as T;
    };

    return attempt(true);
  }

  return {
    clearClientCache,

    async getSession(): Promise<ViewerSessionDto | null> {
      try {
        const data = await requestJson<{ user?: ViewerSessionDto }>('/api/session', {
          method: 'GET',
        });
        return data?.user ?? null;
      } catch (err) {
        if (err instanceof ClientApiError && err.status === 401) {
          clearClientCache();
          return null;
        }
        throw err;
      }
    },

    async login(seedUserId: string): Promise<ViewerSessionDto> {
      // Force fresh pre-auth or current-session CSRF token before establishing new session
      clearClientCache();
      const data = await requestJson<{ user: ViewerSessionDto }>('/api/session', {
        method: 'POST',
        body: { seedUserId },
        requiresCsrf: true,
        forceFreshCsrf: true,
      });
      // Session cookie rotated — drop pre-auth CSRF token so subsequent mutations fetch session-bound token
      clearClientCache();
      return data.user;
    },

    async logout(): Promise<void> {
      try {
        await requestJson<{ loggedOut?: boolean }>('/api/session', {
          method: 'DELETE',
          requiresCsrf: true,
          forceFreshCsrf: true,
        });
      } finally {
        clearClientCache();
      }
    },

    async listExpenses(filter?: {
      status?: ExpenseStatusCode;
    }): Promise<readonly VolunteerExpenseDto[]> {
      const qs = filter?.status ? `?status=${encodeURIComponent(filter.status)}` : '';
      const data = await requestJson<{ expenses?: VolunteerExpenseDto[] } | VolunteerExpenseDto[]>(
        `/api/expenses${qs}`,
        { method: 'GET' }
      );
      if (Array.isArray(data)) {
        return data;
      }
      return data?.expenses ?? [];
    },

    extractReceipt(attachmentId) {
      return requestJson(`/api/attachments/${encodeURIComponent(attachmentId)}/extract`, {
        method: 'POST',
        requiresCsrf: true,
      });
    },

    listDuplicateReviews(expenseId, options) {
      return requestJson(`/api/expenses/${encodeURIComponent(expenseId)}/duplicate-reviews`, {
        method: 'GET',
        ...(options?.signal ? { signal: options.signal } : {}),
      });
    },

    resolveDuplicateReview(reviewId, decision) {
      return requestJson(`/api/duplicate-reviews/${encodeURIComponent(reviewId)}/resolve`, {
        method: 'POST',
        requiresCsrf: true,
        body: decision,
      });
    },

    async getExpense(id: string): Promise<VolunteerExpenseDto> {
      const data = await requestJson<unknown>(`/api/expenses/${encodeURIComponent(id)}`, {
        method: 'GET',
      });
      return extractExpense(data);
    },

    async createDraftExpense(payload: CreateDraftExpensePayload): Promise<VolunteerExpenseDto> {
      const data = await requestJson<unknown>('/api/expenses', {
        method: 'POST',
        body: payload,
        requiresCsrf: true,
      });
      return extractExpense(data);
    },

    async patchExpense(id: string, payload: PatchExpensePayload): Promise<VolunteerExpenseDto> {
      const data = await requestJson<unknown>(`/api/expenses/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: payload,
        requiresCsrf: true,
      });
      return extractExpense(data);
    },

    async deleteDraftExpense(id: string, version: number): Promise<void> {
      await requestJson<unknown>(`/api/expenses/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        body: { version },
        requiresCsrf: true,
      });
    },

    async addExpenseLine(
      expenseId: string,
      payload: UpsertLinePayload
    ): Promise<{ expense?: VolunteerExpenseDto; line?: ClientExpenseLineDto }> {
      return requestJson(`/api/expenses/${encodeURIComponent(expenseId)}/lines`, {
        method: 'POST',
        body: payload,
        requiresCsrf: true,
      });
    },

    async updateExpenseLine(
      expenseId: string,
      lineId: string,
      payload: UpsertLinePayload
    ): Promise<{ expense?: VolunteerExpenseDto; line?: ClientExpenseLineDto }> {
      return requestJson(
        `/api/expenses/${encodeURIComponent(expenseId)}/lines/${encodeURIComponent(lineId)}`,
        {
          method: 'PATCH',
          body: payload,
          requiresCsrf: true,
        }
      );
    },

    async deleteExpenseLine(expenseId: string, lineId: string, version: number): Promise<void> {
      await requestJson(
        `/api/expenses/${encodeURIComponent(expenseId)}/lines/${encodeURIComponent(lineId)}`,
        {
          method: 'DELETE',
          body: { version },
          requiresCsrf: true,
        }
      );
    },

    async uploadAttachment(
      expenseId: string,
      lineId: string,
      input: UploadAttachmentInput
    ): Promise<{ attachment?: ClientAttachmentDto; expense?: VolunteerExpenseDto }> {
      const attemptUpload = async (
        retryOnCsrf: boolean
      ): Promise<{ attachment?: ClientAttachmentDto; expense?: VolunteerExpenseDto }> => {
        const formData = buildAttachmentUploadFormData(input);
        const token = await fetchCsrfToken(!retryOnCsrf);

        let response: Response;
        try {
          // Note: Do NOT set Content-Type manually so browser sets multipart boundary automatically
          response = await fetchFn(
            `/api/expenses/${encodeURIComponent(expenseId)}/lines/${encodeURIComponent(lineId)}/attachments`,
            {
              method: 'POST',
              credentials: 'same-origin',
              cache: 'no-store',
              headers: {
                Accept: 'application/json',
                'X-CSRF-Token': token,
              },
              body: formData,
            }
          );
        } catch {
          throw new ClientApiError({
            status: 0,
            code: 'NETWORK_ERROR',
            message: 'Attachment upload failed',
          });
        }

        const parsed = await parseJsonSafe(response);
        if (!response.ok) {
          const apiError = toClientApiError(response.status, parsed);
          if (retryOnCsrf && apiError.code === ERROR_CODES.CSRF_INVALID) {
            cachedCsrfToken = null;
            return attemptUpload(false);
          }
          throw apiError;
        }

        return (parsed.data ?? {}) as {
          attachment?: ClientAttachmentDto;
          expense?: VolunteerExpenseDto;
        };
      };

      return attemptUpload(true);
    },

    async deleteAttachment(attachmentId: string, version: number): Promise<void> {
      await requestJson(`/api/attachments/${encodeURIComponent(attachmentId)}`, {
        method: 'DELETE',
        body: { version },
        requiresCsrf: true,
      });
    },

    async submitExpense(expenseId: string, version: number): Promise<VolunteerExpenseDto> {
      // Frozen contract: client sends ONLY `{ version }` (server validates persisted PostgreSQL snapshot)
      const data = await requestJson<unknown>(
        `/api/expenses/${encodeURIComponent(expenseId)}/submit`,
        {
          method: 'POST',
          body: { version },
          requiresCsrf: true,
        }
      );
      return extractExpense(data);
    },
  };
}

export const defaultVolunteerApiClient = createVolunteerApiClient();
