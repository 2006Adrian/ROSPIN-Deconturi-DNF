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
    'revisions', (SELECT count(*) FROM "ExpenseRevision"),
    'revisionAttachments', (SELECT count(*) FROM "ExpenseRevisionAttachment"),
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
      '--quiet-pull',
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

/**
 * Validates `tar -tvf` listing lines before extracting a private attachment archive.
 * Rejects non-regular/non-directory entries (symlinks, hardlinks, device nodes, FIFOs)
 * as well as absolute paths, backslashes, or `..` traversal segments.
 */
export function validateTarListing(entries) {
  const lines = entries
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter(Boolean);
  for (const line of lines) {
    if (!line.startsWith('-') && !line.startsWith('d')) {
      throw new Error(
        'The attachment archive contains entries other than directories or regular files.'
      );
    }
    const match = /^\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+(.+)$/.exec(line);
    if (!match) {
      throw new Error('The attachment archive contains an unreadable tar listing entry.');
    }
    const entryPath = match[1];
    if (
      entryPath.startsWith('/') ||
      entryPath.includes('\\') ||
      entryPath.split('/').some((segment) => segment === '..')
    ) {
      throw new Error('The attachment archive contains an unsafe entry path.');
    }
  }
}
