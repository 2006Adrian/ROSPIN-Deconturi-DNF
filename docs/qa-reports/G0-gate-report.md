# G0 Release Gate Verification Report (`#17` / `G0-12`)

- **Repository:** `2006Adrian/ROSPIN-Deconturi-DNF`
- **Base `main` SHA verified:** `52c1a51` (after merging PRs `#45`, `#46`, `#47`, `#48` — all G0 feature lanes `#6`–`#15` integrated)
- **Verification Branch:** `feat/g0-11-12-docs-qa-gate`
- **Date:** `2026-12-12`
- **Environment Observed Locally:**
  - OS: Windows (`x86_64-windows`)
  - Node.js: `v24.14.0`
  - npm: `11.9.0`
  - PostgreSQL: `PostgreSQL 18.6` (`localhost:5432`, real local instance, zero mocks)
  - Docker CLI: `29.9.3` (local Docker Desktop Linux daemon was not running; clean-volume `docker compose up --build` is executed and verified by GitHub Actions job `Docker Compose startup smoke test` on the PR — see §1 & §5)
- **Feature Flags Profile:** All G1/G2 flags explicitly set to `false` (`OCR_ENABLED`, `PDF_EXTRACTION_ENABLED`, `DUPLICATE_REVIEW_ENABLED`, `PROJECT_BUDGETS_ENABLED`, `ADVANCES_ENABLED`, `XLSX_EXPORT_ENABLED`, `NOTIFICATIONS_ENABLED`).
- **Protected Application Files Modified:** **None** (`src/**`, `prisma/**`, `messages/**`, `docs/api-contract.md`, `docs/domain-contracts/**`, `docs/AGENTS.md`, `package.json`, `package-lock.json`, `.github/**` untouched).

---

## 1. Gate Verdict Summary

| Gate Criterion                                                                                                                                                                                                                                                                                         | Spec Reference                     | Result                       | Evidence                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **AC-1:** `45.50 + 104.50 = 150.00 RON` (`15000` minor units)                                                                                                                                                                                                                                          | `[PDF]` p. 8                       | **PASS**                     | `tests/acceptance/g0-acceptance.test.ts` + `tests/integration/expenses/expense-routes.test.ts`                                                                                                                                                       |
| **AC-2:** Approve → Verify → Numbered PDF (byte-identical re-download) → Pay (terminal) → FINAL PDF → Monthly CSV (`FINANCIAR`-only, unpaid excluded, IBAN omitted)                                                                                                                                    | `[PDF]` p. 8, `E05`, `E12`         | **PASS**                     | `tests/acceptance/g0-acceptance.test.ts` + `tests/integration/reporting/{pdf,export}/**`                                                                                                                                                             |
| **AC-3:** Dual-role Coordinator cannot self-approve or self-reject (UI RO/EN + direct `curl` with CSRF)                                                                                                                                                                                                | `[PDF]` p. 8, `E08`                | **PASS**                     | `tests/acceptance/g0-acceptance.test.ts` (API + `CoordinatorInboxView`/`ExpenseDetailView` UI) + live `next start` + Bash & PowerShell `curl` (`HTTP 403 SELF_APPROVAL_FORBIDDEN`)                                                                   |
| **AC-4 & E07 / E14:** Full IBAN strictly `FINANCIAR` in scope; anti-leak sweep across JSON, non-vacuous SSR/HTML (8 non-finance views × RO/EN), redacted PDF, CSV, console logs, `AuditLog`, errors                                                                                                    | `[PDF]` p. 8, `E07`, `E14`         | **PASS**                     | `tests/security/g0-security-privacy.test.ts` (`RO88TEST0000000000008842` absent from all non-finance surfaces; masked `RO88 **** 8842` positively asserted on every rendered view)                                                                   |
| **E01 & E14 Receipt Privacy:** `UNCLASSIFIED` & `RESTRICTED_SENSITIVE` (including IBAN-bearing PDF receipt) denied to non-finance; approval blocked until verified clean redaction; dangerous/spoofed uploads (`svg`, `html`, `fake-png`) rejected (`415`)                                             | `E01`, `E14`                       | **PASS**                     | `tests/security/g0-security-privacy.test.ts` (`400` spoofed `sensitivityStatus`, `415`, `422` draft submit block, `403`/`404` original denial, `409 ATTACHMENT_REVIEW_REQUIRED`, verified clean redacted copy unlock)                                |
| **E04 / E05 / E06 / E07 / E08 / E09 / E12 / E15:** Minor eligibility, PDF `VOIDED` + direct-PAID `FINAL` + new number, E06 free-text IBAN blocking & false-positive safety, 5-case PATCH IBAN, CSRF vs RBAC, partial draft, Romanian diacritics, multi-branch & out-of-scope `FINANCIAR` `404` masking | `E04`–`E15`                        | **PASS**                     | `tests/acceptance/g0-acceptance.test.ts`, `tests/security/g0-security-privacy.test.ts`, `scripts/smoke-pdf-fonts.mjs`                                                                                                                                |
| **E10 & E14 Real PostgreSQL:** `prisma migrate deploy`, idempotent double seed, fault-injected `AuditLog` rollback on both `WorkflowService.approve` and `AttachmentService.upload` (zero orphan files), concurrent `approve` race (`200` + `409`)                                                     | `E10`, `E14`, `AGENTS.md §15.3`    | **PASS**                     | Real PostgreSQL 18.6 run (0 skipped tests, zero leaked rows on repeat)                                                                                                                                                                               |
| **E16 Supply Chain & Guards:** MIT `LICENSE`, `.env.example`, zero `prisma db push`, zero secrets, 550 locked packages + bundled `OFL-1.1` font license                                                                                                                                                | `E16`, `AGENTS.md §16`             | **PASS**                     | `npm run check:guards` + `npm run check:licenses`                                                                                                                                                                                                    |
| **Clean-Volume Docker Compose Startup**                                                                                                                                                                                                                                                                | `[PDF]` pp. 2–3, `AGENTS.md §18.2` | **PASS (CI `docker-smoke`)** | GitHub Actions `Docker Compose startup smoke test` passed on PR `#49` (run `48979641696`, job `150649204971`: `Docker Compose smoke test passed: migrations, seed, CSRF, and session verified.`); re-verified automatically on every push to this PR |

