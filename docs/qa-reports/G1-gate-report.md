# G1 Track 1 Independent Release Gate Verification Report (`#25` / `G1-08`)

- **Repository:** `2006Adrian/ROSPIN-Deconturi-DNF`
- **Base `main` SHA verified:** `bef3ba3` (initial Track 1 baseline: PR `#75` `#69`, PR `#80` `#21`, PR `#81` `#23`) -> **Addendum verified on `main` @ `158e121`** (after merging `#72` PR `#76`, `#70` PR `#79`, `#71` PR `#78`, `#73` PR `#77`, `#30` PR `#83`, `#31` PR `#84`, `#32` PR `#85`, `#29` PR `#86`)
- **Verification Branch:** `test/g1-08-track1-acceptance-qa` (initial) · `test/g1-08-track1-addendum` (addendum)
- **Date:** `2026-12-12`
- **Environment Observed Locally (Initial Baseline Run):**
  - OS: Windows (`x86_64-windows`)
  - Node.js: `v24.14.0`
  - npm: `11.9.0`
  - PostgreSQL: real local instance (`rospin_deconturi` on `localhost:5432`, 6 applied migrations, zero mocked DB layers)
  - Docker CI Verification: GitHub Actions job `Docker Compose startup smoke test` (clean-volume `docker compose up -d --build`, `smoke-pdf-fonts.mjs`, `smoke-ocr-docker.mjs`, `/api/health`, `/api/ready`, CSRF/session/seed checks)
- **Protected Files Modified:** **None** (`src/**`, `prisma/**`, `messages/**`, `tests/acceptance/g0-acceptance.test.ts`, `tests/security/g0-security-privacy.test.ts`, `docs/AGENTS.md`, `docs/ROSPIN*`, `package.json`, `package-lock.json` untouched).

---

## 1. Track 1 Gate Verdict Summary (Baseline `bef3ba3` + Addendum `main` @ `158e121`)

