# G1 Track 1 Independent Release Gate Verification Report (`#25` / `G1-08`)

- **Repository:** `2006Adrian/ROSPIN-Deconturi-DNF`
- **Base `main` SHA verified:** `bef3ba3` (after merging PR `#75` for `#69`, PR `#80` for `#21` E13 Docker OCR smoke, and PR `#81` for `#23` inline OCR-first UX & auto-redaction status)
- **Verification Branch:** `test/g1-08-track1-acceptance-qa`
- **Date:** `2026-12-12`
- **Environment Observed Locally:**
  - OS: Windows (`x86_64-windows`)
  - Node.js: `v24.14.0`
  - npm: `11.9.0`
  - PostgreSQL: real local instance (`rospin_deconturi` on `localhost:5432`, 6 applied migrations, zero mocked DB layers)
  - Docker CI Verification: GitHub Actions job `Docker Compose startup smoke test` (clean-volume `docker compose up -d --build`, `smoke-pdf-fonts.mjs`, `smoke-ocr-docker.mjs`, `/api/health`, `/api/ready`, CSRF/session/seed checks)
- **Protected Files Modified:** **None** (`src/**`, `prisma/**`, `messages/**`, `tests/acceptance/g0-acceptance.test.ts`, `tests/security/g0-security-privacy.test.ts`, `docs/AGENTS.md`, `docs/ROSPIN*`, `package.json`, `package-lock.json` untouched).

---

## 1. Track 1 Gate Verdict Summary (Current `main` @ `bef3ba3`)

| Gate Criterion                                                                                                  | Spec Reference                       | Result                           | Real Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------ | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **`REG-01` & `REG-02` Regression (`AC-1`–`AC-4` flags off & combined G1 flags on + DB upgrade)**                | `[PDF]` pp. 7–8, `[V2]` §§4.3, 13    | **PASS**                         | `tests/acceptance/g0-acceptance.test.ts` (3/3), `tests/security/g0-security-privacy.test.ts` (3/3), `tests/acceptance/g1-acceptance.test.ts` (`ROSPIN_SAT_1` full `AC-1`–`AC-4` + `403 FEATURE_DISABLED` off checks), `g1-upgrade.test.ts` (3/3 clean + populated V1/G0 DB)                                                                                                                                                                                                                                        |
| **Gate O2 (`#21` + `#23` + `E13`): Offline Local OCR/PDFium in Docker Container & Inline Pre-Fill UX**          | `[V2]` §4.2, `E13`, `AGENTS.md §14`  | **PASS**                         | CI `Docker Compose startup smoke test` ran `docker compose exec -T app node scripts/smoke-ocr-docker.mjs` on PR `#80` (run `49003953396`) & PR `#81` (run `49005122674`); local `smoke-ocr-docker.mjs` passed in `2170ms` (`ron`+`eng`, zero network); `g1-acceptance.test.ts` verified PNG + digital PDF + scanned PDF extraction, cache reuse, non-mutation of `ExpenseLine`/`Expense.totalMinor`, and `#23` manual-edit stale guard; `ocr-first-ux.test.ts` + `receipt-review.test.ts` verified inline RO/EN UX |
| **Gate D2 (`#22`): Exact/Metadata/Perceptual Duplicate Detection, Cross-Branch Isolation & Audited Resolution** | `[V2]` §5 (`DUP-01`), `E06`, `E15`   | **PASS**                         | `tests/acceptance/g1-acceptance.test.ts` (`EXACT_SHA256` + `METADATA_MATCH` + audited `DISMISSED` + non-blocking approval), `tests/security/g1-security-privacy.test.ts` (cross-branch & cross-volunteer isolation, `404` volunteer probe masking, `403 SELF_APPROVAL_FORBIDDEN` anti-self-resolution, `400 SENSITIVE_DATA_FORBIDDEN_IN_TEXT`), `tests/integration/duplicates/duplicate-reviews.test.ts` (34/34)                                                                                                   |
| **`#69` (`G1-09`) Contracts, Expanded Official ROSPIN Catalog, Auto-Redaction Fail-Closed & DB Constraints**    | `ADR-0003`, `ADR-0004`, `E01`, `E06` | **PASS**                         | `tests/security/g1-security-privacy.test.ts` (`Attachment_autoRedactionDetectedKinds_safe` rejects raw PII/duplicates, `autoRedactionStatus=FAILED` blocks Coordinator approval `409 ATTACHMENT_REVIEW_REQUIRED` and hides volunteer download URL, `toExpenseDto` masks IBAN across additive fields), `g1-09-constraints.test.ts` (4/4), `g1-09-contracts.test.ts` (12/12)                                                                                                                                         |
| **Policy Guard (`#36`, `#37`): Deferred P2 Budgets & Advances Stay Disabled**                                   | `ADR-0003`, `AGENTS.md §21`          | **PASS**                         | `tests/acceptance/g1-acceptance.test.ts` confirms `PROJECT_BUDGETS_ENABLED=false` and `ADVANCES_ENABLED=false` in `getFeatureFlags({})`, `assertFeatureEnabled`, `.env.example`, and `docker-compose.yml`                                                                                                                                                                                                                                                                                                          |
| **Track 1 Addendum — Parallel Developer PRs (`#70`, `#71`, `#72`, `#73` -> Open PRs `#76`–`#79`)**              | `ADR-0003`, `BP-03`                  | **PENDING MERGE OF `#76`–`#79`** | Adversarial irreversible auto-redaction byte-level checks (`#70`), finalized PDF/XLSX template alignment (`#71`), PostgreSQL BNR currency conversion & Finance verification (`#72`), and official `45667935` CUI/form UI (`#73`) will be verified in a Track 1 QA addendum once PRs `#76`–`#79` merge                                                                                                                                                                                                              |
| **Track 2 — P2 Deferred Gate (`#19` Budgets `B2`, `#20` Advances `A2`, `#24` UI)**                              | `[V2]` §§6–7, `E02`, `E03`           | **DEFERRED (`BLOCKED_POLICY`)**  | Intentionally not implemented and flags locked to `false` unless written policy decisions resolve `#36` and `#37`                                                                                                                                                                                                                                                                                                                                                                                                  |

---

## 2. Automated Suites & Real Observed Outputs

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
| **Unit & SSR Privacy (`tests/unit/**`)\*\*                       | `npm run test:unit`                                                    | **42 passed (42), 436 passed (436)** in `13.73s` |
| **PostgreSQL Integration (`tests/integration/**`)\*\*            | `npm run test:integration`                                             | **14 passed (14), 129 passed (129)** in `34.81s` |
| **Acceptance & Security (`tests/acceptance`, `tests/security`)** | `npx vitest run tests/acceptance tests/security --no-file-parallelism` | **4 passed (4), 13 passed (13)** in `15.82s`     |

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

## 3. Remaining Track 1 Addendum Before Closing `#25`

Issue `#25` intentionally remains **open** until the parallel developer's PRs (`#76` for `#72`, `#77` for `#73`, `#78` for `#71`, `#79` for `#70`) merge to `main`, at which point a short Track 1 addendum will add:

1. Adversarial byte-level auto-redaction verification for `#70` (`raw PDF stream + PDFium + OCR re-read == 0 hits` on synthetic IBAN + CNP across PNG/JPEG/digital PDF/scanned PDF).
2. Finalized official PDF template & XLSX `ExpenseLines` export verification for `#71`.
3. PostgreSQL BNR foreign-currency conversion, historical immutability, and Finance rate-verification acceptance checks for `#72`.
4. Official `Asociația Romanian Space Initiative` / `CIF/CUI 45667935` and currency form UI verification for `#73`.
