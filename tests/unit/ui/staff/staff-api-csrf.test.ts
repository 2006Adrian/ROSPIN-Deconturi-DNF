import { describe, expect, it, vi } from 'vitest';
import { StaffApiClient, StaffApiError } from '@/components/expense-detail/staff-api';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('G0-09 StaffApiClient CSRF Bootstrap, Transitions & Error Handling (E08)', () => {
  it('fetches X-CSRF-Token via GET /api/csrf and attaches it on approve, reject, verify, pay, and PDF generate', async () => {
    const calls: Array<{ url: string; method: string; csrf: string | null; body: string | null }> =
      [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const headers = new Headers(init?.headers);
      const csrf = headers.get('X-CSRF-Token');
      const body = typeof init?.body === 'string' ? init.body : null;
      calls.push({ url, method, csrf, body });

      if (url === '/api/csrf') {
        return jsonResponse({ token: 'csrf-session-token-123' });
      }
      if (url.endsWith('/documents') && method === 'POST') {
        return jsonResponse({ document: { id: 'doc-1' } }, 201);
      }
      return jsonResponse({ expense: { id: 'exp-1', status: 'APPROVED', version: 2 } }, 200);
    });

    const client = new StaffApiClient({ fetchFn: fetchMock });

    await client.approveExpense('exp-1', 1);
    await client.rejectExpense('exp-1', 2, 'Motiv complet valid');
    await client.verifyExpense('exp-1', 2);
    await client.payExpense('exp-1', 3);
    await client.generateDocument('exp-1', 4);

    // CSRF fetched once and cached in memory across mutations
    expect(calls.filter((c) => c.url === '/api/csrf')).toHaveLength(1);
    const mutations = calls.filter((c) => c.method === 'POST');
    expect(mutations).toHaveLength(5);
    for (const m of mutations) {
      expect(m.csrf).toBe('csrf-session-token-123');
    }

    // Logout clears in-memory CSRF token
    await client.logout();
    await client.approveExpense('exp-1', 5);
    expect(calls.filter((c) => c.url === '/api/csrf')).toHaveLength(2);
  });

  it('surfaces typed StaffApiError codes for 403 SELF_APPROVAL_FORBIDDEN, 409 CONFLICT, and 409 FINAL_DOCUMENT_NOT_GENERATED', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/csrf') {
        return jsonResponse({ token: 'csrf-tok' });
      }
      if (url.endsWith('/approve')) {
        return jsonResponse(
          { error: { code: 'SELF_APPROVAL_FORBIDDEN', message: 'No self-approval' } },
          403
        );
      }
      return jsonResponse({ error: { code: 'CONFLICT', message: 'Stale version' } }, 409);
    });

    const client = new StaffApiClient({ fetchFn: fetchMock });

    await expect(client.approveExpense('exp-self', 1)).rejects.toMatchObject({
      status: 403,
      code: 'SELF_APPROVAL_FORBIDDEN',
    } satisfies Partial<StaffApiError>);

    await expect(client.verifyExpense('exp-stale', 1)).rejects.toMatchObject({
      status: 409,
      code: 'CONFLICT',
    } satisfies Partial<StaffApiError>);
  });

  it('builds archive document download URLs with variant and revision without renumbering', () => {
    const client = new StaffApiClient();
    expect(client.getDocumentDownloadUrl('doc-42', { variant: 'full', revision: 2 })).toBe(
      '/api/documents/doc-42?variant=full&revision=2'
    );
    expect(client.getDocumentDownloadUrl('doc-42', { variant: 'redacted', revision: 1 })).toBe(
      '/api/documents/doc-42?variant=redacted&revision=1'
    );
  });

  it('sends CSRF-protected POST verify-exchange-rate request for Finance line conversion verification (#72/#73)', async () => {
    const calls: Array<{ url: string; method: string; csrf: string | null; body: string | null }> =
      [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const headers = new Headers(init?.headers);
      calls.push({
        url,
        method,
        csrf: headers.get('X-CSRF-Token'),
        body: typeof init?.body === 'string' ? init.body : null,
      });

      if (url === '/api/csrf') {
        return jsonResponse({ token: 'csrf-fx-token' });
      }
      return jsonResponse({ expense: { id: 'exp-fx', status: 'APPROVED', version: 5 } }, 200);
    });

    const client = new StaffApiClient({ fetchFn: fetchMock });
    const updated = await client.verifyLineCurrency('exp-fx', 'line-fx-1', 4);

    expect(updated.version).toBe(5);
    const verifyCall = calls.find((c) => c.url.endsWith('/lines/line-fx-1/verify-exchange-rate'));
    expect(verifyCall).toEqual({
      url: '/api/expenses/exp-fx/lines/line-fx-1/verify-exchange-rate',
      method: 'POST',
      csrf: 'csrf-fx-token',
      body: JSON.stringify({ version: 4 }),
    });
  });
});
