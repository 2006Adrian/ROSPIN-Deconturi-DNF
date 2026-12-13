# G4 Release Gate Sign-Off & Epic Closeout (`#105` / `#106`)

- **Epic:** `#106` — `[EPIC] G4 — Financial Operations (P2: Project Budgets & Advance Management)`
- **Release Issue:** `#105` — `[P2-15] Release Documentation, Full-Demo Profile Activation & Final G4 Release Gate`
- **Governance:** `[TEAM_DEFAULT]` [ADR-0005](ADR-0005-p2-financial-operations-mvp-policy-and-architecture.md) (`#94` / PR `#107`, resolving `#36` and `#37` for synthetic-data MVP only)
- **Date:** `2026-12-13`
- **Repository:** `2006Adrian/ROSPIN-Deconturi-DNF`
- **Verified `main` SHA before Wave 5 docs/profile PR:** `249eeac` (all Waves 0–4 merged)
- **Default Feature-Flag Policy:** `PROJECT_BUDGETS_ENABLED="false"` and `ADVANCES_ENABLED="false"` remain **strictly unchanged** in `.env.example`, `docker-compose.yml`, and `docker-compose.demo.yml`. Opt-in synthetic evaluation uses `docker compose -f docker-compose.yml -f docker-compose.full-demo.yml up --build`.

---

## 1. Completed G4 Issues Across Waves 0–5

| Wave     | Issue                         | Scope                                                                                                                                                                                          | Primary Owner                      | Merged PR / Commit                           | Status          |
| -------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | -------------------------------------------- | --------------- |
| Wave 0   | `#94` (`P2-01`), `#36`, `#37` | `ADR-0005` `[TEAM_DEFAULT]` synthetic MVP policy & `docs/AGENTS.md` §22                                                                                                                        | `Tudoroku`                         | PR `#107` (`b2fb7ee`)                        | Closed (`Done`) |
| Wave 1   | `#95` (`P2-02`)               | Strictly additive P2 migration (`migrate deploy`), Scenario 4 constraints, DTOs, Zod, RBAC & `P2_ERROR_CODES` freeze                                                                           | `Tudoroku`                         | PR `#109` (`f124dfe`)                        | Closed (`Done`) |
| Wave 2   | `#19` (`P2-03`)               | `BudgetService`, `BudgetConsolidationService`, `/api/projects`, `/api/budgets`, `/api/budgets/[id]`                                                                                            | `Tudoroku`                         | PR `#111` (`e83b23b`)                        | Closed (`Done`) |
| Wave 2   | `#96` (`P2-04`)               | `BudgetLedger`, `BudgetImpactService` (`WARN_ONLY`), canonical `budget-locks.ts`, `/api/budgets/[id]/entries`, `/api/budgets/impact`                                                           | `Tudoroku`                         | PR `#114` (`ed9bf57`)                        | Closed (`Done`) |
| Wave 2   | `#20` (`P2-05`)               | `AdvanceService` lifecycle, `AC-3` anti-self-approval, `ADVANCE_ISSUED` movement, deadline extensions & API routes                                                                             | `2006Adrian`                       | PR `#115` (`9cba870`)                        | Closed (`Done`) |
| Wave 2   | `#97` (`P2-06`)               | `AdvanceSettlementService` E03 association, Scenarios 1–3 reconciliation & Scenario 4 `FULL_RETURN_WITHOUT_EXPENSE`                                                                            | `2006Adrian`                       | PR `#116` (`8532e54`)                        | Closed (`Done`) |
| Wave 2   | `#24` (`P2-08`)               | Budget management UI (`/[locale]/budgets`, `BudgetImpactPanel`, allocations, rollups, ledger, RO/EN)                                                                                           | `RaresGruia`                       | PR `#108` (`4d04f41`)                        | Closed (`Done`) |
| Wave 2   | `#99` (`P2-09`)               | Advance management UI (`/[locale]/advances`, `ExpenseAdvanceSelector`, `SettlementPanel`, full return, RO/EN)                                                                                  | `RaresGruia`                       | PR `#110` (`3b6b60b`)                        | Closed (`Done`) |
| Wave 2   | `#100` (`P2-10`)              | Three-perspective 8-sheet XLSX export, `expenseSummary` Scenarios 1–4 fix, `ADV-YYYY-NNNNNN` Advance/Settlement PDFs                                                                           | `Tudoroku`                         | PR `#117` (`677447c`)                        | Closed (`Done`) |
| Wave 2   | `#101` (`P2-11`)              | Multi-entity `NotificationService` (`NOT-01`), idempotent deadline scanner, `/api/advances/outstanding` & `/api/notifications/scan-deadlines`                                                  | `Tudoroku`                         | PR `#113` (`7df2db9`)                        | Closed (`Done`) |
| Wave 2/3 | `#102` (`P2-12`)              | Idempotent historical backfill (`--dry-run`/`--apply`), `RepeatableRead` drift verifier (`--verify-drift`) & flag-transition safety (`--check-flags`)                                          | `Tudoroku`                         | PR `#112` (`2292a0a`)                        | Closed (`Done`) |
| Wave 3   | `#98` (`P2-07`)               | Wave 3A transactional hooks (`advanceWorkflowHook` @ 100, `budgetWorkflowHook` @ 110, `E11` decoupled `WorkflowService`, `ExpenseService` guards) + Wave 3B shared shell/nav/flag/panel wiring | `Tudoroku`                         | PR `#118` (`9afa457`), PR `#119` (`3a86cd4`) | Closed (`Done`) |
| Wave 4   | `#103` (`P2-13`)              | Independent Financial Integrity, Accounting Invariants (`1000/300/450 -> 550`, Scenarios 1–4) & PostgreSQL Concurrency QA                                                                      | `2006Adrian` + `Tudoroku`          | PR `#120` (`2435c0e`)                        | Closed (`Done`) |
| Wave 4   | `#104` (`P2-14`)              | Independent Security, RBAC, Privacy (`AC-3`/`AC-4`/`E06`/`E07`), `360px` UI & 4-Flag Regression QA                                                                                             | `Tudoroku` (covering `RaresGruia`) | PR `#121` (`249eeac`)                        | Closed (`Done`) |
| Wave 5   | `#105` (`P2-15`)              | Opt-in `docker-compose.full-demo.yml`, release/handover/limitations documentation & final G4 sign-off                                                                                          | `Tudoroku`                         | This PR                                      | In Review       |

