import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalDiskStorageProvider } from '@/infrastructure/storage/local-disk-storage.provider';

describe('G0-05 LocalDiskStorageProvider (E10)', () => {
  const tempDirs: string[] = [];

  async function createTempProvider(): Promise<{
    readonly dir: string;
    readonly provider: LocalDiskStorageProvider;
  }> {
    const dir = await mkdtemp(join(tmpdir(), 'rospin-storage-unit-'));
    tempDirs.push(dir);
    return { dir, provider: new LocalDiskStorageProvider({ baseDir: dir }) };
  }

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('refuses any storage directory inside public/', () => {
    expect(
      () => new LocalDiskStorageProvider({ baseDir: resolve(process.cwd(), 'public') })
    ).toThrow();
    expect(
      () => new LocalDiskStorageProvider({ baseDir: resolve(process.cwd(), 'public', 'uploads') })
    ).toThrow();
  });

  it('stages with random UUID key and SHA-256, finalizes idempotently, reads, and deletes idempotently', async () => {
    const { dir, provider } = await createTempProvider();
    const content = Buffer.from('synthetic-receipt-png-bytes');

    const staged = await provider.stage(content, 'image/png');
    expect(staged.storageKey).toMatch(/^[0-9a-f-]{36}\.png$/);
    expect(staged.sizeBytes).toBe(content.length);
    expect(staged.sha256).toHaveLength(64);
    expect(await provider.exists(staged.storageKey)).toBe(true);

    // Unfinalized staged file is NOT readable from objects/ yet
    await expect(provider.read(staged.storageKey)).rejects.toThrow();

    await provider.finalize(staged.storageKey);
    // Idempotent second finalize call
    await provider.finalize(staged.storageKey);

    expect(await provider.exists(staged.storageKey)).toBe(true);
    const readBack = await provider.read(staged.storageKey);
    expect(readBack.equals(content)).toBe(true);

    // Verify physical file is stored under objects/ outside public/
    const onDisk = await readFile(join(dir, 'objects', staged.storageKey));
    expect(onDisk.equals(content)).toBe(true);

    await provider.delete(staged.storageKey);
    expect(await provider.exists(staged.storageKey)).toBe(false);
    // Idempotent second delete call
    await provider.delete(staged.storageKey);
  });

  it('prevents path traversal across all storage methods', async () => {
    const { provider } = await createTempProvider();
    const maliciousKeys = [
      '../etc/passwd',
      '..\\secret.pdf',
      '/etc/passwd',
      'a/../b.png',
      'C:\\Windows\\win.ini',
      'good\0evil.png',
      '.env',
      '',
    ];

    for (const key of maliciousKeys) {
      await expect(provider.exists(key)).rejects.toThrow();
      await expect(provider.read(key)).rejects.toThrow();
      await expect(provider.delete(key)).rejects.toThrow();
      await expect(provider.finalize(key)).rejects.toThrow();
    }
  });

  it('sweeps orphaned files in objects/ and staging/ while preserving valid DB keys', async () => {
    const { dir, provider } = await createTempProvider();

    const validStaged = await provider.stage(Buffer.from('valid-content'), 'application/pdf');
    await provider.finalize(validStaged.storageKey);

    const orphanStaged = await provider.stage(Buffer.from('orphan-staged'), 'image/jpeg');

    const nestedOrphanDir = join(dir, 'objects', 'stale-dir');
    await mkdir(nestedOrphanDir, { recursive: true });
    await writeFile(join(nestedOrphanDir, 'orphan-object.png'), Buffer.from('orphan-obj'));

    const deleted = await provider.cleanupOrphans(new Set([validStaged.storageKey]), {
      stagingMinAgeMs: 0,
    });
    expect(deleted.sort()).toEqual([orphanStaged.storageKey, 'stale-dir/orphan-object.png'].sort());
    expect(await provider.exists(validStaged.storageKey)).toBe(true);
    expect(await provider.exists(orphanStaged.storageKey)).toBe(false);
    expect(await provider.exists('stale-dir/orphan-object.png')).toBe(false);
  });

  it('defaults to a staging grace window and self-heals DB-committed keys stuck in staging/', async () => {
    const { dir, provider } = await createTempProvider();

    const freshOrphan = await provider.stage(Buffer.from('active-upload'), 'image/png');
    const committedStuck = await provider.stage(Buffer.from('committed-bytes'), 'application/pdf');

    const deleted = await provider.cleanupOrphans(new Set([committedStuck.storageKey]));

    // A fresh staged upload must NOT be deleted by a concurrent cleanup (E09 race).
    expect(deleted).toEqual([]);
    expect(await provider.exists(freshOrphan.storageKey)).toBe(true);

    // A DB-committed key left in staging/ after a crash is promoted to objects/ and readable.
    const promoted = await readFile(join(dir, 'objects', committedStuck.storageKey));
    expect(promoted.equals(Buffer.from('committed-bytes'))).toBe(true);
    expect(
      (await provider.read(committedStuck.storageKey)).equals(Buffer.from('committed-bytes'))
    ).toBe(true);
  });
});
