import { describe, expect, it } from 'vitest';
import {
  CSRF_HEADER_NAME,
  CSRF_NONCE_COOKIE_NAME,
  issueCsrfToken,
  requireCsrf,
} from '@/modules/auth/csrf';
import {
  SESSION_COOKIE_NAME,
  buildCookieHeader,
  createSessionToken,
  getSessionSecret,
  verifySessionToken,
} from '@/modules/auth/session';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';

const TEST_SECRET = 'unit-test-demo-session-secret-at-least-32-chars';
const ALLOWED_ORIGIN = 'http://localhost:3000';

function extractCookiePair(setCookieHeader: string): string {
  return setCookieHeader.split(';')[0] ?? '';
}

describe('G0-02 Session & CSRF (Technical Errata E08)', () => {
  it('fails closed in production when SESSION_SECRET is missing, shorter than 32 chars, or a known demo placeholder', () => {
    expect(() => getSessionSecret({ NODE_ENV: 'production' })).toThrow(/SESSION_SECRET/);
    expect(() =>
      getSessionSecret({ NODE_ENV: 'production', SESSION_SECRET: 'too-short-secret' })
    ).toThrow(/SESSION_SECRET/);
    expect(() =>
      getSessionSecret({
        NODE_ENV: 'production',
        SESSION_SECRET: 'local-demo-only-session-secret-change-me-32chars',
      })
    ).toThrow(/placeholder/i);
    expect(() =>
      getSessionSecret({
        NODE_ENV: 'production',
        SESSION_SECRET: 'replace-with-local-demo-session-secret-min-32-chars',
      })
    ).toThrow(/placeholder/i);
    expect(
      getSessionSecret({
        NODE_ENV: 'production',
        SESSION_SECRET: 'configured-strong-secret-at-least-32-chars',
      })
    ).toBe('configured-strong-secret-at-least-32-chars');

    // Non-production local demo/test fallback remains available
    expect(getSessionSecret({ NODE_ENV: 'development' }).length).toBeGreaterThanOrEqual(32);
    expect(getSessionSecret({ NODE_ENV: 'test' }).length).toBeGreaterThanOrEqual(32);
  });

  it('signs and verifies session tokens and rejects expired or tampered tokens', () => {
    const now = 1_700_000_000;
    const { token, payload } = createSessionToken('seed-user-voluntar-cluj', {
      secret: TEST_SECRET,
      ttlSeconds: 3600,
      nowSeconds: now,
    });

    const verified = verifySessionToken(token, { secret: TEST_SECRET, nowSeconds: now + 100 });
    expect(verified).toEqual(payload);

    // Expired
    expect(verifySessionToken(token, { secret: TEST_SECRET, nowSeconds: now + 3601 })).toBeNull();
    // Tampered signature
    expect(
      verifySessionToken(`${token}x`, { secret: TEST_SECRET, nowSeconds: now + 10 })
    ).toBeNull();
    // Wrong secret
    expect(
      verifySessionToken(token, {
        secret: 'different-secret-value-at-least-32-chars',
        nowSeconds: now,
      })
    ).toBeNull();
  });

  it('sets HttpOnly, SameSite=Lax, and conditional Secure cookie attributes', () => {
    const httpCookie = buildCookieHeader(SESSION_COOKIE_NAME, 'abc', {
      maxAge: 3600,
      secure: false,
    });
    expect(httpCookie).toContain('HttpOnly');
    expect(httpCookie).toContain('SameSite=Lax');
    expect(httpCookie).not.toContain('Secure');

    const httpsCookie = buildCookieHeader(SESSION_COOKIE_NAME, 'abc', {
      maxAge: 3600,
      secure: true,
    });
    expect(httpsCookie).toContain('HttpOnly');
    expect(httpsCookie).toContain('SameSite=Lax');
    expect(httpsCookie).toContain('Secure');
  });

  it('supports pre-auth CSRF bootstrap for login and session-bound CSRF afterwards', () => {
    // 1. Pre-auth GET /api/csrf
    const preAuthReq = new Request('http://localhost:3000/api/csrf', { method: 'GET' });
    const preIssued = issueCsrfToken(preAuthReq, { secret: TEST_SECRET });
    expect(preIssued.binding).toBe('pre-auth');
    expect(preIssued.setCookieHeader).toContain(CSRF_NONCE_COOKIE_NAME);

    const nonceCookie = extractCookiePair(preIssued.setCookieHeader ?? '');

    // 2. POST /api/session with valid pre-auth CSRF token succeeds CSRF check (even without Origin, like curl)
    const loginReq = new Request('http://localhost:3000/api/session', {
      method: 'POST',
      headers: {
        cookie: nonceCookie,
        [CSRF_HEADER_NAME]: preIssued.token,
      },
    });
    expect(() =>
      requireCsrf(loginReq, {
        mode: 'pre-auth-or-session',
        secret: TEST_SECRET,
        allowedOrigin: ALLOWED_ORIGIN,
      })
    ).not.toThrow();

    // 3. After session cookie is issued, session-bound CSRF works
    const { token: sessionToken } = createSessionToken('seed-user-dual-cluj', {
      secret: TEST_SECRET,
    });
    const sessionCookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionToken)}`;
    const csrfSessionReq = new Request('http://localhost:3000/api/csrf', {
      method: 'GET',
      headers: { cookie: sessionCookie },
    });
    const sessionIssued = issueCsrfToken(csrfSessionReq, { secret: TEST_SECRET });
    expect(sessionIssued.binding).toBe('session');
    expect(sessionIssued.setCookieHeader).toBeUndefined();

    const mutateReq = new Request('http://localhost:3000/api/expenses/exp-1/approve', {
      method: 'POST',
      headers: {
        cookie: sessionCookie,
        [CSRF_HEADER_NAME]: sessionIssued.token,
      },
    });
    expect(() =>
      requireCsrf(mutateReq, {
        mode: 'session',
        secret: TEST_SECRET,
        allowedOrigin: ALLOWED_ORIGIN,
      })
    ).not.toThrow();
  });

  it('rejects missing/invalid CSRF token (403 CSRF_INVALID) even when Origin is absent', () => {
    const { token: sessionToken } = createSessionToken('seed-user-dual-cluj', {
      secret: TEST_SECRET,
    });
    const sessionCookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionToken)}`;

    const noTokenReq = new Request('http://localhost:3000/api/expenses/exp-1/approve', {
      method: 'POST',
      headers: { cookie: sessionCookie },
    });

    try {
      requireCsrf(noTokenReq, {
        mode: 'session',
        secret: TEST_SECRET,
        allowedOrigin: ALLOWED_ORIGIN,
      });
      expect.fail('Expected CSRF_INVALID');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).status).toBe(403);
      expect((err as AppError).code).toBe(ERROR_CODES.CSRF_INVALID);
    }
  });

  it('rejects foreign Origin with distinct 403 CSRF_ORIGIN_INVALID before token check', () => {
    const foreignReq = new Request('http://localhost:3000/api/expenses/exp-1/approve', {
      method: 'POST',
      headers: {
        origin: 'https://evil.example.org',
        [CSRF_HEADER_NAME]: 'anything',
      },
    });

    try {
      requireCsrf(foreignReq, {
        mode: 'session',
        secret: TEST_SECRET,
        allowedOrigin: ALLOWED_ORIGIN,
      });
      expect.fail('Expected CSRF_ORIGIN_INVALID');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).status).toBe(403);
      expect((err as AppError).code).toBe(ERROR_CODES.CSRF_ORIGIN_INVALID);
    }
  });
});