| Gate Criterion                                                                                                  | Spec Reference                                             | Result                          | Real Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`REG-01` & `REG-02` Regression (`AC-1`–`AC-4` flags off & combined G1 flags on + DB upgrade)**                | `[PDF]` pp. 7–8, `[V2]` §§4.3, 13                          | **PASS**                        | `tests/acceptance/g0-acceptance.test.ts` (3/3), `tests/security/g0-security-privacy.test.ts` (3/3), `tests/acceptance/g1-acceptance.test.ts` (`ROSPIN_SAT_1` full `AC-1`–`AC-4` + `403 FEATURE_DISABLED` off checks), `g1-upgrade.test.ts` (3/3 clean + populated V1/G0 DB)                                                                                                                                                                                                                                                                  |
| **Gate O2 (`#21` + `#23` + `E13`): Offline Local OCR/PDFium in Docker Container & Inline Pre-Fill UX**          | `[V2]` §4.2, `E13`, `AGENTS.md §14`                        | **PASS**                        | CI `Docker Compose startup smoke test` ran `docker compose exec -T app node scripts/smoke-ocr-docker.mjs` on PR `#80` (run `49003953396`) & PR `#81` (run `49005122674`); local `smoke-ocr-docker.mjs` passed in `2170ms` (`ron`+`eng`, zero network); `g1-acceptance.test.ts` verified PNG + digital PDF + scanned PDF extraction, cache reuse, non-mutation of `ExpenseLine`/`Expense.totalMinor`, and `#23` manual-edit stale guard; `ocr-first-ux.test.ts` + `receipt-review.test.ts` verified inline RO/EN UX                           |
| **Gate D2 (`#22`): Exact/Metadata/Perceptual Duplicate Detection, Cross-Branch Isolation & Audited Resolution** | `[V2]` §5 (`DUP-01`), `E06`, `E15`                         | **PASS**                        | `tests/acceptance/g1-acceptance.test.ts` (`EXACT_SHA256` + `METADATA_MATCH` + audited `DISMISSED` + non-blocking approval), `tests/security/g1-security-privacy.test.ts` (cross-branch & cross-volunteer isolation, `404` volunteer probe masking, `403 SELF_APPROVAL_FORBIDDEN` anti-self-resolution, `400 SENSITIVE_DATA_FORBIDDEN_IN_TEXT`), `tests/integration/duplicates/duplicate-reviews.test.ts` (34/34)                                                                                                                             |
| **`#69` (`G1-09`) Contracts, Expanded Official ROSPIN Catalog, Auto-Redaction Fail-Closed & DB Constraints**    | `ADR-0003`, `ADR-0004`, `E01`, `E06`                       | **PASS**                        | `tests/security/g1-security-privacy.test.ts` (`Attachment_autoRedactionDetectedKinds_safe` rejects raw PII/duplicates, `autoRedactionStatus=FAILED` blocks Coordinator approval `409 ATTACHMENT_REVIEW_REQUIRED` and hides volunteer download URL, `toExpenseDto` masks IBAN across additive fields), `g1-09-constraints.test.ts` (4/4), `g1-09-contracts.test.ts` (12/12)                                                                                                                                                                   |
| **Policy Guard (`#36`, `#37`): Deferred P2 Budgets & Advances Stay Disabled**                                   | `ADR-0003`, `AGENTS.md §21`                                | **PASS**                        | `tests/acceptance/g1-acceptance.test.ts` confirms `PROJECT_BUDGETS_ENABLED=false` and `ADVANCES_ENABLED=false` in `getFeatureFlags({})`, `assertFeatureEnabled`, `.env.example`, and `docker-compose.yml`                                                                                                                                                                                                                                                                                                                                    |
| **Track 1 Addendum — Merged PRs (`#70`->`#79`, `#71`->`#78`, `#72`->`#76`, `#73`->`#77`) on `158e121`**         | `ADR-0003`, `ADR-0004`, `BP-01`, `BP-03`, `BP-06`, `BP-07` | **PASS**                        | Verified on `main` `158e121` in `g1-acceptance.test.ts` (8/8) & `g1-security-privacy.test.ts` (7/7): `#70` PNG/JPEG/digital PDF/scanned PDF irreversible auto-redaction (0 recovered PII chars via raw stream + PDFium + OCR re-read, fail-closed `FAILED`/`409`), `#71` `v1-rospin-hackathon` PDF & 12-col XLSX `ExpenseLines`, `#72` PostgreSQL `BigInt` BNR FX conversion + `verify-exchange-rate` + `AC-3`, `#73` `Asociația Romanian Space Initiative · 45667935` CUI reminder & currency UI SSR, plus 40-doc OCR benchmark (0% errors) |
| **Track 2 — P2 Deferred Gate (`#19` Budgets `B2`, `#20` Advances `A2`, `#24` UI)**                              | `[V2]` §§6–7, `E02`, `E03`                                 | **DEFERRED (`BLOCKED_POLICY`)** | Intentionally not implemented and flags locked to `false` unless written policy decisions resolve `#36` and `#37`                                                                                                                                                                                                                                                                                                                                                                                                                            |

---

## 2. Initial Baseline Automated Suites & Real Observed Outputs (`main` @ `bef3ba3`)

All database tests ran locally against real PostgreSQL (`localhost:5432/rospin_deconturi`) with zero mocked DB layers and zero skipped tests:

### 2.1 Migrations & Idempotent Seed

```text
$ npx prisma migrate status
6 migrations found in prisma/migrations
Database schema is up to date!

$ npx prisma migrate deploy
6 migrations found in prisma/migrations
No pending migrations to apply.

$ npm run prisma:seed
Seed completed successfully (idempotent fictional demo data).

$ npm run prisma:seed
Seed completed successfully (idempotent fictional demo data).
```

_(Clean empty-DB migration + populated V1/G0 -> G1 -> G2 upgrade preservation was also verified live against PostgreSQL in `tests/integration/foundation/g1-upgrade.test.ts`.)_

