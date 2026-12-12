import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

interface RestoreDeps {
  compose: (project: string, args: string[], options?: Record<string, unknown>) => string;
  databaseProof: (project: string) => unknown;
  digest: (path: string) => Promise<string>;
  docker: (args: string[], options?: Record<string, unknown>) => string;
  storageProof: (project: string) => string;
  validateTarListing: (entries: string) => void;
  openSync: (path: string, flags: string) => number;
  closeSync: (fd: number) => void;
  readFile: (path: string, encoding: string) => Promise<string>;
  log: (...args: unknown[]) => void;
}

async function loadRestoreModule() {
  return (await import(pathToFileURL(resolve(process.cwd(), 'scripts', 'restore.mjs')).href)) as {
    restoreBackup: (
      backup: string,
      project: string,
      overrides?: Partial<RestoreDeps>
    ) => Promise<void>;
  };
}

async function loadBackupSharedModule() {
  return (await import(
    pathToFileURL(resolve(process.cwd(), 'scripts', 'backup-shared.mjs')).href
  )) as {
    validateTarListing: (entries: string) => void;
  };
}

function makeValidSetup(overrides: Partial<RestoreDeps> = {}) {
  const storageListing =
    'a1b2c3d4e5f6  ./objects/demo-fixtures/standard-receipt-001.png\n9f8e7d6c5b4a  ./objects/demo-fixtures/restricted-invoice-002.pdf';
  const storageDigest = createHash('sha256').update(storageListing).digest('hex');
  const database = {
    expenses: 3,
    attachments: 2,
    revisions: 0,
    revisionAttachments: 0,
    auditCount: 1,
    auditDigest: 'd41d8cd98f00b204e9800998ecf8427e',
  };
  const manifest = {
    version: 1,
    createdAt: '2026-12-12T18:00:00.000Z',
    files: {
      'database.dump': 'dump-sha256',
      'attachments.tar': 'archive-sha256',
    },
    database,
    storageDigest,
  };

  let nextFd = 10;
  const openFds = new Set<number>();
  const composeCalls: Array<{
    project: string;
    args: string[];
    options?: Record<string, unknown>;
  }> = [];

  const deps: RestoreDeps = {
    compose: vi.fn((project: string, args: string[], options?: Record<string, unknown>) => {
      composeCalls.push({ project, args, options });
      if (args[0] === 'run' && args.includes('-tvf')) {
        return [
          'drwxr-xr-x root/root 0 2026-12-12 12:00 ./',
          'drwxr-xr-x root/root 0 2026-12-12 12:00 ./objects/',
          '-rw-r--r-- root/root 123 2026-12-12 12:00 ./objects/demo-fixtures/standard-receipt-001.png',
        ].join('\n');
      }
      return '';
    }),
    databaseProof: vi.fn(() => ({ ...database })),
    digest: vi.fn(async (filePath: string) =>
      filePath.endsWith('database.dump') ? 'dump-sha256' : 'archive-sha256'
    ),
    docker: vi.fn(() => ''),
    storageProof: vi.fn(() => storageListing),
    validateTarListing: vi.fn(),
    openSync: vi.fn(() => {
      const fd = nextFd++;
      openFds.add(fd);
      return fd;
    }),
    closeSync: vi.fn((fd: number) => {
      openFds.delete(fd);
    }),
    readFile: vi.fn(async () => JSON.stringify(manifest)),
    log: vi.fn(),
    ...overrides,
  };

  return { deps, composeCalls, openFds, manifest };
}

