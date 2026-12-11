import { NextResponse } from 'next/server';
import { CSRF_NONCE_COOKIE_NAME, requireCsrf } from '@/modules/auth/csrf';
import {
  SESSION_COOKIE_NAME,
  buildCookieHeader,
  createSessionToken,
  getSessionTtlSeconds,
  isHttpsRequest,
  loadViewerById,
  requireAuth,
} from '@/modules/auth/session';
import { AppError, ERROR_CODES, toErrorResponse } from '@/shared/contracts/errors';
import { toViewerSessionDto } from '@/shared/dto/expense-dto';
import { noStoreHeaders } from '@/shared/privacy/iban-mask';
import { SessionLoginInputSchema } from '@/shared/validation/expense-schemas';

/**
 * GET /api/session
 * Returns current authenticated demo viewer DTO + allowed volunteer branches (401 if unauthenticated).
 */
export async function GET(request: Request): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    return NextResponse.json(
      { user: toViewerSessionDto(viewer) },
      { status: 200, headers: noStoreHeaders() }
    );
  } catch (err) {
    const { status, body } = toErrorResponse(err);
    return NextResponse.json(body, { status, headers: noStoreHeaders() });
  }
}

/**
 * POST /api/session ("Intră ca...", [PDF] p. 2, [DECISION] E08 §9.3)
 * Validates pre-auth or session-bound CSRF token first, then looks up seeded user in PostgreSQL
 * and issues a signed HttpOnly, SameSite=Lax session cookie.
 */
export async function POST(request: Request): Promise<NextResponse> {
  try {
    // E08: CSRF runs BEFORE domain/auth lookup
    requireCsrf(request, { mode: 'pre-auth-or-session' });

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Corp JSON invalid.');
    }

    const parsed = SessionLoginInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'seedUserId invalid.', {
        issues: parsed.error.issues,
      });
    }

    const viewer = await loadViewerById(parsed.data.seedUserId);
    if (!viewer) {
      throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Utilizatorul demo nu există.');
    }

    const ttlSeconds = getSessionTtlSeconds();
    const { token } = createSessionToken(viewer.id, { ttlSeconds });
    const secure = isHttpsRequest(request);

    const headers = new Headers(noStoreHeaders());
    headers.append(
      'Set-Cookie',
      buildCookieHeader(SESSION_COOKIE_NAME, token, {
        maxAge: ttlSeconds,
        secure,
        httpOnly: true,
        sameSite: 'Lax',
      })
    );
    // Clear pre-auth nonce cookie once authenticated session is established
    headers.append(
      'Set-Cookie',
      buildCookieHeader(CSRF_NONCE_COOKIE_NAME, '', {
        maxAge: 0,
        secure,
        httpOnly: true,
        sameSite: 'Lax',
      })
    );

    return NextResponse.json({ user: toViewerSessionDto(viewer) }, { status: 200, headers });
  } catch (err) {
    const { status, body } = toErrorResponse(err);
    return NextResponse.json(body, { status, headers: noStoreHeaders() });
  }
}

/**
 * DELETE /api/session (Logout)
 * Requires valid CSRF token and clears the HttpOnly session cookie.
 */
export async function DELETE(request: Request): Promise<NextResponse> {
  try {
    requireCsrf(request, { mode: 'session' });

    const secure = isHttpsRequest(request);
    const headers = new Headers(noStoreHeaders());
    headers.append(
      'Set-Cookie',
      buildCookieHeader(SESSION_COOKIE_NAME, '', {
        maxAge: 0,
        secure,
        httpOnly: true,
        sameSite: 'Lax',
      })
    );
    headers.append(
      'Set-Cookie',
      buildCookieHeader(CSRF_NONCE_COOKIE_NAME, '', {
        maxAge: 0,
        secure,
        httpOnly: true,
        sameSite: 'Lax',
      })
    );

    return NextResponse.json({ loggedOut: true }, { status: 200, headers });
  } catch (err) {
    const { status, body } = toErrorResponse(err);
    return NextResponse.json(body, { status, headers: noStoreHeaders() });
  }
}
