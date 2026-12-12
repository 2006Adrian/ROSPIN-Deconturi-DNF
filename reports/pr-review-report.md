# ROSPIN Deconturi — Pre-Merge Review Report (PRs #45, #46, #47, #48)

- **Repository:** `2006Adrian/ROSPIN-Deconturi-DNF`
- **Base audited against:** `origin/main` (`734d764`)
- **Re-audit date:** `2026-12-12`
- **Normative specs audited against:**
  1. `docs/ROSPIN 3.docx.pdf` (official hackathon specification & AC-1–AC-4)
  2. `docs/ROSPIN_Deconturi_Plan_V1.md`
  3. `docs/ROSPIN_Deconturi_Plan_V2_Addendum.md`
  4. `docs/ROSPIN_Deconturi_Technical_Errata.md` (E01–E17)
  5. `docs/AGENTS.md`, `docs/api-contract.md`, and Issues `#10`, `#11`, `#12`, `#15`

---

## Executive Summary & Merge Readiness

All 4 PRs pass CI (`verify` + `Docker Compose startup smoke test`), have **zero overlapping files / zero merge conflicts** against `origin/main` and each other, and have resolved all Critical/High/Medium blockers.

| Order | PR | Branch (Head SHA) | Issue | Status | Must-Fix Before Merge |
|---:|---|---|---|---|---|
| 1 | **#46** | `feat/dev3-g0-07-csv-export` (`687a398`) | `#12` (`G0-07`) | **Ready to merge** | 0 blockers (3 optional low-severity follow-ups) |
| 2 | **#48** | `feat/dev3-g0-06-pdf-registry` (`34358a4`) | `#11` (`G0-06`) | **Ready to merge** | 0 blockers (all 4 blockers + 1 low item fixed in `34358a4`) |
| 3 | **#47** | `feat/dev3-g0-05-attachments-storage` (`d548cd1`) | `#10` (`G0-05`) | **Ready to merge** | 0 blockers (all 6 blockers fixed in `d548cd1`) |
| 4 | **#45** | `feat/dev4-g0-10-i18n-responsive-a11y` (`947db00`) | `#15` (`G0-10`) | **Ready to merge** | 0 blockers (all 7 blockers fixed in `947db00`) |

---

## PR #48 — PDF Registry & Generation (`#11` / `G0-06`)

**Branch:** `feat/dev3-g0-06-pdf-registry` (`5048054` → `34358a4`)

### Resolved Must-Fix Findings (`34358a4`)

- [x] **[CRITICAL] Docker runtime `ENOENT` crash — bundled fonts are not copied into `Dockerfile` `runner` stage**
  - **Resolution:** Added `COPY --from=builder /app/assets ./assets` and `COPY --from=builder /app/scripts/smoke-pdf-fonts.mjs ./scripts/smoke-pdf-fonts.mjs` to `Dockerfile` (`runner` stage). `scripts/smoke-pdf-fonts.mjs` loads `NotoSans-{Regular,Bold}.ttf`, verifies all 7 Romanian diacritics (`ă`, `â`, `î`, `ș`, `ț`, `Ș`, `Ț`), and renders a real PDF via `pdf-lib` + `@pdf-lib/fontkit`.
  - **Maintainer note:** `Dockerfile`, `scripts/check-licenses.mjs`, and `scripts/smoke-pdf-fonts.mjs` are outside `#11`'s `dev3` allowed paths (coordinated packaging fix for the Docker blocker). Wiring `node scripts/smoke-pdf-fonts.mjs` into `.github/workflows/ci.yml` remains a post-merge follow-up (token lacked `workflow` scope).

- [x] **[HIGH] PDF metadata columns collide and overflow the right margin**
  - **Resolution:** Promoted `ID Decont:` and `Solicitant:` to dedicated full-width wrapped rows (`drawMetaFullRow`), updated `drawMetaRow` to wrap both columns with `wrapTextToWidth` (including character-level splitting for unbroken tokens), and updated `stampVoidedWatermark` to wrap both `bannerText` and `reasonText` with dynamic banner height. Verified by new unit test in `tests/unit/reporting/pdf/pdf-renderer.test.ts`.

