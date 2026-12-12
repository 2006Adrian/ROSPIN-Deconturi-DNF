import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as readiness from '@/infrastructure/readiness';
import { GET as health } from '@/app/api/health/route';
import { GET as ready } from '@/app/api/ready/route';

afterEach(() => vi.restoreAllMocks());

describe('Operations probes', () => {
  it('distinguishes process liveness from database and storage readiness', async () => {
    const healthRes = health();
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get('cache-control')).toBe('no-store');
    expect(await healthRes.json()).toEqual({ status: 'ok' });
    expect(
      await readiness.isReady(
        async () => [],
        async () => {}
      )
    ).toBe(true);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(
      readiness.isReady(
        async () => {
          throw new Error('private database connection');
        },
        async () => {}
      )
    ).resolves.toBe(false);
    await expect(
      readiness.isReady(
        async () => [],
        async () => {
          throw new Error('private storage path');
        }
      )
    ).resolves.toBe(false);
    expect(warn.mock.calls.map(([message]) => JSON.parse(message).event)).toEqual([
      'READY_DATABASE_UNAVAILABLE',
      'READY_STORAGE_UNAVAILABLE',
    ]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('private');
  });

  it('serves HTTP 200 or 503 with Cache-Control: no-store on GET /api/ready', async () => {
    vi.spyOn(readiness, 'isReady').mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    const okRes = await ready();
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('cache-control')).toBe('no-store');
    expect(await okRes.json()).toEqual({ status: 'ready' });

    const downRes = await ready();
    expect(downRes.status).toBe(503);
    expect(downRes.headers.get('cache-control')).toBe('no-store');
    expect(await downRes.json()).toEqual({ status: 'unavailable' });
  });

  it('validates backup tar listings for empty archives, symlinks, and traversal paths', async () => {
    const { validateTarListing } = (await import(
      pathToFileURL(resolve(process.cwd(), 'scripts', 'backup-shared.mjs')).href
    )) as { validateTarListing: (entries: string) => void };

    expect(() => validateTarListing('')).not.toThrow();
    expect(() =>
      validateTarListing(
        [
          'drwxr-xr-x root/root 0 2026-12-12 12:00 ./',
          'drwxr-xr-x root/root 0 2026-12-12 12:00 ./objects/',
          '-rw-r--r-- root/root 123 2026-12-12 12:00 ./objects/receipt.png',
        ].join('\n')
      )
    ).not.toThrow();

    expect(() =>
      validateTarListing('lrwxrwxrwx root/root 0 2026-12-12 12:00 ./link -> /etc/passwd')
    ).toThrow(/regular files/i);
    expect(() =>
      validateTarListing('-rw-r--r-- root/root 10 2026-12-12 12:00 /etc/passwd')
    ).toThrow(/unsafe entry path/i);
    expect(() =>
      validateTarListing('-rw-r--r-- root/root 10 2026-12-12 12:00 ./objects/../../escape.txt')
    ).toThrow(/unsafe entry path/i);
  });
});
