import { describe, expect, it } from 'vitest';
import {
  ClientApiError,
  buildSafeExpensePatchPayload,
  createVolunteerApiClient,
  parseRonToMinor,
  type VolunteerExpenseDto,
} from '@/lib/client';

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

  it('automatically refreshes CSRF token and retries once when uploadAttachment hits 403 CSRF_INVALID', async () => {
    let csrfCounter = 0;
    let uploadAttempts = 0;
    const seenTokens: string[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const headers = (init?.headers ?? {}) as Record<string, string>;

      if (url === '/api/csrf' && method === 'GET') {
        csrfCounter += 1;
        return makeJsonResponse(200, { token: `upload-csrf-${csrfCounter}` });
      }

      if (url.endsWith('/attachments') && method === 'POST') {
        uploadAttempts += 1;
        seenTokens.push(headers['X-CSRF-Token'] ?? '');
        const fd = init?.body as FormData;
        expect(fd.has('sensitivityStatus')).toBe(false);

        if (uploadAttempts === 1) {
          return makeJsonResponse(403, {
            error: { code: 'CSRF_INVALID', message: 'Stale CSRF token' },
          });
        }
        return makeJsonResponse(201, { attachment: { id: 'att-retry-ok' } });
      }

      return makeJsonResponse(404, { error: { code: 'RESOURCE_NOT_FOUND', message: 'Not found' } });
    };

    const client = createVolunteerApiClient({ fetchImpl: mockFetch });
    const file = new File(['receipt'], 'bon.jpg', { type: 'image/jpeg' });
    const res = await client.uploadAttachment('exp-1', 'line-1', {
      version: 1,
      file,
      confirmedNoSensitiveData: false,
      containsSensitiveData: false,
    });

    expect(uploadAttempts).toBe(2);
    expect(seenTokens).toEqual(['upload-csrf-1', 'upload-csrf-2']);
    expect(res.attachment?.id).toBe('att-retry-ok');
  });

  it('completes full AC-1 volunteer client orchestration (partial draft -> two receipts 45.50 + 104.50 = 150.00 RON -> E07 keep PATCH -> submit)', async () => {
    const patchBodies: Record<string, unknown>[] = [];
    const submitBodies: Record<string, unknown>[] = [];
    let currentExpense: VolunteerExpenseDto = {
      id: 'exp-ac1',
      authorId: 'seed-user-voluntar-cluj',
      project: null,
      branch: 'CLUJ_NAPOCA',
      status: 'DRAFT',
      ibanMasked: null,
      hasIban: false,
      totalMinor: 0,
      version: 1,
      expenseContentVersion: 1,
      rejectionReason: null,
      submittedAt: null,
      approvedAt: null,
      verifiedAt: null,
      paidAt: null,
      createdAt: '2026-12-12T00:00:00.000Z',
      updatedAt: '2026-12-12T00:00:00.000Z',
      lines: [],
    };

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';

      if (url === '/api/csrf') {
        return makeJsonResponse(200, { token: 'ac1-csrf-token' });
      }
      if (url === '/api/expenses' && method === 'POST') {
        return makeJsonResponse(201, { expense: currentExpense });
      }
      if (url === '/api/expenses/exp-ac1' && method === 'PATCH') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        patchBodies.push(body);
        currentExpense = {
          ...currentExpense,
          project: (body.project as string | null | undefined) ?? currentExpense.project,
          hasIban: body.iban ? true : currentExpense.hasIban,
          ibanMasked: body.iban ? 'RO00 **** 1234' : currentExpense.ibanMasked,
          version: currentExpense.version + 1,
        };
        return makeJsonResponse(200, { expense: currentExpense });
      }
      if (url === '/api/expenses/exp-ac1/lines' && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as { amountMinor: number };
        const nextLineId = `line-${(currentExpense.lines?.length ?? 0) + 1}`;
        const nextLines = [
          ...(currentExpense.lines ?? []),
          {
            id: nextLineId,
            expenseId: 'exp-ac1',
            date: '2026-12-10',
            supplier: 'Demo SRL',
            documentType: 'FISCAL_RECEIPT' as const,
            documentNumber: `BF-${nextLineId}`,
            amountMinor: body.amountMinor,
            createdAt: '2026-12-12T00:00:00.000Z',
            updatedAt: '2026-12-12T00:00:00.000Z',
            attachments: [],
          },
        ];
        currentExpense = {
          ...currentExpense,
          lines: nextLines,
          totalMinor: nextLines.reduce((sum, l) => sum + (l.amountMinor ?? 0), 0),
          version: currentExpense.version + 1,
        };
        return makeJsonResponse(201, { expense: currentExpense });
      }
      if (url.endsWith('/attachments') && method === 'POST') {
        currentExpense = { ...currentExpense, version: currentExpense.version + 1 };
        return makeJsonResponse(201, { attachment: { id: `att-${currentExpense.version}` } });
      }
      if (url === '/api/expenses/exp-ac1/submit' && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        submitBodies.push(body);
        currentExpense = {
          ...currentExpense,
          status: 'SUBMITTED',
          submittedAt: '2026-12-12T00:05:00.000Z',
          version: currentExpense.version + 1,
        };
        return makeJsonResponse(200, { expense: currentExpense });
      }
      return makeJsonResponse(404, { error: { code: 'RESOURCE_NOT_FOUND', message: 'Not found' } });
    };

    const client = createVolunteerApiClient({ fetchImpl: mockFetch });

    // Partial draft (E09)
    const draft = await client.createDraftExpense({});
    expect(draft.status).toBe('DRAFT');

    // Set project + synthetic IBAN
    const withIban = buildSafeExpensePatchPayload({
      version: draft.version,
      project: 'ROSDC',
      includeProject: true,
      ibanState: { mode: 'replace', newIban: 'RO00TEST0000000000001234' },
    });
    expect(withIban.ok).toBe(true);
    if (!withIban.ok) return;
    let updated = await client.patchExpense(draft.id, withIban.payload);
    expect(updated.ibanMasked).toBe('RO00 **** 1234');

    // Add two AC-1 lines: 45.50 + 104.50 = 150.00 RON (15000 bani)
    const p1 = parseRonToMinor('45.50');
    const p2 = parseRonToMinor('104.50');
    expect(p1.ok && p2.ok).toBe(true);
    if (!p1.ok || !p2.ok) return;
    await client.addExpenseLine(draft.id, {
      version: updated.version,
      amountMinor: p1.amountMinor,
    });
    const afterLine2 = await client.addExpenseLine(draft.id, {
      version: updated.version + 1,
      amountMinor: p2.amountMinor,
    });
    expect(afterLine2.expense?.totalMinor).toBe(15000);

    // Upload two STANDARD receipts
    const receiptFile = new File(['png-bytes'], 'bon.png', { type: 'image/png' });
    await client.uploadAttachment(draft.id, 'line-1', {
      version: afterLine2.expense!.version,
      file: receiptFile,
      confirmedNoSensitiveData: true,
      containsSensitiveData: false,
    });
    await client.uploadAttachment(draft.id, 'line-2', {
      version: afterLine2.expense!.version + 1,
      file: receiptFile,
      confirmedNoSensitiveData: true,
      containsSensitiveData: false,
    });

    // Non-IBAN PATCH in keep mode must NEVER send `iban` or masked placeholder (E07)
    const keepPatch = buildSafeExpensePatchPayload({
      version: afterLine2.expense!.version + 2,
      project: 'MASTERCLASS',
      includeProject: true,
      ibanState: { mode: 'keep', newIban: 'RO00 **** 1234' },
    });
    expect(keepPatch.ok).toBe(true);
    if (!keepPatch.ok) return;
    updated = await client.patchExpense(draft.id, keepPatch.payload);
    expect(patchBodies[1]).toEqual({
      version: afterLine2.expense!.version + 2,
      project: 'MASTERCLASS',
    });
    expect('iban' in (patchBodies[1] ?? {})).toBe(false);

    // Submit sends ONLY `{ version }`
    const submitted = await client.submitExpense(draft.id, updated.version);
    expect(submitted.status).toBe('SUBMITTED');
    expect(submitted.totalMinor).toBe(15000);
    expect(submitBodies).toEqual([{ version: updated.version }]);
  });
});
