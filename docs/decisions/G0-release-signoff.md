# G0 Release Gate Sign-Off & Epic Closeout (`#2`)

- **Epic:** `#2` — `[EPIC] G0 — Core MVP (Official PDF & V1 Release Gate)`
- **Date:** `2026-12-12`
- **Repository:** `2006Adrian/ROSPIN-Deconturi-DNF`
- **Baseline `main` SHA:** `1ff4f61` (all G0 sub-issues `#6`–`#17` merged & closed)
- **Feature Flags Profile:** All G1/G2 flags `false` (`OCR_ENABLED`, `PDF_EXTRACTION_ENABLED`, `DUPLICATE_REVIEW_ENABLED`, `PROJECT_BUDGETS_ENABLED`, `ADVANCES_ENABLED`, `XLSX_EXPORT_ENABLED`, `NOTIFICATIONS_ENABLED`)

---

## 1. Completed G0 Sub-Issues (`#6`–`#17`)

| Issue           | Scope                                                                                                                                         | Owner             | Status          |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | --------------- |
| `#6` (`G0-01`)  | Common ROSPIN model, Prisma schema, versioned migrations, idempotent seed, Docker Compose                                                     | `dev1`            | Closed (`Done`) |
| `#7` (`G0-02`)  | Demo cookie sessions, RBAC, E15 branch scope, E08 CSRF, E07 DTOs & privacy boundaries                                                         | `dev1`            | Closed (`Done`) |
| `#8` (`G0-03`)  | Expense & ExpenseLine CRUD, E09 partial drafts, submission validation, integer money                                                          | `dev2`            | Closed (`Done`) |
| `#9` (`G0-04`)  | Workflow state machine, rejection/resubmission, optimistic locking, E11 hook DI, atomic `AuditLog`                                            | `dev2`            | Closed (`Done`) |
| `#10` (`G0-05`) | Attachment upload/download, `LocalDiskStorageProvider` outside `public/`, E01 classification & redaction                                      | `dev3`            | Closed (`Done`) |
| `#11` (`G0-06`) | Numbered PDF registry (`DEC-YYYY-NNNNNN`), `PRE_PAYMENT`/`FINAL`/`VOIDED`, bundled Noto Sans Romanian fonts (`E12`)                           | `dev3`            | Closed (`Done`) |
| `#12` (`G0-07`) | Monthly CSV export filtered by `paidAt` (`Europe/Bucharest`), IBAN omitted, formula-injection protection                                      | `dev3`            | Closed (`Done`) |
| `#13` (`G0-08`) | Volunteer UI (`Intră ca…`, dashboard, draft/expense form, attachments, submission)                                                            | `dev4`            | Closed (`Done`) |
| `#14` (`G0-09`) | Coordinator & Finance UI (inbox, approvals, reject modal, verify/pay, PDF registry, CSV export)                                               | `dev4`            | Closed (`Done`) |
| `#15` (`G0-10`) | RO/EN localization (`messages/{ro,en}.json`), `360px` responsive layout, keyboard a11y, Admin oversight & switcher                            | `dev4`            | Closed (`Done`) |
| `#16` (`G0-11`) | Clean-machine `README.md`, 5-min demo & 15-min handover (`docs/demo-guide.md`), license inventory (`docs/licenses.md`), `docs/limitations.md` | `dev4`            | Closed (`Done`) |
| `#17` (`G0-12`) | Protected independent acceptance & security/privacy suites + `docs/qa-reports/G0-gate-report.md`                                              | `QA/orchestrator` | Closed (`Done`) |

---

## 2. Mandatory Official Release Gate (`[PDF]` p. 8, `AGENTS.md` §18.2)

- **AC-1 (`45.50 + 104.50 = 150.00 RON`, `15000` minor units):** Verified (`tests/acceptance/g0-acceptance.test.ts`).
- **AC-2 (Approve → Verify → Numbered PDF → Pay → FINAL PDF → Monthly CSV):** Verified (`tests/acceptance/g0-acceptance.test.ts`, `tests/integration/reporting/**`).
- **AC-3 (No self-approval in UI RO/EN + direct `curl` with CSRF → `403 SELF_APPROVAL_FORBIDDEN`):** Verified (`tests/acceptance/g0-acceptance.test.ts` + live `next start` Bash & PowerShell `curl`).
- **AC-4 (Full IBAN strictly `FINANCIAR` in scope; absent across JSON, non-vacuous SSR/HTML, redacted PDF, CSV, console logs, `AuditLog`, errors, and restricted receipts):** Verified (`tests/security/g0-security-privacy.test.ts`).
- **Clean-Volume Docker Compose Startup (`docker compose up --build`):** Verified via GitHub Actions `Docker Compose startup smoke test`.
- **Supply Chain & Guards (`E16`):** MIT `LICENSE`, `.env.example`, zero `prisma db push`, zero secrets, `550` locked packages + bundled `OFL-1.1` font license verified via `npm run check:guards` and `npm run check:licenses`.

---

