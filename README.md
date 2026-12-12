# ROSPIN Platform — Module 3: Deconturi (G0 Core MVP)

Local-first demo web application for volunteer expense reimbursements (**Deconturi**) built for **ROSPIN (Cluj-Napoca branch)** under the **MIT License**.

> **Demo-Only Notice:** This repository delivers the **G0 Core MVP** for local evaluation and demonstration. It uses **strictly fictional seed data** (`@example.com` emails, synthetic `TEST` IBANs, synthetic receipts) and a demo **„Intră ca…”** user switcher. It is **not** production-ready, does **not** integrate with real ROSPIN systems or bank accounts, and does **not** carry GDPR or accounting certification. See [docs/limitations.md](docs/limitations.md).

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
12. [Known Limitations & Demo Guide](#known-limitations--demo-guide)

---

## Prerequisites

- **Docker Engine / Docker Desktop** with **Docker Compose v2** (`docker compose version`) — required for single-command clean-machine startup.
- **Optional (local host dev/tests):** Node.js **>= 20** (tested with Node 22 / 24), npm 10+, and PostgreSQL 16+.

---

## Single-Command Clean-Machine Startup

From a clean checkout of this repository, run:

```bash
docker compose up --build
```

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
- **Coordinator Inbox:** `http://localhost:3000/ro/coordinator`
- **Finance Console:** `http://localhost:3000/ro/finance`
- **Oversight & Demo Switcher:** `http://localhost:3000/ro/admin`

---

## Environment Variables (`.env.example`)

Copy `.env.example` to `.env` for local host development (`.env` is gitignored — **never commit `.env` or real secrets**):

| Variable | `.env.example` Default | Purpose |
|---|---|---|
| `DATABASE_URL` | `postgresql://rospin_demo:rospin_demo_password@localhost:5432/rospin_deconturi?schema=public` | PostgreSQL connection string (Docker overrides host to `postgres:5432`) |
| `APP_ORIGIN` | `http://localhost:3000` | Allowed origin for CSRF `Origin` validation (`E08`) |
| `SESSION_SECRET` | `replace-with-local-demo-session-secret-min-32-chars` | HMAC signing secret (>= 32 chars; production fails closed on placeholders; Docker generates a random 256-bit local demo secret if unset) |
| `SESSION_TTL_SECONDS` | `28800` | Signed demo session cookie lifetime in seconds (8 hours) |
| `ATTACHMENTS_STORAGE_DIR` | `./storage/attachments` | Private local disk storage directory (must stay outside `public/`; Docker uses `/var/lib/rospin/attachments` volume) |
| `MAX_UPLOAD_SIZE_BYTES` | `10485760` | Maximum uploaded attachment size in bytes (10 MiB) |
| `OCR_ENABLED` | `false` | G1 extension flag (disabled in G0) |
| `PDF_EXTRACTION_ENABLED` | `false` | G1 extension flag (disabled in G0) |
| `DUPLICATE_REVIEW_ENABLED` | `false` | G1 extension flag (disabled in G0) |
| `PROJECT_BUDGETS_ENABLED` | `false` | G1 extension flag (disabled in G0; gated on `#36`) |
| `ADVANCES_ENABLED` | `false` | G1 extension flag (disabled in G0; gated on `#37`) |
| `XLSX_EXPORT_ENABLED` | `false` | G2 extension flag (disabled in G0) |
| `NOTIFICATIONS_ENABLED` | `false` | G2 extension flag (disabled in G0) |

---

## Implemented G0 Features vs Disabled Extensions

### Active in G0 Core MVP
- **Common ROSPIN Model & 9 Official Roles:** `User`, `UserRole` (branch-scoped or global `branch = null`), `AuditLog`, `PointTransaction`, `Branch` (`BUCURESTI`, `CLUJ_NAPOCA`, `TIMISOARA`, `PITESTI`, `BUZAU`).
- **Demo Session, CSRF & RBAC (`E08`, `E15`):** Signed `HttpOnly` cookie sessions (`GET/POST/DELETE /api/session`), session-bound CSRF tokens (`GET /api/csrf`, `X-CSRF-Token`), strict server-side RBAC and branch scope on every route, `404` out-of-scope masking.
- **Expense & Line CRUD + Integer Money (`E06`, `E07`, `E09`):** Partial `DRAFT` saving, strict completeness validation on `submit`/`resubmit`, integer minor units (`amountMinor`, `totalMinor`) recalculated server-side, free-text IBAN blocking, synthetic `TEST` IBAN enforcement.
- **Workflow State Machine & Atomic `AuditLog` (`E14`):** `DRAFT -> SUBMITTED -> APPROVED -> VERIFIED -> PAID` plus `REJECTED -> SUBMITTED`, optimistic locking (`version`), strict anti-self-approval (`actorId !== authorId`), and same-transaction `AuditLog` rollback guarantee.
- **Private Attachments & E01 Classification (`E01`, `E10`):** Local disk `StorageProvider` outside `public/`, magic-byte & MIME checks (JPEG/PNG/PDF; SVG/HTML blocked), `UNCLASSIFIED` / `STANDARD` / `RESTRICTED_SENSITIVE` governance, Finance redacted copies, `Cache-Control: private, no-store`.
- **Numbered Romanian PDFs (`E05`, `E10`, `E12`):** `DEC-YYYY-NNNNNN` PostgreSQL sequence numbering, immutable `bytea` storage, `PRE_PAYMENT` (`v1`) → `FINAL` (`v2`) revisions, `VOIDED` watermarked archive on `VERIFIED -> REJECTED`, separate `full` (Finance-only) and `redacted` PDFs with locally bundled Noto Sans Romanian diacritics.
- **Monthly CSV Export (`AC-2`):** `FINANCIAR`-scoped export (`GET /api/reports/export?project=...&month=YYYY-MM`) filtered by `paidAt` in `Europe/Bucharest`, IBAN omitted, CSV formula-injection neutralized.
- **RO/EN Localization, Responsive `360px` Layout & Accessibility:** Romanian default (`/ro/*`), English (`/en/*`), external JSON catalogs (`messages/{ro,en}.json`), keyboard-accessible modals and focus rings.

### Disabled in G0 (All Flags `false`)
- **G1 Optional Extensions:** Local OCR, PDF extraction, duplicate detection, project budgets, and advances.
- **G2 Product Maturity:** Revision diffs, notification inbox, XLSX workbooks, dashboards, backup automation.

---

## Seed Users & Roles (`prisma/seed.ts`)

All 16 seeded accounts are fictional (`@example.com`) and cover all 9 official ROSPIN roles, dual-role AC-3 testing, E15 branch scoping, and E04 minor eligibility:

| Seed User ID | Name | Roles & Branch Scope | Primary Demo / Test Purpose |
|---|---|---|---|
| `seed-user-voluntar-cluj` | Demo Voluntar Cluj | `VOLUNTAR` (`CLUJ_NAPOCA`) | Standard volunteer flow (`AC-1`) |
| `seed-user-voluntar-multi` | Demo Voluntar Multi-Filială (E15) | `VOLUNTAR` (`CLUJ_NAPOCA`, `TIMISOARA`) | Multi-branch selection (`E15`) |
| `seed-user-voluntar-global` | Demo Voluntar Global (E15) | `VOLUNTAR` (Global) | All-branch volunteer scope (`E15`) |
| `seed-user-coord-cluj` | Demo Coordonator Cluj | `COORDONATOR_FILIALA` (`CLUJ_NAPOCA`) | Approve/reject Cluj expenses (`AC-2`, `AC-4` masked IBAN) |
| `seed-user-coord-bucuresti` | Demo Coordonator București | `COORDONATOR_FILIALA` (`BUCURESTI`) | Cross-branch isolation (`404` on Cluj expenses) |
| `seed-user-dual-cluj` | Demo Coordonator-Voluntar Cluj (AC-3) | `VOLUNTAR` + `COORDONATOR_FILIALA` (`CLUJ_NAPOCA`) | **AC-3 self-approval fixture** (author of `seed-expense-ac3-self-approval`) |
| `seed-user-financiar-global` | Demo Financiar Global | `FINANCIAR` (Global) | Verify, pay, PDF, CSV, full IBAN (`AC-2`, `AC-4`) |
| `seed-user-financiar-cluj` | Demo Financiar Cluj | `FINANCIAR` (`CLUJ_NAPOCA`) | Branch-scoped Finance (`E15`) |
| `seed-user-admin` | Demo Admin ROSPIN | `ADMIN` (Global) | Global read-only oversight (masked IBAN only per `AC-4`) |
| `seed-user-resp-voluntari` | Demo Responsabil Voluntari | `RESPONSABIL_VOLUNTARI` (`CLUJ_NAPOCA`) | Non-expense official role |
| `seed-user-editor-curs` | Demo Editor Curs | `EDITOR_CURS` (Global) | Non-expense official role |
| `seed-user-editor-stiri` | Demo Editor Știri | `EDITOR_STIRI` (Global) | Non-expense official role |
| `seed-user-staff-eveniment` | Demo Staff Eveniment | `STAFF_EVENIMENT` (`BUZAU`) | Non-expense official role |
| `seed-user-participant` | Demo Participant | `PARTICIPANT` (`CLUJ_NAPOCA`) | Non-expense official role |
| `seed-user-minor-15` | Demo Elev Minor 15 ani (Acord Sintetic) | `VOLUNTAR` (`CLUJ_NAPOCA`) | Under-16 minor with synthetic consent marker (`E04`) |
| `seed-user-minor-17` | Demo Elev Minor 17 ani | `VOLUNTAR` (`CLUJ_NAPOCA`) | 17-year-old minor fixture (`E04`) |

### Pre-Seeded Fictional Expenses
- `seed-expense-ac3-self-approval` (`SUBMITTED`, `75.00 RON`, authored by `seed-user-dual-cluj`, `RO00TEST0000000000001234`) — ready for `AC-3` UI and `curl` tests.
- `seed-expense-restricted-fixture` (`SUBMITTED`, `120.00 RON`, authored by `seed-user-voluntar-cluj`, `RESTRICTED_SENSITIVE` attachment) — ready for `E01` privacy checks.
- `seed-expense-draft-volunteer` (`DRAFT`, `0.00 RON`, authored by `seed-user-voluntar-cluj`) — partial draft fixture (`E09`).

---

## Step-by-Step Acceptance Walkthrough (`AC-1`–`AC-4`)

### `AC-1` — Volunteer submits `45.50 RON + 104.50 RON = 150.00 RON`
1. Open `http://localhost:3000/ro/login` and sign in as **`Demo Voluntar Cluj`** (`seed-user-voluntar-cluj`).
2. Click **Decont nou** (`/ro/volunteer/new`), select project **`ROSDC`**, enter synthetic IBAN **`RO00TEST0000000000001234`**, and save the draft.
3. Add line 1: `45.50 RON` (`Papetărie Demo SRL`, `Bon fiscal`, `BF-AC1-01`), upload a PNG/JPEG/PDF receipt, check the E01 attestation box (`STANDARD`).
4. Add line 2: `104.50 RON` (`Transport Demo SA`, `Factură`, `FAC-AC1-02`), upload a PNG/JPEG/PDF receipt, check the E01 attestation box (`STANDARD`).
5. Confirm the displayed server total is **`150.00 RON`** (`15000` minor units) and click **Trimite spre aprobare** (`SUBMITTED`).

### `AC-2` — Coordinator approves, Finance verifies & pays, paid expense appears in monthly CSV
1. Switch user to **`Demo Coordonator Cluj`** (`seed-user-coord-cluj`), open `/ro/coordinator`, and approve the `150.00 RON` expense (`APPROVED`).
2. Switch user to **`Demo Financiar Cluj`** (`seed-user-financiar-cluj`), open `/ro/finance`:
   - Click **Verifică** (`VERIFIED`) and optionally generate the `PRE_PAYMENT` PDF (`v1`).
   - Click **Marchează plătit** (`PAID`) and generate the `FINAL` PDF (`v2`).
3. In the CSV export panel on `/ro/finance`, pick project **`ROSDC`** and the current `YYYY-MM` month, then export. Confirm the `150.00 RON` paid expense is included (and no full IBAN column appears).

### `AC-3` — Coordinator cannot approve own expense (UI + direct HTTP)
1. Switch user to **`Demo Coordonator-Voluntar Cluj (AC-3)`** (`seed-user-dual-cluj`) and open `/ro/coordinator`.
2. Locate `seed-expense-ac3-self-approval`: the approve action is disabled/blocked in the UI.
3. Run the direct `curl` verification below to prove the backend also rejects direct HTTP approval with `403 SELF_APPROVAL_FORBIDDEN`.

### `AC-4` — Full IBAN visible ONLY to authorized `FINANCIAR`
1. Inspect the `150.00 RON` expense as **`Demo Voluntar Cluj`**, **`Demo Coordonator Cluj`**, and **`Demo Admin ROSPIN`**: all see only the masked IBAN **`RO00 **** 1234`**.
2. Inspect the same expense as **`Demo Financiar Cluj`** or **`Demo Financiar Global`**: the full synthetic IBAN **`RO00TEST0000000000001234`** is visible.
3. Download the PDF as a non-finance user (receives `redactedPdfBytes` with masked IBAN) vs `FINANCIAR` with `?variant=full` (receives `fullPdfBytes`).

---

## AC-3 Direct `curl` Verification (Cookie + CSRF + `403 SELF_APPROVAL_FORBIDDEN`)

With the Docker stack running at `http://localhost:3000`, run the exact sequence below against the seeded AC-3 dual-role coordinator (`seed-user-dual-cluj`) and their own `SUBMITTED` expense (`seed-expense-ac3-self-approval`):

### Bash / Linux / macOS / Git Bash

```bash
set -euo pipefail
COOKIE_JAR="$(mktemp)"

# 1. Obtain pre-auth CSRF token
PRE_CSRF=$(curl -fsS -c "$COOKIE_JAR" http://localhost:3000/api/csrf \
  | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.token);")

# 2. Sign in as dual-role Volunteer + Coordinator (author of seed-expense-ac3-self-approval)
curl -fsS -b "$COOKIE_JAR" -c "$COOKIE_JAR" \
  -X POST http://localhost:3000/api/session \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: $PRE_CSRF" \
  -d '{"seedUserId":"seed-user-dual-cluj"}'
echo ""

# 3. Obtain session-bound CSRF token (E08)
SESS_CSRF=$(curl -fsS -b "$COOKIE_JAR" -c "$COOKIE_JAR" http://localhost:3000/api/csrf \
  | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.token);")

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

Expected response at step 4:

```json
{"error":{"code":"SELF_APPROVAL_FORBIDDEN","message":"Nu poți aproba, verifica, plăti sau respinge propriul tău decont."}}
HTTP_STATUS=403
```

> **Windows PowerShell note:** Use `curl.exe` (not the PowerShell `Invoke-WebRequest` alias `curl`) and `$cookieJar = Join-Path $env:TEMP "rospin-ac3.cookies"`, then delete it with `Remove-Item $cookieJar -Force` after `DELETE /api/session`.

---

## Data Persistence & Explicit Manual Reset

- **Container restarts preserve data:** Running `docker compose restart` or `docker compose down && docker compose up` keeps both the PostgreSQL database (`postgres_data`) and private attachments (`attachments_storage`) intact. Seed execution is idempotent (`upsert`) and **never** wipes existing rows.
- **Explicit manual demo reset (destructive — wipes local demo DB & uploaded attachments):**

```bash
docker compose down -v
docker compose up --build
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

| Command | Scope |
|---|---|
| `npm run check:guards` | Policy & secret guards (no `prisma db push`, MIT `LICENSE`, `.env.example`, secret patterns) |
| `npm run check:licenses` | Allowlist check over all locked npm packages + bundled `OFL-1.1` font license (`E16`) |
| `npm run format:check` | Prettier style check across `src/`, `prisma/`, `tests/`, `scripts/` |
| `npm run lint` | ESLint check |
| `npm run typecheck` | TypeScript strict check (`tsc --noEmit`) |
| `npm run test:unit` | Fast unit & SSR privacy tests (no DB required) |
| `npm run test:integration` | Real PostgreSQL integration tests (requires `DATABASE_URL`) |
| `npx vitest run tests/acceptance tests/security` | Protected G0 acceptance (`AC-1`–`AC-4`) & security/IBAN anti-leak suites (requires `DATABASE_URL`) |
| `docker compose exec -T app node scripts/smoke-pdf-fonts.mjs` | Verifies bundled Romanian Noto Sans fonts & PDF generation inside the built container (`E12`) |
| `npm run build` | Production Next.js build |

Real observed execution results for the G0 release gate are recorded in [docs/qa-reports/G0-gate-report.md](docs/qa-reports/G0-gate-report.md).

---

## Licenses & Bundled Assets

- **Application license:** [MIT License](LICENSE)
- **Complete dependency & bundled font license inventory:** [docs/licenses.md](docs/licenses.md) (`550` locked npm packages audited via `npm run check:licenses`, plus locally bundled `NotoSans-Regular.ttf` / `NotoSans-Bold.ttf` under `OFL-1.1`).

---

## Known Limitations & Demo Guide

- **5-minute live demo script & 15-minute handover guide:** [docs/demo-guide.md](docs/demo-guide.md)
- **Known limitations, disabled G1/G2 flags & open ROSPIN policy clarifications:** [docs/limitations.md](docs/limitations.md)
- **Independent G0 QA gate report:** [docs/qa-reports/G0-gate-report.md](docs/qa-reports/G0-gate-report.md)