---

## 2. Independent Wave 4 Gate Evidence (All 4 Flag Combinations)

- **Financial Integrity & PostgreSQL Concurrency Gate ([G4-financial-gate-report.md](../qa-reports/G4-financial-gate-report.md), `#103` / PR `#120`):**
  - Dual independent cross-review PASS (`2006Adrian` on Tudor's backend `#19`/`#96`/`#98`/`#100`–`#102`; `Tudoroku` on Adrian's Advance backend `#20`/`#97`).
  - Verified all 4 Advance Settlement Scenarios (`500/650`, `500/500` zero fake movement, `500/350`, `500/cancelled` Scenario 4 `FULL_RETURN_WITHOUT_EXPENSE` with `0` fictitious expenses), canonical `1000 / 300 / 450 -> 550` zero double counting, `E02`/`E03`/settlement concurrency races, `E14` atomic `AuditLog` rollbacks, `0`-drift historical backfill, and XLSX/CSV/Summary/PDF parity (`11/11` P2 acceptance & concurrency tests, `0` skipped).
- **Security, RBAC, Privacy, UI & 4-Flag Matrix Gate ([G4-security-ui-gate-report.md](../qa-reports/G4-security-ui-gate-report.md), `#104` / PR `#121`):**
  - Verified all 4 financial flag combinations (`OFF/OFF`, `ON/OFF`, `OFF/ON`, `ON/ON`) on real PostgreSQL alongside untouched G0/G1/G2 acceptance & security suites (`8/8` files, `44/44` tests passed in PR `#121`, `9/9` combined acceptance & security files verified on `main` `249eeac`).
  - Verified `401`/`403 CSRF_INVALID`/`403 CSRF_ORIGIN_INVALID` before RBAC across all 23 P2 endpoints, `E15` cross-branch & volunteer isolation, read-only `ADMIN` oversight, universal `AC-3` anti-self-approval, full `AC-4`/`E07` IBAN privacy sweep (DTOs, SSR HTML, redacted PDFs, XLSX/CSV, `AuditLog`, logs), `E06` free-text IBAN blocking across all 15 P2 free-text fields, RO/EN parity, `0px` horizontal overflow at `360px`/`1280px` in live headless Chrome, and dialog focus trap/restoration.

