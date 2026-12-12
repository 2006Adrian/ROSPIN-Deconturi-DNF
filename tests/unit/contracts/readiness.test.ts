import { afterEach, describe, expect, it, vi } from 'vitest';
import { isReady } from '@/infrastructure/readiness';
import { GET as health } from '@/app/api/health/route';

afterEach(() => vi.restoreAllMocks());

describe('Operations probes', () => {
  it('distinguishes process liveness from database and storage readiness', async () => {
    expect(await health().json()).toEqual({ status: 'ok' });
    expect(
      await isReady(
        async () => [],
        async () => {}
      )
    ).toBe(true);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(
      isReady(
        async () => {
          throw new Error('private database connection');
        },
        async () => {}
      )
    ).resolves.toBe(false);
    await expect(
      isReady(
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
});
