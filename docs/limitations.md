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

| Flag                                                                | Demo profile | Release evidence                                                                                                                                                     |
| ------------------------------------------------------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OCR_ENABLED`, `PDF_EXTRACTION_ENABLED`, `DUPLICATE_REVIEW_ENABLED` | On           | Passed in the [G1 Track 1 report](qa-reports/G1-gate-report.md) (baseline `bef3ba3` + `#25` Track 1 addendum for `#70`–`#73` & 40-doc OCR benchmark merged in `#90`) |
| `XLSX_EXPORT_ENABLED`, `NOTIFICATIONS_ENABLED`                      | On           | Automated matrix passes on `main` in the [G2 report](qa-reports/G2-gate-report.md); independent `E17` sign-off is tracked in `#31`                                   |
| `AUTO_REDACTION_ENABLED`                                            | Off          | Implemented in `#70` (`#79`); `#25` Track 1 security & acceptance addendum passed in `#90` (`c990218`); stays default-off in G0 and demo profile                     |
| `PROJECT_BUDGETS_ENABLED`, `ADVANCES_ENABLED`                       | Off          | Not implemented (Track 2 deferred `BLOCKED_POLICY`); wait for `#36` and `#37`                                                                                        |

Known limits of the receipt flow:

- OCR accuracy was measured only on 40 fictional script-rendered documents (`npx tsx scripts/ocr/benchmark.ts`, at `e3a3330` and re-verified on `158e121` in [G1-gate-report.md](qa-reports/G1-gate-report.md); see [tests/fixtures/ocr-benchmark/README.md](../tests/fixtures/ocr-benchmark/README.md)). Every field was right on 22 of 22 development documents and on 17 of 18 held-out ones after fixing a monospaced-PDF date bug revealed by the initial frozen holdout run (which scored 12 of 18 all-fields-right with 0 wrong suggestions). The remaining miss, the total on a synthetically blurred receipt (`hold-04`), was left empty and no wrong value was suggested. Accuracy on real phone photos has not been measured, so a person has to check every value.
- The volunteer saves a draft and an empty line before uploading the receipt that fills it in.
- Duplicate results are warnings. Receipts not classified as `STANDARD` (unclassified, sensitive, or automatically masked ones) are compared by exact file and entered details, not visually. The visual comparison is reported as incomplete whenever any candidate receipt is skipped or has not been processed.
- Foreign-currency support (`#72` / `#73`, merged in `#76` / `#77`) uses an exchange rate and reference date typed in by a person and verified by Finance (`BigInt` half-up conversion, zero external API calls). The official ROSPIN policy for the BNR reference date (and whether Finance edits or rejects an incorrect rate) is not yet confirmed.

Implementation status per flag:

| Flag                       | G0 Default | Phase / Issue              | Status                                                                                                                                                                                             |
| -------------------------- | ---------: | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OCR_ENABLED`              |    `false` | G1 (`#21` / `#23`)         | Local server extraction & inline human review UI implemented behind flag; manual entry is primary in G0                                                                                            |
| `PDF_EXTRACTION_ENABLED`   |    `false` | G1 (`#21` / `#23`)         | Local text and scanned PDF extraction implemented behind flag                                                                                                                                      |
| `DUPLICATE_REVIEW_ENABLED` |    `false` | G1 (`#22` / `#23`)         | Scoped server comparison & manual duplicate review UI implemented behind flag                                                                                                                      |
| `AUTO_REDACTION_ENABLED`   |    `false` | G1 (`#69` / `#70`)         | Local OCR IBAN/CNP detection & irreversible image/flattened-PDF redaction implemented behind flag (fail-closed `E01` fallback); `#25` Track 1 QA addendum passed in `#90`, kept `false` by default |
| `PROJECT_BUDGETS_ENABLED`  |    `false` | G1 (`#18` / `#19` / `#24`) | Additive schema migrated; workflow activation blocked on policy `#36`                                                                                                                              |
| `ADVANCES_ENABLED`         |    `false` | G1 (`#18` / `#20` / `#24`) | Additive schema migrated; workflow activation blocked on policy `#37`                                                                                                                              |
| `XLSX_EXPORT_ENABLED`      |    `false` | G2 (`#28` / `#29` / `#71`) | Scoped multi-sheet XLSX accounting export (with aligned `ExpenseLines` CUI/description/FX columns) implemented behind flag; G0 uses formula-safe CSV                                               |
| `NOTIFICATIONS_ENABLED`    |    `false` | G2 (`#26` / `#27` / `#29`) | Revisions (with retained attachments), checklist, inbox, dashboards & mobile steps behind flag                                                                                                     |

## 3. ROSPIN Policy Clarifications & Deferred Governance (`#33`–`#39`)

