# G0 Release Gate Verification Report (`#17` / `G0-12`)

- **Repository:** `2006Adrian/ROSPIN-Deconturi-DNF`
- **Base `main` SHA verified:** `52c1a51` (after merging PRs `#45`, `#46`, `#47`, `#48` — all G0 feature lanes `#6`–`#15` integrated)
- **Verification Branch:** `feat/g0-11-12-docs-qa-gate`
- **Date:** `2026-12-12`
- **Environment Observed Locally:**
  - OS: Windows
  - Node.js: `v24.14.0`
  - npm: `11.9.0`
  - PostgreSQL: `PostgreSQL 18.6` (isolated real local cluster on `127.0.0.1:55432`, zero mocks)
  - Docker CLI: `29.9.3` (local Docker Desktop Linux daemon was not running; clean-volume `docker compose up --build` is executed and verified by GitHub Actions job `Docker Compose startup smoke test` on the PR — see §5)
- **Feature Flags Profile:** All G1/G2 flags explicitly set to `false` (`OCR_ENABLED`, `PDF_EXTRACTION_ENABLED`, `DUPLICATE_REVIEW_ENABLED`, `PROJECT_BUDGETS_ENABLED`, `ADVANCES_ENABLED`, `XLSX_EXPORT_ENABLED`, `NOTIFICATIONS_ENABLED`).
- **Protected Application Files Modified:** **None** (`src/**`, `prisma/**`, `messages/**`, `docs/api-contract.md`, `docs/domain-contracts/**`, `docs/AGENTS.md`, `package.json`, `.github/**` untouched).

---

## 1. Gate Verdict Summary

| Gate Criterion | Spec Reference | Result | Evidence |
|---|---|---|---|
| **AC-1:** `45.50 + 104.50 = 150.00 RON` (`15000` minor units) | `[PDF]` p. 8 | **PASS** | `tests/acceptance/g0-acceptance.test.ts` + `tests/integration/expenses/expense-routes.test.ts` |
| **AC-2:** Approve → Verify → Numbered PDF → Pay → FINAL PDF → Monthly CSV | `[PDF]` p. 8, `E05`, `E12` | **PASS** | `tests/acceptance/g0-acceptance.test.ts` + `tests/integration/reporting/{pdf,export}/**` |
| **AC-3:** Dual-role Coordinator cannot self-approve (UI + direct `curl` with CSRF) | `[PDF]` p. 8, `E08` | **PASS** | `tests/acceptance/g0-acceptance.test.ts` + live `next start` + `curl.exe` (`HTTP 403 SELF_APPROVAL_FORBIDDEN`) |
| **AC-4 & E07 / E14:** Full IBAN strictly `FINANCIAR`; anti-leak sweep across JSON, SSR/HTML, redacted PDF, CSV, `AuditLog`, errors | `[PDF]` p. 8, `E07`, `E14` | **PASS** | `tests/security/g0-security-privacy.test.ts` (`RO88TEST0000000000008842` absent from all non-finance surfaces) |
| **E01:** Restricted attachment original denied to non-finance; approval blocked until verified redaction | `E01` | **PASS** | `tests/security/g0-security-privacy.test.ts` (`422` draft submit block, `403`/`404` original denial, `409 ATTACHMENT_REVIEW_REQUIRED`, verified redaction unlock) |
| **E04 / E05 / E06 / E08 / E09 / E12 / E15:** Minor eligibility, PDF `VOIDED` + new number, free-text IBAN rejection, CSRF vs RBAC, partial draft, Romanian diacritics, branch `404` masking | `E04`–`E15` | **PASS** | `tests/acceptance/g0-acceptance.test.ts`, `tests/security/g0-security-privacy.test.ts`, `scripts/smoke-pdf-fonts.mjs` |
| **E14 Real PostgreSQL:** Empty-DB `prisma migrate deploy`, idempotent double seed, fault-injected `AuditLog` rollback, concurrent `approve` race (`200` + `409`) | `E14`, `AGENTS.md §15.3` | **PASS** | Real PostgreSQL 18.6 run (0 skipped tests) |
| **E16 Supply Chain & Guards:** MIT `LICENSE`, `.env.example`, zero `prisma db push`, zero secrets, 550 locked packages + bundled `OFL-1.1` font license | `E16`, `AGENTS.md §16` | **PASS** | `npm run check:guards` + `npm run check:licenses` |
| **Clean-Volume Docker Compose Startup** | `[PDF]` pp. 2–3, `AGENTS.md §18.2` | **DELEGATED TO CI (`docker-smoke`)** | Local Docker Desktop Linux engine stopped; verified by GitHub Actions `Docker Compose startup smoke test` on PR |

---

## 2. Automated Suites & Real Observed Outputs

All commands were executed locally against the isolated real PostgreSQL 18.6 database (`rospin_deconturi_qa` on `127.0.0.1:55432`) with zero mocked DB layers and zero skipped tests:

### 2.1 Migrations & Idempotent Seed (Empty DB)
```text
$ npx prisma migrate deploy
1 migration found in prisma/migrations
Applying migration `20261212000000_init_g0_foundation`
All migrations have been successfully applied.

$ npm run prisma:seed
Seed completed successfully (idempotent fictional demo data).

$ npm run prisma:seed
Seed completed successfully (idempotent fictional demo data).
```

