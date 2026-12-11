import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GET as getCsrf } from '@/app/api/csrf/route';
import {
  DELETE as deleteSession,
  GET as getSession,
  POST as postSession,
} from '@/app/api/session/route';
import { CSRF_HEADER_NAME } from '@/modules/auth/csrf';
import { ERROR_CODES } from '@/shared/contracts/errors';
import { SEED_IDS, runSeed } from '../../../prisma/seed';

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL?.trim());
const describePg = hasDatabaseUrl ? describe : describe.skip;

function extractCookies(response: Response): string {
  const raw = response.headers.getSetCookie?.() ?? [];
  return raw
    .map((c) => c.split(';')[0] ?? '')
    .filter((pair) => {
      const val = pair.split('=')[1];
      return Boolean(pair) && val !== undefined && val !== '';
    })
    .join('; ');
}

describePg('G0-02 Session & CSRF Route Handlers Integration (real PostgreSQL, E08)', () => {
  const client = new PrismaClient();

  beforeAll(async () => {
    await runSeed(client);
  });

  afterAll(async () => {
    await client.$disconnect();
  });

  it('completes GET /api/csrf -> POST /api/session -> GET /api/session -> GET /api/csrf -> DELETE /api/session round-trip', async () => {
    // 1. Unauthenticated GET /api/session -> 401
    const unauthRes = await getSession(new Request('http://localhost:3000/api/session'));
    expect(unauthRes.status).toBe(401);
    const unauthBody = (await unauthRes.json()) as { error: { code: string } };
    expect(unauthBody.error.code).toBe(ERROR_CODES.UNAUTHENTICATED);

    // 2. Pre-auth GET /api/csrf
    const csrfPreRes = await getCsrf(new Request('http://localhost:3000/api/csrf'));
    expect(csrfPreRes.status).toBe(200);
    expect(csrfPreRes.headers.get('cache-control')).toContain('no-store');
    const csrfPreBody = (await csrfPreRes.json()) as { token: string; binding: string };
    expect(csrfPreBody.binding).toBe('pre-auth');
    const preCookie = extractCookies(csrfPreRes);

    // 3. POST /api/session without CSRF fails with 403 CSRF_INVALID
    const badLoginRes = await postSession(
      new Request('http://localhost:3000/api/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: preCookie },
        body: JSON.stringify({ seedUserId: SEED_IDS.users.dualVolunteerCoordinatorCluj }),
      })
    );
    expect(badLoginRes.status).toBe(403);
    expect(((await badLoginRes.json()) as { error: { code: string } }).error.code).toBe(
      ERROR_CODES.CSRF_INVALID
    );

    // 4. POST /api/session with valid pre-auth CSRF succeeds and sets HttpOnly cookie
    const loginRes = await postSession(
      new Request('http://localhost:3000/api/session', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: preCookie,
          [CSRF_HEADER_NAME]: csrfPreBody.token,
        },
        body: JSON.stringify({ seedUserId: SEED_IDS.users.dualVolunteerCoordinatorCluj }),
      })
    );
    expect(loginRes.status).toBe(200);
    const sessionCookies = loginRes.headers.getSetCookie?.() ?? [];
    expect(
      sessionCookies.some((c) => c.includes('rospin_session=') && c.includes('HttpOnly'))
    ).toBe(true);
    const activeCookie = extractCookies(loginRes);

    // 5. GET /api/session returns authenticated viewer + volunteer branches
    const meRes = await getSession(
      new Request('http://localhost:3000/api/session', {
        headers: { cookie: activeCookie },
      })
    );
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as {
      user: { id: string; volunteerBranches: { autoAssignedBranch: string } };
    };
    expect(meBody.user.id).toBe(SEED_IDS.users.dualVolunteerCoordinatorCluj);
    expect(meBody.user.volunteerBranches.autoAssignedBranch).toBe('CLUJ_NAPOCA');

    // 6. Session-bound GET /api/csrf -> DELETE /api/session
    const csrfSessRes = await getCsrf(
      new Request('http://localhost:3000/api/csrf', {
        headers: { cookie: activeCookie },
      })
    );
    const csrfSessBody = (await csrfSessRes.json()) as { token: string; binding: string };
    expect(csrfSessBody.binding).toBe('session');

    const logoutRes = await deleteSession(
      new Request('http://localhost:3000/api/session', {
        method: 'DELETE',
        headers: {
          cookie: activeCookie,
          [CSRF_HEADER_NAME]: csrfSessBody.token,
        },
      })
    );
    expect(logoutRes.status).toBe(200);
    const cleared = logoutRes.headers.getSetCookie?.() ?? [];
    expect(cleared.some((c) => c.includes('rospin_session=') && c.includes('Max-Age=0'))).toBe(
      true
    );
  });
});
