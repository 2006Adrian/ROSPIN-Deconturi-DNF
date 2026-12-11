import { NextResponse } from 'next/server';
import { issueCsrfToken } from '@/modules/auth/csrf';
import { toErrorResponse } from '@/shared/contracts/errors';
import { noStoreHeaders } from '@/shared/privacy/iban-mask';

/**
 * GET /api/csrf (Technical Errata E08 §9.3)
 * - Unauthenticated: issues pre-auth HttpOnly nonce cookie + pre-auth CSRF token for POST /api/session.
 * - Authenticated: returns session-bound CSRF token for mutating requests.
 */
export async function GET(request: Request): Promise<NextResponse> {
  try {
    const issued = issueCsrfToken(request);
    const headers = new Headers(noStoreHeaders());
    if (issued.setCookieHeader) {
      headers.append('Set-Cookie', issued.setCookieHeader);
    }

    return NextResponse.json(
      {
        token: issued.token,
        binding: issued.binding,
      },
      { status: 200, headers }
    );
  } catch (err) {
    const { status, body } = toErrorResponse(err);
    return NextResponse.json(body, { status, headers: noStoreHeaders() });
  }
}
