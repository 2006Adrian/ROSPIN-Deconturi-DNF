/**
 * LocalDiskStorageProvider — Private local volume implementation of frozen `StorageProvider`
 * (Issue #10 / G0-05, Technical Errata E10, AGENTS.md §9.1).
 *
 * Security & atomicity invariants:
 * - Resolves base directory from `ATTACHMENTS_STORAGE_DIR` and refuses any path inside `public/`.
 * - Generates random UUID opaque storage keys (never original filenames or public URLs).
 * - Separates uncommitted `staging/` from committed `objects/` for safe rollback cleanup.
 * - Rejects path traversal (`..`, `\`, leading `/`, null bytes, drive prefixes, symlinks).
 */

import { createHash, randomUUID } from 'node:crypto';
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rmdir,
  stat,
  lstat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { StagedFileHandle, StorageProvider } from '@/shared/contracts/storage';

const MIME_TO_EXT: Readonly<Record<string, string>> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'application/pdf': '.pdf',
};

const VALID_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export interface LocalDiskStorageProviderOptions {
  readonly baseDir?: string;
}

export interface CleanupOrphansOptions {
  /** Minimum age (ms) before unreferenced staging files are swept (default 300000). */
  readonly stagingMinAgeMs?: number;
}

function normalizeForCompare(target: string): string {
  return process.platform === 'win32' ? target.toLowerCase() : target;
}

function assertNotInsidePublic(resolvedBaseDir: string): void {
  const publicDir = resolve(process.cwd(), 'public');
  const normBase = normalizeForCompare(resolvedBaseDir);
  const normPublic = normalizeForCompare(publicDir);
  if (normBase === normPublic || normBase.startsWith(normPublic + sep)) {
    throw new Error('ATTACHMENTS_STORAGE_DIR must be outside public/.');
  }
}

function validateStorageKeySegments(storageKey: string): string[] {
  if (
    typeof storageKey !== 'string' ||
    storageKey.length === 0 ||
    storageKey.length > 256 ||
    storageKey.includes('\0') ||
    storageKey.includes('\\') ||
    storageKey.startsWith('/') ||
    /^[A-Za-z]:/.test(storageKey)
  ) {
    throw new Error('Invalid attachment storage key.');
  }

  const segments = storageKey.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || !VALID_SEGMENT_RE.test(seg)) {
      throw new Error('Invalid attachment storage key.');
    }
  }
  return segments;
}

function resolveContainedPath(rootDir: string, storageKey: string): string {
  const resolvedRoot = resolve(rootDir);
  const segments = validateStorageKeySegments(storageKey);
  const resolvedTarget = resolve(resolvedRoot, ...segments);
  const rel = relative(resolvedRoot, resolvedTarget);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error('Storage key escapes configured root directory.');
  }
  return resolvedTarget;
}

async function isRegularFileNoSymlink(filePath: string): Promise<boolean> {
  try {
    const info = await lstat(filePath);
    return info.isFile() && !info.isSymbolicLink();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }
    throw err;
  }
}

async function collectFiles(
  rootDir: string,
  currentDir: string,
  out: Array<{ readonly key: string; readonly fullPath: string; readonly mtimeMs: number }>
): Promise<void> {
  let entries;
  try {
    entries = await readdir(currentDir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return;
    }
    throw err;
  }

  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      continue;
    }
    const fullPath = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      await collectFiles(rootDir, fullPath, out);
    } else if (entry.isFile()) {
      const info = await stat(fullPath);
      const relKey = relative(rootDir, fullPath).split(sep).join('/');
      out.push({ key: relKey, fullPath, mtimeMs: info.mtimeMs });
    }
  }
}

async function removeEmptySubdirs(rootDir: string, currentDir: string): Promise<void> {
  let entries;
  try {
    entries = await readdir(currentDir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return;
    }
    throw err;
  }

  for (const entry of entries) {
    if (entry.isDirectory() && !entry.isSymbolicLink()) {
      const child = join(currentDir, entry.name);
      await removeEmptySubdirs(rootDir, child);
      try {
        const remaining = await readdir(child);
        if (remaining.length === 0) {
          await rmdir(child);
        }
      } catch {
        // Best-effort cleanup of empty directories
      }
    }
  }
}

export class LocalDiskStorageProvider implements StorageProvider {
  private readonly explicitBaseDir?: string;

  constructor(options: LocalDiskStorageProviderOptions = {}) {
    if (options.baseDir !== undefined) {
      const resolved = resolve(options.baseDir);
      assertNotInsidePublic(resolved);
      this.explicitBaseDir = resolved;
    }
  }

  getBaseDir(): string {
    if (this.explicitBaseDir !== undefined) {
      return this.explicitBaseDir;
    }
    const configured = process.env.ATTACHMENTS_STORAGE_DIR?.trim();
    const resolved = resolve(
      configured && configured.length > 0
        ? configured
        : join(process.cwd(), 'storage', 'attachments')
    );
    assertNotInsidePublic(resolved);
    return resolved;
  }

  private getStagingDir(): string {
    return join(this.getBaseDir(), 'staging');
  }