---

## 2. Automated Suites & Real Observed Outputs

All commands were executed locally against real PostgreSQL 18.6 (`rospin_deconturi` on `localhost:5432`) with zero mocked DB layers and zero skipped tests:

### 2.1 Migrations & Idempotent Seed

```text
$ npx prisma migrate deploy
1 migration found in prisma/migrations
No pending migrations to apply.

$ npm run prisma:seed
Seed completed successfully (idempotent fictional demo data).

$ npm run prisma:seed
Seed completed successfully (idempotent fictional demo data).
```

_(Initial empty-DB application of `20261212000000_init_g0_foundation` was also verified on a clean PostgreSQL database and on every GitHub Actions `verify` + `docker-smoke` run.)_

### 2.2 Full Test Suite (`npm test` — Unit + Integration + Acceptance + Security)

```text
$ npm test
 RUN  v3.2.2 D:/ROSPIN-Deconturi/app/ROSPIN-Deconturi-DNF

 Test Files  36 passed (36)
      Tests  169 passed (169)
   Duration  9.15s
```

Breakdown by layer:

- **Unit & SSR privacy (`tests/unit/**`):\*\* 26 files, 134 tests passed
- **Real PostgreSQL Integration (`tests/integration/**`):\*\* 8 files, 29 tests passed
- **Protected QA Acceptance (`tests/acceptance/g0-acceptance.test.ts`):** 1 file, 3 comprehensive end-to-end tests passed (covering `AC-1`–`AC-4` UI+API, `E04`, `E05`, `E06`, `E07`, `E09`, `E12`, `E15`)
- **Protected QA Security & Privacy (`tests/security/g0-security-privacy.test.ts`):** 1 file, 3 comprehensive security/concurrency tests passed (covering `E01`, `E07`, `E08`, `E10`, `E14`, `E15`, console-log & non-vacuous SSR/HTML anti-leak, IBAN-in-receipt isolation, and attachment/workflow rollback + race)

### 2.3 Static, Policy, License, Font & Production Build Checks

