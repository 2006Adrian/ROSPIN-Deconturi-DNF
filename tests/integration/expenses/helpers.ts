import { GET as getCsrf } from '@/app/api/csrf/route';
import { CSRF_HEADER_NAME } from '@/modules/auth/csrf';
import { SESSION_COOKIE_NAME, createSessionToken } from '@/modules/auth/session';

export interface TestAuthHeaders {
  readonly cookie: string;
  readonly csrfToken: string;
  jsonHeaders(includeCsrf?: boolean): Record<string, string>;
}

/**
 * Mints a valid demo session cookie for `userId` and obtains the matching session-bound CSRF token
 * via `GET /api/csrf`, matching the exact production/curl flow (E08).
 */
export async function loginAs(userId: string): Promise<TestAuthHeaders> {
  const { token } = createSessionToken(userId);
  const cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`;

  const csrfRes = await getCsrf(
    new Request('http://localhost:3000/api/csrf', {
      headers: { cookie },
    })
  );
  const csrfBody = (await csrfRes.json()) as { token: string };

  return {
    cookie,
    csrfToken: csrfBody.token,
    jsonHeaders(includeCsrf: boolean = true): Record<string, string> {
      return {
        'content-type': 'application/json',
        cookie,
        ...(includeCsrf ? { [CSRF_HEADER_NAME]: csrfBody.token } : {}),
      };
    },
  };
}