### 2.2 Full Test Suite (`npm test` — Unit + Integration + Acceptance + Security)
```text
$ npm test
 RUN  v3.2.2 D:/ROSPIN-Deconturi/app/ROSPIN-Deconturi-DNF

 Test Files  36 passed (36)
      Tests  169 passed (169)
   Duration  6.63s
```

Breakdown by layer:
- **Unit & SSR privacy (`tests/unit/**`):** 26 files, 134 tests passed
- **Real PostgreSQL Integration (`tests/integration/**`):** 8 files, 29 tests passed
- **Protected QA Acceptance (`tests/acceptance/g0-acceptance.test.ts`):** 1 file, 3 comprehensive end-to-end tests passed
- **Protected QA Security & Privacy (`tests/security/g0-security-privacy.test.ts`):** 1 file, 3 comprehensive security/concurrency tests passed

### 2.3 Static, Policy, License, Font & Production Build Checks
- `npx prettier --check tests/fixtures/qa/synthetic-receipts.ts tests/acceptance/g0-acceptance.test.ts tests/security/g0-security-privacy.test.ts`: `All matched files use Prettier code style!` (exit 0)
- `npm run lint`: `eslint .` — 0 errors, 0 warnings (exit 0)
- `npm run typecheck`: `tsc --noEmit` — 0 errors (exit 0)
- `npm run check:guards`: `OK: Policy & secret guards passed (no prisma db push, MIT LICENSE present, no secrets).` (exit 0)
- `npm run check:licenses`: `OK: Verified 550 locked packages against allowlist.` + `OK: Bundled OFL-1.1 font license present (assets/fonts/LICENSE).` (exit 0)
- `node scripts/smoke-pdf-fonts.mjs`: `OK: generated 11141-byte PDF from bundled fonts with Romanian diacritics.` (exit 0)
- `npm run build`: `Next.js 15.5.29` — `✓ Compiled successfully`, all 8 static pages and all 26 dynamic/API routes built cleanly (exit 0)

---

## 3. Live Server & `curl` AC-3 Verification (`E08`)

Executed against the built Next.js production server (`npm run start`) backed by the migrated & seeded real PostgreSQL 18.6 database:

1. `GET /api/csrf` → obtained pre-auth token + CSRF cookie
2. `POST /api/session` (`{"seedUserId":"seed-user-dual-cluj"}` + `X-CSRF-Token`) → `LOGIN_OK: True`
3. `GET /api/csrf` (with session cookie) → obtained session-bound CSRF token
4. `POST /api/expenses/seed-expense-ac3-self-approval/approve` (`{"version":1}` + session cookie + `X-CSRF-Token`) → observed verbatim output:
   ```text
   {"error":{"code":"SELF_APPROVAL_FORBIDDEN","message":"Nu poți aproba, verifica, plăti sau respinge propriul tău decont."}}
   HTTP_STATUS=403
   ```
5. `DELETE /api/session` (+ `X-CSRF-Token`) → `{"loggedOut":true}`

---

## 4. Independent QA Observations & Non-Blocking Defects Logged (No `src/**` Edits Made)

Per `#17` ownership boundaries, QA did not modify application code (`src/**`, `prisma/**`). The following non-blocking items are documented for the owning lanes in a follow-up integration PR:

1. **E06 free-text IBAN detection scope (`owner:dev1` / `owner:dev2`):** `assertNoForbiddenIbanInFreeText` is enforced on `rejectionReason` (`src/shared/validation/expense-schemas.ts:456`), while `ExpenseLine.supplier` and `ExpenseLine.documentNumber` do not currently invoke `assertNoForbiddenIbanInFreeText`. Consider extending E06 free-text detection to `supplier`/`documentNumber` in a follow-up `CONTRACT_CHANGE` if mentors require it.
2. **Draft deletion with attachments (`owner:dev2`):** `ExpenseService` does not yet inject `localDiskStorageProvider`, so `DELETE /api/expenses/:id` on a `DRAFT` with attachments returns `409 EXPENSE_HAS_ATTACHMENTS` until attachments are deleted individually.
3. **Physical fixture files for seeded attachments (`owner:dev1`/`owner:dev3`):** `prisma/seed.ts` seeds DB metadata for `demo-fixtures/standard-receipt-001.png` and `demo-fixtures/restricted-invoice-002.pdf`; physical files are not yet written into `ATTACHMENTS_STORAGE_DIR/objects/demo-fixtures/` during seed (newly uploaded attachments work end-to-end).
4. **Playwright headless browser suite (`owner:dev4`/QA):** Playwright is not in the locked G0 `package.json`; RO/EN parity, a11y markup, `360px` CSS rules, and SSR IBAN privacy are verified in Vitest, with real-browser Playwright automation deferred to the next testing follow-up.
5. **CI PDF font smoke step & `.gitignore` anchoring (`owner:dev1`):** Add `docker compose exec -T app node scripts/smoke-pdf-fonts.mjs` to `.github/workflows/ci.yml` and anchor `storage/` → `/storage/` in `.gitignore`.

---

## 5. Independence & Merge Sign-Off Note (`E17` / `AGENTS.md §18.1`)

- Local Docker Desktop Linux engine was stopped during this run, so clean-volume `docker compose up --build` is verified by the GitHub Actions **`Docker Compose startup smoke test`** workflow job on the PR before merge.
- Per `AGENTS.md §18.1`, this PR requires independent non-author human/maintainer review and approval before merging to `main` (and before unlocking any G1/G2 merges).
