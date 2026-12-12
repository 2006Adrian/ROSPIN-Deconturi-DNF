/**
 * E16 — Automated dependency license verification against documented allowlist.
 * Scans package-lock.json / node_modules without introducing external copyleft audit tools.
 *
 * Reviewed optional transitive exception:
 * - `@img/sharp-*` (`LGPL-3.0-or-later`): optional native image-optimization binaries declared by
 *   `next` (`optional: true`), dynamically linked if ever installed and MIT-compatible when documented.
 *   All other copyleft / unknown licenses fail the build for manual review.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ALLOWED_TOKENS = new Set([
  'MIT',
  'MIT-0',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  '0BSD',
  'CC0-1.0',
  'CC-BY-4.0',
  'Unlicense',
  'BlueOak-1.0.0',
  'Python-2.0',
  'Zlib',
  'WTFPL',
  'MPL-2.0',
]);

const REVIEWED_OPTIONAL_EXCEPTIONS = [
  {
    prefix: 'node_modules/@img/sharp-',
    allowedLicenses: new Set([
      'LGPL-3.0-or-later',
      'Apache-2.0 AND LGPL-3.0-or-later',
      'Apache-2.0 AND LGPL-3.0-or-later AND MIT',
    ]),
  },
];

function isLicenseAllowed(raw) {
  if (!raw || typeof raw !== 'string') return false;
  const cleaned = raw.trim().replace(/^\(/, '').replace(/\)$/, '').trim();
  if (ALLOWED_TOKENS.has(cleaned)) return true;

  if (/\s+OR\s+/i.test(cleaned)) {
    return cleaned.split(/\s+OR\s+/i).some((part) => isLicenseAllowed(part));
  }

  if (/\s+AND\s+/i.test(cleaned)) {
    return cleaned.split(/\s+AND\s+/i).every((part) => isLicenseAllowed(part));
  }

  return false;
}

function isReviewedOptionalException(pkgPath, meta, license) {
  if (!meta.optional) return false;
  return REVIEWED_OPTIONAL_EXCEPTIONS.some(
    (ex) => pkgPath.startsWith(ex.prefix) && ex.allowedLicenses.has(license)
  );
}

const lockPath = join(process.cwd(), 'package-lock.json');
if (!existsSync(lockPath)) {
  console.error('ERROR: package-lock.json not found. Run npm install first.');
  process.exit(1);
}

const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
const packages = lock.packages || {};
const counts = new Map();
const reviewedExceptions = [];
const flagged = [];

for (const [pkgPath, meta] of Object.entries(packages)) {
  if (pkgPath === '') continue;
  let license = meta.license;
  if (!license) {
    const pkgJsonPath = join(process.cwd(), pkgPath, 'package.json');
    if (existsSync(pkgJsonPath)) {
      const pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
      if (typeof pkgJson.license === 'string') {
        license = pkgJson.license;
      } else if (pkgJson.license && typeof pkgJson.license.type === 'string') {
        license = pkgJson.license.type;
      } else if (Array.isArray(pkgJson.licenses)) {
        license = pkgJson.licenses.map((l) => l.type || l).join(' OR ');
      }
    }
  }
  const normalized = license || 'UNKNOWN';
  counts.set(normalized, (counts.get(normalized) || 0) + 1);
  if (!isLicenseAllowed(normalized)) {
    if (isReviewedOptionalException(pkgPath, meta, normalized)) {
      reviewedExceptions.push({ pkgPath, license: normalized });
    } else {
      flagged.push({ pkgPath, license: normalized });
    }
  }
}

console.log('=== License Inventory Summary (E16) ===');
for (const [lic, count] of [...counts.entries()].sort((a, b) => b[1] - a[1])) {
  console.log(`  ${lic}: ${count}`);
}
if (reviewedExceptions.length > 0) {
  console.log(
    `  (Reviewed optional transitive Next.js @img/sharp-* LGPL-3.0-or-later entries: ${reviewedExceptions.length})`
  );
}

if (flagged.length > 0) {
  console.error('\nERROR: Found packages outside the documented license allowlist:');
  for (const item of flagged) {
    console.error(`  - ${item.pkgPath}: ${item.license}`);
  }
  process.exit(1);
}

// E16 / E12: bundled local OFL-1.1 fonts must ship with their license text.
const fontLicensePath = join(process.cwd(), 'assets', 'fonts', 'LICENSE');
if (!existsSync(fontLicensePath)) {
  console.error('\nERROR: Bundled font license file is missing: assets/fonts/LICENSE');
  process.exit(1);
}
const fontLicense = readFileSync(fontLicensePath, 'utf8');
if (!fontLicense.includes('SIL OPEN FONT LICENSE Version 1.1')) {
  console.error('\nERROR: assets/fonts/LICENSE is not the expected SIL OFL-1.1 text.');
  process.exit(1);
}

// E16 / E13: bundled local OCR traineddata models must ship with their Apache-2.0 license and manifest.
const ocrLicensePath = join(
  process.cwd(),
  'src',
  'modules',
  'ocr',
  'assets',
  'tessdata',
  'LICENSE'
);
const ocrManifestPath = join(
  process.cwd(),
  'src',
  'modules',
  'ocr',
  'assets',
  'tessdata',
  'manifest.json'
);
if (!existsSync(ocrLicensePath) || !existsSync(ocrManifestPath)) {
  console.error(
    '\nERROR: Bundled OCR license or manifest is missing under src/modules/ocr/assets/tessdata/.'
  );
  process.exit(1);
}
const ocrLicense = readFileSync(ocrLicensePath, 'utf8');
if (!ocrLicense.includes('Apache License') || !ocrLicense.includes('Version 2.0')) {
  console.error(
    '\nERROR: src/modules/ocr/assets/tessdata/LICENSE is not the expected Apache-2.0 text.'
  );
  process.exit(1);
}

console.log(
  `\nOK: Verified ${Object.keys(packages).length - 1} locked packages against allowlist.`
);
console.log('OK: Bundled OFL-1.1 font license present (assets/fonts/LICENSE).');
console.log(
  'OK: Bundled Apache-2.0 OCR tessdata license present (src/modules/ocr/assets/tessdata/LICENSE).'
);
