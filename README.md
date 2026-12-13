# ROSPIN Platform — Module 3: Deconturi

Local-first demo web application for volunteer expense reimbursements (**Deconturi**) built for **ROSPIN (Cluj-Napoca branch)** under the **MIT License**.

> **Demo-Only Notice:** This repository is for local evaluation and demonstration. It uses **strictly fictional seed data** (`@example.com` emails, synthetic `TEST` IBANs, synthetic receipts) and a demo **„Intră ca…”** user switcher. It is **not** production-ready, does **not** integrate with real ROSPIN systems or bank accounts, and does **not** carry GDPR or accounting certification. See [docs/limitations.md](docs/limitations.md).

---

## Table of Contents

1. [Prerequisites](#prerequisites)
2. [Single-Command Clean-Machine Startup](#single-command-clean-machine-startup)
3. [Environment Variables (`.env.example`)](#environment-variables-envexample)
4. [Implemented G0 Features vs Disabled Extensions](#implemented-g0-features-vs-disabled-extensions)
5. [Seed Users & Roles (`prisma/seed.ts`)](#seed-users--roles-prismaseedts)
6. [Step-by-Step Acceptance Walkthrough (`AC-1`–`AC-4`)](#step-by-step-acceptance-walkthrough-ac-1ac-4)
7. [AC-3 Direct `curl` Verification (Cookie + CSRF + `403 SELF_APPROVAL_FORBIDDEN`)](#ac-3-direct-curl-verification-cookie--csrf--403-self_approval_forbidden)
8. [Data Persistence & Explicit Manual Reset](#data-persistence--explicit-manual-reset)
9. [Local Development (Without Running App in Docker)](#local-development-without-running-app-in-docker)
10. [Automated Tests & Verification Commands](#automated-tests--verification-commands)
11. [Licenses & Bundled Assets](#licenses--bundled-assets)
12. [Known Limitations, Demo Guide & Contacts](#known-limitations-demo-guide--contacts)

---

## Prerequisites

- **Docker Engine / Docker Desktop** with **Docker Compose v2** (`docker compose version`) — required for single-command clean-machine startup.
- **`curl`** (built into Linux, macOS, Git Bash, and Windows 10/11 as `curl.exe`) — used for the direct HTTP `AC-3` check.
- **Optional (local host dev/tests):** Node.js **>= 20** (tested with Node 22 / 24), npm 10+, and PostgreSQL 16+.

---

## Single-Command Clean-Machine Startup

From a clean checkout of this repository, run:

```bash
docker compose up --build
```

This starts the G0 profile, with every extension off. To start the **OCR-first demo profile**, with local receipt reading, duplicate warnings, notifications and XLSX export (keeping budgets and advances off), run:

```bash
docker compose -f docker-compose.yml -f docker-compose.demo.yml up --build
```

To start the **Full-Demo synthetic-data profile (G4 — Financial Operations P2)** — enabling **Project Budgets** (`PROJECT_BUDGETS_ENABLED=true`) and **Advance Management** (`ADVANCES_ENABLED=true`) alongside OCR, duplicate warnings, notifications, and 8-sheet XLSX export under `[TEAM_DEFAULT]` ([ADR-0005](docs/decisions/ADR-0005-p2-financial-operations-mvp-policy-and-architecture.md)) — run:

```bash
docker compose -f docker-compose.yml -f docker-compose.full-demo.yml up --build
```

All three commands use the same data volumes, so you can switch between profiles (before disabling `PROJECT_BUDGETS_ENABLED` or `ADVANCES_ENABLED` on a populated database, run `npx tsx scripts/p2-backfill-reconcile.ts --check-flags`). The [five-minute OCR-first demo & P2 financial walkthrough](docs/demo-guide.md) covers both demo profiles. None require an API key.

What happens automatically on startup (`docker-entrypoint.sh`):

1. Starts PostgreSQL 16 (`postgres:16-alpine`) on the internal Docker network with a persistent volume (`postgres_data`).
2. Generates a fresh ephemeral 256-bit `SESSION_SECRET` when unset and `ROSPIN_LOCAL_DEMO_AUTO_SECRET=true` (never uses a hardcoded static secret).
3. Applies all versioned SQL migrations with `npx prisma migrate deploy` (**never** `prisma db push`).
4. Runs the idempotent fictional demo seed (`npx tsx prisma/seed.ts`).
5. Starts the Next.js production server on **`http://localhost:3000`**.

### Local URLs

- **Root (redirects to Romanian default):** `http://localhost:3000` → `http://localhost:3000/ro/login`
- **English UI:** `http://localhost:3000/en/login`
- **Volunteer Workspace:** `http://localhost:3000/ro/volunteer`
- **New Expense Form:** `http://localhost:3000/ro/volunteer/expenses/new`
- **Coordinator Inbox:** `http://localhost:3000/ro/coordinator`
- **Finance Console:** `http://localhost:3000/ro/finance`
- **Oversight & Demo Switcher:** `http://localhost:3000/ro/admin`
- **Notifications Inbox (when `NOTIFICATIONS_ENABLED=true`):** `http://localhost:3000/ro/notifications`
- **Project Budgets Dashboard (when `PROJECT_BUDGETS_ENABLED=true`, Staff/Admin only):** `http://localhost:3000/ro/budgets`
- **Advance Management Workspace (when `ADVANCES_ENABLED=true`):** `http://localhost:3000/ro/advances`
- **Shared Expense Detail (Staff / PDF / E01):** `http://localhost:3000/ro/expenses/<expenseId>`

---

## Environment Variables (`.env.example`)

Copy `.env.example` to `.env` for local host development (`.env` is gitignored — **never commit `.env` or real secrets**):

| Variable                   | `.env.example` Default                                                                        | Purpose                                                                                                                                                                                                  |
| -------------------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`             | `postgresql://rospin_demo:rospin_demo_password@localhost:5432/rospin_deconturi?schema=public` | PostgreSQL connection string (Docker overrides host to `postgres:5432`)                                                                                                                                  |
| `APP_ORIGIN`               | `http://localhost:3000`                                                                       | Allowed origin for CSRF `Origin` validation (`E08`)                                                                                                                                                      |
| `SESSION_SECRET`           | `replace-with-local-demo-session-secret-min-32-chars`                                         | HMAC signing secret (>= 32 chars; production fails closed on placeholders; Docker generates a random 256-bit local demo secret if unset)                                                                 |
| `SESSION_TTL_SECONDS`      | `28800`                                                                                       | Signed demo session cookie lifetime in seconds (8 hours)                                                                                                                                                 |
| `ATTACHMENTS_STORAGE_DIR`  | `./storage/attachments`                                                                       | Private local disk storage directory (must stay outside `public/`; Docker uses `/var/lib/rospin/attachments` volume)                                                                                     |
| `MAX_UPLOAD_SIZE_BYTES`    | `10485760`                                                                                    | Maximum uploaded attachment size in bytes (10 MiB)                                                                                                                                                       |
| `OCR_ENABLED`              | `false`                                                                                       | G1 extension flag (disabled in G0)                                                                                                                                                                       |
| `PDF_EXTRACTION_ENABLED`   | `false`                                                                                       | G1 extension flag (disabled in G0)                                                                                                                                                                       |
| `DUPLICATE_REVIEW_ENABLED` | `false`                                                                                       | G1 extension flag (disabled in G0)                                                                                                                                                                       |
| `AUTO_REDACTION_ENABLED`   | `false`                                                                                       | G1 extension flag (implemented in `#70` / `#79`; `#25` Track 1 addendum passed in `#90`; stays `false` by default in G0 and demo profile)                                                                |
| `PROJECT_BUDGETS_ENABLED`  | `false`                                                                                       | G4 P2 Financial Operations flag (`false` by default in `.env.example`, `docker-compose.yml`, and `docker-compose.demo.yml`; enabled in `docker-compose.full-demo.yml` under `ADR-0005` `[TEAM_DEFAULT]`) |
| `ADVANCES_ENABLED`         | `false`                                                                                       | G4 P2 Financial Operations flag (`false` by default in `.env.example`, `docker-compose.yml`, and `docker-compose.demo.yml`; enabled in `docker-compose.full-demo.yml` under `ADR-0005` `[TEAM_DEFAULT]`) |
| `XLSX_EXPORT_ENABLED`      | `false`                                                                                       | G2 extension flag (disabled in G0)                                                                                                                                                                       |
| `NOTIFICATIONS_ENABLED`    | `false`                                                                                       | G2 extension flag (disabled in G0)                                                                                                                                                                       |

> **Docker Compose runtime note:** `docker-compose.yml` also sets `ROSPIN_LOCAL_DEMO_AUTO_SECRET=${ROSPIN_LOCAL_DEMO_AUTO_SECRET:-true}` so `docker-entrypoint.sh` generates a fresh random 256-bit `SESSION_SECRET` on clean-machine startup when `SESSION_SECRET` is omitted. For persistent sessions across container restarts, pass an explicit 32+ char `SESSION_SECRET` and set `ROSPIN_LOCAL_DEMO_AUTO_SECRET=false`.

---

## Implemented G0 Features vs Disabled Extensions

For the delivery profile and the timed technical handover, see [ROSPIN technical handover](docs/handover.md).

### Active in G0 Core MVP

- **Common ROSPIN Model & 9 Official Roles:** `User`, `UserRole` (branch-scoped or global `branch = null`), `AuditLog`, `PointTransaction` (plus `awardPoints()` simulation; Deconturi does not award points), `Branch` (`BUCURESTI`, `CLUJ_NAPOCA`, `TIMISOARA`, `PITESTI`, `BUZAU`).
- **Official ROSPIN Project Catalog & G0 Compatibility:** All 8 official ROSPIN projects (`ROSPIN_SAT_1`, `FAST_EXPO`, `ROSDC`, `ADMIN_HQ`, `RIVER_ROVER`, `ROSPIN_SCHOOL`, `FILIALA_CLUJ_NAPOCA`, `OTHER`) plus the 2 retained G0 demo codes (`MASTERCLASS`, `ROSPIN_ACADEMY`) in `src/shared/contracts/projects.ts` (seeded into `Project` by `prisma/seed.ts`).
- **Demo Session, CSRF & RBAC (`E08`, `E15`):** Signed `HttpOnly` cookie sessions (`GET/POST/DELETE /api/session`), session-bound CSRF tokens (`GET /api/csrf`, `X-CSRF-Token`), strict server-side RBAC and branch scope on every route, `404` out-of-scope masking.
- **Expense & Line CRUD, Integer Money & Manual BNR FX (`E06`, `E07`, `E09`, `#72`, `#73`):** Partial `DRAFT` saving, strict completeness validation on `submit`/`resubmit`, integer minor units (`amountMinor`, `totalMinor`) recalculated server-side, optional line `supplierCui` and `description`, deterministic `BigInt` foreign-currency BNR conversion (`RON`/`EUR`/ISO-4217 with explicit rate, reference date, source, and Finance verification), free-text IBAN blocking across free-text fields (`rejectionReason`, `description`, `supplierCui`, `exchangeRateSource`, duplicate decision reasons), synthetic `TEST` IBAN enforcement, and 5-case `PATCH` IBAN semantics.
- **Workflow State Machine & Atomic `AuditLog` (`E14`):** `DRAFT -> SUBMITTED -> APPROVED -> VERIFIED -> PAID` plus `REJECTED -> SUBMITTED`, optimistic locking (`version`), strict anti-self-approval (`actorId !== authorId`), and same-transaction `AuditLog` rollback guarantee.
- **Private Attachments & E01 Classification (`E01`, `E10`):** Local disk `StorageProvider` outside `public/`, magic-byte & MIME checks (JPEG/PNG/PDF; SVG/HTML/spoofed files blocked), `UNCLASSIFIED` / `STANDARD` / `RESTRICTED_SENSITIVE` governance, mandatory ROSPIN `Asociația Romanian Space Initiative` / `CIF/CUI 45667935` upload reminder, Finance redacted copies, `Cache-Control: private, no-store`.
- **Numbered Romanian PDFs (`E05`, `E10`, `E12`, `#71`, `#73`):** `DEC-YYYY-NNNNNN` PostgreSQL sequence numbering, finalized `v1-rospin-hackathon` layout with `Asociația Romanian Space Initiative · CIF/CUI 45667935`, 3-column signature block, and line/foreign-currency details, immutable `bytea` storage, `PRE_PAYMENT` (`v1`) → `FINAL` (`v2`) revisions, `VOIDED` watermarked archive on `VERIFIED -> REJECTED`, separate `full` (Finance-only) and `redacted` PDFs with locally bundled Noto Sans Romanian diacritics.
- **Monthly CSV Export (`AC-2`):** `FINANCIAR`-scoped export (`GET /api/reports/export?project=...&month=YYYY-MM`) filtered by `paidAt` in `Europe/Bucharest`, IBAN omitted, CSV formula-injection neutralized.
- **RO/EN Localization, Responsive `360px` Layout & Accessibility:** Romanian default (`/ro/*`), English (`/en/*`), external JSON catalogs (`messages/{ro,en}.json`), keyboard-accessible modals and focus rings.

### Disabled in G0, Enabled by `docker-compose.demo.yml` / `docker-compose.full-demo.yml` Where Noted

`docker-compose.demo.yml` turns on `OCR_ENABLED`, `PDF_EXTRACTION_ENABLED`, `DUPLICATE_REVIEW_ENABLED`, `XLSX_EXPORT_ENABLED` and `NOTIFICATIONS_ENABLED` (keeping `AUTO_REDACTION_ENABLED`, `PROJECT_BUDGETS_ENABLED`, and `ADVANCES_ENABLED` off). `docker-compose.full-demo.yml` additionally enables `PROJECT_BUDGETS_ENABLED` and `ADVANCES_ENABLED` for opt-in synthetic-data evaluation of Milestone G4 (`ADR-0005` `[TEAM_DEFAULT]`).

- **G1 Optional Extensions:** Local OCR, PDF extraction, duplicate review, the inline human confirmation UI (`#21`–`#23`), and automatic local PII redaction (`AUTO_REDACTION_ENABLED`, `#70` / `#79` — irreversible image pixel blackout and rasterized flattened-PDF rebuild for IBAN/CNP with fail-closed `E01` fallback, verified PASS in the `#25` Track 1 QA addendum merged in `#90`, kept `false` by default) are integrated behind flags (`false` by default in G0).
- **G2 Product Maturity:** Submitted revision history with retained attachment references (`ADR-0002`), deterministic verification checklist, scoped notification inbox, role dashboards/searchable queues, mobile review steps, and scoped XLSX workbooks (aligned with `ExpenseLines` supplier CUI, description, and foreign-currency columns in `#71`) (`#26`–`#29`) are integrated behind default-off flags. Runtime probes (`GET /api/health`, `GET /api/ready`) and verified local Compose backup/restore/reconcile scripts (`#30`) are documented in [docs/decisions/G2-operations.md](docs/decisions/G2-operations.md).
- **G4 Financial Operations (P2 — Project Budgets & Advance Management, `#94`–`#106`):** Implemented behind `PROJECT_BUDGETS_ENABLED=false` and `ADVANCES_ENABLED=false` (`docker-compose.full-demo.yml` opt-in):
  - **Project Budgets (`#19`, `#96`, `#24`):** Branch-scoped inclusive budget periods (`E02` non-overlap), append-only integer/`BigInt` `BudgetEntry` ledger (`B - R - S - A`, honest negative availability, explicit `NOT_CONFIGURED` vs `0 RON`), `WARN_ONLY` overspend justification (`409 OVERSPEND_JUSTIFICATION_REQUIRED`, never auto-rejected), and read-only branch consolidation.
  - **Advance Management & Scenarios 1–4 (`#20`, `#97`, `#99`, `#98`):** Strict `AC-3` anti-self-approval, `issuedMinor === requestedMinor`, 30-day default settlement deadline with extension history, `E03` association, atomic settlement across Scenarios 1–3 (`E > A`, `E == A` with zero fake movement, `E < A`) and Scenario 4 (`FULL_RETURN_WITHOUT_EXPENSE` with `0` fictitious expenses), combined zero-double-counting ledger accounting (`1000 / 300 / 450 -> 550`), and fail-closed `409 ADVANCE_SETTLEMENT_ACTIVE_WHILE_FLAG_DISABLED` protection.
  - **P2 Reporting, Advance PDFs, Deadlines & Backfill (`#100`, `#101`, `#102`):** Three-perspective 8-sheet XLSX workbook (`Expenses`, `ExpenseLines`, `Definitions`, `Advances`, `Settlements`, `FinancialMovements`, `Budgets`, `BudgetLedger`), archived `ADV-YYYY-NNNNNN` `bytea` Advance/Settlement PDFs (explicitly marked as internal operational documents — **not** legally certified statutory accounting forms), multi-entity `NOT-01` notifications & idempotent deadline scanner, plus `scripts/p2-backfill-reconcile.ts` (`--dry-run`, `--apply`, `--verify-drift`, `--check-flags`).
  - **Production Blockers Retained Open:** Real-data deployment remains strictly blocked on `#35` (`BP-03` Production PII Governance), `#39` (`BP-07` External Accountant Sign-Off), and `#93` (`PRODUCTION_VALIDATION_REQUIRED` ROSPIN P2 policy & statutory OMFP/Law 70 sign-off).

---

## Seed Users & Roles (`prisma/seed.ts`)

All 16 seeded accounts are fictional (`@example.com`) and cover all 9 official ROSPIN roles, dual-role `AC-3` testing, `E15` branch scoping, and `E04` minor eligibility:

| Seed User ID                 | Name                                    | Roles & Branch Scope                               | Primary Demo / Test Purpose                                                 |
| ---------------------------- | --------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------- |
| `seed-user-voluntar-cluj`    | Demo Voluntar Cluj                      | `VOLUNTAR` (`CLUJ_NAPOCA`)                         | Standard volunteer flow (`AC-1`)                                            |
| `seed-user-voluntar-multi`   | Demo Voluntar Multi-Filială (E15)       | `VOLUNTAR` (`CLUJ_NAPOCA`, `TIMISOARA`)            | Multi-branch selection (`E15`)                                              |
| `seed-user-voluntar-global`  | Demo Voluntar Global (E15)              | `VOLUNTAR` (Global)                                | All-branch volunteer scope (`E15`)                                          |
| `seed-user-coord-cluj`       | Demo Coordonator Cluj                   | `COORDONATOR_FILIALA` (`CLUJ_NAPOCA`)              | Approve/reject Cluj expenses (`AC-2`, `AC-4` masked IBAN)                   |
| `seed-user-coord-bucuresti`  | Demo Coordonator București              | `COORDONATOR_FILIALA` (`BUCURESTI`)                | Cross-branch isolation (`404` on Cluj expenses)                             |
| `seed-user-dual-cluj`        | Demo Coordonator-Voluntar Cluj (AC-3)   | `VOLUNTAR` + `COORDONATOR_FILIALA` (`CLUJ_NAPOCA`) | **AC-3 self-approval fixture** (author of `seed-expense-ac3-self-approval`) |
| `seed-user-financiar-global` | Demo Financiar Global                   | `FINANCIAR` (Global)                               | Verify, pay, PDF, CSV, full IBAN (`AC-2`, `AC-4`)                           |
| `seed-user-financiar-cluj`   | Demo Financiar Cluj                     | `FINANCIAR` (`CLUJ_NAPOCA`)                        | Branch-scoped Finance (`E15`)                                               |
| `seed-user-admin`            | Demo Admin ROSPIN                       | `ADMIN` (Global)                                   | Global read-only oversight (masked IBAN only per `AC-4`)                    |
| `seed-user-resp-voluntari`   | Demo Responsabil Voluntari              | `RESPONSABIL_VOLUNTARI` (`CLUJ_NAPOCA`)            | Non-expense official role                                                   |
| `seed-user-editor-curs`      | Demo Editor Curs                        | `EDITOR_CURS` (Global)                             | Non-expense official role                                                   |
| `seed-user-editor-stiri`     | Demo Editor Știri                       | `EDITOR_STIRI` (Global)                            | Non-expense official role                                                   |
| `seed-user-staff-eveniment`  | Demo Staff Eveniment                    | `STAFF_EVENIMENT` (`BUZAU`)                        | Non-expense official role                                                   |
| `seed-user-participant`      | Demo Participant                        | `PARTICIPANT` (`CLUJ_NAPOCA`)                      | Non-expense official role                                                   |
| `seed-user-minor-15`         | Demo Elev Minor 15 ani (Acord Sintetic) | `VOLUNTAR` (`CLUJ_NAPOCA`)                         | Under-16 minor with synthetic consent marker (`E04`)                        |
| `seed-user-minor-17`         | Demo Elev Minor 17 ani                  | `VOLUNTAR` (`CLUJ_NAPOCA`)                         | 17-year-old minor fixture (`E04`)                                           |

### Pre-Seeded Fictional Expenses

- `seed-expense-ac3-self-approval` (`SUBMITTED`, `75.00 RON`, project `ROSDC`, authored by `seed-user-dual-cluj`, `RO00TEST0000000000001234`) — ready for `AC-3` UI and `curl` tests.
- `seed-expense-restricted-fixture` (`SUBMITTED`, `120.00 RON`, project `MASTERCLASS`, authored by `seed-user-voluntar-cluj`, `RO00TEST0000000000005678`, `RESTRICTED_SENSITIVE` attachment) — ready for `E01` privacy checks.
- `seed-expense-draft-volunteer` (`DRAFT`, `0.00 RON`, authored by `seed-user-voluntar-cluj`) — partial draft fixture (`E09`).

---

## Step-by-Step Acceptance Walkthrough (`AC-1`–`AC-4`)

### `AC-1` — Volunteer submits `45.50 RON + 104.50 RON = 150.00 RON`

1. Open `http://localhost:3000/ro/login` and sign in as **`Demo Voluntar Cluj`** (`seed-user-voluntar-cluj`).
2. Click **`+ Decont nou`** (or top bar **`Decont nou`** → `/ro/volunteer/expenses/new`), select project **`ROSDC`**, enter synthetic IBAN **`RO00TEST0000000000001234`**, and click **`Salvează ciorna`**.
3. Click **`+ Adaugă linie de cheltuială`** for line 1: date `2026-12-10`, supplier `Papetărie Demo SRL`, type `Bon fiscal`, number `BF-AC1-01`, amount `45.50`, click **`Salvează linia`**, then select a synthetic receipt (e.g. `tests/fixtures/receipts/valid-receipt.png`), check the E01 attestation box (`STANDARD`), and click **`Încarcă documentul`**.
4. Add line 2: date `2026-12-11`, supplier `Transport Demo SA`, type `Factură`, number `FAC-AC1-02`, amount `104.50`, click **`Salvează linia`**, upload a receipt (e.g. `tests/fixtures/receipts/valid-receipt.pdf`), check the E01 attestation box (`STANDARD`), and click **`Încarcă documentul`**.
5. Confirm **`Total autoritar server`** displays **`150,00 RON`** (`15000` minor units) and click **`Depune decontul spre aprobare`** (`SUBMITTED`).

### `AC-2` — Coordinator approves, Finance verifies & pays, paid expense appears in monthly CSV

1. Switch user (top-bar quick selector or `/ro/login`) to **`Demo Coordonator Cluj`** (`seed-user-coord-cluj`), open `/ro/coordinator`, and click **`Aprobă decontul`** on the `150.00 RON` expense (`APPROVED`).
2. Switch user to **`Demo Financiar Cluj`** (`seed-user-financiar-cluj`), open `/ro/finance`:
   - In the **`De verificat`** tab, click **`Marchează verificat`** (`VERIFIED`).
   - Switch to the **`De plătit`** tab; optionally click **`Registru PDF „Decont de cheltuieli” (E05)`** → **`Generează PDF PRE_PAYMENT`** (`v1`).
   - Click **`Înregistrează plata`** → **`Confirmă PAID`** (`PAID`).
   - Switch to the **`Plătite`** tab, click **`Registru PDF „Decont de cheltuieli” (E05)`** → **`Generează PDF FINAL`** (`v2`, same document number).
3. In the **Export contabil lunar (CSV)** card on `/ro/finance`, pick project **`ROSDC`** and the current `YYYY-MM` month, then click **`Descarcă export CSV`**. Confirm the `150.00 RON` paid expense is included (and no full IBAN column appears).

### `AC-3` — Coordinator cannot approve own expense (UI + direct HTTP)

1. Switch user to **`Demo Coordonator-Voluntar Cluj (AC-3)`** (`seed-user-dual-cluj`) and open `/ro/coordinator`.
2. Locate `seed-expense-ac3-self-approval`: the UI displays the AC-3 self-approval notice and disables **`Aprobă decontul`** (and **`Respinge`**).
3. Run the direct `curl` verification below to prove the backend also rejects direct HTTP approval with `403 SELF_APPROVAL_FORBIDDEN`.

### `AC-4` — Full IBAN visible ONLY to authorized `FINANCIAR`

1. Inspect the `150.00 RON` expense as **`Demo Voluntar Cluj`**, **`Demo Coordonator Cluj`**, and **`Demo Admin ROSPIN`**: all see only the masked IBAN `RO00 **** 1234`.
2. Inspect the same expense as **`Demo Financiar Cluj`** or **`Demo Financiar Global`**: the full synthetic IBAN **`RO00TEST0000000000001234`** is visible.
3. Open the expense detail (`/ro/expenses/<expenseId>`) and download the PDF: non-finance users receive **`Descarcă PDF mascat`** (`redactedPdfBytes`, masked IBAN; `?variant=full` returns `403`), whereas authorized `FINANCIAR` receives **`Descarcă PDF complet (FINANCIAR)`** (`fullPdfBytes`).

---

## AC-3 Direct `curl` Verification (Cookie + CSRF + `403 SELF_APPROVAL_FORBIDDEN`)

With the stack running at `http://localhost:3000`, run the exact sequence below against the seeded AC-3 dual-role coordinator (`seed-user-dual-cluj`) and their own `SUBMITTED` expense (`seed-expense-ac3-self-approval`). Neither script requires host Node.js or `jq`.

### Bash / Linux / macOS / Git Bash

```bash
set -euo pipefail
COOKIE_JAR="$(mktemp)"

# 1. Obtain pre-auth CSRF token
PRE_CSRF=$(curl -fsS -c "$COOKIE_JAR" http://localhost:3000/api/csrf \
  | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')

# 2. Sign in as dual-role Volunteer + Coordinator (author of seed-expense-ac3-self-approval)
curl -fsS -b "$COOKIE_JAR" -c "$COOKIE_JAR" \
  -X POST http://localhost:3000/api/session \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: $PRE_CSRF" \
  -d '{"seedUserId":"seed-user-dual-cluj"}'
echo ""

# 3. Obtain session-bound CSRF token (E08)
SESS_CSRF=$(curl -fsS -b "$COOKIE_JAR" -c "$COOKIE_JAR" http://localhost:3000/api/csrf \
  | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')

# 4. Attempt direct self-approval -> MUST return HTTP 403 SELF_APPROVAL_FORBIDDEN
curl -sS -w "\nHTTP_STATUS=%{http_code}\n" -b "$COOKIE_JAR" \
  -X POST http://localhost:3000/api/expenses/seed-expense-ac3-self-approval/approve \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: $SESS_CSRF" \
  -d '{"version":1}'

# 5. Logout & clean up temporary cookie jar
curl -fsS -b "$COOKIE_JAR" -c "$COOKIE_JAR" \
  -X DELETE http://localhost:3000/api/session \
  -H "X-CSRF-Token: $SESS_CSRF"
echo ""
rm -f "$COOKIE_JAR"
```

### Windows PowerShell (`curl.exe`)

```powershell
$cookieJar = Join-Path $env:TEMP "rospin-ac3.cookies"

# 1. Obtain pre-auth CSRF token
$preCsrf = (curl.exe -fsS -c $cookieJar http://localhost:3000/api/csrf | ConvertFrom-Json).token

# 2. Sign in as dual-role Volunteer + Coordinator
curl.exe -fsS -b $cookieJar -c $cookieJar -X POST http://localhost:3000/api/session `
  -H "Content-Type: application/json" `
  -H "X-CSRF-Token: $preCsrf" `
  -d '{\"seedUserId\":\"seed-user-dual-cluj\"}' | Out-Null

# 3. Obtain session-bound CSRF token (E08)
$sessCsrf = (curl.exe -fsS -b $cookieJar -c $cookieJar http://localhost:3000/api/csrf | ConvertFrom-Json).token

# 4. Attempt direct self-approval -> MUST return HTTP 403 SELF_APPROVAL_FORBIDDEN
curl.exe -sS -w "`nHTTP_STATUS=%{http_code}`n" -b $cookieJar `
  -X POST http://localhost:3000/api/expenses/seed-expense-ac3-self-approval/approve `
  -H "Content-Type: application/json" `
  -H "X-CSRF-Token: $sessCsrf" `
  -d '{\"version\":1}'

# 5. Logout & clean up temporary cookie jar
curl.exe -fsS -b $cookieJar -c $cookieJar -X DELETE http://localhost:3000/api/session `
  -H "X-CSRF-Token: $sessCsrf"
Remove-Item $cookieJar -Force -ErrorAction SilentlyContinue
```

Expected response at step 4:

```json
{"error":{"code":"SELF_APPROVAL_FORBIDDEN","message":"Nu poți aproba, verifica, plăti sau respinge propriul tău decont."}}
HTTP_STATUS=403
```

---

## Data Persistence & Explicit Manual Reset

- **Container restarts preserve data:** Running `docker compose restart` or `docker compose down && docker compose up` keeps both the PostgreSQL database (`postgres_data`) and private attachments (`attachments_storage`) intact. Seed execution is idempotent (`upsert`) and **never** wipes existing rows.
- **Explicit manual demo reset (destructive — wipes local demo DB & uploaded attachments):**

```bash
docker compose down -v
docker compose up --build
# Or, to restart the OCR-first demo profile:
docker compose -f docker-compose.yml -f docker-compose.demo.yml up --build
# Or, to restart the Full-Demo synthetic P2 profile (Budgets + Advances ON):
docker compose -f docker-compose.yml -f docker-compose.full-demo.yml up --build
```

---

## Local Development (Without Running App in Docker)

1. Copy `.env.example` to `.env` and replace `SESSION_SECRET` with a local 32+ character random value.
2. Ensure PostgreSQL 16+ is running and matches `DATABASE_URL` in `.env`.
3. Run:

```bash
npm ci
npm run prisma:generate
npm run prisma:migrate:deploy
npm run prisma:seed
npm run dev
```

---

## Automated Tests & Verification Commands

| Command                                                                                            | Scope                                                                                                                 |
| -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `npm run check:guards`                                                                             | Policy & secret guards (no `prisma db push`, MIT `LICENSE`, `.env.example`, secret patterns)                          |
| `npm run check:licenses`                                                                           | Allowlist check over all 567 locked npm packages + bundled `OFL-1.1` font & `Apache-2.0` OCR model licenses (`E16`)   |
| `npm run format:check`                                                                             | Prettier style check across `src/`, `prisma/`, `tests/`, `scripts/`                                                   |
| `npm run lint`                                                                                     | ESLint check                                                                                                          |
| `npm run typecheck`                                                                                | TypeScript strict check (`tsc --noEmit`)                                                                              |
| `npm run test:unit`                                                                                | Fast unit & SSR privacy tests (no DB required)                                                                        |
| `npm run test:integration`                                                                         | Real PostgreSQL integration tests (requires `DATABASE_URL`)                                                           |
| `npx vitest run tests/acceptance tests/security --no-file-parallelism`                             | Protected G0, G1, G2 & G4 (P2 Financial + Security/RBAC + 4-Flag Matrix) acceptance & privacy suites (`DATABASE_URL`) |
| `npx tsx scripts/p2-backfill-reconcile.ts --dry-run \| --apply \| --verify-drift \| --check-flags` | Idempotent historical budget backfill, `RepeatableRead` ledger drift verifier & flag-switch safety guard (`#102`)     |
| `docker compose exec -T app node scripts/smoke-pdf-fonts.mjs`                                      | Verifies bundled Romanian Noto Sans fonts & PDF generation inside the built container (`E12`)                         |
| `docker compose exec -T app node scripts/smoke-ocr-docker.mjs`                                     | Verifies offline local Tesseract OCR & PDFium extraction inside the built container (`E13`)                           |
| `npm run build`                                                                                    | Production Next.js build                                                                                              |

Real observed execution results are recorded in the QA gate reports: [G0](docs/qa-reports/G0-gate-report.md), [G1 Track 1](docs/qa-reports/G1-gate-report.md), [G2](docs/qa-reports/G2-gate-report.md), [G4 Financial Integrity & Concurrency](docs/qa-reports/G4-financial-gate-report.md) (`#103`), [G4 Security, RBAC, UI & 4-Flag Matrix](docs/qa-reports/G4-security-ui-gate-report.md) (`#104`), and [G4 Release Sign-Off](docs/decisions/G4-release-signoff.md) (`#105`).

---

## Licenses & Bundled Assets

- **Application license:** [MIT License](LICENSE)
- **Direct runtime libraries & bundled fonts (summary):**

| Component                                                                 |                        Locked Version | License                                       | Role                                                                                   |
| ------------------------------------------------------------------------- | ------------------------------------: | --------------------------------------------- | -------------------------------------------------------------------------------------- |
| `next`, `react`, `react-dom`                                              |                  `15.5.29` / `19.1.0` | `MIT`                                         | App Router full-stack web runtime                                                      |
| `next-intl`                                                               |                               `4.1.0` | `MIT`                                         | RO/EN localization                                                                     |
| `@prisma/client` / `prisma`                                               |                               `6.9.0` | `Apache-2.0`                                  | PostgreSQL ORM & versioned migrations                                                  |
| `zod`                                                                     |                             `3.25.56` | `MIT`                                         | Server-side input validation                                                           |
| `pdf-lib`, `@pdf-lib/fontkit`                                             |                    `1.17.1` / `1.1.1` | `MIT`                                         | In-memory numbered PDF generation & font embedding                                     |
| `tesseract.js`, `@hyzyla/pdfium`, `jpeg-js`, `pngjs`                      | `7.0.0` / `3.0.1` / `0.4.4` / `7.0.0` | `Apache-2.0` / `MIT` / `BSD-3-Clause` / `MIT` | Local offline OCR, bounded image/PDF decoding & auto-redaction (`E13`, gated by flags) |
| `xlsx`                                                                    |                              `0.20.3` | `Apache-2.0`                                  | Formula-safe multi-sheet XLSX accounting export (gated by flag)                        |
| `NotoSans-Regular.ttf`, `NotoSans-Bold.ttf` (`assets/fonts/`)             |                     `NotoSans-v2.015` | `OFL-1.1`                                     | Locally bundled Romanian diacritics PDF fonts (`E12`)                                  |
| `ron.traineddata`, `eng.traineddata` (`src/modules/ocr/assets/tessdata/`) |              `tessdata_fast@87416418` | `Apache-2.0`                                  | Locally bundled offline Tesseract OCR language models (`E13`)                          |

- **Complete dependency & asset inventory (all direct, dev, and 567 transitive locked packages audited via `npm run check:licenses`):** [docs/licenses.md](docs/licenses.md).

---

## Known Limitations, Demo Guide & Contacts

- **5-minute live demo script & 15-minute handover guide:** [docs/demo-guide.md](docs/demo-guide.md)
- **Known limitations, disabled G1/G2 flags & open ROSPIN policy clarifications:** [docs/limitations.md](docs/limitations.md)
- **QA gate reports & release sign-offs:** [G0](docs/qa-reports/G0-gate-report.md), [G1 Track 1](docs/qa-reports/G1-gate-report.md), [G2](docs/qa-reports/G2-gate-report.md), [G4 Financial](docs/qa-reports/G4-financial-gate-report.md), [G4 Security/UI](docs/qa-reports/G4-security-ui-gate-report.md), [G4 Sign-Off](docs/decisions/G4-release-signoff.md)
- **ROSPIN Platform contacts (`docs/ROSPIN 3.docx.pdf` p. 8):** Simonel David (ROSPIN Platform lead); Maria Podea & Larisa Vlasiu (ROSPIN Cluj-Napoca mentors) — `cluj-napoca@rospin.org` · `rospin.org`.
