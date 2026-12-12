import { closeSync, openSync } from 'node:fs';
import { access, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import {
  compose,
  databaseProof,
  digest,
  storageProof,
  DATABASE_DUMP,
  MANIFEST,
  STORAGE,
  STORAGE_ARCHIVE,
} from './backup-shared.mjs';

const [project, output] = process.argv.slice(2);
if (!project || !output)
  throw new Error('Usage: node scripts/backup.mjs <compose-project> <new-backup-directory>');
const destination = resolve(output);
const exists = await access(destination).then(
  () => true,
  (error) => {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
);
if (exists) throw new Error('Backup destination already exists.');
const stage = join(dirname(destination), `.rospin-backup-${randomUUID()}`);
await mkdir(stage, { recursive: false, mode: 0o700 });
let appRunning = false;
try {
  appRunning = Boolean(
    compose(project, ['ps', '--status', 'running', '-q', 'app'], { capture: true })
  );
  if (appRunning) compose(project, ['stop', 'app']);
  const dump = openSync(join(stage, DATABASE_DUMP), 'wx', 0o600);
  try {
    compose(
      project,
      [
        'exec',
        '-T',
        'postgres',
        'sh',
        '-ec',
        'exec pg_dump --format=custom -U "$POSTGRES_USER" "$POSTGRES_DB"',
      ],
      { outputFd: dump }
    );
  } finally {
    closeSync(dump);
  }
  const archive = openSync(join(stage, STORAGE_ARCHIVE), 'wx', 0o600);
  try {
    compose(
      project,
      [
        'run',
        '--rm',
        '--no-deps',
        '-T',
        '--entrypoint',
        'tar',
        'app',
        '-C',
        STORAGE,
        '-cf',
        '-',
        '.',
      ],
      { outputFd: archive }
    );
  } finally {
    closeSync(archive);
  }
  const manifest = {
    version: 1,
    createdAt: new Date().toISOString(),
    files: {
      [DATABASE_DUMP]: await digest(join(stage, DATABASE_DUMP)),
      [STORAGE_ARCHIVE]: await digest(join(stage, STORAGE_ARCHIVE)),
    },
    database: databaseProof(project),
    storageDigest: createHash('sha256').update(storageProof(project)).digest('hex'),
  };
  await writeFile(join(stage, MANIFEST), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
  await rename(stage, destination);
  console.log(`Backup verified and written to ${destination}`);
} finally {
  await rm(stage, { recursive: true, force: true });
  if (appRunning) compose(project, ['start', 'app']);
}
