# ROSPIN Deconturi technical handover

The default start uses the G0 profile. The [five-minute demo](demo-guide.md) uses the OCR-first demo
profile from `docker-compose.demo.yml` (with budgets, advances, and automatic redaction off), and the
opt-in **Full-Demo synthetic-data profile** (`docker-compose.full-demo.yml`) additionally enables
Project Budgets and Advance Management (`ADR-0005` `[TEAM_DEFAULT]`). Use the [README](../README.md)
for a clean start and the four official acceptance checks.
The [G0 release sign-off](decisions/G0-release-signoff.md), [G4 release sign-off](decisions/G4-release-signoff.md),
and QA gate reports ([G0](qa-reports/G0-gate-report.md), [G1](qa-reports/G1-gate-report.md),
[G2](qa-reports/G2-gate-report.md), [G4 Financial](qa-reports/G4-financial-gate-report.md),
[G4 Security/UI](qa-reports/G4-security-ui-gate-report.md)) record the verification evidence.

## Fifteen-minute technical handover

| Minutes | Show                                                                                                                  | Handover reference                                                                                                                       |
| ------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 0–3     | Start Docker Compose. Show Romanian and English login, the seed roles, and isolated volumes.                          | [Startup and seed](../README.md#single-command-clean-machine-startup)                                                                    |
| 3–6     | Trace the volunteer, coordinator and finance flow from an expense route to the workflow service and PostgreSQL.       | [API contract](api-contract.md), [domain contracts](domain-contracts/README.md)                                                          |
| 6–9     | Show scoped permissions, masked IBAN, private attachments, numbered PDFs, and the change plus audit written together. | [Technical Errata](ROSPIN_Deconturi_Technical_Errata.md), [acceptance checks](../README.md#step-by-step-acceptance-walkthrough-ac-1ac-4) |
| 9–12    | Show Prisma migration order, persistent storage, the license inventory, and the QA evidence.                          | [Local development and verification](../README.md#local-development-without-running-app-in-docker), [licenses](licenses.md)              |
| 12–15   | Confirm the delivery commit, open policy decisions, demo defaults, and who will review the next release profile.      | [Limitations](limitations.md), [README](../README.md)                                                                                    |

## Delivery profiles

| Area                                           | G0 delivery                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Follow-up                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Expense workflow                               | Active. Manual receipt entry, official 8-project ROSPIN catalog (plus retained G0 codes), official `Asociația Romanian Space Initiative · CIF/CUI 45667935` reminder and finalized `v1-rospin-hackathon` PDF registry, optional line supplier CUI / description, manual BNR foreign-currency conversion with Finance verification (`#69`, `#71`–`#73`), approval, verification, payment marking, and monthly CSV.                                            | Keep `AC-1`–`AC-4` green when evaluating extensions.                                                                                                                                                                                                                                                                                                                                                                          |
| Local receipt intelligence & auto-redaction    | Server-side OCR/PDF extraction, duplicate review, inline human confirmation UI (`#21`–`#23`), and irreversible IBAN/CNP auto-redaction (`#70` / `#79`, `AUTO_REDACTION_ENABLED`) are integrated behind flags (`false` by default in G0).                                                                                                                                                                                                                     | OCR, PDF extraction, and duplicate review are on in `docker-compose.demo.yml`; `AUTO_REDACTION_ENABLED` stays `false` by default in G0 and `docker-compose.demo.yml`. [G1 Track 1](qa-reports/G1-gate-report.md) passed at `bef3ba3`, and its `#25` Track 1 addendum for `#70`–`#73` (including byte-level auto-redaction checks and the 40-doc fictional OCR benchmark) passed on `158e121` and merged in `#90` (`c990218`). |
| Budgets and advances (G4 P2)                   | Additive P2 schema migrated (`#18`, `#95`); `PROJECT_BUDGETS_ENABLED` and `ADVANCES_ENABLED` remain **`false`** in `.env.example`, `docker-compose.yml`, and `docker-compose.demo.yml`. Full backend, UI, 8-sheet XLSX, `ADV-YYYY-NNNNNN` PDFs, deadline scanner, and backfill/flag-safety CLI (`#19`, `#20`, `#24`, `#94`–`#106`) implemented under `[TEAM_DEFAULT]` [ADR-0005](decisions/ADR-0005-p2-financial-operations-mvp-policy-and-architecture.md). | Opt-in via `docker compose -f docker-compose.yml -f docker-compose.full-demo.yml up --build` for synthetic-data evaluation. Before toggling flags on a populated DB, run `npx tsx scripts/p2-backfill-reconcile.ts --check-flags` / `--dry-run` / `--verify-drift` (`#102`). Production activation remains gated on `#35`, `#39`, and `#93`.                                                                                  |
| XLSX, revisions, notifications, and operations | Revision snapshots with historical attachment retention (`ADR-0002`), deterministic checklist, notifications inbox, workflow dashboards/queues, and scoped XLSX export (aligned with `ExpenseLines` CUI/description/FX columns in `#71` / `#78`) (`#26`–`#29`) are integrated behind default-off flags. Liveness/readiness probes (`/api/health`, `/api/ready`) and verified Compose backup/restore/reconcile scripts (`#30`) are active.                    | On in the demo profile for presentation. Independent G2 acceptance (`#31`) is required before a delivery profile uses them.                                                                                                                                                                                                                                                                                                   |

## Release record

- The working public MIT repository is [2006Adrian/ROSPIN-Deconturi-DNF](https://github.com/2006Adrian/ROSPIN-Deconturi-DNF).
- The mentor records the clean-machine acceptance result and the exact delivered commit. Confirm the
  official ROSPIN organization repository separately as part of handover.
- Keep backups of the demo PostgreSQL and attachment volumes private. Follow the integrated
  [local Compose backup, restore, and reconciliation runbook](decisions/G2-operations.md) alongside
  the README persistence and demo-reset instructions.
- Record independent G1 and G2 QA links when those profiles are signed off. The G0 report applies to G0.

## Developer regression checkpoint

- At commit `671f677`, the existing acceptance and privacy suites passed against PostgreSQL in five
  profiles (six tests per profile): G0, image OCR, OCR plus PDF extraction, duplicates, and the
  combined receipt intelligence profile, with budget and advance flags off in each.
- At integrated commit `0aef7a8` (after merging G1 receipt review UI and G2 foundation, workflow
  revisions/retention, XLSX export, operations readiness/backup scripts, and operations UI), the
  full verification suite passed locally against PostgreSQL:
  - `npm run check:guards` (passed)
  - `npm run check:licenses` (`567` locked packages verified against the `E16` allowlist + bundled `OFL-1.1` font and `Apache-2.0` OCR tessdata licenses)
  - `npm run lint`, `npm run typecheck`, `npm run build` (passed)
  - `npx vitest run --no-file-parallelism` (`55/55` test files, `549/549` tests passed, including protected `tests/acceptance` and `tests/security` gates)
- At commit `bef3ba3`, the initial [G1 Track 1 QA gate report](qa-reports/G1-gate-report.md) passed (`60/60` test files, `578/578` tests, plus CI Docker `E13` OCR smoke). After reconciled PRs `#76`–`#79` (`#70`–`#73`) merged, the `#25` Track 1 QA addendum (byte-level `AUTO_REDACTION_ENABLED` checks, `v1-rospin-hackathon` PDF / 12-column XLSX `ExpenseLines`, `BigInt` BNR FX verification, official `45667935` CUI reminder SSR, and the 40-doc offline OCR benchmark) passed on `158e121` and merged in PR `#90` (`c990218`); Track 2 (`#19`/`#20`/`#24`) remains deferred (`BLOCKED_POLICY`) pending `#36` and `#37`.
- At commit `8515533`, the [G2 gate report](qa-reports/G2-gate-report.md) (`#84`) passed the full suite (`67/67` test files, `642/642` tests, including `6/6` acceptance & security files / `25/25` tests). Merging the restore fix (`#83`, `7f47d14`, which added `tests/unit/contracts/restore.test.ts` and CI backup/restore verification), `#84`, `#85`, the focus fix (`#86`, `158e121`), the duplicate-panel fix (`#88`, `f672c42`, `#29`, which added `tests/unit/ui/staff/expense-detail-panels.test.ts`), the G2 gate report sync (`#89`, `71ab04e`, `#31`), the demo-guide update (`#87`, `584ce03`, `#32`), and the `#25` Track 1 addendum (`#90`, `c990218`) brought `main` (`c990218`) to `69/69` test files and `660/660` tests (`47/47` unit / `486/486`, `16/16` integration / `141/141`, `6/6` acceptance & security / `33/33`). With `OPS-01` and `UX-01` verified on `158e121` in `#89`, the automated G2 matrix passes on `main`, while independent `E17` sign-off from someone who did not author G2 code remains tracked in `#31`.
- At `158e121`, the demo profile was built from empty volumes. The [demo guide](demo-guide.md) flow was
  run in a browser from receipt to XLSX, and both README `AC-3` scripts returned `403`. The timed
  presentation and a start on a separate clean machine are still to be rehearsed.
- **G4 Financial Operations (P2) Release Checkpoint (`main` @ `249eeac`, `#103` / `#104` / `#105`):**
  - Wave 0–3 merged `ADR-0005` (`#107`), Contract Freeze `#95` (`#109`), all 9 Wave 2 backend/frontend lanes (`#108`, `#110`–`#117`), and Wave 3A+3B integration `#98` (`#118`, `#119`) while preserving `PROJECT_BUDGETS_ENABLED=false` and `ADVANCES_ENABLED=false` across all baseline files.
  - [G4 Financial Integrity & Concurrency Gate Report](qa-reports/G4-financial-gate-report.md) (`#103`, PR `#120` / `2435c0e`) passed with dual independent cross-review (`2006Adrian` + `Tudoroku`): `11/11` P2 financial & PostgreSQL concurrency tests (`0` skipped), all 4 settlement scenarios, canonical `1000/300/450 -> 550`, `E02`/`E03`/settlement races, `E14` atomic rollbacks, and `0`-drift backfill.
  - [G4 Security, RBAC, Privacy, UI & 4-Flag Gate Report](qa-reports/G4-security-ui-gate-report.md) (`#104`, PR `#121` / `249eeac`) passed across all 4 `(PROJECT_BUDGETS_ENABLED, ADVANCES_ENABLED)` flag combinations (`OFF/OFF`, `ON/OFF`, `OFF/ON`, `ON/ON`), `44/44` acceptance & security tests (including untouched G0/G1/G2 suites), `AC-3`/`AC-4`/`E06`/`E07`/`E15` sweeps, RO/EN parity, and live headless Chrome `360px`/`1280px` zero-overflow verification.
  - Full release summary & 3-way sign-off table recorded in [G4-release-signoff.md](decisions/G4-release-signoff.md) (`#105`). Production blockers `#35`, `#39`, and `#93` remain explicitly open.

```sh
npm run prisma:generate
npm run check:licenses
npx vitest run tests/acceptance tests/security --no-file-parallelism
```

These runs provide developer regression evidence for `#25` and G2 integration. The reviewer still
records independent acceptance for the selected release profile and confirms the extension-specific gates.
