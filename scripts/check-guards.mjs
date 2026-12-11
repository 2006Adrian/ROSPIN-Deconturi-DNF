/**
 * Operational guard checks (AGENTS.md §§6.1, 16; Technical Errata E16, E17):
 * 1. Ensures `prisma db push` is never used in scripts, Docker, or CI workflows.
 * 2. Ensures MIT LICENSE and .env.example exist, and no tracked .env secret files exist.
 * 3. Scans tracked source/config files for obvious committed secret patterns.
 */
import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const errors = [];

if (!existsSync(join(root, 'LICENSE'))) {
  errors.push('Missing MIT LICENSE file at repository root.');
} else {
  const lic = readFileSync(join(root, 'LICENSE'), 'utf8');
  if (!lic.includes('MIT License')) {
    errors.push('LICENSE file does not contain MIT License text.');
  }
}

if (!existsSync(join(root, '.env.example'))) {
  errors.push('Missing .env.example at repository root.');
}

// Check tracked files via git ls-files
const tracked = execSync('git ls-files', { encoding: 'utf8' })
  .split(/\r?\n/)
  .map((s) => s.trim())
  .filter(Boolean);

for (const file of tracked) {
  if (/^\.env($|\.(?!example$))/.test(file)) {
    errors.push(`Tracked real environment file forbidden: ${file}`);
  }
}

// Check operational scripts/workflows/docker/package.json for prohibited `prisma db push`
const guardFiles = [
  'package.json',
  'Dockerfile',
  'docker-compose.yml',
  'docker-entrypoint.sh',
  '.github/workflows/ci.yml',
];

for (const rel of guardFiles) {
  const full = join(root, rel);
  if (!existsSync(full)) continue;
  const content = readFileSync(full, 'utf8');
  if (/\bprisma\s+db\s+push\b/i.test(content)) {
    errors.push(`Prohibited command "prisma db push" found in ${rel}`);
  }
}

// Basic secret pattern scan on tracked non-doc text files
const SECRET_PATTERNS = [
  { name: 'GitHub PAT', re: /\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{20,}\b/ },
  { name: 'Private Key', re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { name: 'AWS Access Key', re: /\bAKIA[0-9A-Z]{16}\b/ },
];

for (const rel of tracked) {
  if (
    rel.endsWith('.pdf') ||
    rel.endsWith('.png') ||
    rel.endsWith('.jpg') ||
    rel.endsWith('.rar')
  ) {
    continue;
  }
  const full = join(root, rel);
  if (!existsSync(full)) continue;
  const content = readFileSync(full, 'utf8');
  for (const pat of SECRET_PATTERNS) {
    if (pat.re.test(content)) {
      errors.push(`Potential ${pat.name} secret pattern detected in ${rel}`);
    }
  }
}

if (errors.length > 0) {
  console.error('Guard checks FAILED:');
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}

console.log(
  'OK: Policy & secret guards passed (no prisma db push, MIT LICENSE present, no secrets).'
);
