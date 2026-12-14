# G4 Security, RBAC, Privacy, UI & 4-Flag Regression Gate Report (`#104` / `P2-14`)

- **Verified `main`:** `3a86cd4` (Wave 1–3 100% merged: `#94`, `#95`, `#19`, `#96`, `#20`, `#97`, `#24`, `#99`, `#100`, `#101`, `#102`, `#98` / PRs `#108`, `#110`, `#112`–`#119`)
- **Date:** `2026-12-13`
- **Governance & Traceability:** `[TEAM_DEFAULT]` `ADR-0005` (`#94` / `P2-01`), Contract Freeze `#95` (`P2-02`), `[OFFICIAL_PDF]` pp. 2–3, 7–8 (`AC-1`–`AC-4`, RO/EN, `360px` mobile, keyboard a11y, IBAN privacy), `[V2]` §13 (`REG-01`, `REG-02`, `SEC-01`–`SEC-03`, `UX-01`), `[DECISION]` `E06`, `E07`, `E08`, `E15`, `E17`
- **Environment:** Windows 11 Pro (`10.0.26300`), Node.js `v24.14.0` (`npm 11.9.0`), local PostgreSQL (`rospin_deconturi`, 7 applied migrations via `prisma migrate deploy`, idempotent `prisma:seed`, zero mocked DB layers), Next.js `15.5.29` production build (`next start`), headless Google Chrome via CDP (`360×800` mobile & `1280×800` desktop)
- **Application files changed on this branch:** `none` (strictly scoped to `#104` allowed files: `tests/security/p2-security-rbac.test.ts`, `tests/acceptance/p2-flag-matrix.test.ts`, `docs/qa-reports/G4-security-ui-gate-report.md`)

## Status

**PASS — Ready for Independent Maintainer Sign-Off (`2006Adrian`) & Co-Sign (`RaresGruia`).**

All P2 security, RBAC, E15 cross-branch isolation, anti-self-approval (`AC-3`), IBAN confidentiality (`AC-4` / `E06` / `E07`), CSRF/Origin ordering (`E08`), 4-flag combination regression, populated-DB flag-transition safety (`#102`), G0/G1/G2 non-regression (`8/8` acceptance & security suites, `44/44` tests unmodified), RO/EN parity, live `360px`/`1280px` zero-overflow UI, keyboard/dialog focus restoration, and live SSR/RSC IBAN anti-leak gates pass on `main` at `3a86cd4`.

