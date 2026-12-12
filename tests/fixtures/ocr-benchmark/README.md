# OCR benchmark

40 fictional documents with the expected value of every field in `labels.json`: receipts, invoices and
chitanțe, as clear, blurred, rotated, skewed, dim and low-quality images, digital PDFs and scanned
PDFs. Some have missing fields, two totals or a foreign currency, where the right answer is to leave
the field empty. Names, tax codes and the IBAN are invented.

- `dev-*` (22 documents, Noto Sans) were available while the parser and image preparation were written.
- `hold-*` (18 documents, other layouts and wording, DejaVu Sans Mono) were not used for tuning.

```sh
npx tsx scripts/ocr/benchmark.ts all                 # on this machine
docker build -t rospin-ocr-i21 .                     # in the final image, without network
BENCHMARK=1 sh scripts/ocr/docker-smoke.sh rospin-ocr-i21
```

`scripts/ocr/generate-benchmark.mjs` recreates the files.

## Results of 12 December 2026

Holdout, first run, with the parser frozen (commit "add local OCR engine", Windows 11, Node 24):

| Field | Exact | Coverage | Wrong among suggested |
|---|---|---|---|
| Amount | 17/18 (94.4%) | 15/16 | 0/15 |
| Date | 13/18 (72.2%) | 13/18 | 0/13 |
| Number | 18/18 | 18/18 | 0/18 |
| Supplier | 18/18 | 18/18 | 0/18 |
| Type | 18/18 | 17/17 | 0/17 |
| Beneficiary CUI | 18/18 | 8/8 | 0/8 |

All fields right: 12/18. The five missing dates came from one bug: PDF text in a monospaced font was
split inside numbers. After the fix the date is right in 18/18 and all fields in 17/18. The holdout
revealed that bug, so the second figure is no longer independent; the first one is the fair estimate.
The remaining miss is the total of a blurred receipt (`hold-04`), left empty with a warning.

The dev set gives 22/22 on every field, which only shows that the parser handles what it was tuned on.

| Time per document, after the fix | Dev p50 / p95 | Holdout p50 / p95 |
|---|---|---|
| Windows 11, Node 24, 16 GB RAM | 0.9 s / 1.5 s | 1.0 s / 4.5 s |
| Final Docker image, Node 22, 8 GB RAM, no network | 1.0 s / 2.5 s | 1.0 s / 8.7 s |

Both on an Intel Core i7-13620H (16 threads), one document at a time.

## What this does not show

The images are rendered by a script, then blurred, rotated, darkened and compressed. The set has no
crumpled or faded thermal paper, handwriting, stamps or real photographs, and the same person wrote
the layouts and the parser. Expect lower figures on real receipts. People still confirm every value.
