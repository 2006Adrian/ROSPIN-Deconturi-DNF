import { describe, expect, it } from 'vitest';
import { ClientApiError, createVolunteerApiClient } from '@/lib/client';

interface RecordedCall {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

function makeJsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('G0-08 CSRF-Aware Client API Wrapper (E08, E01, E07)', () => {
  it('fetches pre-auth CSRF before login, clears token after session rotation, and attaches X-CSRF-Token on submit/upload/logout', async () => {
    const calls: RecordedCall[] = [];
    let csrfCounter = 0;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url, method, headers, body: init?.body });

      if (url === '/api/csrf' && method === 'GET') {
        csrfCounter += 1;
        return makeJsonResponse(200, { token: `csrf-tok-${csrfCounter}` });
      }

      if (url === '/api/session' && method === 'POST') {
        return makeJsonResponse(200, {
          user: {
            id: 'seed-user-voluntar-cluj',
            email: 'voluntar.cluj@example.com',
            name: 'Demo Voluntar Cluj',
            branch: 'CLUJ_NAPOCA',
            roles: [{ role: 'VOLUNTAR', branch: 'CLUJ_NAPOCA' }],
            roleNames: ['VOLUNTAR'],
            volunteerBranches: {
              allowedBranches: ['CLUJ_NAPOCA'],
              autoAssignedBranch: 'CLUJ_NAPOCA',
              requiresSelection: false,
            },
          },
        });
      }

      if (url === '/api/expenses/exp-1/lines/line-1/attachments' && method === 'POST') {
        return makeJsonResponse(201, { attachment: { id: 'att-1' } });
      }

      if (url === '/api/expenses/exp-1/submit' && method === 'POST') {
        return makeJsonResponse(200, {
          expense: {
            id: 'exp-1',
            authorId: 'seed-user-voluntar-cluj',
            project: 'ROSDC',
            branch: 'CLUJ_NAPOCA',
            status: 'SUBMITTED',
            ibanMasked: 'RO00 **** 1234',
            hasIban: true,
            totalMinor: 15000,
            version: 2,
            expenseContentVersion: 1,
            rejectionReason: null,
            submittedAt: '2026-12-12T00:00:00.000Z',
            approvedAt: null,
            verifiedAt: null,
            paidAt: null,
            createdAt: '2026-12-12T00:00:00.000Z',
            updatedAt: '2026-12-12T00:00:00.000Z',
          },
        });
      }

      if (url === '/api/session' && method === 'DELETE') {
        return makeJsonResponse(200, { loggedOut: true });
      }

      return makeJsonResponse(404, { error: { code: 'RESOURCE_NOT_FOUND', message: 'Not found' } });
    };

    const client = createVolunteerApiClient({ fetchImpl: mockFetch });

    // 1. Login fetches pre-auth CSRF token #1 and drops it after session rotation
    const viewer = await client.login('seed-user-voluntar-cluj');
    expect(viewer.id).toBe('seed-user-voluntar-cluj');
    expect(calls[0]?.url).toBe('/api/csrf');
    expect(calls[1]?.url).toBe('/api/session');
    expect(calls[1]?.headers['X-CSRF-Token']).toBe('csrf-tok-1');

    // 2. Multipart attachment upload fetches fresh session-bound CSRF token #2, omits manual Content-Type, never sends sensitivityStatus
    const file = new File(['receipt-bytes'], 'bon.png', { type: 'image/png' });
    await client.uploadAttachment('exp-1', 'line-1', {
      version: 1,
      file,
      confirmedNoSensitiveData: true,
      containsSensitiveData: false,
    });
    const uploadCall = calls.find((c) => c.url.endsWith('/attachments'));
    expect(uploadCall?.headers['X-CSRF-Token']).toBe('csrf-tok-2');
    expect(uploadCall?.headers['Content-Type']).toBeUndefined();
    expect(uploadCall?.body).toBeInstanceOf(FormData);
    const fd = uploadCall?.body as FormData;
    expect(fd.get('confirmedNoSensitiveData')).toBe('true');
    expect(fd.has('sensitivityStatus')).toBe(false);

    // 3. Submit sends ONLY `{ version }` (never spoofable attachmentCount/lines/totalMinor)
    const submitted = await client.submitExpense('exp-1', 1);
    expect(submitted.status).toBe('SUBMITTED');
    const submitCall = calls.find((c) => c.url.endsWith('/submit'));
    expect(submitCall?.body).toBe(JSON.stringify({ version: 1 }));
    expect(submitCall?.headers['X-CSRF-Token']).toBe('csrf-tok-2');

    // 4. Logout forces fresh CSRF token #3
    await client.logout();
    const logoutCall = calls.find((c) => c.url === '/api/session' && c.method === 'DELETE');
    expect(logoutCall?.headers['X-CSRF-Token']).toBe('csrf-tok-3');
  });

  it('classifies unmounted HTML 404 expense endpoints cleanly as BACKEND_NOT_READY', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response('<html><body>404 Not Found</body></html>', {
        status: 404,
        headers: { 'content-type': 'text/html' },
      });

    const client = createVolunteerApiClient({ fetchImpl: mockFetch });

    try {
      await client.listExpenses();
      expect.fail('Expected ClientApiError BACKEND_NOT_READY');
    } catch (err) {
      expect(err).toBeInstanceOf(ClientApiError);
      expect((err as ClientApiError).code).toBe('BACKEND_NOT_READY');
      expect((err as ClientApiError).backendUnavailable).toBe(true);
    }
  });
});