  private getObjectsDir(): string {
    return join(this.getBaseDir(), 'objects');
  }

  async stage(content: Buffer, mimeType: string): Promise<StagedFileHandle> {
    if (!Buffer.isBuffer(content)) {
      throw new Error('Staged attachment content must be a Buffer.');
    }

    const ext = MIME_TO_EXT[mimeType.toLowerCase()] ?? '.bin';
    const storageKey = `${randomUUID()}${ext}`;
    const sha256 = createHash('sha256').update(content).digest('hex');

    const stagingDir = this.getStagingDir();
    const targetPath = resolveContainedPath(stagingDir, storageKey);
    await mkdir(dirname(targetPath), { recursive: true });
    await writeFile(targetPath, content, { flag: 'wx' });

    return {
      storageKey,
      sizeBytes: content.length,
      sha256,
    };
  }

  async finalize(storageKey: string): Promise<void> {
    const srcPath = resolveContainedPath(this.getStagingDir(), storageKey);
    const destPath = resolveContainedPath(this.getObjectsDir(), storageKey);
    await mkdir(dirname(destPath), { recursive: true });

    try {
      await rename(srcPath, destPath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        if (await isRegularFileNoSymlink(destPath)) {
          return;
        }
        throw new Error(`Staged file not found for finalization: ${storageKey}`);
      }
      if (code === 'EEXIST' || code === 'EPERM') {
        if (await isRegularFileNoSymlink(destPath)) {
          await unlink(srcPath).catch(() => {});
          return;
        }
      }
      throw err;
    }
  }

  async read(storageKey: string): Promise<Buffer> {
    const objectPath = resolveContainedPath(this.getObjectsDir(), storageKey);
    const info = await lstat(objectPath);
    if (!info.isFile() || info.isSymbolicLink()) {
      throw new Error(`Invalid attachment object entry: ${storageKey}`);
    }
    return readFile(objectPath);
  }

  async delete(storageKey: string): Promise<void> {
    const objectPath = resolveContainedPath(this.getObjectsDir(), storageKey);
    const stagingPath = resolveContainedPath(this.getStagingDir(), storageKey);

    for (const candidate of [stagingPath, objectPath]) {
      try {
        const info = await lstat(candidate);
        if (info.isSymbolicLink()) {
          throw new Error(`Refusing to delete symlinked path: ${storageKey}`);
        }
        await unlink(candidate);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw err;
        }
      }
    }
  }

  async exists(storageKey: string): Promise<boolean> {
    const objectPath = resolveContainedPath(this.getObjectsDir(), storageKey);
    if (await isRegularFileNoSymlink(objectPath)) {
      return true;
    }
    const stagingPath = resolveContainedPath(this.getStagingDir(), storageKey);
    return isRegularFileNoSymlink(stagingPath);
  }

  async cleanupOrphans(
    validStorageKeys: ReadonlySet<string>,
    options: CleanupOrphansOptions = {}
  ): Promise<string[]> {
    const deleted = new Set<string>();
    const objectsDir = this.getObjectsDir();
    const stagingDir = this.getStagingDir();
    const minAgeMs = options.stagingMinAgeMs ?? 5 * 60 * 1000;
    const cutoffMs = Date.now() - Math.max(0, minAgeMs);

    const objectFiles: Array<{
      readonly key: string;
      readonly fullPath: string;
      readonly mtimeMs: number;
    }> = [];
    await collectFiles(objectsDir, objectsDir, objectFiles);
    for (const file of objectFiles) {
      if (!validStorageKeys.has(file.key)) {
        try {
          await unlink(file.fullPath);
          deleted.add(file.key);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw err;
          }
        }
      }
    }

    const stagingFiles: Array<{
      readonly key: string;
      readonly fullPath: string;
      readonly mtimeMs: number;
    }> = [];
    await collectFiles(stagingDir, stagingDir, stagingFiles);

    // Self-heal E09 crash window: if the DB tx committed but finalize() never moved the file,
    // the key exists in staging/ and not in objects/. Promote it instead of treating it as garbage.
    for (const key of validStorageKeys) {
      const stagingPath = resolveContainedPath(stagingDir, key);
      const objectPath = resolveContainedPath(objectsDir, key);
      if (
        (await isRegularFileNoSymlink(stagingPath)) &&
        !(await isRegularFileNoSymlink(objectPath))
      ) {
        await mkdir(dirname(objectPath), { recursive: true });
        try {
          await rename(stagingPath, objectPath);
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (code !== 'ENOENT' || !(await isRegularFileNoSymlink(objectPath))) {
            throw err;
          }
        }
      }
    }

    for (const file of stagingFiles) {
      if (!validStorageKeys.has(file.key) && (minAgeMs <= 0 || file.mtimeMs <= cutoffMs)) {
        try {
          await unlink(file.fullPath);
          deleted.add(file.key);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw err;
          }
        }
      }
    }

    await removeEmptySubdirs(objectsDir, objectsDir);
    await removeEmptySubdirs(stagingDir, stagingDir);

    return Array.from(deleted).sort();
  }
}

export const localDiskStorageProvider = new LocalDiskStorageProvider();
