/**
 * Demo signed session cookie management ("Intră ca...", [PDF] p. 2, [V1] §4.1, [DECISION] E08).
 *
 * Security invariants:
 * - Cookie is HttpOnly, SameSite=Lax, expires after SESSION_TTL_SECONDS, Secure when served over HTTPS.
 * - Client NEVER self-declares identity or roles in headers/body.
 * - `requireAuth` re-reads the current User and UserRole[] from PostgreSQL on every request so role
 *   revocation takes effect immediately.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { prisma } from '@/infrastructure/db/prisma';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import type { AuthenticatedViewer, SessionTokenPayload } from './types';

export const SESSION_COOKIE_NAME = 'rospin_session';

const DEFAULT_DEMO_SECRET = 'local-demo-only-session-secret-change-me-32chars';
const KNOWN_INSECURE_PLACEHOLDER_SECRETS = new Set<string>([
  DEFAULT_DEMO_SECRET,
  'replace-with-local-demo-session-secret-min-32-chars',
]);
const MIN_SESSION_SECRET_LENGTH = 32;
const DEFAULT_TTL_SECONDS = 8 * 60 * 60; // 8 hours

/**
 * Returns the HMAC signing secret for demo sessions and CSRF tokens.
 * - Fails CLOSED in `NODE_ENV === 'production'` if `SESSION_SECRET` is absent, < 32 characters,
 *   or equal to a built-in demo placeholder string.
 * - Falls back to `DEFAULT_DEMO_SECRET` ONLY in non-production (`development` / `test`).
 */
export function getSessionSecret(env: Record<string, string | undefined> = process.env): string {
  const secret = env.SESSION_SECRET?.trim();
  if (env.NODE_ENV === 'production') {
    if (!secret || secret.length < MIN_SESSION_SECRET_LENGTH) {
      throw new Error(
        `SESSION_SECRET must be configured with at least ${MIN_SESSION_SECRET_LENGTH} characters when NODE_ENV=production.`
      );
    }
    if (KNOWN_INSECURE_PLACEHOLDER_SECRETS.has(secret)) {
      throw new Error(
        'SESSION_SECRET must not use a built-in demo placeholder value when NODE_ENV=production.'
      );
    }
    return secret;
  }
  if (secret && secret.length >= MIN_SESSION_SECRET_LENGTH) {
    return secret;
  }
  return DEFAULT_DEMO_SECRET;
}

export function getSessionTtlSeconds(
  env: Record<string, string | undefined> = process.env
): number {
  const parsed = Number(env.SESSION_TTL_SECONDS);
  if (Number.isInteger(parsed) && parsed > 0) {
    return parsed;
  }
  return DEFAULT_TTL_SECONDS;
}

function base64UrlEncode(input: string): string {
  return Buffer.from(input, 'utf8').toString('base64url');
}

function base64UrlDecode(input: string): string {
  return Buffer.from(input, 'base64url').toString('utf8');
}

function signPayload(encodedPayload: string, secret: string): string {
  return createHmac('sha256', secret).update(encodedPayload).digest('base64url');
}

export function createSessionToken(
  userId: string,
  options: {
    secret?: string;
    ttlSeconds?: number;
    nowSeconds?: number;
    sessionId?: string;
  } = {}
): { token: string; payload: SessionTokenPayload } {
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const ttl = options.ttlSeconds ?? getSessionTtlSeconds();
  const payload: SessionTokenPayload = {
    sid: options.sessionId ?? randomBytes(16).toString('hex'),
    uid: userId,
    iat: now,
    exp: now + ttl,
  };

  const encoded = base64UrlEncode(JSON.stringify(payload));
  const sig = signPayload(encoded, options.secret ?? getSessionSecret());
  return {
    token: `${encoded}.${sig}`,
    payload,
  };
}

export function verifySessionToken(
  token: string | undefined | null,
  options: {
    secret?: string;
    nowSeconds?: number;
  } = {}
): SessionTokenPayload | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;

  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) return null;

  const expectedSig = signPayload(encoded, options.secret ?? getSessionSecret());
  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(base64UrlDecode(encoded)) as Partial<SessionTokenPayload>;
    if (
      typeof parsed.sid !== 'string' ||
      !parsed.sid ||
      typeof parsed.uid !== 'string' ||
      !parsed.uid ||
      typeof parsed.iat !== 'number' ||
      typeof parsed.exp !== 'number'
    ) {
      return null;
    }

    const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
    if (parsed.exp <= now) {
      return null;
    }

    return {
      sid: parsed.sid,
      uid: parsed.uid,
      iat: parsed.iat,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader: string | null | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    const rawValue = part.slice(eqIndex + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(rawValue);
    } catch {
      result[key] = rawValue;
    }
  }
  return result;
}

export function isHttpsRequest(request: Request): boolean {
  const forwardedProto = request.headers.get('x-forwarded-proto');
  if (forwardedProto) {
    return forwardedProto.split(',')[0]?.trim().toLowerCase() === 'https';
  }
  try {
    return new URL(request.url).protocol === 'https:';
  } catch {
    return false;
  }
}

export function buildCookieHeader(
  name: string,
  value: string,
  options: {
    maxAge: number;
    secure: boolean;
    httpOnly?: boolean;
    sameSite?: 'Lax' | 'Strict';
    path?: string;
  }
): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${options.path ?? '/'}`,
    `Max-Age=${options.maxAge}`,
    `SameSite=${options.sameSite ?? 'Lax'}`,
  ];
  if (options.httpOnly !== false) {
    parts.push('HttpOnly');
  }
  if (options.secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function getSessionPayloadFromRequest(
  request: Request,
  options: { secret?: string; nowSeconds?: number } = {}
): SessionTokenPayload | null {
  const cookies = parseCookies(request.headers.get('cookie'));
  return verifySessionToken(cookies[SESSION_COOKIE_NAME], options);
}

export async function loadViewerById(
  userId: string,
  client: PrismaClient = prisma
): Promise<AuthenticatedViewer | null> {
  const user = await client.user.findUnique({
    where: { id: userId },
    include: { roles: true },
  });
  if (!user) return null;

  return {
    id: user.id,
    email: user.email,
    name: user.name,
    birthDate: user.birthDate,
    branch: user.branch,
    syntheticParentalConsentRecorded: user.syntheticParentalConsentRecorded,
    roles: user.roles.map((r) => ({ role: r.role, branch: r.branch })),
  };
}

export interface AuthContext {
  readonly session: SessionTokenPayload;
  readonly viewer: AuthenticatedViewer;
}

/**
 * Resolves and validates the authenticated demo user from the signed HttpOnly cookie.
 * Always queries current User + UserRole[] from PostgreSQL. Throws 401 UNAUTHENTICATED on failure.
 */
export async function requireAuth(
  request: Request,
  options: { client?: PrismaClient; secret?: string; nowSeconds?: number } = {}
): Promise<AuthContext> {
  const session = getSessionPayloadFromRequest(request, {
    secret: options.secret,
    nowSeconds: options.nowSeconds,
  });

  if (!session) {
    throw new AppError(401, ERROR_CODES.UNAUTHENTICATED, 'Sesiune absentă sau expirată.');
  }

  const viewer = await loadViewerById(session.uid, options.client ?? prisma);
  if (!viewer) {
    throw new AppError(401, ERROR_CODES.UNAUTHENTICATED, 'Utilizatorul sesiunii nu mai există.');
  }

  return { session, viewer };
}