- [x] **[MEDIUM] `GET /api/expenses/:id/documents?current=true` on a `PAID` expense with 0 documents returns `200 []` instead of `409`; contradictory query params misreport `409`**
  - **Resolution:** Updated `listForExpense` guard in `src/modules/reporting/pdf/pdf-document.service.ts` to `if (!activeDoc || !activeDoc.revisions.some((r) => r.kind === DocumentRevisionKind.FINAL))` (`409 FINAL_DOCUMENT_NOT_GENERATED`), and added `.refine(...)` to `DownloadDocumentQuerySchema` rejecting `revision` + `current=true` with `400 INVALID_QUERY`. Covered by unit + real PostgreSQL integration tests.

- [x] **[MEDIUM] `hour12: false` can format midnight as `24:xx`**
  - **Resolution:** Replaced `hour12: false` with `hourCycle: 'h23'` in `formatBucharestDateTime` (`src/modules/reporting/pdf/pdf-renderer.ts`) and added a Bucharest midnight (`00:05`) unit test.

### Nice-to-Have / Follow-Up

- [x] **[LOW] License check coverage for bundled fonts**
  - **Resolution:** `scripts/check-licenses.mjs` now verifies `assets/fonts/LICENSE` exists and contains `SIL OPEN FONT LICENSE Version 1.1`.
- [ ] **[LOW] PDF access audit logging (`decont.pdf_accessed`) for `variant=full` / `VOIDED` downloads** — planned for G2 (`Plan V2 §8.1`).

---

## PR #47 — Attachments & Local Disk Storage (`#10` / `G0-05`)

**Branch:** `feat/dev3-g0-05-attachments-storage` (`814d4db` → `d548cd1`)

### Resolved Must-Fix Findings (`d548cd1`)

- [x] **[HIGH] Concurrent E01 escalation race allows Coordinator to approve an unredacted `RESTRICTED_SENSITIVE` attachment**
  - **Resolution:** Finance escalation in `src/modules/attachments/attachment.service.ts` now acquires `SELECT id, status, version FROM "Expense" WHERE id = $1 FOR UPDATE`, rejects `PAID` expenses (`409 CONFLICT`), checks optional `version`, and increments `Expense.version` so any concurrent `WorkflowService.approve` fails cleanly with `409 CONFLICT`.

- [x] **[HIGH] `POST /api/attachments/:id/redacted` with `verifyRedaction=false` can silently un-verify an already verified redaction (including on `APPROVED`/`VERIFIED`/`PAID` expenses)**
  - **Resolution:** Enforced in both preflight and locked `$transaction`: requires `sensitivityStatus === RESTRICTED_SENSITIVE` (`409`), rejects `PAID` expenses (`409`), rejects `!verifyRedaction && redactionVerifiedAt !== null` (`409`), acquires `FOR UPDATE` on `Expense`, and increments `Expense.version` when `status === SUBMITTED`. Covered by real PostgreSQL integration test.

- [x] **[HIGH] Author `PATCH /api/attachments/:id/classification` overwrites Finance review provenance**
  - **Resolution:** Any author classification mutation when `attachment.sensitivityStatus === RESTRICTED_SENSITIVE` is now rejected with `409 CONFLICT`, preserving `FINANCE_REVIEW` provenance (`classifiedById`/`classifiedAt`).

- [x] **[HIGH] Optimistic locking `version` is optional on author attachment mutations**
  - **Resolution:** `version` is now required (`400 VALIDATION_ERROR` when omitted) on author `POST /attachments`, `DELETE /attachments/:id`, and author `PATCH /classification` (verified compatible with `VolunteerApiClient` and `buildAttachmentUploadFormData` on `main`). `version` remains optional only on Finance governance routes (`PATCH /classification`, `POST /redacted`). Covered by unit + integration tests.