---

## 3. Release Verification Checklist (`#105`)

- **Default-Off Safety:** Confirmed `PROJECT_BUDGETS_ENABLED="false"` and `ADVANCES_ENABLED="false"` remain unmodified in `.env.example`, `docker-compose.yml`, and `docker-compose.demo.yml`.
- **Full-Demo Compose Profile (`docker-compose.full-demo.yml`):** Validated merged Compose configuration (`docker compose -f docker-compose.yml -f docker-compose.full-demo.yml config`, with `ADVANCE_REMINDER_DAYS_BEFORE="7,3"`) alongside baseline `docker compose config`; verified CI clean-volume Docker Compose startup smoke tests on BOTH baseline (`docker-smoke`) and opt-in full-demo (`full-demo-docker-smoke`, verifying `/api/health`, `/api/ready`, `/api/budgets`, `/api/advances`, `/ro/budgets`, and `/ro/advances`) in `.github/workflows/ci.yml`.
- **Operational Disclaimers:** Documented in `README.md`, `docs/demo-guide.md`, `docs/handover.md`, and `docs/limitations.md` that P2 defaults are reversible `[TEAM_DEFAULT]` synthetic-data MVP settings, generated PDFs/XLSX exports are **internal operational documents (not legally certified statutory accounting forms)**, and no real bank/SEPA transfers or cash-register integrations exist.
- **Guards, Licenses & Build:** Verified `npm run check:guards`, `npm run check:licenses` (`567` locked packages + bundled `OFL-1.1` font & `Apache-2.0` OCR tessdata), `npm run format:check`, `npm run lint`, `npm run typecheck`, `tests/unit`, `tests/acceptance`, `tests/security`, and `npm run build`.

---

## 4. Production Validation Blockers Explicitly Retained Open

Per `ADR-0005` §9 and `#105`, the following issues are **explicitly NOT closed or bypassed** and remain mandatory gates before any deployment with real ROSPIN personal or financial data:

- **`#35` (`BP-03` — `BLOCKED_POLICY — PRODUCTION`):** Production PII retention schedule, full sensitive-data taxonomy, production verification SLA, and real ROSPIN SSO/auth replacement.
- **`#39` (`BP-07` — `DEFERRED_ASSUMPTIONS`):** External Romanian accountant sign-off on official export reference date, column specification, `FINANCIAR` IBAN policy, and rejection matrix.
- **`#93` (`PRODUCTION_VALIDATION_REQUIRED`):** Written ROSPIN sign-off on production budget administration authority, period cadence, reservation timing, 30-day advance settlement deadline, statutory OMFP 2634/2015 / OMFP 3103/2017 documentary forms, and Law 70/2015 cash ceiling procedures.

---

## 5. Three-Way G4 Release Sign-Off

| Team Member  | Role & Scope Signed Off                                                                               | Commit    | Date       | Decision                                                         |
| ------------ | ----------------------------------------------------------------------------------------------------- | --------- | ---------- | ---------------------------------------------------------------- |
| `Tudoroku`   | Principal Architect, Orchestrator, Wave 1/2/3/5 Lead & Independent QA on `#20`/`#97` and `#24`/`#99`  | `249eeac` | 2026-12-13 | Approved (PASS)                                                  |
| `2006Adrian` | Maintainer, Advances Lead (`#20`/`#97`) & Independent Financial QA (`#103`) + Review of `#104`/`#105` | `249eeac` | _Pending_  | _Pending maintainer PR review & sign-off_                        |
| `RaresGruia` | Frontend Lead (`#24`/`#99`) & Demo/UX / Docs Sign-Off (`#104`/`#105`)                                 | `48401d3` | 2026-12-13 | Approved (PASS), re-run noted in `G4-security-ui-gate-report.md` |