### 2.2 Test Layers Breakdown (60 Test Files, 578 Tests Passed, 0 Failed, 0 Skipped)

| Layer                                                            | Command                                                                | Observed Result                                  |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------ |
| **Unit & SSR Privacy** (`tests/unit/**`)                         | `npm run test:unit`                                                    | **42 passed (42), 436 passed (436)** in `13.73s` |
| **PostgreSQL Integration** (`tests/integration/**`)              | `npm run test:integration`                                             | **14 passed (14), 129 passed (129)** in `34.81s` |
| **Acceptance & Security** (`tests/acceptance`, `tests/security`) | `npx vitest run tests/acceptance tests/security --no-file-parallelism` | **4 passed (4), 13 passed (13)** in `15.82s`     |

Breakdown of the 4 Acceptance & Security suites:

- `tests/acceptance/g0-acceptance.test.ts` (untouched protected G0 baseline): **3/3 passed** (`1514ms`)
- `tests/security/g0-security-privacy.test.ts` (untouched protected G0 baseline): **3/3 passed** (`1152ms`)
- `tests/acceptance/g1-acceptance.test.ts` (new Track 1 additive gate): **4/4 passed** (`6610ms`)
  - `REG-01 & REG-02 + #69` (`ROSPIN_SAT_1` full `AC-1`–`AC-4` + flag-off `403`): `739ms`
  - `Gate O2 (#21 + #23)` (real local OCR on PNG + digital PDF + scanned PDF + cache + non-mutation + manual-edit guard): `4054ms`
  - `Gate D2 (#22)` (exact + metadata duplicate detection + audited `DISMISSED` + non-blocking approval): `1667ms`
  - `Policy Guard (#36, #37)`: `2ms`
- `tests/security/g1-security-privacy.test.ts` (new Track 1 additive security gate): **3/3 passed** (`1054ms`)
  - `E01 OCR Privacy + Auto-Redaction Fail-Closed + DB Allowlist Check Constraint (#21, #23, #69)`: `447ms`
  - `Gate D2 Cross-Branch & Cross-Volunteer Privacy Isolation + E06 IBAN Rejection + AC-3 Self-Resolution (#22)`: `468ms`
  - `G1 Full IBAN Anti-Leak Sweep across #69 DTOs and #23 OCR-first Volunteer SSR HTML (E06, E07)`: `18ms`

### 2.3 Offline OCR/PDFium Benchmark, Fonts, Policy, Licenses & Build Checks

- `node scripts/smoke-ocr-docker.mjs`:
  `OK: offline local OCR/PDFium smoke passed in 2170ms (models=ron.traineddata,eng.traineddata; digital PDF_TEXT + PNG OCR + scanned PDF OCR + decode-worker verified with zero network calls).`
- `node scripts/smoke-pdf-fonts.mjs`:
  `OK: generated 11141-byte PDF from bundled fonts with Romanian diacritics.`
- `npm run check:guards`:
  `OK: Policy & secret guards passed (no prisma db push, MIT LICENSE present, no secrets).`
- `npm run check:licenses`:
  `OK: Verified 567 locked packages against allowlist.` + `OFL-1.1` bundled font license + `Apache-2.0` bundled OCR tessdata license verified.
- `npx prettier --check tests/acceptance/g1-acceptance.test.ts tests/security/g1-security-privacy.test.ts`: `All matched files use Prettier code style!`
- `npm run lint`: `eslint .` — 0 errors, 0 warnings.
- `npm run typecheck`: `tsc --noEmit` — 0 errors.
- `npm run build`: `Next.js 15.5.29` — `✓ Compiled successfully in 2.5s`, all 10 static pages and 38 routes built cleanly.
- **In-Container Docker Compose Smoke (`E13`):** Executed cleanly on GitHub Actions `Docker Compose startup smoke test` (`docker compose exec -T app node scripts/smoke-ocr-docker.mjs`) on PR `#80` (`run 49003953396`, job `150726991847`) and PR `#81` (`run 49005122674`, job `150730788069`), and re-verified automatically on this PR.

