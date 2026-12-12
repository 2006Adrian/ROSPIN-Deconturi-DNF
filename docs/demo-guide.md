# 5-Minute Live Demo Script & Technical Handover Guide (G0)

Use this script after starting the stack cleanly with `docker compose up --build` and opening `http://localhost:3000`.

---

## Pre-Demo Check (30 seconds before presenting)

1. Confirm `http://localhost:3000` redirects to `/ro/login` (Romanian default, switchable to `/en/login` from the top bar).
2. Keep a terminal window open alongside the browser for the live `curl` AC-3 check (Step 4).
3. Have two tiny synthetic receipt files ready (for example `tests/fixtures/receipts/valid-receipt.png` and `tests/fixtures/receipts/valid-receipt.pdf`).

---

## 5-Minute Demo Flow

### Minute 0:00–0:45 — Context, Architecture & Demo Sign-In
- Show `/ro/login`: explain that there is **no real login or real PII** — all 16 demo users use `@example.com` and cover all 9 official ROSPIN roles, including two minor fixtures (`E04`) and branch-scoped roles (`E15`).
- Toggle the **RO / EN** language switcher in the unified top bar and resize/narrow the viewport briefly to show the `360px` mobile-friendly layout.
- Sign in as **`Demo Voluntar Cluj`** (`seed-user-voluntar-cluj`).

### Minute 0:45–2:00 — `AC-1`: Volunteer Draft, Integer Money & Submission (`45.50 + 104.50 = 150.00 RON`)
- Click **Decont nou** (`/ro/volunteer/new`). Note the **CUI reminder** banner for invoices (`[PDF]` p. 7).
- Select project **`ROSDC`**, enter synthetic IBAN **`RO00TEST0000000000001234`**, and save the partial draft (`E09`).
- Add two expense lines:
  1. `45.50 RON` (`Papetărie Demo SRL`, `Bon fiscal`, `BF-DEMO-101`) + upload `valid-receipt.png` with the E01 checkbox confirmed (`STANDARD`).
  2. `104.50 RON` (`Transport Demo SA`, `Factură`, `FAC-DEMO-102`) + upload `valid-receipt.pdf` with the E01 checkbox confirmed (`STANDARD`).
- Highlight the server-recalculated integer total: **`150.00 RON`** (`15000` minor units, zero floating-point arithmetic).
- Submit the expense (`DRAFT -> SUBMITTED`).

### Minute 2:00–3:15 — `AC-2` & `AC-4`: Coordinator Approval (Masked IBAN) → Finance Verification, Numbered PDF, Payment & CSV
- Switch via the top-bar role switcher to **`Demo Coordonator Cluj`** (`seed-user-coord-cluj`).
- Open the submitted `150.00 RON` expense in `/ro/coordinator`:
  - **Point out `AC-4`:** The Coordinator sees **only masked IBAN (`RO00 **** 1234`)** — never the full IBAN.
  - Mention **E01**: the pre-seeded `RESTRICTED_SENSITIVE` expense (`seed-expense-restricted-fixture`) cannot be approved until Finance uploads a verified redacted copy.
  - Approve the `150.00 RON` expense (`SUBMITTED -> APPROVED`).
- Switch to **`Demo Financiar Cluj`** (`seed-user-financiar-cluj`) or **`Demo Financiar Global`** (`seed-user-financiar-global`).
- Open `/ro/finance`:
  - **Point out `AC-4`:** Authorized `FINANCIAR` sees the **full synthetic IBAN (`RO00TEST0000000000001234`)**.
  - Click **Verifică** (`APPROVED -> VERIFIED`), generate the numbered **`PRE_PAYMENT`** PDF (`DEC-YYYY-NNNNNN` rev `v1`, Romanian diacritics embedded locally via Noto Sans).
  - Click **Marchează plătit** (`VERIFIED -> PAID`), generate the **`FINAL`** PDF revision (`v2` under the same document number), and download the **monthly CSV export** for `ROSDC` + current month — show the `150.00 RON` paid expense in the CSV (with IBAN omitted and formula-injection protection active).

### Minute 3:15–4:15 — `AC-3`: Anti-Self-Approval in UI AND Direct `curl` (`E08`)
- Switch to **`Demo Coordonator-Voluntar Cluj (AC-3)`** (`seed-user-dual-cluj`) and open `/ro/coordinator`.
- Point out `seed-expense-ac3-self-approval`: the UI blocks self-approval on the user's own expense.
- In the terminal, execute the direct `curl` sequence with valid session cookie + `X-CSRF-Token` against `POST /api/expenses/seed-expense-ac3-self-approval/approve` (copy-paste from [README.md](../README.md#ac-3-direct-curl-verification-cookie--csrf--403-self_approval_forbidden)):
  - Show the live **`HTTP 403`** response with `"code": "SELF_APPROVAL_FORBIDDEN"`.
  - Confirm the expense stays `SUBMITTED` and no approval audit row was written.

### Minute 4:15–5:00 — Audit Trail, Security Guarantees & Roadmap
- Open the expense detail audit timeline to show atomic PostgreSQL `AuditLog` entries for every transition.
- Briefly note what is intentionally disabled in G0 (`OCR`, `Duplicates`, `Budgets`, `Advances`, `XLSX`, `Notifications` = `false`) and show `docs/qa-reports/G0-gate-report.md` summarizing the verified G0 release gate.

---

## 15-Minute Technical Handover Talking Points

1. **Modular Monolith Structure:** Next.js 15 App Router + TypeScript + PostgreSQL 16 + Prisma (`prisma migrate deploy`, never `prisma db push`), cleanly separated into `src/modules/{auth,expenses,workflow,audit,attachments,reporting}` and `src/shared/{contracts,dto}`.
2. **Privacy & Security Boundaries (`E01`, `E06`, `E07`, `E08`, `E15`):**
   - Single `toExpenseDto(expense, viewer)` serializer enforces `AC-4` across JSON and SSR/RSC props.
   - `requireCsrf()` runs before domain RBAC on every mutating route; `Origin` checked against `APP_ORIGIN`.
   - `User.branch` never grants access; server computes scope strictly from `UserRole`.
   - Attachments stored outside `public/` via `StorageProvider` (`stage -> tx -> finalize`), validated by magic bytes, served with `Cache-Control: private, no-store` and `X-Content-Type-Options: nosniff`.
3. **Financial & Audit Integrity (`E05`, `E14`):** Integer minor units (`amountMinor`, `totalMinor`), optimistic locking (`version`), atomic `AuditLog` inside the same PostgreSQL `$transaction` (verified by fault-injected rollback tests), and immutable `bytea` numbered PDF revisions (`PRE_PAYMENT` → `FINAL` / `VOIDED`).
4. **Extensibility (`E11`):** `WorkflowService` accepts an injected `WorkflowHookRegistry` (empty in G0) so G1 Budgets/Advances and G2 Notifications plug in without rewriting G0 workflow logic.
5. **Known Limitations & Open Policy Decisions:** Review [docs/limitations.md](limitations.md) (`#33`–`#39`) and [docs/licenses.md](licenses.md) (`E16`).