> **Lane Handoff Note:** Primary `#104` owner `RaresGruia` was unavailable during Wave 4 execution. `Tudoroku` (author of `#104` and designated independent frontend verifier for Rareș's `#24`/`#99` UI work) executed `#104` to unblock Wave 4/5 without modifying any application code (`src/**`, `prisma/**`, `messages/**`). Independent backend/security review & approval by `2006Adrian` (plus optional co-sign by `RaresGruia`) completes `E17` cross-review governance.

---

## Gate Results Matrix

| Gate / Criterion                                              | Result | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **4-Flag Combination 1** (`Budgets=false`, `Advances=false`)  | Pass   | `tests/acceptance/p2-flag-matrix.test.ts`: every P2 budget route (`/api/budgets*`) and advance route (`/api/advances*`, `/api/advance-documents/:id`, `/api/expenses/:id/advance`, `/api/notifications/scan-deadlines`) returns `403 FEATURE_DISABLED`; ordinary `AC-1`–`AC-4` lifecycle (`45.50 + 104.50 = 150.00 RON`, reject/edit/resubmit, `AC-3`, `AC-4`, PDF, CSV) passes green with `0` `BudgetEntry` and `0` `FinancialMovement` rows written. Default-off flags verified in `getFeatureFlags({})`, `.env.example`, `docker-compose.yml`, and `docker-compose.demo.yml`.                                                                                                                                                                                                                                                                                                                                                                    |
| **4-Flag Combination 2** (`Budgets=true`, `Advances=false`)   | Pass   | `tests/acceptance/p2-flag-matrix.test.ts`: all advance routes return `403 FEATURE_DISABLED`; `ProjectBudget` create, `GET /api/budgets/impact` (`WARN_ONLY`, honest negative `-50.00 RON`), `409 OVERSPEND_JUSTIFICATION_REQUIRED` without justification, approval WITH `overspendJustification`, `R -> S` finalization on `PAID`, and unblocked `NOT_CONFIGURED` ordinary `AC-1`–`AC-4` flow all pass on real PostgreSQL.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **4-Flag Combination 3** (`Budgets=false`, `Advances=true`)   | Pass   | `tests/acceptance/p2-flag-matrix.test.ts`: all budget routes return `403 FEATURE_DISABLED`; Scenario 1 (`A=500 RON`, `E=650 RON` -> `409 SETTLEMENT_CONFIRMATION_REQUIRED` without confirmation, then reconciled `dueToVolunteerMinor=15,000`, `Expense.totalMinor=65,000`, `FinancialMovement` recorded) and Scenario 4 (`A=300 RON` full return, `expenseId=NULL`, `justifiedMinor=0`, `0` fictitious `Expense` rows) pass with `0` `BudgetEntry` rows; ordinary `AC-1`–`AC-4` passes green.                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **4-Flag Combination 4** (`Budgets=true`, `Advances=true`)    | Pass   | `tests/acceptance/p2-flag-matrix.test.ts`: canonical `1000 / 300 / 450 -> 550` flow passes end-to-end via HTTP (`Advance APPROVED: R=300`, `ISSUED: R=0, A=300, avail=700`, `Linked Expense APPROVED: R=150, A=300, avail=550`, `PAID: R=0, A=0, S=450, avail=550`, zero double counting); ordinary unlinked `AC-1`–`AC-4` remains unchanged and green.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **Populated-DB Flag Transition Safety (`#102`)**              | Pass   | `tests/acceptance/p2-flag-matrix.test.ts`: with live `ISSUED` advance, active unsettled linked `VERIFIED` expense, and active `R > 0 / A > 0` budget on PostgreSQL, `checkP2FlagTransitionSafety` returns `status: 'BLOCKED'`, `safeToProceed: false` (`OPEN_ISSUED_ADVANCES`, `ACTIVE_UNSETTLED_SETTLEMENTS`, `ACTIVE_BUDGET_RESERVATIONS`, `ACTIVE_BUDGET_ADVANCES`); turning `ADVANCES_ENABLED=false` mid-flight blocks `POST /api/expenses/:id/pay` with `409 ADVANCE_SETTLEMENT_ACTIVE_WHILE_FLAG_DISABLED` without abandoning the advance.                                                                                                                                                                                                                                                                                                                                                                                                    |
| **Auth (`401`), CSRF & Origin Before RBAC (`E08`, `SEC-03`)** | Pass   | `tests/security/p2-security-rbac.test.ts`: all 23 P2 route handlers return `401 UNAUTHENTICATED` without session; all 14 P2 mutations (`POST`, `PATCH`, `DELETE`) invoked by non-privileged `PARTICIPANT` without CSRF return `403 CSRF_INVALID` before RBAC, and with valid CSRF + foreign `Origin: https://evil.example` return `403 CSRF_ORIGIN_INVALID` before RBAC; hostile/invalid queries and path traversal return `400 INVALID_QUERY` / `404 RESOURCE_NOT_FOUND`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **RBAC, Cross-Branch (`E15`) & IDOR Denials (`SEC-01`)**      | Pass   | `tests/security/p2-security-rbac.test.ts`: cross-branch `COORDONATOR_FILIALA` (`BUCURESTI`) and cross-branch `FINANCIAR` (`TIMISOARA`) get anti-enumerated identical `404 RESOURCE_NOT_FOUND` on Cluj budgets, entries, advances, settlements, advance PDFs (`redacted` & `full`), and notifications (and `403 BRANCH_NOT_ALLOWED` on cross-branch list/impact/create/outstanding filters); `VOLUNTAR` / `EDITOR_STIRI` / `PARTICIPANT` get `403 FORBIDDEN` on budgets/impact/scan-deadlines and `404` on peers' advances/PDFs (with empty scoped lists). `ADMIN` has oversight reads (`200`, masked IBAN & `redacted` PDF only) and gets `403 FORBIDDEN` on all budget/advance mutations, `POST` PDF generation, `variant=full` PDF download, `scan-deadlines`, and XLSX/CSV exports.                                                                                                                                                              |
| **Anti-Self-Approval (`AC-3`) Across Every P2 Action**        | Pass   | `tests/security/p2-security-rbac.test.ts`: multi-role author holding `VOLUNTAR + COORDONATOR_FILIALA + FINANCIAR + ADMIN` gets `403 SELF_APPROVAL_FORBIDDEN` in direct HTTP (with valid CSRF & Origin) on `approve`, `reject` (`SUBMITTED` & `APPROVED`), `issue`, `extend-deadline`, `full-return`, and linked expense `pay` settlement on their own advance/expense; `StaffActions` UI renders all action buttons `disabled` with `aria-describedby` across `SUBMITTED`, `APPROVED`, and `ISSUED`.                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Full IBAN Privacy Sweep (`AC-4`, `E06`, `E07`, `SEC-02`)**  | Pass   | `tests/security/p2-security-rbac.test.ts`: synthetic full IBAN (`RO88TEST0000000000008842` compact & spaced) is absent from all non-`FINANCIAR` JSON DTOs (`VOLUNTAR`, `COORDONATOR_FILIALA`, `ADMIN`), SSR/RSC HTML (both static render & live `next start` HTTP responses), redacted Expense & Advance PDFs (`ADVANCE_REQUEST`, `ADVANCE_ISSUANCE`, `ADVANCE_SETTLEMENT` — extracted text, decoded PDF streams & raw bytes), 7-sheet XLSX workbook (`Expenses`, `ExpenseLines`, `Advances`, `Settlements`, `FinancialMovements`, `Budgets`, `BudgetLedger`), CSV export, `AuditLog` rows, and captured console output. `E06` rejects both compact & spaced IBANs with `400 SENSITIVE_DATA_FORBIDDEN_IN_TEXT` across all 15 P2 free-text fields (`budgets` `reason`/`authorizationRef`, `advances` `purpose`/`overspendJustification`/`reason`/`reference`/`note`, `expenses` `overspendJustification`/`settlementConfirmation.reference`/`note`). |
| **Independent Frontend UI QA (`#24` / `#99`, `UX-01`)**       | Pass   | Verified independently by `Tudoroku` (see detailed UI section below): 100% RO/EN key parity across `messages/{ro,en}.json`, `messages/p2-budgets.{ro,en}.json`, `messages/p2-advances.{ro,en}.json`, and every `P2_ERROR_CODES` key; live headless Chrome verification at `360×800` & `1280×800` shows `0px` horizontal overflow across all 24 route/locale/role combinations plus Allocation & Full-Return modals; Escape closes modals and restores focus to trigger; all form controls labeled; `BudgetFigures` renders `role="meter"` + `<table>` fallback; live SSR HTML leaks zero IBANs.                                                                                                                                                                                                                                                                                                                                                     |
| **Existing G0/G1/G2 Regression (`REG-01`)**                   | Pass   | `npx vitest run tests/acceptance tests/security --no-file-parallelism`: **`8/8` test files, `44/44` tests passed** (`g0-acceptance`, `g0-security-privacy`, `g1-acceptance`, `g1-security-privacy`, `g2-acceptance`, `g2-security-privacy`, `p2-flag-matrix`, `p2-security-rbac`), 100% unmodified G0–G2 suites.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

---

## Independent Frontend UI Verification (`#24` Budgets & `#99` Advances — `UX-01`)

Independently audited and executed against the production Next.js `15.5.29` build (`PROJECT_BUDGETS_ENABLED=true`, `ADVANCES_ENABLED=true`, `NOTIFICATIONS_ENABLED=true`, `XLSX_EXPORT_ENABLED=true`) in headless Google Chrome via CDP (`360×800` mobile and `1280×800` desktop):

### 1. Live SSR HTML IBAN Anti-Leak (`fetch` without JS execution)

| Route                    | HTTP Status | Raw Full IBAN in SSR HTML |
| ------------------------ | ----------- | ------------------------- |
| `/ro/budgets`            | `200`       | `false` (0 occurrences)   |
| `/en/budgets`            | `200`       | `false` (0 occurrences)   |
| `/ro/advances`           | `200`       | `false` (0 occurrences)   |
| `/en/advances`           | `200`       | `false` (0 occurrences)   |
| `/ro/expenses/:linkedId` | `200`       | `false` (0 occurrences)   |
| `/en/expenses/:linkedId` | `200`       | `false` (0 occurrences)   |

### 2. Live `360px` Mobile & `1280px` Desktop Layout, Landmarks & Role-Scoped IBAN Matrix

| Screen / Role                     | Route                    | `360px` Overflow | `1280px` Overflow | `<main>` / `<nav aria-label>` / Skip Link | Full IBAN in DOM                           |
| --------------------------------- | ------------------------ | ---------------- | ----------------- | ----------------------------------------- | ------------------------------------------ |
| Finance — Budgets (RO)            | `/ro/budgets`            | `0px`            | `0px` (`-15px`)   | All present (`h1`: `Bugete pe proiect`)   | Absent (`false`)                           |
| Finance — Budgets (EN)            | `/en/budgets`            | `0px`            | `0px` (`-15px`)   | All present (`h1`: `Project budgets`)     | Absent (`false`)                           |
| Finance — Advances (RO)           | `/ro/advances`           | `0px`            | `0px`             | All present (`h1`: `Avansuri`)            | Absent (`false`)                           |
| Finance — Advances (EN)           | `/en/advances`           | `0px`            | `0px`             | All present (`h1`: `Advances`)            | Absent (`false`)                           |
| Finance — Expense+Settlement (RO) | `/ro/expenses/:linkedId` | `0px`            | `0px` (`-15px`)   | All present                               | Present (expected: authorized `FINANCIAR`) |
| Finance — Expense+Settlement (EN) | `/en/expenses/:linkedId` | `0px`            | `0px` (`-15px`)   | All present                               | Present (expected: authorized `FINANCIAR`) |
| Coordinator — Expense Detail (RO) | `/ro/expenses/:linkedId` | `0px`            | `0px` (`-15px`)   | All present                               | Absent (`false`, masked only)              |
| Coordinator — Budgets (RO)        | `/ro/budgets`            | `0px`            | `0px` (`-15px`)   | All present (read-only banner)            | Absent (`false`)                           |
| Volunteer — Advances (RO)         | `/ro/advances`           | `0px`            | `0px` (`-15px`)   | All present                               | Absent (`false`)                           |
| Volunteer — Advances (EN)         | `/en/advances`           | `0px`            | `0px` (`-15px`)   | All present                               | Absent (`false`)                           |
| Admin — Expense Detail (RO)       | `/ro/expenses/:linkedId` | `0px`            | `0px` (`-15px`)   | All present                               | Absent (`false`, masked only)              |
| Admin — Budgets (RO)              | `/ro/budgets`            | `0px`            | `0px` (`-15px`)   | All present (read-only banner)            | Absent (`false`)                           |

### 3. Keyboard Navigation, Modal Focus Trap & Focus Restoration (`360px`)

| Modal Tested (`360×800`)                   | Trigger Button                       | `role="dialog"` / `aria-modal="true"` | Initial Focus Inside Dialog | `360px` Overflow | `Escape` Closes & Restores Focus to Trigger      |
| ------------------------------------------ | ------------------------------------ | ------------------------------------- | --------------------------- | ---------------- | ------------------------------------------------ |
| Budget Allocation Modal (`/ro/budgets`)    | `Adaugă alocare`                     | Verified (`true`)                     | Verified (`true`)           | `0px`            | Verified (`closed: true`, `focusRestored: true`) |
| Advance Full-Return Modal (`/ro/advances`) | `Înregistrează returnarea integrală` | Verified (`true`)                     | Verified (`true`)           | `0px`            | Verified (`closed: true`, `focusRestored: true`) |

---

## Commands and Observed Output (Real Execution on `3a86cd4`)

```text
$ npx prisma migrate status
7 migrations found in prisma/migrations
Database schema is up to date!

$ npm run prisma:seed
Seed completed successfully (idempotent fictional demo data).

$ npx vitest run tests/acceptance tests/security --no-file-parallelism
 ✓ tests/security/p2-security-rbac.test.ts (5 tests) 5543ms
 ✓ tests/security/g1-security-privacy.test.ts (7 tests) 23665ms
 ✓ tests/acceptance/g1-acceptance.test.ts (8 tests) 30396ms
 ✓ tests/security/g0-security-privacy.test.ts (3 tests) 1439ms
 ✓ tests/acceptance/g0-acceptance.test.ts (3 tests) 2391ms
 ✓ tests/acceptance/p2-flag-matrix.test.ts (6 tests) 4648ms
 ✓ tests/security/g2-security-privacy.test.ts (6 tests) 6263ms
 ✓ tests/acceptance/g2-acceptance.test.ts (6 tests) 1520ms

 Test Files  8 passed (8)
      Tests  44 passed (44)
   Duration  91.13s

$ npx prettier --check tests/security/p2-security-rbac.test.ts tests/acceptance/p2-flag-matrix.test.ts
All matched files use Prettier code style!

$ npm run typecheck               0 errors
$ npm run lint                    0 errors
$ npm run check:guards            OK: Policy & secret guards passed (no prisma db push, MIT LICENSE present, no secrets).
$ npm run check:licenses          OK: Verified 567 locked packages against allowlist.
$ npm run build                   Compiled successfully in 16.5s (Next.js 15.5.29, 16/16 static pages)
```

### Full Repository Test Suite Note (Pre-Existing Scheduling Flake Outside `#104` Scope)

```text
$ npm test
 Test Files  1 failed | 89 passed (90)
      Tests  1 failed | 860 passed (861)
   Duration  192.05s
   (Only failure: pre-existing scheduling flake in tests/integration/budgets/budget-service.test.ts L246–247
    already documented on #103: requests 2026-04-01..2026-08-31 and 2026-01-01..2026-03-01 do not pairwise
    overlap when request 3 acquires the Project lock before requests 1/2.)

$ npx vitest run tests/integration/budgets/budget-service.test.ts --no-file-parallelism
 Test Files  1 passed (1)
      Tests  6 passed (6)
```

Per `#104` lane boundaries, `tests/integration/budgets/budget-service.test.ts` was **not** modified in this QA PR.

---

## Rerun

```sh
npm run prisma:generate
npm run prisma:migrate:deploy
npm run prisma:seed
npx vitest run tests/acceptance tests/security --no-file-parallelism
```

`DATABASE_URL` must point to a PostgreSQL database used only for tests.

## Cross-Review Sign-Off (`E17`)

| Reviewer     | Scope Verified                                                                                                                | Commit    | Date       | Decision                        |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------- | --------- | ---------- | ------------------------------- |
| `Tudoroku`   | Independent Frontend QA (`#24`/`#99`: RO/EN, `360px`/`1280px`, a11y, SSR IBAN) & `#104` Execution (covering for `RaresGruia`) | `3a86cd4` | 2026-12-13 | Approved (PASS)                 |
| `2006Adrian` | Independent Backend/Security, RBAC, AC-3, E06/E07 & 4-Flag Matrix Review                                                      | `3a86cd4` | _Pending_  | _Pending independent PR review_ |
| `RaresGruia` | Primary `#104` Lane Owner Co-Sign, re-run on final `main` (see note below)                                                    | `48401d3` | 2026-12-13 | Approved (PASS)                 |

**`RaresGruia` re-run note (`48401d3`).** On a throwaway PostgreSQL 16 database with the CI environment (`APP_ORIGIN=http://localhost:3000`, P2 flags unset), after `prisma migrate deploy` and the seed: `npx vitest run tests/acceptance tests/security --no-file-parallelism` passed 9 files and 50 tests; `tests/unit` passed 622 tests; typecheck and lint passed. The full-demo profile was also checked in a browser at `360px` and `1280px` for volunteer, coordinator, finance and admin, with no horizontal page overflow. One finding, not a defect in the application: the `#71` XLSX case in `tests/security/g1-security-privacy.test.ts` expects the G1 sheet list, so it fails when `PROJECT_BUDGETS_ENABLED`/`ADVANCES_ENABLED` are set in the shell running the tests (the P2 workbook adds sheets). Run the gate with the flags unset, as CI does.
