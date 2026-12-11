/**
 * Session-bound & pre-auth CSRF protection (Technical Errata E08, AGENTS.md §11).
 *
 * Rules:
 * - Every mutating request (POST, PATCH, PUT, DELETE — including multipart) requires `X-CSRF-Token`.
 * - If `Origin` is present, it MUST match configured `APP_ORIGIN` -> `403 CSRF_ORIGIN_INVALID`.
 * - Absence of `Origin` (e.g., direct curl) NEVER bypasses `X-CSRF-Token`.
 * - CSRF executes BEFORE domain authorization so `403 CSRF_INVALID` is distinct from
 *   `403 SELF_APPROVAL_FORBIDDEN` and `403 FORBIDDEN`.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import {
  buildCookieHeader,
  getSessionPayloadFromRequest,
  getSessionSecret,
  isHttpsRequest,
  parseCookies,
} from './session';

export const CSRF_NONCE_COOKIE_NAME = 'rospin_csrf_nonce';
export const CSRF_HEADER_NAME = 'x-csrf-token';

const DEFAULT_APP_ORIGIN = 'http://localhost:3000';

export function getAllowedOrigin(env: Record<string, string | undefined> = process.env): string {
  const configured = env.APP_ORIGIN?.trim();
  if (!configured) return DEFAULT_APP_ORIGIN;
  try {
    return new URL(configured).origin;
  } catch {
    return DEFAULT_APP_ORIGIN;
  }
}

function computeBoundCsrfToken(bindingKey: string, secret: string): string {
  return createHmac('sha256', secret).update(`csrf:${bindingKey}`).digest('base64url');
}

export interface IssuedCsrfResult {
  readonly token: string;
  readonly binding: 'session' | 'pre-auth';
  readonly setCookieHeader?: string;
}

/**
 * Issues a CSRF token for `GET /api/csrf`:
 * - If an active valid session cookie exists, binds the token to `session.sid`.
 * - Otherwise creates (or reuses) a pre-auth HttpOnly nonce cookie for `POST /api/session`.
 */
export function issueCsrfToken(
  request: Request,
  options: { secret?: string } = {}
): IssuedCsrfResult {
  const secret = options.secret ?? getSessionSecret();
  const session = getSessionPayloadFromRequest(request, { secret });

  if (session) {
    return {
      token: computeBoundCsrfToken(`session:${session.sid}`, secret),
      binding: 'session',
    };
  }

  const cookies = parseCookies(request.headers.get('cookie'));
  const existingNonce = cookies[CSRF_NONCE_COOKIE_NAME];
  const nonce =
    existingNonce && /^[a-f0-9]{32,64}$/.test(existingNonce)
      ? existingNonce
      : randomBytes(24).toString('hex');

  const token = computeBoundCsrfToken(`preauth:${nonce}`, secret);
  const setCookieHeader =
    existingNonce === nonce
      ? undefined
      : buildCookieHeader(CSRF_NONCE_COOKIE_NAME, nonce, {
          maxAge: 60 * 60, // 1 hour pre-auth bootstrap window
          secure: isHttpsRequest(request),
          httpOnly: true,
          sameSite: 'Lax',
        });

  return {
    token,
    binding: 'pre-auth',
    setCookieHeader,
  };
}

export function assertOriginAllowed(
  request: Request,
  options: { allowedOrigin?: string } = {}
): void {
  const originHeader = request.headers.get('origin');
  if (!originHeader) {
    // Absence of Origin does NOT bypass token check (E08 §9.1); token is validated next.
    return;
  }

  let parsedOrigin: string;
  try {
    parsedOrigin = new URL(originHeader).origin;
  } catch {
    throw new AppError(403, ERROR_CODES.CSRF_ORIGIN_INVALID, 'Origine neautorizată.');
  }

  const allowed = options.allowedOrigin ?? getAllowedOrigin();
  if (parsedOrigin !== allowed) {
    throw new AppError(403, ERROR_CODES.CSRF_ORIGIN_INVALID, 'Origine neautorizată.');
  }
}

function safeTokenEquals(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, 'utf8');
  const bBuf = Buffer.from(b, 'utf8');
  return aBuf.length === bBuf.length && timingSafeEqual(aBuf, bBuf);
}

/**
 * Validates `Origin` (if present) and `X-CSRF-Token` against the active session or pre-auth nonce.
 *
 * @param mode `'session'` requires an authenticated session-bound token (all normal mutating routes);
 *             `'pre-auth-or-session'` accepts pre-auth nonce OR active session (for `POST /api/session` login/switch).
 */
export function requireCsrf(
  request: Request,
  options: {
    mode?: 'session' | 'pre-auth-or-session';
    secret?: string;
    allowedOrigin?: string;
    nowSeconds?: number;
  } = {}
): void {
  assertOriginAllowed(request, { allowedOrigin: options.allowedOrigin });

  const provided = request.headers.get(CSRF_HEADER_NAME)?.trim();
  if (!provided) {
    throw new AppError(403, ERROR_CODES.CSRF_INVALID, 'Token CSRF absent sau invalid.');
  }

  const secret = options.secret ?? getSessionSecret();
  const mode = options.mode ?? 'session';

  const session = getSessionPayloadFromRequest(request, {
    secret,
    nowSeconds: options.nowSeconds,
  });

  if (session) {
    const expectedSessionToken = computeBoundCsrfToken(`session:${session.sid}`, secret);
    if (safeTokenEquals(provided, expectedSessionToken)) {
      return;
    }
  }

  if (mode === 'pre-auth-or-session') {
    const cookies = parseCookies(request.headers.get('cookie'));
    const nonce = cookies[CSRF_NONCE_COOKIE_NAME];
    if (nonce && /^[a-f0-9]{32,64}$/.test(nonce)) {
      const expectedPreAuthToken = computeBoundCsrfToken(`preauth:${nonce}`, secret);
      if (safeTokenEquals(provided, expectedPreAuthToken)) {
        return;
      }
    }
  }

  throw new AppError(403, ERROR_CODES.CSRF_INVALID, 'Token CSRF absent sau invalid.');
}