Following the December 12, 2026 mentor clarification session ([2026-12-12-mentor-feedback-product-direction.md](decisions/2026-12-12-mentor-feedback-product-direction.md), [ADR-0003](decisions/ADR-0003-roadmap-reconciliation-post-mentor-feedback.md)), the `G0 — Core MVP` milestone is closed (`16/16` closed) and all five reconciled `G1` follow-up issues (`#69`–`#73`, via PRs `#75`–`#79`) are now merged on `main`, while default startup still keeps all G1/G2 feature flags `false`:

- **`#33` (`BP-01`, Closed — `RESOLVED_FOR_HACKATHON`):** Mentors confirmed no official ROSPIN PDF template exists and a simple clean generated PDF is acceptable. Merged PRs `#78` (`#71`) and `#77` (`#73`) replaced the provisional G0 banner with the clean hackathon `DEC-YYYY-NNNNNN` PDF (`v1-rospin-hackathon`, `Asociația Romanian Space Initiative · CIF/CUI 45667935`, 3-column signature block, and updated PDF registry copy). Formal signature order and gapless accounting series remain deferred post-hackathon.
- **`#34` (`BP-02`, Closed — `RESOLVED_FOR_HACKATHON`):** Proposed `ADMIN` oversight model accepted; conservative `AC-3` (universal no-self-approval) and `AC-4` (strict `FINANCIAR`-only full IBAN; `ADMIN` sees masked IBAN only) remain active unchanged.
- **`#38` (`BP-06`, Closed — `RESOLVED_FOR_HACKATHON`):** Confirmed legal name **`Asociația Romanian Space Initiative`**, **`CIF/CUI 45667935`**, and equal minor reimbursement eligibility (keeping `<16` account-creation consent `E04` separate). Merged PRs `#78` (`#71`) and `#77` (`#73`) now display the official legal name and CUI across the upload reminder, verification checklist, PDF registry, and rendered PDFs.
- **`#35` (`BP-03`, Open — `BLOCKED_POLICY — PRODUCTION`, `Deferred / Post-Hackathon` milestone):** Automatic sensitive-data masking for hackathon delivery is now implemented and merged in `#69` (`#75`) and `#70` (`#79`) behind `AUTO_REDACTION_ENABLED=false` (with fail-closed `E01` fallback). Production PII retention, full sensitive-data taxonomy, and production verification SLA remain open under `BLOCKED_POLICY`; while `#70` passed its `#25` Track 1 security & acceptance gate addendum in PR `#90` ([G1-gate-report.md](qa-reports/G1-gate-report.md)), `AUTO_REDACTION_ENABLED` remains `false` by default in G0 and `docker-compose.demo.yml`.
- **`#39` (`BP-07`, Open — `DEFERRED_ASSUMPTIONS`, `Deferred / Post-Hackathon` milestone):** Reclassified as non-blocking team defaults (`PAID` filtered by `paidAt` in `Europe/Bucharest`, IBAN omitted, formula-safe CSV/XLSX, conservative rejection matrix) with additive `ExpenseLines` export alignment implemented in `#28` (`G2`) and `#71` (`#78`); official external-accountant date/column/IBAN/matrix sign-off remains deferred.
- **`#36` (`BP-04`) & `#37` (`BP-05`, Open — `BLOCKED_POLICY`, `G1` deferred `P2`):** Hard-cap overspend blocking and multi-tranche advances were eliminated, while budget administration/periods/reservation rules (`#36`) and gross-vs-net final-payment/return semantics (`#37`) remain required before enabling `PROJECT_BUDGETS_ENABLED` or `ADVANCES_ENABLED`.

## 4. Remaining Non-Blocking Technical Follow-Ups

Cross-module G0 integration items (`ExpenseService` storage wiring for draft deletion, physical seeded demo attachment files, `Europe/Bucharest` client export month default, and `/storage/` `.gitignore` anchoring) were resolved in the G0 closeout PR (`#2`). The remaining non-blocking items are tracked for maintainer/G1–G2 follow-up:

1. **Playwright real-browser E2E suite:** Playwright is not installed in the locked `package.json`. Accessibility, RO/EN catalog parity, `360px` CSS rules, SSR/RSC IBAN anti-leak, and API/PostgreSQL acceptance gates are covered in Vitest (`tests/unit/ui/**`, `tests/acceptance/**`, `tests/security/**`); headless browser viewport automation remains a future follow-up.
2. **SSR `<html lang>` on `/en/*`:** Initial server HTML renders `<html lang="ro">` with an inner `<div lang="en">`, and `LocaleProvider` synchronizes `document.documentElement.lang = 'en'` on hydration.