- [x] **[HIGH] `cleanupOrphans` active-upload race & unrecoverable stuck-in-`staging/` crash mode**
  - **Resolution:** Defaulted `stagingMinAgeMs` in `src/infrastructure/storage/local-disk-storage.provider.ts` to `5 * 60 * 1000` (5 minutes) and added self-healing promotion (`rename(stagingPath, objectPath)`) for any `validStorageKeys` present in `staging/` and missing in `objects/`.

- [x] **[MEDIUM] Duplicate FormData/query parameters silently accepted & full upload buffered before auth/size checks**
  - **Resolution:** Added `assertUniqueFormKeys` and `searchParamsToUniqueRecord` (`400` on duplicate keys), added early `Content-Length` rejection in `readMultipartFormData` (`413 PAYLOAD_TOO_LARGE`), and moved DB auth/visibility/ownership/status/version preflight ahead of `validateUploadedFile` (`file.arrayBuffer()`) in both `upload` and `uploadRedacted`.

### Minor Non-Blocking Polish Notes

- [ ] **[LOW]** Update JSDoc on `CleanupOrphansOptions.stagingMinAgeMs` (`src/infrastructure/storage/local-disk-storage.provider.ts:36`) from `(default 0)` to `(default 300000)`.
- [ ] **[LOW]** Wrap the self-heal `rename(stagingPath, objectPath)` in `try/catch` ignoring `ENOENT` when `objectPath` already exists (defensive against a concurrent `finalize()`).

---

## PR #45 — i18n, Responsive Layout & Accessibility (`#15` / `G0-10`)

**Branch:** `feat/dev4-g0-10-i18n-responsive-a11y` (`91b78c6` → `947db00`)

### Resolved Must-Fix Findings (`947db00`)

- [x] **[HIGH] Same-route user switch leaks previous user's UI state + stale CSRF cache across `StaffApiClient` / `VolunteerApiClient`**
  - **Resolution:** Removed `onNavigate` from `UnifiedTopBar`; role switches now clear both `defaultVolunteerApiClient` and `defaultStaffApiClient` caches and always perform a hard document navigation (`window.location.assign(target)`). Replaced inline `.then()` quick-login handlers in `CoordinatorInboxView`, `FinanceWorkspaceView`, and `VolunteerDashboard` with guarded async handlers (busy/disabled state, error banners, dual cache clear), and added dual cache clearing to `AdminOversightView`.

- [x] **[HIGH] `RejectModal` focus restoration & focus trap are broken**
  - **Resolution:** Isolated `previouslyFocusedRef` save/restore in a dedicated `useEffect(..., [open])`, moved `submitting` and `onCancel` into refs for the `keydown` listener, and updated the `Tab` handler to pull escaped focus (`!dialogRef.current.contains(active)`) back into the dialog.

- [x] **[HIGH] Five undefined CSS classes leave `AdminOversightView` cards & unauthorized action bars unstyled**
  - **Resolution:** Defined `.staff-expense-card`, `.staff-expense-head`, `.staff-expense-title`, `.staff-expense-meta`, and `.staff-actions` in `src/components/expense-detail/staff-shell.css`, guarded by `tests/unit/ui/i18n/g010-review-guards.test.ts`.

- [x] **[MEDIUM] `<html lang="ro">` is hardcoded on `/en/*` pages**
  - **Resolution:** `LocaleProvider` now syncs `document.documentElement.lang = locale` on mount and locale changes (SSR HTML starts with `<html lang="ro">` and inner `<div lang="en">` until hydration; acceptable for G0).

- [x] **[MEDIUM] Untranslated English `aria-label`s, raw DB branch enums, stale copy, and duplicated translation payload**
  - **Resolution:** Moved remaining `aria-label` strings and branch names into `messages/{ro,en}.json`, removed stale `(#8/#9/#10)` scaffolding copy (guarded in `messages-parity.test.ts`), and dropped the unused `messages` prop from `NextIntlClientProvider` so translations are not duplicated in the RSC HTML payload.

