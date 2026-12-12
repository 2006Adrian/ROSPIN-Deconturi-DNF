import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { spawnSync } from 'node:child_process';

export const STORAGE = '/var/lib/rospin/attachments';
export const DATABASE_DUMP = 'database.dump';
export const STORAGE_ARCHIVE = 'attachments.tar';
export const MANIFEST = 'manifest.json';

export function docker(args, { input, inputFd, outputFd, capture = false } = {}) {
  const result = spawnSync('docker', args, {
    input,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
    stdio: [
      inputFd ?? (input ? 'pipe' : 'ignore'),
      outputFd ?? (capture ? 'pipe' : 'inherit'),
      'inherit',
    ],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Docker ${args[0]} command failed`);
  return result.stdout?.trim() ?? '';
}

export function compose(project, args, options) {
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(project)) throw new Error('Invalid Compose project name.');
  return docker(['compose', '-p', project, ...args], options);
}

export function databaseProof(project) {
  const sql = `SELECT json_build_object(
    'expenses', (SELECT count(*) FROM "Expense"),
    'attachments', (SELECT count(*) FROM "Attachment"),
    'auditCount', count(*),
    'auditDigest', md5(coalesce(string_agg(to_jsonb(a)::text, ',' ORDER BY a.id), ''))
  ) FROM "AuditLog" a;`;
  return JSON.parse(
    compose(
      project,
      [
        'exec',
        '-T',
        'postgres',
        'sh',
        '-ec',
        'exec psql -X -v ON_ERROR_STOP=1 -At -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
      ],
      { input: sql, capture: true }
    )
  );
}

export function storageProof(project) {
  return compose(
    project,
    [
      'run',
      '--rm',
      '--no-deps',
      '-T',
      '--entrypoint',
      'sh',
      'app',
      '-ec',
      `cd ${STORAGE}; find . -type f -print0 | sort -z | xargs -0 -r sha256sum`,
    ],
    { capture: true }
  );
}

export async function digest(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}