describe('Backup restore script (OPS-01 / #30)', () => {
  it('builds the app image without capturing stdout before any compose run command', async () => {
    const { restoreBackup } = await loadRestoreModule();
    const { validateTarListing } = await loadBackupSharedModule();
    const { deps, composeCalls, openFds } = makeValidSetup({ validateTarListing });

    await restoreBackup('/tmp/rospin-backup', 'rospin-restore-check', deps);

    expect(composeCalls.map((call) => call.args[0])).toEqual(['build', 'run', 'up', 'exec', 'run']);
    expect(composeCalls[0]).toEqual({
      project: 'rospin-restore-check',
      args: ['build', 'app'],
      options: undefined,
    });
    expect(composeCalls[1]?.args).toContain('--quiet-pull');
    expect(composeCalls[1]?.options?.capture).toBe(true);
    expect(composeCalls[4]?.args).toContain('--quiet-pull');
    expect(openFds.size).toBe(0);
    expect(deps.log).toHaveBeenCalledWith(
      expect.stringContaining('Restore verified for rospin-restore-check.')
    );
  });

  it('rejects build output lines in tar listings (regression for #30)', async () => {
    const { validateTarListing } = await loadBackupSharedModule();

    expect(() =>
      validateTarListing(
        [
          'Image rospin-restore-check-app Building',
          'drwxr-xr-x root/root 0 2026-12-12 12:00 ./',
        ].join('\n')
      )
    ).toThrow(/regular files/i);

    expect(() =>
      validateTarListing('#0 building with "default" instance using docker driver')
    ).toThrow(/regular files/i);
  });

  it('validates the tar archive before starting postgres and cleans up on failure', async () => {
    const { restoreBackup } = await loadRestoreModule();
    const { validateTarListing } = await loadBackupSharedModule();
    const { deps, composeCalls, openFds } = makeValidSetup({
      validateTarListing,
      compose: vi.fn((project: string, args: string[], options?: Record<string, unknown>) => {
        composeCalls.push({ project, args, options });
        if (args[0] === 'run' && args.includes('-tvf')) {
          return 'lrwxrwxrwx root/root 0 2026-12-12 12:00 ./evil -> /etc/passwd';
        }
        return '';
      }),
    });

    await expect(restoreBackup('/tmp/rospin-backup', 'rospin-restore-check', deps)).rejects.toThrow(
      /regular files/i
    );

    expect(composeCalls.map((call) => call.args[0])).toEqual(['build', 'run', 'down']);
    expect(composeCalls[2]?.args).toEqual(['down', '--volumes', '--remove-orphans']);
    expect(openFds.size).toBe(0);
  });

  it('rejects invalid arguments, unsupported manifests, and checksum mismatches before touching Docker', async () => {
    const { restoreBackup } = await loadRestoreModule();
    const { deps } = makeValidSetup();

    await expect(restoreBackup('', 'rospin-restore-check', deps)).rejects.toThrow(/Usage:/);
    await expect(restoreBackup('/tmp/backup', 'Invalid_Project', deps)).rejects.toThrow(/Usage:/);

    const badManifest = makeValidSetup({
      readFile: vi.fn(async () => JSON.stringify({ version: 2 })),
    });
    await expect(
      restoreBackup('/tmp/backup', 'rospin-restore-check', badManifest.deps)
    ).rejects.toThrow(/Unsupported backup manifest version/);
    expect(badManifest.deps.docker).not.toHaveBeenCalled();
    expect(badManifest.deps.compose).not.toHaveBeenCalled();

    const badChecksum = makeValidSetup({
      digest: vi.fn(async () => 'wrong-digest'),
    });
    await expect(
      restoreBackup('/tmp/backup', 'rospin-restore-check', badChecksum.deps)
    ).rejects.toThrow(/Checksum mismatch: database\.dump/);
    expect(badChecksum.deps.docker).not.toHaveBeenCalled();
    expect(badChecksum.deps.compose).not.toHaveBeenCalled();
  });

  it('refuses to restore into an existing project without tearing it down', async () => {
    const { restoreBackup } = await loadRestoreModule();
    const { deps } = makeValidSetup({
      docker: vi.fn((args: string[]) => (args[0] === 'volume' ? 'existing-vol' : '')),
    });

    await expect(restoreBackup('/tmp/backup', 'rospin-existing', deps)).rejects.toThrow(
      /no existing containers or volumes/i
    );
    expect(deps.compose).not.toHaveBeenCalled();
  });

  it('cleans up the temporary project on proof mismatch and preserves the original error if cleanup fails', async () => {
    const { restoreBackup } = await loadRestoreModule();
    const { deps, composeCalls } = makeValidSetup({
      storageProof: vi.fn(() => 'tampered-storage-output'),
    });

    const originalCompose = deps.compose;
    deps.compose = vi.fn((project: string, args: string[], options?: Record<string, unknown>) => {
      if (args[0] === 'down') {
        composeCalls.push({ project, args, options });
        throw new Error('docker down failed');
      }
      return originalCompose(project, args, options);
    });

    await expect(restoreBackup('/tmp/backup', 'rospin-restore-check', deps)).rejects.toThrow(
      /Restored database or attachment proof differs from the backup/
    );
    expect(composeCalls.at(-1)?.args).toEqual(['down', '--volumes', '--remove-orphans']);
  });
});
