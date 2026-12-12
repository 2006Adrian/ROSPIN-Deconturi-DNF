import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { GET as getCsrf } from '@/app/api/csrf/route';
import { POST as postSession } from '@/app/api/session/route';
import { CSRF_HEADER_NAME } from '@/modules/auth/csrf';

const RECEIPTS_DIR = resolve(process.cwd(), 'tests', 'fixtures', 'receipts');

/**
 * Strictly synthetic QA test IBANs containing the mandatory `TEST` bank marker (V1 §4.3).
 * Never real bank accounts.
 */
export const QA_SYNTHETIC_IBAN_AC1 = 'RO99TEST0000000000009999';
export const QA_MASKED_IBAN_AC1 = 'RO99 **** 9999';

export const QA_SYNTHETIC_IBAN_SWEEP = 'RO88TEST0000000000008842';
export const QA_MASKED_IBAN_SWEEP = 'RO88 **** 8842';

export function loadQaReceiptFixture(
  filename: 'valid-receipt.png' | 'valid-receipt.pdf' | 'evil-xss.svg' | 'fake-png.png'
): Buffer {
  return readFileSync(resolve(RECEIPTS_DIR, filename));
}

export interface QaHttpSession {
  readonly cookie: string;
  readonly csrfToken: string;
  jsonHeaders(includeCsrf?: boolean): Record<string, string>;
  multipartHeaders(includeCsrf?: boolean): Record<string, string>;
}

function mergeCookiesIntoJar(jar: Map<string, string>, response: Response): void {
  const rawList =
    response.headers.getSetCookie?.() ??
    (response.headers.get('set-cookie') ? [response.headers.get('set-cookie')!] : []);
  for (const raw of rawList) {
    const firstSegment = raw.split(';')[0]?.trim();
    if (!firstSegment) continue;
    const eqIdx = firstSegment.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = firstSegment.slice(0, eqIdx).trim();
    const val = firstSegment.slice(eqIdx + 1).trim();
    if (val === '') {
      jar.delete(name);
    } else {
      jar.set(name, val);
    }
  }
}

function serializeJar(jar: Map<string, string>): string {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

/**
 * Executes the genuine HTTP session & CSRF handshake (`GET /api/csrf` -> `POST /api/session` -> `GET /api/csrf`)
 * matching the documented E08 / curl flow without bypassing session routes.
 */
export async function loginQaUser(seedUserId: string): Promise<QaHttpSession> {
  const jar = new Map<string, string>();

  const preCsrfRes = await getCsrf(new Request('http://localhost:3000/api/csrf'));
  if (preCsrfRes.status !== 200) {
    throw new Error(`GET /api/csrf (pre-auth) failed with HTTP ${preCsrfRes.status}`);
  }
  mergeCookiesIntoJar(jar, preCsrfRes);
  const { token: preCsrfToken } = (await preCsrfRes.json()) as { token: string };

  const loginRes = await postSession(
    new Request('http://localhost:3000/api/session', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://localhost:3000',
        cookie: serializeJar(jar),
        [CSRF_HEADER_NAME]: preCsrfToken,
      },
      body: JSON.stringify({ seedUserId }),
    })
  );
  if (loginRes.status !== 200) {
    const errText = await loginRes.text();
    throw new Error(
      `POST /api/session for ${seedUserId} failed with HTTP ${loginRes.status}: ${errText}`
    );
  }
  mergeCookiesIntoJar(jar, loginRes);

  const sessCsrfRes = await getCsrf(
    new Request('http://localhost:3000/api/csrf', {
      headers: { cookie: serializeJar(jar) },
    })
  );
  if (sessCsrfRes.status !== 200) {
    throw new Error(`GET /api/csrf (session-bound) failed with HTTP ${sessCsrfRes.status}`);
  }
  mergeCookiesIntoJar(jar, sessCsrfRes);
  const { token: csrfToken } = (await sessCsrfRes.json()) as { token: string };
  const cookie = serializeJar(jar);

  return {
    cookie,
    csrfToken,
    jsonHeaders(includeCsrf: boolean = true): Record<string, string> {
      return {
        'content-type': 'application/json',
        origin: 'http://localhost:3000',
        cookie,
        ...(includeCsrf ? { [CSRF_HEADER_NAME]: csrfToken } : {}),
      };
    },
    multipartHeaders(includeCsrf: boolean = true): Record<string, string> {
      return {
        origin: 'http://localhost:3000',
        cookie,
        ...(includeCsrf ? { [CSRF_HEADER_NAME]: csrfToken } : {}),
      };
    },
  };
}

export function formatBucharestYearMonth(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Bucharest',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(date);
  const year = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const month = parts.find((p) => p.type === 'month')?.value ?? '12';
  return `${year}-${month}`;
}