## 3. Cross-Module G0 Closeout Fixes Resolved in This PR

1. **Wired `localDiskStorageProvider` into `ExpenseService` (`src/modules/expenses/expense.service.ts`):** `DELETE /api/expenses/:id` on a `DRAFT` with attachments now atomically removes DB rows and deletes original + redacted files post-commit, while an unwired `new ExpenseService()` still fails closed with `409 CONFLICT` (`EXPENSE_HAS_ATTACHMENTS`).
2. **Physical seeded demo attachment fixtures (`prisma/seed.ts`):** `runSeed()` idempotently provisions minimal valid PNG & PDF bytes to `ATTACHMENTS_STORAGE_DIR/objects/demo-fixtures/{standard-receipt-001.png,restricted-invoice-002.pdf}` with matching `sizeBytes` and `sha256`, so pre-seeded attachments download immediately (`HTTP 200`) on clean Docker or local start.
3. **Bucharest timezone for client export month default (`src/components/expense-detail/staff-domain.ts`):** `getDefaultExportMonth()` now formats in `Europe/Bucharest`, matching server-side CSV export filtering near month-end midnight.
4. **Anchored `/storage/` in `.gitignore`:** Prevents `src/infrastructure/storage/*` from being matched by root runtime storage ignore rules.
5. **Defensive storage & auth-cache polish (`src/infrastructure/storage/local-disk-storage.provider.ts`, `src/components/volunteer/DemoLoginView.tsx`):** Updated `stagingMinAgeMs` JSDoc (`default 300000`), guarded self-heal `rename()` against concurrent `finalize()` `ENOENT`, and cleared `defaultStaffApiClient` cache on `DemoLoginView` sign-in.

---

## 4. Open Non-Blocking Mentor Policy Clarifications (`BLOCKED_POLICY`)

At the time of the initial G0 sign-off (`1ff4f61`), these five G0 policy questions remained open for ROSPIN mentor sign-off (`Technical Errata` §21), with G0 operating on documented safe technical defaults until written clarification was recorded in `docs/decisions/`:

- `#33` (`BP-01`): Official PDF template, numbering, IBAN inclusion, signature requirements (default: provisional `DEC-YYYY-NNNNNN`, separate full/redacted PDFs).
- `#34` (`BP-02`): `ADMIN` vs strict `FINANCIAR`-only IBAN & no-self-approval (default: conservative strict `FINANCIAR`-only full IBAN and universal anti-self-approval).
- `#35` (`BP-03`): Sensitive attachment classification & redaction workflow (default: fail-closed E01 rules).
- `#38` (`BP-06`): Official ROSPIN CUI wording & minor demo expectations (default: placeholder CUI reminder + E04 under-16 synthetic consent check).
- `#39` (`BP-07`): Accounting export reference date, columns & rejection matrix (default: `PAID` by `paidAt` in `Europe/Bucharest`, IBAN omitted, formula-safe CSV).

### Post-Mentor-Feedback Milestone Closeout Addendum (`2026-12-12`)

Following the December 12, 2026 ROSPIN mentor clarification session ([2026-12-12-mentor-feedback-product-direction.md](2026-12-12-mentor-feedback-product-direction.md), [ADR-0003](ADR-0003-roadmap-reconciliation-post-mentor-feedback.md)):

- **Closed for hackathon (`RESOLVED_FOR_HACKATHON`):** `#33` (`BP-01`), `#34` (`BP-02`), and `#38` (`BP-06`). Follow-up hackathon PDF, official fiscal copy (`Asociația Romanian Space Initiative`, `CIF/CUI 45667935`), and 8-project catalog updates are tracked in `G1 — Optional Extensions` (`#69`, `#71`, `#73`).
- **Moved to `Deferred / Post-Hackathon` milestone (`phase:G0` removed):**
  - `#35` (`BP-03`): Hackathon automatic IBAN/CNP masking is unblocked and tracked in `G1` (`#69`, `#70`, `#23`, `#25`); remaining production PII retention/taxonomy/SLA governance stays open under `BLOCKED_POLICY`.
  - `#39` (`BP-07`): Reclassified to non-blocking deferred accounting assumptions (`question`, `deferred`), with hackathon export alignment tracked in `#71` (`G1`) and `#28` (`G2`).
- **Milestone Status:** **`G0 — Core MVP`** (milestone `#1`) is formally **closed** (`16/16` issues closed, `0` open).

_(Optional maintainer CI follow-up requiring `workflow` GitHub token scope: add `npx vitest run tests/acceptance tests/security` to `verify` and `docker compose exec -T app node scripts/smoke-pdf-fonts.mjs` to `docker-smoke` in `.github/workflows/ci.yml`.)_

---

## 5. Next Milestone Readiness

Upon maintainer review and merge of this closeout PR (`Closes #2`), **G0 Core MVP** is formally complete and **G1** (`#18`–`#25`, gated by `BP-04` `#36` and `BP-05` `#37` for financial extensions) is unlocked per `AGENTS.md` §18.2.
