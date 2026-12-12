import { createHash } from 'node:crypto';
import { closeSync, openSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  compose,
  databaseProof,
  digest,
  docker,
  storageProof,
  validateTarListing,
  DATABASE_DUMP,
  MANIFEST,
  STORAGE,
  STORAGE_ARCHIVE,
} from './backup-shared.mjs';

const DEFAULT_DEPS = {
  compose,
  databaseProof,
  digest,
  docker,
  storageProof,
  validateTarListing,
  openSync,
  closeSync,
  readFile,
  log: console.log,
};

export async function restoreBackup(backup, project, overrides = {}) {
  const deps = { ...DEFAULT_DEPS, ...overrides };
  if (!backup || !project || !/^[a-z0-9][a-z0-9_-]*$/.test(project)) {
    throw new Error('Usage: node scripts/restore.mjs <backup-directory> <fresh-compose-project>');
  }
  const folder = resolve(backup);
  const manifest = JSON.parse(await deps.readFile(join(folder, MANIFEST), 'utf8'));
  if (
    !manifest ||
    typeof manifest !== 'object' ||
    manifest.version !== 1 ||
    !manifest.files ||
    typeof manifest.files !== 'object' ||
    typeof manifest.storageDigest !== 'string' ||
    !manifest.database ||
    typeof manifest.database !== 'object'
  ) {
    throw new Error('Unsupported backup manifest version.');
  }
  for (const name of [DATABASE_DUMP, STORAGE_ARCHIVE]) {
    if ((await deps.digest(join(folder, name))) !== manifest.files[name])
      throw new Error(`Checksum mismatch: ${name}`);
  }
  const label = `label=com.docker.compose.project=${project}`;
  if (
    deps.docker(['ps', '-aq', '--filter', label], { capture: true }) ||
    deps.docker(['volume', 'ls', '-q', '--filter', label], { capture: true })
  ) {
    throw new Error('Restore requires a separate project with no existing containers or volumes.');
  }

  try {
    // A new project has no image yet. Build it first so build output never mixes with captured output.
    deps.compose(project, ['build', 'app']);
    const listing = deps.openSync(join(folder, STORAGE_ARCHIVE), 'r');
    try {
      const entries = deps.compose(
        project,
        [
          'run',
          '--rm',
          '--no-deps',
          '-T',
          '--quiet-pull',
          '--entrypoint',
          'tar',
          'app',
          '-tvf',
          '-',
        ],
        { inputFd: listing, capture: true }
      );
      deps.validateTarListing(entries);
    } finally {
      deps.closeSync(listing);
    }
    deps.compose(project, ['up', '-d', '--wait', 'postgres']);
    const dump = deps.openSync(join(folder, DATABASE_DUMP), 'r');
    try {
      deps.compose(
        project,
        [
          'exec',
          '-T',
          'postgres',
          'sh',
          '-ec',
          'exec pg_restore --single-transaction --exit-on-error --no-owner --no-acl -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
        ],
        { inputFd: dump }
      );
    } finally {
      deps.closeSync(dump);
    }
    const archive = deps.openSync(join(folder, STORAGE_ARCHIVE), 'r');
    try {
      deps.compose(
        project,
        [
          'run',
          '--rm',
          '--no-deps',
          '-T',
          '--quiet-pull',
          '--entrypoint',
          'tar',
          'app',
          '-C',
          STORAGE,
          '-xf',
          '-',
        ],
        { inputFd: archive }
      );
    } finally {
      deps.closeSync(archive);
    }
    const fileProof = createHash('sha256').update(deps.storageProof(project)).digest('hex');
    if (
      fileProof !== manifest.storageDigest ||
      JSON.stringify(deps.databaseProof(project)) !== JSON.stringify(manifest.database)
    ) {
      throw new Error('Restored database or attachment proof differs from the backup.');
    }
    deps.log(
      `Restore verified for ${project}. The database is running and the app can be started for inspection.`
    );
  } catch (error) {
    try {
      deps.compose(project, ['down', '--volumes', '--remove-orphans']);
    } catch {
      // Preserve the original restore failure if best-effort cleanup also fails.
    }
    throw error;
  }
}

const isDirectRun =
  typeof process.argv[1] === 'string' &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  const [backup, project] = process.argv.slice(2);
  await restoreBackup(backup, project);
}
