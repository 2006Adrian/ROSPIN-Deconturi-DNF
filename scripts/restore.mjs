import { createHash } from 'node:crypto';
import { closeSync, openSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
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

const [backup, project] = process.argv.slice(2);
if (!backup || !project || !/^[a-z0-9][a-z0-9_-]*$/.test(project)) {
  throw new Error('Usage: node scripts/restore.mjs <backup-directory> <fresh-compose-project>');
}
const folder = resolve(backup);
const manifest = JSON.parse(await readFile(join(folder, MANIFEST), 'utf8'));
if (manifest.version !== 1) throw new Error('Unsupported backup manifest version.');
for (const name of [DATABASE_DUMP, STORAGE_ARCHIVE]) {
  if ((await digest(join(folder, name))) !== manifest.files[name])
    throw new Error(`Checksum mismatch: ${name}`);
}
const label = `label=com.docker.compose.project=${project}`;
if (
  docker(['ps', '-aq', '--filter', label], { capture: true }) ||
  docker(['volume', 'ls', '-q', '--filter', label], { capture: true })
) {
  throw new Error('Restore requires a separate project with no existing containers or volumes.');
}

try {
  // A new project has no image yet. Build it first so build output never mixes with captured output.
  compose(project, ['build', 'app']);
  compose(project, ['up', '-d', '--wait', 'postgres']);
  const listing = openSync(join(folder, STORAGE_ARCHIVE), 'r');
  try {
    const entries = compose(
      project,
      ['run', '--rm', '--no-deps', '-T', '--entrypoint', 'tar', 'app', '-tvf', '-'],
      { inputFd: listing, capture: true }
    );
    validateTarListing(entries);
  } finally {
    closeSync(listing);
  }
  const dump = openSync(join(folder, DATABASE_DUMP), 'r');
  try {
    compose(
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
    closeSync(dump);
  }
  const archive = openSync(join(folder, STORAGE_ARCHIVE), 'r');
  try {
    compose(
      project,
      ['run', '--rm', '--no-deps', '-T', '--entrypoint', 'tar', 'app', '-C', STORAGE, '-xf', '-'],
      { inputFd: archive }
    );
  } finally {
    closeSync(archive);
  }
  const fileProof = createHash('sha256').update(storageProof(project)).digest('hex');
  if (
    fileProof !== manifest.storageDigest ||
    JSON.stringify(databaseProof(project)) !== JSON.stringify(manifest.database)
  ) {
    throw new Error('Restored database or attachment proof differs from the backup.');
  }
  console.log(
    `Restore verified for ${project}. The database is running and the app can be started for inspection.`
  );
} catch (error) {
  try {
    compose(project, ['down', '--volumes']);
  } catch {
    // Preserve the original restore failure if best-effort cleanup also fails.
  }
  throw error;
}
