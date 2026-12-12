# Known Limitations & Scope Boundaries

This document records the explicit boundaries, demo-only assumptions, open ROSPIN policy clarifications, and known technical follow-ups for ROSPIN Platform — Module 3: Deconturi.

## 1. Non-Production / Demo-Only Disclaimers

- **Not production-ready:** This build is a hackathon project intended for local demonstration and mentor evaluation. It must **not** be deployed to handle real volunteer data, real IBANs, real CNPs, or real accounting submissions.
- **No real authentication / SSO:** Authentication uses a demo-only **„Intră ca…”** user switcher backed by HMAC-signed `HttpOnly` session cookies and seeded fictional users (`@example.com`). Production deployment requires replacing the session bootstrap with ROSPIN's real identity provider while preserving server-side RBAC, branch scoping, and CSRF enforcement.
- **No real bank transfers or accounting ERP integration:** Marking an expense `PAID` records an internal workflow transition and audit entry only; no bank API, SEPA transfer, or external ERP call occurs.
- **No GDPR / legal compliance certification:** Privacy safeguards (masked IBAN outside `FINANCIAR`, E01 restricted attachment gating, `Cache-Control: private, no-store`, synthetic-only test fixtures) are engineering controls, not legal or GDPR certification.
- **Standalone Module 3 only:** Other ROSPIN platform modules (events, courses, news, member directory) are out of scope. Common model tables (`User`, `UserRole`, `AuditLog`, `PointTransaction`) follow the official ROSPIN schema (`[PDF]` pp. 3–5), and this module does not award points.

## 2. G0 Active Scope vs Disabled G1/G2 Extensions

All optional extensions are disabled by default (`false` in `.env.example` and `docker-compose.yml`) so G0 remains self-contained and auditable. The optional `docker-compose.demo.yml` turns five of them on for the OCR-first demo:

| Flag | Demo profile | Release evidence |
|---|---|---|
| `OCR_ENABLED`, `PDF_EXTRACTION_ENABLED`, `DUPLICATE_REVIEW_ENABLED` | On | Passed in the [G1 Track 1 report](qa-reports/G1-gate-report.md); `#25` still needs its addendum |
| `XLSX_EXPORT_ENABLED`, `NOTIFICATIONS_ENABLED` | On | Automated checks pass; independent sign-off is open in `#31` |
| `AUTO_REDACTION_ENABLED` | Off | Waits for `#70` and its security gate in `#25` |
| `PROJECT_BUDGETS_ENABLED`, `ADVANCES_ENABLED` | Off | Not implemented; wait for `#36` and `#37` |

Known limits of the receipt flow:

- OCR accuracy was measured only on fictional documents. Accuracy on real phone photos has not been measured, so a person has to check every value.
- The volunteer saves a draft and an empty line before uploading the receipt that fills it in.
- Duplicate results are warnings. The visual comparison can be reported as incomplete while some documents have not been processed.
- Foreign-currency support (`#72`) uses an exchange rate typed in by a person and checked by Finance. The reference date for the BNR rate is not confirmed by ROSPIN, and the form fields arrive with `#73`.

Implementation status per flag:

| Flag                       | G0 Default | Phase / Issue            | Status                                                                                             |
| -------------------------- | ---------: | ------------------------ | -------------------------------------------------------------------------------------------------- |
| `OCR_ENABLED`              |    `false` | G1 (`#21` / `#23`)       | Local server extraction & human review UI implemented behind flag; manual entry is primary in G0   |
| `PDF_EXTRACTION_ENABLED`   |    `false` | G1 (`#21` / `#23`)       | Local text and scanned PDF extraction implemented behind flag                                      |
| `DUPLICATE_REVIEW_ENABLED` |    `false` | G1 (`#22` / `#23`)       | Scoped server comparison & manual duplicate review UI implemented behind flag                      |
| `PROJECT_BUDGETS_ENABLED`  |    `false` | G1 (`#18` / `#19` / `#24`) | Additive schema migrated; workflow activation blocked on policy `#36`                              |
| `ADVANCES_ENABLED`         |    `false` | G1 (`#18` / `#20` / `#24`) | Additive schema migrated; workflow activation blocked on policy `#37`                              |
| `XLSX_EXPORT_ENABLED`      |    `false` | G2 (`#28` / `#29`)       | Scoped multi-sheet XLSX accounting export implemented behind flag; G0 uses formula-safe CSV export |
| `NOTIFICATIONS_ENABLED`    |    `false` | G2 (`#26` / `#27` / `#29`) | Revisions (with retained attachments), checklist, inbox, dashboards & mobile steps behind flag     |