- [x] **[MEDIUM] 360px mobile & 200% zoom layout issues + Playwright acceptance tests**
  - **Resolution:** Switched `.rospin-unified-header` to `position: static` at `≤768px`, collapsed `.staff-kpi-grid` to `minmax(0, 1fr)` at `≤480px`, updated `AdminOversightView` grid to `minmax(min(260px, 100%), 1fr)`, and added `.staff-two-col--single` (placed after `@media (min-width: 960px)`) to collapse the empty right column for `ADMIN`. Real-browser Playwright viewport tests are tracked explicitly as a follow-up (`#16`/`#17`).

- [x] **[MEDIUM] PR description out of sync & Admin oversight guard/labeling gaps**
  - **Resolution:** Updated PR #45 description to list all 28 changed files, added an unauthenticated login prompt guard to `AdminOversightView`, renamed the panel to `"Oversight & Demo Switcher"` / `"Supraveghere & Comutator Demo"`, and enabled `"Open Finance Console"` in `DemoLoginView` for `ADMIN`.

### Minor Non-Blocking Polish Notes

- [ ] **[LOW]** Call `defaultStaffApiClient.clearClientCache()` in `DemoLoginView.handleSignIn` as well (low impact since `StaffApiClient` automatically retries once on `CSRF_INVALID`).

---

## PR #46 — CSV Monthly Export (`#12` / `G0-07`)

**Branch:** `feat/dev3-g0-07-csv-export` (`687a398`)

**Verdict:** Ready to merge as-is. Strong compliance with `ROSPIN 3.docx.pdf` pp. 7–8, `Plan V1 §8`, `Errata E07 / E14 / E15`, `api-contract.md`, and `CsvExportCard.tsx`.

### Optional Hardening / G2 Notes

- [ ] **[LOW] Tighten CSV formula-injection regex (`src/modules/reporting/export/csv.ts:10`)** — suggested `/^[\t\r\n]|^\s*[=+\-@|]/`.
- [ ] **[LOW] `format=xlsx` returns `400 INVALID_QUERY` instead of `403 FEATURE_DISABLED` (`src/modules/reporting/export/schemas.ts:24`)** — align in G2 (`#27`).
- [ ] **[LOW] Unbounded `findMany` (`src/modules/reporting/export/csv-export.service.ts:101`)** — consider batched/streaming export in G2.

---

## Cross-PR & Post-Merge Integration Checklist (On `main`)

After merging `#46`, `#48`, `#47`, and `#45`, create a small integration follow-up PR (or include in `#16` / `#17`) to close these remaining cross-module items on `main`:

- [x] **Copy `/app/assets` in `Dockerfile`** — resolved in PR #48 (`34358a4`).
- [ ] **Run `node scripts/smoke-pdf-fonts.mjs` in `.github/workflows/ci.yml`** (deferred from PR #48 due to missing `workflow` token scope).
- [ ] **Wire `localDiskStorageProvider` into `ExpenseService`** (`src/modules/expenses/expense.service.ts` currently instantiates `new ExpenseService()` with no storage provider, so `DELETE /api/expenses/:id` on a `DRAFT` with attachments returns `409 EXPENSE_HAS_ATTACHMENTS`).
- [ ] **Provision physical files for seeded demo attachments** (`prisma/seed.ts` references `demo-fixtures/standard-receipt-001.png` and `demo-fixtures/restricted-invoice-002.pdf`, which currently 404 on download until seeded into `ATTACHMENTS_STORAGE_DIR/objects/demo-fixtures/`).
- [ ] **Anchor `storage/` to `/storage/` in `.gitignore:16`** so `src/infrastructure/storage/*` is not ignored by Git without `git add -f`.
- [ ] **Use `Europe/Bucharest` in `getDefaultExportMonth()`** (`src/components/expense-detail/staff-domain.ts:270` currently uses browser local time instead of Bucharest timezone near month-end midnight).
