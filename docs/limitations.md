# Known Limitations & Scope Boundaries (G0 Core MVP)

This document records the explicit boundaries, demo-only assumptions, open ROSPIN policy clarifications, and known technical follow-ups for the **G0 Core MVP** release of ROSPIN Platform — Module 3: Deconturi.

## 1. Non-Production / Demo-Only Disclaimers

- **Not production-ready:** This build is a hackathon G0 MVP intended for local demonstration and mentor evaluation. It must **not** be deployed to handle real volunteer data, real IBANs, real CNPs, or real accounting submissions.
- **No real authentication / SSO:** Authentication uses a demo-only **„Intră ca…”** user switcher backed by HMAC-signed `HttpOnly` session cookies and seeded fictional users (`@example.com`). Production deployment requires replacing the session bootstrap with ROSPIN's real identity provider while preserving server-side RBAC, branch scoping, and CSRF enforcement.
- **No real bank transfers or accounting ERP integration:** Marking an expense `PAID` records an internal workflow transition and audit entry only; no bank API, SEPA transfer, or external ERP call occurs.
- **No GDPR / legal compliance certification:** Privacy safeguards (masked IBAN outside `FINANCIAR`, E01 restricted attachment gating, `Cache-Control: private, no-store`, synthetic-only test fixtures) are engineering controls, not legal or GDPR certification.
- **Standalone Module 3 only:** Other ROSPIN platform modules (events, courses, news, member directory) are out of scope. Common model tables (`User`, `UserRole`, `AuditLog`, `PointTransaction`) follow the official ROSPIN schema (`[PDF]` pp. 3–5), and this module does not award points.

## 2. G0 Active Scope vs Disabled G1/G2 Extensions

All optional extensions are strictly disabled by default (`false` in `.env.example` and `docker-compose.yml`) so G0 remains self-contained and auditable:

| Flag | G0 Default | Phase / Issue | Status in G0 |
|---|---:|---|---|
| `OCR_ENABLED` | `false` | G1 (`#21` / `#23`) | Not yet implemented; manual receipt entry is primary |
| `PDF_EXTRACTION_ENABLED` | `false` | G1 (`#21`) | Not yet implemented |
| `DUPLICATE_REVIEW_ENABLED` | `false` | G1 (`#22` / `#23`) | Not yet implemented |
| `PROJECT_BUDGETS_ENABLED` | `false` | G1 (`#19` / `#24`) | Not yet implemented; activation blocked on policy `#36` |
| `ADVANCES_ENABLED` | `false` | G1 (`#20` / `#24`) | Not yet implemented; activation blocked on policy `#37` |
| `XLSX_EXPORT_ENABLED` | `false` | G2 (`#28`) | Not yet implemented; G0 provides formula-safe CSV export |
| `NOTIFICATIONS_ENABLED` | `false` | G2 (`#27` / `#29`) | Not yet implemented |

## 3. Open ROSPIN Policy Clarifications (`BLOCKED_POLICY`)

G0 operates with safe, documented technical defaults where mentor confirmation is still pending:

- **`#33` (`BP-01`):** Official ROSPIN PDF layout, numbering format, IBAN inclusion on signed PDFs, and signature requirements — G0 generates provisional `DEC-YYYY-NNNNNN` PDFs (`PRE_PAYMENT` / `FINAL` / `VOIDED`) clearly marked provisional.
- **`#34` (`BP-02`):** `ADMIN` access vs strict `FINANCIAR`-only full IBAN and no-self-approval rules — G0 enforces strict `FINANCIAR`-only full IBAN (`ADMIN` sees masked IBAN only) and strict no-self-approval across all roles.
- **`#35` (`BP-03`):** Sensitive attachment classification, coordinator preview, and redaction policy — G0 enforces fail-closed E01 rules (`UNCLASSIFIED` and unverified `RESTRICTED_SENSITIVE` originals are denied to non-finance and block Coordinator approval).
- **`#38` (`BP-06`):** Official ROSPIN CUI, exact invoice reminder wording, and minor demo expectations — G0 uses a clearly marked fictional placeholder reminder and enforces the E04 under-16 synthetic consent rule without storing real parent PII.
- **`#39` (`BP-07`):** Accounting export reference date, columns, IBAN omission, and rejection matrix — G0 exports `PAID` expenses filtered by `paidAt` in `Europe/Bucharest`, omits IBAN, and applies formula-injection protection.
- **`#36` (`BP-04`) & `#37` (`BP-05`):** Project budget and advance accounting rules — required before enabling G1 financial flags.

## 4. Known Technical Follow-Ups Identified During Pre-Merge & QA Review

The following minor cross-module items on `main` are intentionally tracked for a targeted follow-up PR (without modifying application code during `#16`/`#17`):

1. **Draft deletion with attached files (`ExpenseService` ↔ `LocalDiskStorageProvider` wiring):** `src/modules/expenses/expense.service.ts` currently instantiates `ExpenseService` without injecting `localDiskStorageProvider`, so `DELETE /api/expenses/:id` on a `DRAFT` that still has attachments returns `409 CONFLICT` (`details.reason: "EXPENSE_HAS_ATTACHMENTS"`) until attachments are removed individually via `DELETE /api/attachments/:id`.
2. **Seeded attachment binary files:** `prisma/seed.ts` seeds metadata rows for `demo-fixtures/standard-receipt-001.png` and `demo-fixtures/restricted-invoice-002.pdf`; downloading those two pre-seeded fixtures requires physical files in `ATTACHMENTS_STORAGE_DIR/objects/demo-fixtures/`, whereas every attachment uploaded through the API/UI stores and serves its binary file immediately.
3. **Playwright real-browser E2E suite:** Playwright is not installed in the locked G0 `package.json`. Accessibility, RO/EN catalog parity, `360px` CSS rules, SSR/RSC IBAN anti-leak, and API/PostgreSQL acceptance gates are covered in Vitest (`tests/unit/ui/**`, `tests/acceptance/**`, `tests/security/**`); headless browser viewport automation is planned for the G1/G2 testing follow-up.
4. **CI workflow wiring & `.gitignore` anchoring:** Adding `npx vitest run tests/acceptance tests/security` and `docker compose exec -T app node scripts/smoke-pdf-fonts.mjs` to `.github/workflows/ci.yml`, plus anchoring `storage/` → `/storage/` in `.gitignore`, remain small maintainer follow-ups (`.github/**` is protected outside `#16`/`#17`).
5. **Client default export month timezone:** `getDefaultExportMonth()` in `src/components/expense-detail/staff-domain.ts` uses browser local time instead of `Europe/Bucharest` near month-end midnight (server-side filtering in `GET /api/reports/export` already uses `Europe/Bucharest` accurately).
6. **SSR `<html lang>` on `/en/*`:** Initial server HTML renders `<html lang="ro">` with an inner `<div lang="en">`, and `LocaleProvider` synchronizes `document.documentElement.lang = 'en'` on hydration.
