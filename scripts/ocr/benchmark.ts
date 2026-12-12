/**
 * Measures the OCR pipeline on the fictional labelled set in tests/fixtures/ocr-benchmark.
 *
 * Usage: npx tsx scripts/ocr/benchmark.ts [dev|holdout|all] [--json <file>]
 *
 * Documents run one at a time, through the same extractor the application uses. For each field:
 *   exact     right answers / documents, where leaving an undecidable field empty is also right
 *   coverage  values suggested / documents that state the field
 *   errors    wrong values suggested / values suggested
 * The supplier ignores case, diacritics and punctuation; every other field has to be identical.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { cpus, platform, release, totalmem } from 'node:os';
import { join } from 'node:path';
import { LocalReceiptExtractor, OCR_ENGINE_VERSION, RECEIPT_PARSER_VERSION } from '@/modules/ocr';

const FIELDS = [
  'amountMinor',
  'documentDate',
  'documentNumber',
  'supplier',
  'documentType',
  'beneficiaryCui',
] as const;
type Field = (typeof FIELDS)[number];
type Value = string | number | null;

interface LabelledDocument {
  id: string;
  split: 'dev' | 'holdout';
  condition: string;
  file: string;
  mimeType: string;
  sha256: string;
  truth: Record<Field, Value>;
}

interface Outcome {
  document: LabelledDocument;
  ms: number;
  failure: string | null;
  actual: Record<Field, Value>;
}

const FIXTURES = join(process.cwd(), 'tests', 'fixtures', 'ocr-benchmark');
/** The fixtures are dated 2026; a fixed clock keeps the future-date rule out of the measurement. */
const NOW = new Date('2026-12-12T12:00:00Z');

function normalize(field: Field, value: Value): Value {
  if (field !== 'supplier' || typeof value !== 'string') return value;
  const plain = value.normalize('NFD').replace(/[^A-Za-z0-9 ]/g, '');
  return plain.toUpperCase().replace(/\s+/g, ' ').trim();
}

const isRight = (o: Outcome, field: Field) =>
  normalize(field, o.actual[field]) === normalize(field, o.document.truth[field]);

const percent = (part: number, whole: number) =>
  whole === 0 ? 'n/a' : `${((100 * part) / whole).toFixed(1)}% (${part}/${whole})`;

/** Nearest-rank percentile. */
function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)] ?? 0;
}

function report(title: string, outcomes: Outcome[]): void {
  console.log(`\n## ${title} (${outcomes.length} documents)\n`);
  console.log('| Field | Exact | Coverage | Errors |');
  console.log('|---|---|---|---|');
  for (const field of FIELDS) {
    const stated = outcomes.filter((o) => o.document.truth[field] !== null);
    const suggested = outcomes.filter((o) => o.actual[field] !== null);
    const row = [
      percent(outcomes.filter((o) => isRight(o, field)).length, outcomes.length),
      percent(stated.filter((o) => o.actual[field] !== null).length, stated.length),
      percent(suggested.filter((o) => !isRight(o, field)).length, suggested.length),
    ];
    console.log(`| ${field} | ${row.join(' | ')} |`);
  }
  const perfect = outcomes.filter((o) => FIELDS.every((field) => isRight(o, field))).length;
  const times = outcomes.map((o) => o.ms);
  console.log(`\nAll fields right: ${percent(perfect, outcomes.length)}`);
  console.log(`Failed extractions: ${outcomes.filter((o) => o.failure).length}`);
  console.log(`Time: p50 ${percentile(times, 50)} ms, p95 ${percentile(times, 95)} ms`);

  for (const o of outcomes) {
    const wrong = FIELDS.filter((field) => !isRight(o, field));
    if (wrong.length === 0) continue;
    const details = wrong.map((f) => `${f}: expected ${o.document.truth[f]}, got ${o.actual[f]}`);
    console.log(`- ${o.document.file}: ${o.failure ?? details.join('; ')}`);
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const split = args.find((arg) => ['dev', 'holdout', 'all'].includes(arg)) ?? 'all';
  const jsonPath = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;

  const labels = JSON.parse(
    readFileSync(join(FIXTURES, 'labels.json'), 'utf8')
  ) as LabelledDocument[];
  const extractor = new LocalReceiptExtractor({
    flags: { OCR_ENABLED: true, PDF_EXTRACTION_ENABLED: true },
    now: () => NOW,
  });

  const outcomes: Outcome[] = [];
  for (const document of labels.filter((d) => split === 'all' || d.split === split)) {
    const file = readFileSync(join(FIXTURES, 'files', document.file));
    if (createHash('sha256').update(file).digest('hex') !== document.sha256) {
      throw new Error(`${document.file} does not match labels.json`);
    }
    const start = performance.now();
    let failure: string | null = null;
    let actual = Object.fromEntries(FIELDS.map((f) => [f, null])) as Record<Field, Value>;
    try {
      const result = await extractor.extract(file, document.mimeType);
      actual = Object.fromEntries(FIELDS.map((f) => [f, result[f]])) as Record<Field, Value>;
    } catch (error) {
      failure = error instanceof Error ? error.message : 'unknown error';
    }
    outcomes.push({ document, ms: Math.round(performance.now() - start), failure, actual });
  }

  console.log(`Engine: ${OCR_ENGINE_VERSION}`);
  console.log(`Parser: ${RECEIPT_PARSER_VERSION}`);
  console.log(
    `Hardware: ${cpus()[0]?.model.trim()}, ${cpus().length} threads, ` +
      `${Math.round(totalmem() / 2 ** 30)} GB RAM, ${platform()} ${release()}, Node ${process.version}`
  );
  for (const name of ['dev', 'holdout'] as const) {
    const part = outcomes.filter((o) => o.document.split === name);
    if (part.length > 0) report(name, part);
  }
  if (jsonPath) {
    const results = outcomes.map(({ document: { id, file, truth }, ...o }) => ({
      id,
      file,
      truth,
      ...o,
    }));
    writeFileSync(jsonPath, `${JSON.stringify(results, null, 2)}\n`);
  }
}

void main();