---

## 3. Track 1 Addendum Verification (`main` @ `158e121`)

Track 1 Addendum PRs (`#76` for `#72`, `#77` for `#73`, `#78` for `#71`, `#79` for `#70`) have merged to `main` (`158e121`) and were verified on branch `test/g1-08-track1-addendum`:

- **Environment Observed (Addendum Run):**
  - OS: Windows (`win32 10.0.26300`, `AMD Ryzen 9 5900HS with Radeon Graphics`, 16 threads, 23 GB RAM)
  - Node.js: `v26.15.0` · npm: `11.21.3`
  - PostgreSQL: real local instance (`localhost:5432/rospin_deconturi_test`, isolated schema `qa_g1_25` with all 6 Prisma migrations cleanly deployed + idempotent seed verified twice)
  - Protected Files Modified: **None** (`src/**`, `prisma/**`, `messages/**`, `tests/acceptance/g0-acceptance.test.ts`, `tests/security/g0-security-privacy.test.ts`, `docs/AGENTS.md`, `docs/ROSPIN*`, `package.json`, `package-lock.json` untouched).

### 3.1 Track 1 Addendum Gate Checklist (`#70`–`#73` — All PASS)

| Item                                          | Spec / Scope                                                                                    | Result                          | Verified Evidence (`main` @ `158e121`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **`#70` (`BP-03`, PR `#79`)**                 | Adversarial byte-level auto-redaction across PNG, JPEG, digital PDF & scanned PDF               | **PASS**                        | `g1-acceptance.test.ts` (`10502ms`) & `g1-security-privacy.test.ts` (`10094ms`): synthetic IBAN + valid CNP (`1900101123457`) + tainted PDF metadata uploaded with `AUTO_REDACTION_ENABLED=true` -> classified `RESTRICTED_SENSITIVE` / `AUTO_OCR_REDACTION`; raw stream, PDFium text/object scan (`0` text objects, metadata scrubbed), and OCR re-read (`inspectForRedaction` + `detectPiiOnPages`) recover `0` chars; `?variant=original` strictly `FINANCIAR`-only (`403`/`404`); Coordinator downloads redacted copy & approves (`200`); `POST /api/attachments/:id/auto-redact` flag/RBAC verified; corrupt PNG, encrypted PDF, page-overflow PDF & `504 OCR_TIMEOUT` fail closed (`FAILED`, `UNCLASSIFIED`, `403` download, `409 ATTACHMENT_REVIEW_REQUIRED`, `409` bypass blocked); `getEngineLoad()` returns `{ active: 0, queued: 0 }` |
| **`#71` (`BP-01`/`BP-06`/`BP-07`, PR `#78`)** | Finalized `v1-rospin-hackathon` PDF & XLSX `ExpenseLines` alignment                             | **PASS**                        | `g1-acceptance.test.ts` (`659ms`) & `g1-security-privacy.test.ts` (`320ms`): `PRE_PAYMENT` & `FINAL` PDFs embed `Asociația Romanian Space Initiative · CIF/CUI 45667935`, `v1-rospin-hackathon`, Romanian diacritics (`ă â î ș ț Ș Ț`), `supplierCui`, `description`, foreign-currency details, zero provisional banner (`ȘABLON PROVIZORIU` / `v0-provisional-bp01` / `BP-01`), and scrub IBAN across all line text fields in redacted copy; `GET /api/reports/export?format=xlsx` returns `Expenses`, `ExpenseLines` (12 aligned columns with `0.00` / `0.0000` numeric formatting & formula neutralization), and `Definitions` without `Budgets`/`Advances`, gated by `XLSX_EXPORT_ENABLED` & `FINANCIAR` RBAC                                                                                                                                |
| **`#72` (`G1-12`, PR `#76`)**                 | PostgreSQL `BigInt` BNR conversion, historical immutability, Finance rate verification & `AC-3` | **PASS**                        | `g1-acceptance.test.ts` & `g1-security-privacy.test.ts`: deterministic `BigInt` half-up rounding (`100` minor × `4_955_000` micros = `496` bani) + client tampered `amountMinor` rejected (`400 VALIDATION_ERROR`); E06 IBAN ban in `supplierCui`/`description`/`exchangeRateSource` (`400 SENSITIVE_DATA_FORBIDDEN_IN_TEXT`, zero echo); `POST /api/expenses/:id/lines/:lineId/verify-exchange-rate` enforces E08 CSRF/Origin (`403 CSRF_INVALID` / `403 CSRF_ORIGIN_INVALID`) before auth, E15 branch scope (`404`), `FINANCIAR`-only RBAC (`403`), `AC-3` anti-self-verification (`403 SELF_APPROVAL_FORBIDDEN`), terminal `PAID` immutability (`409 CONFLICT`), and atomic `AuditLog` (`decont.currency_conversion_verified`); `GET /api/expenses/:id/revisions` emits non-blocking `BENEFICIARY_CUI` checklist                              |
| **`#73` (`G1-13`, PR `#77`)**                 | Official `45667935` CUI reminder, expanded projects & currency form UI SSR                      | **PASS**                        | `g1-acceptance.test.ts` & `g1-security-privacy.test.ts`: `RospinCuiReminder`, `PdfRegistryPanel`, `ExpenseFormView`, and `ExpenseDetailView` SSR across `ro`/`en` render `Asociația Romanian Space Initiative` + `CIF / CUI: 45667935` without `#38`/`BP-01` placeholders, all 10 `G0_DEMO_PROJECTS` options, currency form & RON previews, disabled Finance verify button for self-authors (`AC-3`), and zero full IBAN leaks for non-Finance viewers                                                                                                                                                                                                                                                                                                                                                                                           |
| **Track 2 (`#19`, `#20`, `#24`)**             | P2 Budgets (`B2`), Advances (`A2`) & UI                                                         | **DEFERRED (`BLOCKED_POLICY`)** | Flags remain `false` across defaults, `.env.example`, and `docker-compose.yml` pending `#36` & `#37`; absent from XLSX export sheets                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

### 3.2 40-Document Offline OCR Benchmark (`npx tsx scripts/ocr/benchmark.ts all`)

Executed locally on `main` (`158e121`) with zero network calls:

- **Engine:** `tesseract.js@7.0.0;tessdata_fast@87416418:ron+eng;pdfium@3.0.1;pre@1`
- **Parser:** `ro-receipt-parser@1.1.0`
- **Hardware:** `AMD Ryzen 9 5900HS with Radeon Graphics, 16 threads, 23 GB RAM, win32 10.0.26300, Node v26.15.0`

#### `dev` Split (22 Documents)

| Field            | Exact          | Coverage       | Errors      |
| ---------------- | -------------- | -------------- | ----------- |
| `amountMinor`    | 100.0% (22/22) | 100.0% (20/20) | 0.0% (0/20) |
| `documentDate`   | 100.0% (22/22) | 100.0% (22/22) | 0.0% (0/22) |
| `documentNumber` | 100.0% (22/22) | 100.0% (21/21) | 0.0% (0/21) |
| `supplier`       | 100.0% (22/22) | 100.0% (22/22) | 0.0% (0/22) |
| `documentType`   | 100.0% (22/22) | 100.0% (22/22) | 0.0% (0/22) |
| `beneficiaryCui` | 100.0% (22/22) | 100.0% (11/11) | 0.0% (0/11) |

- **All fields right:** `100.0% (22/22)` · **Failed extractions:** `0` · **Time:** `p50 1119 ms`, `p95 1868 ms`

#### `holdout` Split (18 Documents)

| Field            | Exact          | Coverage       | Errors      |
| ---------------- | -------------- | -------------- | ----------- |
| `amountMinor`    | 94.4% (17/18)  | 93.8% (15/16)  | 0.0% (0/15) |
| `documentDate`   | 100.0% (18/18) | 100.0% (18/18) | 0.0% (0/18) |
| `documentNumber` | 100.0% (18/18) | 100.0% (18/18) | 0.0% (0/18) |
| `supplier`       | 100.0% (18/18) | 100.0% (18/18) | 0.0% (0/18) |
| `documentType`   | 100.0% (18/18) | 100.0% (17/17) | 0.0% (0/17) |
| `beneficiaryCui` | 100.0% (18/18) | 100.0% (8/8)   | 0.0% (0/8)  |

- **All fields right:** `94.4% (17/18)` · **Failed extractions:** `0` · **Time:** `p50 1094 ms`, `p95 5205 ms`
- **Abstention (0% hallucinated errors):** `hold-04-blur.jpg: amountMinor: expected 10494, got null`

### 3.3 Addendum Verification Suite Results (68 Test Files, 656 Tests Passed, 0 Failed, 0 Skipped)

| Check / Suite                                                    | Command                                                                                                                                    | Observed Result                                                                                                                                                                                                                                       |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Prettier (changed files)**                                     | `npx prettier --check tests/acceptance/g1-acceptance.test.ts tests/security/g1-security-privacy.test.ts docs/qa-reports/G1-gate-report.md` | All matched files use Prettier code style                                                                                                                                                                                                             |
| **ESLint**                                                       | `npm run lint`                                                                                                                             | 0 errors, 0 warnings                                                                                                                                                                                                                                  |
| **TypeScript**                                                   | `npm run typecheck`                                                                                                                        | 0 errors                                                                                                                                                                                                                                              |
| **Policy & Secret Guards**                                       | `npm run check:guards`                                                                                                                     | `OK: Policy & secret guards passed (no prisma db push, MIT LICENSE present, no secrets).`                                                                                                                                                             |
| **License Allowlist**                                            | `npm run check:licenses`                                                                                                                   | `OK: Verified 567 locked packages against allowlist.` + `OFL-1.1` font + `Apache-2.0` tessdata                                                                                                                                                        |
| **Offline OCR Smoke**                                            | `node scripts/smoke-ocr-docker.mjs`                                                                                                        | Passed in `2376ms` (`models=ron.traineddata,eng.traineddata`, zero network)                                                                                                                                                                           |
| **Bundled PDF Fonts Smoke**                                      | `node scripts/smoke-pdf-fonts.mjs`                                                                                                         | `OK: generated 11140-byte PDF from bundled fonts with Romanian diacritics.`                                                                                                                                                                           |
| **Unit & SSR** (`tests/unit/**`)                                 | `npm run test:unit`                                                                                                                        | **46 passed (46), 482 passed (482)** in `26.89s`                                                                                                                                                                                                      |
| **PostgreSQL Integration** (`tests/integration/**`)              | `npm run test:integration`                                                                                                                 | **16 passed (16), 141 passed (141)** in `54.98s`                                                                                                                                                                                                      |
| **Acceptance & Security** (`tests/acceptance`, `tests/security`) | `npx vitest run tests/acceptance tests/security --no-file-parallelism`                                                                     | **6 passed (6), 33 passed (33)** in `45.50s` (`g0-acceptance` 3/3 `1626ms`, `g0-security-privacy` 3/3 `1220ms`, `g1-acceptance` 8/8 `15886ms`, `g1-security-privacy` 7/7 `11661ms`, `g2-acceptance` 6/6 `1343ms`, `g2-security-privacy` 6/6 `4601ms`) |
| **Production Build**                                             | `npm run build`                                                                                                                            | `Next.js 15.5.29` — `✓ Compiled successfully in 9.3s`, 10 static pages & 40 routes built cleanly                                                                                                                                                      |