- `npx prettier --check tests/fixtures/qa/synthetic-receipts.ts tests/acceptance/g0-acceptance.test.ts tests/security/g0-security-privacy.test.ts`: `All matched files use Prettier code style!` (exit 0)
- `npm run lint`: `eslint .` — 0 errors, 0 warnings (exit 0)
- `npm run typecheck`: `tsc --noEmit` — 0 errors (exit 0)
- `npm run check:guards`: `OK: Policy & secret guards passed (no prisma db push, MIT LICENSE present, no secrets).` (exit 0)
- `npm run check:licenses`: `OK: Verified 550 locked packages against allowlist.` + `OK: Bundled OFL-1.1 font license present (assets/fonts/LICENSE).` (exit 0)
- `node scripts/smoke-pdf-fonts.mjs`: `OK: generated 11140-byte PDF from bundled fonts with Romanian diacritics.` (exit 0)
- `npm run build`: `Next.js 15.5.29` — `✓ Compiled successfully in 2.5s`, all 8 static pages and all 26 routes built cleanly (exit 0)

---

## 3. Live Server Routes & `curl` AC-3 Verification (`E08`)

Executed against the built Next.js production server (`npx next start -H 127.0.0.1 -p 3000`) backed by the migrated & seeded real PostgreSQL 18.6 database:

- **Routes verified:**
  - `GET /` → `307` redirect to `http://localhost:3000/ro/login`
  - `GET /ro/login` → `200`
  - `GET /en/login` → `200`
  - `GET /ro/volunteer/expenses/new` → `200`
- **Both `README.md` AC-3 `curl` scripts executed verbatim (Bash/POSIX `sed` AND Windows PowerShell `curl.exe`):**
  1. `GET /api/csrf` → obtained pre-auth token + CSRF cookie
  2. `POST /api/session` (`{"seedUserId":"seed-user-dual-cluj"}` + `X-CSRF-Token`) → `200` with `seed-user-dual-cluj` viewer payload
  3. `GET /api/csrf` (with session cookie) → obtained session-bound CSRF token
  4. `POST /api/expenses/seed-expense-ac3-self-approval/approve` (`{"version":1}` + session cookie + `X-CSRF-Token`) → observed verbatim output in both Bash and PowerShell:
     ```text
     {"error":{"code":"SELF_APPROVAL_FORBIDDEN","message":"Nu poți aproba, verifica, plăti sau respinge propriul tău decont."}}
     HTTP_STATUS=403
     ```
  5. `DELETE /api/session` (+ `X-CSRF-Token`) → `{"loggedOut":true}`

---

## 4. Independent QA Observations & Non-Blocking Follow-Ups

Note that `E06` free-text IBAN blocking on `rejectionReason` (while intentionally exempting structured `supplier`/`documentNumber` fields) conforms strictly to `Technical Errata` E06 §7.1 and `AGENTS.md` §10. The cross-module G0 follow-ups (`ExpenseService` storage wiring, physical seeded demo attachment files, `Europe/Bucharest` client export month default, and `/storage/` `.gitignore` anchoring) are resolved in the G0 Epic closeout PR (`#2`, see `docs/decisions/G0-release-signoff.md`). Remaining non-blocking follow-ups:

1. **Playwright headless browser suite (`owner:dev4`/QA):** Playwright is not in the locked G0 `package.json`; RO/EN parity, a11y markup, `360px` CSS rules, and SSR IBAN privacy are verified in Vitest, with real-browser Playwright automation deferred to the G1/G2 testing follow-up.
2. **CI workflow wiring (`owner:dev1` / maintainer with `workflow` scope):** Wire `npx vitest run tests/acceptance tests/security` and `docker compose exec -T app node scripts/smoke-pdf-fonts.mjs` into `.github/workflows/ci.yml`.

---

## 5. Independence & Merge Sign-Off Note (`E17` / `AGENTS.md §18.1`)

- Local Docker Desktop Linux engine was stopped during local execution; clean-volume `docker compose up --build` passed on GitHub Actions **`Docker Compose startup smoke test`** (`run 48979641696`) and re-runs automatically on every push to PR `#49`.
- Per `AGENTS.md §18.1`, this PR requires independent non-author human/maintainer review and approval before merging to `main` (and before unlocking any G1/G2 merges).
