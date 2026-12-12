/**
 * Checks OCR inside the built Docker image, with networking disabled. Run by docker-smoke.sh, which
 * bundles this file the way Next.js bundles the server: only the worker, the models and the packages
 * come from the image.
 */
import { readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { LocalReceiptExtractor, OCR_ENGINE_VERSION } from '@/modules/ocr';

const FIXTURES = process.argv[2] ?? join('tests', 'fixtures', 'ocr-benchmark');
const SAMPLES = ['dev-01', 'dev-06', 'dev-14', 'dev-17'];
const FIELDS = [
  'documentDate',
  'documentType',
  'documentNumber',
  'amountMinor',
  'beneficiaryCui',
] as const;

async function main(): Promise<void> {
  const external = Object.keys(networkInterfaces()).filter((name) => name !== 'lo');
  if (external.length > 0) throw new Error(`Networking is enabled: ${external.join(', ')}`);

  const labels = JSON.parse(readFileSync(join(FIXTURES, 'labels.json'), 'utf8')) as {
    id: string;
    file: string;
    mimeType: string;
    truth: Record<string, unknown>;
  }[];
  const extractor = new LocalReceiptExtractor({
    flags: { OCR_ENABLED: true, PDF_EXTRACTION_ENABLED: true },
    now: () => new Date('2026-12-12T12:00:00Z'),
  });
  console.log(`${OCR_ENGINE_VERSION}, Node ${process.version}, no network`);
  for (const id of SAMPLES) {
    const label = labels.find((l) => l.id === id);
    if (!label) throw new Error(`Missing fixture ${id}`);
    const start = Date.now();
    const file = readFileSync(join(FIXTURES, 'files', label.file));
    const result = await extractor.extract(file, label.mimeType);
    for (const field of FIELDS) {
      if (result[field] !== label.truth[field]) {
        throw new Error(`${label.file}: ${field} is ${result[field]}, not ${label.truth[field]}`);
      }
    }
    console.log(`OK ${label.file} in ${Date.now() - start} ms`);
  }
  console.log('OCR smoke test passed.');
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