## 3. ROSPIN Policy Clarifications & Deferred Governance (`#33`–`#39`)

Following the December 12, 2026 mentor clarification session ([2026-12-12-mentor-feedback-product-direction.md](decisions/2026-12-12-mentor-feedback-product-direction.md), [ADR-0003](decisions/ADR-0003-roadmap-reconciliation-post-mentor-feedback.md)), the `G0 — Core MVP` milestone is closed (`16/16` closed), while current code on `main` still runs G0 baseline defaults until the reconciled `G1` follow-up PRs (`#69`–`#73`) land:

- **`#33` (`BP-01`, Closed — `RESOLVED_FOR_HACKATHON`):** Mentors confirmed no official ROSPIN PDF template exists and a simple clean generated PDF is acceptable. Current `main` still renders the G0 provisional `DEC-YYYY-NNNNNN` PDF (`v0-provisional-bp01`) until `#71` / `#73` replace the provisional banner (`v1-rospin-hackathon`). Formal signature order and gapless accounting series remain deferred post-hackathon.
- **`#34` (`BP-02`, Closed — `RESOLVED_FOR_HACKATHON`):** Proposed `ADMIN` oversight model accepted; conservative `AC-3` (universal no-self-approval) and `AC-4` (strict `FINANCIAR`-only full IBAN; `ADMIN` sees masked IBAN only) remain active unchanged.
- **`#38` (`BP-06`, Closed — `RESOLVED_FOR_HACKATHON`):** Confirmed legal name **`Asociația Romanian Space Initiative`**, **`CIF/CUI 45667935`**, and equal minor reimbursement eligibility (keeping `<16` account-creation consent `E04` separate). Current `main` still shows the G0 placeholder CUI copy until `#71` / `#73` land.
- **`#35` (`BP-03`, Open — `BLOCKED_POLICY — PRODUCTION`, `Deferred / Post-Hackathon` milestone):** Automatic sensitive-data masking for hackathon delivery is unblocked and tracked in `#69` / `#70` (`G1`). Production PII retention, full sensitive-data taxonomy, and production verification SLA remain open under `BLOCKED_POLICY`; G0 fail-closed `E01` rules remain active until `#70` passes QA (`#25`).
- **`#39` (`BP-07`, Open — `DEFERRED_ASSUMPTIONS`, `Deferred / Post-Hackathon` milestone):** Reclassified as non-blocking team defaults (`PAID` filtered by `paidAt` in `Europe/Bucharest`, IBAN omitted, formula-safe CSV/XLSX, conservative rejection matrix) with additive export alignment tracked in `#71` (`G1`) and `#28` (`G2`); official external-accountant date/column/IBAN/matrix sign-off remains deferred.
- **`#36` (`BP-04`) & `#37` (`BP-05`, Open — `BLOCKED_POLICY`, `G1` deferred `P2`):** Hard-cap overspend blocking and multi-tranche advances were eliminated, while budget administration/periods/reservation rules (`#36`) and gross-vs-net final-payment/return semantics (`#37`) remain required before enabling `PROJECT_BUDGETS_ENABLED` or `ADVANCES_ENABLED`.

## 4. Remaining Non-Blocking Technical Follow-Ups

Cross-module G0 integration items (`ExpenseService` storage wiring for draft deletion, physical seeded demo attachment files, `Europe/Bucharest` client export month default, and `/storage/` `.gitignore` anchoring) were resolved in the G0 closeout PR (`#2`). The remaining non-blocking items are tracked for maintainer/G1–G2 follow-up:

1. **Playwright real-browser E2E suite:** Playwright is not installed in the locked `package.json`. Accessibility, RO/EN catalog parity, `360px` CSS rules, SSR/RSC IBAN anti-leak, and API/PostgreSQL acceptance gates are covered in Vitest (`tests/unit/ui/**`, `tests/acceptance/**`, `tests/security/**`); headless browser viewport automation remains a future follow-up.
2. **SSR `<html lang>` on `/en/*`:** Initial server HTML renders `<html lang="ro">` with an inner `<div lang="en">`, and `LocaleProvider` synchronizes `document.documentElement.lang = 'en'` on hydration.
