# ADR-0003 — Post-Mentor-Feedback Roadmap & Architecture Reconciliation

- **Date:** `2026-12-12`
- **Status:** Accepted — Governance & Backlog Reconciliation
- **Authoritative Source:** [`2026-12-12-mentor-feedback-product-direction.md`](./2026-12-12-mentor-feedback-product-direction.md)
- **Baseline Audited:** `main` @ `5b32fbd` (`0` open PRs)
- **Protected Historical Baselines Referenced (Unmodified):**
  - `docs/ROSPIN 3.docx.pdf` (Official ROSPIN specification — immutable)
  - `docs/ROSPIN_Deconturi_Plan_V1.md` (`V1`)
  - `docs/ROSPIN_Deconturi_Plan_V2_Addendum.md` (`V2`)
  - `docs/ROSPIN_Deconturi_Technical_Errata.md` (`Technical Errata`)

> **Governance Rule:** Because `V1`, `V2`, and `Technical Errata` are protected historical baselines in this repository (`AGENTS.md` §3, §5.1), this ADR formally records targeted supersessions and priority adjustments without silently rewriting those historical documents.

---

## 1. Real Repository Implementation Audit (`main` @ `5b32fbd`)

| Phase / Issue | Real State on `main` (`5b32fbd`) | Merged PRs | Remaining Work / Gate |
|---|---|---|---|
| **G0 Core MVP (`#2`, `#6`–`#17`, `#33`, `#34`, `#38`)** | **Complete, QA Signed Off & Milestone Closed (`16/16`)** (`docs/decisions/G0-release-signoff.md`, `docs/qa-reports/G0-gate-report.md`; deferred `#35`/`#39` moved to `Deferred / Post-Hackathon`) | `#40`–`#50`, `#52`, `#55` | Keep `AC-1`–`AC-4` & privacy tests green; reconcile copy/PDF/projects via `#69`, `#71`, `#73`. |
| **`#18` (`G1-01` Schema & Flags)** | **Code Merged** (`ADR-0001`, PG `E02`/`E03` constraints, `ReceiptExtraction`, `AttachmentPerceptualHash`, `DuplicateReview`) | `#51` (`557a56e`) | `#25` QA verification; additive extension in `#69` (`ADR-0004`). |
| **`#21` (`G1-04` Local OCR)** | **Baseline Merged** (`src/modules/ocr/**`, `tesseract.js` `ron`/`eng` + `@hyzyla/pdfium`, word `bbox` & char boxes, 40 fixtures) | `#56` (`c85ffb6`) | Docker smoke test (`E13`) in CI/QA (`#25`), mobile reliability, PII bbox reuse (`#70`), optional CUI/FX hints. |
| **`#22` (`G1-05` Duplicate Review)** | **Code Merged** (`src/modules/duplicates/**`, SHA-256 + normalized metadata + perceptual hash) | `#57` (`671f677`) | Independent `#25` Track 1 Gate D2 verification before enabling flag. |
| **`#23` (`G1-06` Receipt Review UI)** | **Initial Modal Merged** (`OcrReview.tsx`, `DuplicateReviewPanel.tsx`) | `#59` (`f2a790b`) | **UX Upgrade (`P0`):** streamline from multi-step modal to `upload -> auto-OCR -> editable pre-fill` + auto-redaction UX (`#70`). |
| **`#19`, `#20`, `#24` (Budgets & Advances)** | **Not Implemented** (`0` service/API/UI files; `#18` DB tables exist safely) | None | Simplified & deprioritized to **`P2` (`deferred`)**; flags stay `false` pending `#36`/`#37`. |
| **`#26`–`#30` (`G2-01`–`G2-05`)** | **Code Merged** (revisions + retention `ADR-0002`, checklist, notifications, `xlsx@0.20.3`, KPI UI, `/api/health`, `/api/ready`, backup/restore) | `#58`, `#65`–`#68` | Minor `#71`/`#72` alignment + `#31` independent G2 QA gate (`G2-06`). |
| **`#32` (`G3-01` Handover)** | **Initial G0 Baseline Merged** (`README.md`, `docs/handover.md`, `docs/limitations.md`) | `#63` (`5b32fbd`) | Update docs/demo script to OCR-first narrative, resolved/deferred policies & clean-machine verification after P0/P1 land. |
| **`#69`–`#73` (Dec 12 Reconciliation)** | **Newly Scoped Open Issues** | None | Core execution focus before final freeze (`#69` -> `#70`/`#71`/`#72`/`#73` -> `#23` -> `#25`/`#31` -> `#32`). |

### Specific G0 Baseline Gaps Identified on `main`
1. `messages/{ro,en}.json` & `RospinCuiReminder.tsx` still render placeholder text (`"Asociația ROSPIN"` and `"[CUI oficial ROSPIN — în așteptarea confirmării mentorilor, ref. #38]"`); `tests/unit/ui/volunteer/volunteer-ssr-privacy.test.ts:180` asserts `'Asociația ROSPIN'`.
2. `src/modules/reporting/pdf/pdf-renderer.ts` still prints the yellow `"ATENȚIE — ȘABLON PROVIZORIU ... (#33 / BP-01)"` box (`PROVISIONAL_TEMPLATE_VERSION = 'v0-provisional-bp01'`).
3. `src/shared/contracts/projects.ts` only contains `ROSDC`, `MASTERCLASS`, `ROSPIN_ACADEMY`; protected QA tests (`tests/acceptance/g0-acceptance.test.ts:743`, `tests/security/g0-security-privacy.test.ts:713,951`) submit `ROSPIN_ACADEMY`, so existing codes must stay valid alongside the 8 Google Form projects.

---

## 2. Explicitly Superseded Baseline Passages

| Baseline Document & Section | Original Baseline Statement | Reconciled Rule (2026-12-12) | Tag |
|---|---|---|---|
| `V1 §1`, `V2 §§4, 14.4, 16` | OCR treated purely as secondary post-MVP extension / optional afterthought in 5-min demo | `G0` (`AC-1`–`AC-4`) remains mandatory, **and** OCR-first volunteer pre-fill becomes central `P0` product narrative and primary demo flow (`#21`, `#23`) | `[CONFIRMED_MENTOR]` + `[TEAM_DEFAULT]` |
| `V1 §1`, `Technical Errata §21` (`BP-01` / `#33`) | PDF template blocked/provisional waiting for separate official ROSPIN template | No official template exists; simple clean generated PDF (`v1-rospin-hackathon`) with `DEC-YYYY-NNNNNN` sequence, role-based IBAN masking, and 3-column signature block resolves `#33` for hackathon (`#71`, `#73`) | `[CONFIRMED_MENTOR]` |
| `V1 §4.2`, `Technical Errata §21` (`BP-02` / `#34`) | Conservative `ADMIN` pending mentor response | Oversight model confirmed; Maria's personal IBAN remark noted as tentative; conservative `ADMIN` RBAC (`AC-3` + `AC-4` masked IBAN) stands permanently for hackathon (`#34` closed) | `[CONFIRMED_MENTOR]` + `[TEAM_DEFAULT]` |
| `V2 §12`, `Technical Errata E01` (`BP-03` / `#35`) | Automated attachment PII masking out of scope / speculative; manual Finance redaction only | Automatic IBAN/CNP masking via local OCR/PDFium (`#70`) is now a beneficiary-requested capability (`P1`, fail-closed, irreversible raster/flattened PDF). Conservative `E01` protections remain active as fallback & production governance stays in `#35` | `[CONFIRMED_MENTOR]` |
| `V2 §6`, `Technical Errata §21` (`BP-04` / `#36`) | Strict overspend blocking (`409 BUDGET_EXCEEDED`) and automated budget reservations as `G1` target | Hard-blocks and automated overspend rejections eliminated; simplified allocated/spent/remaining visibility (`#19`, `#24`) deferred to `P2` behind remaining `#36` policies (`PROJECT_BUDGETS_ENABLED=false`) | `[CONFIRMED_MENTOR]` + `[TEAM_DEFAULT]` |
| `V2 §7`, `Technical Errata §21` (`BP-05` / `#37`) | Multi-part advance settlement / complex return state machine (`#20`, `#24`) | Multi-tranche & complex settlement cut; single external advance + final payment tracking (`#20`, `#24`) deferred to `P2` behind `#37` gross-vs-net & return semantics (`ADVANCES_ENABLED=false`) | `[CONFIRMED_MENTOR]` + `[TEAM_DEFAULT]` |
| `V1 §6`, `Technical Errata §21` (`BP-06` / `#38`) | Generic uninvented CUI placeholder; minor reimbursement policy pending | Official `Asociația Romanian Space Initiative` + `CIF/CUI 45667935` confirmed (`#71`, `#73`); equal minor reimbursement eligibility confirmed (`E04` `<16` account rule kept separate) | `[CONFIRMED_MENTOR]` |
| `V1 §5, §8`, `Technical Errata §21` (`BP-07` / `#39`) | Export columns, date, IBAN, and rejection matrix marked `BLOCKED_POLICY` | Unconfirmed details reclassified as non-blocking `[TEAM_DEFAULT]` assumptions / deferred accounting decisions (`#39` no longer `BLOCKED_POLICY`); XLSX columns aligned in `#71` | `[DEFERRED_UNRESOLVED]` + `[TEAM_DEFAULT]` |
| `V1 §1` | Foreign currency expenses excluded from V1 | Lightweight, deterministic `BigInt` foreign-currency-to-RON workflow (`#69`, `#72`, `#73`) added at `P1` with explicit BNR rate/date, zero external API dependency, RON flow independent | `[TENTATIVE_MENTOR]` + `[TEAM_DEFAULT]` |

---

## 3. Revised Team-Proposed Priority Tiers (`[TEAM_DEFAULT]`)

> **Attribution Note:** Priority tiers (`P0`/`P1`/`P2`) below are proposed by the engineering team based on December 12 mentor feedback; they were not formally assigned by ROSPIN mentors.

- **`P0` — Core Product & Demo Critical Path:**
  - Protect closed `G0` gates (`AC-1`–`AC-4`, RBAC, `E15`, `AC-3`, `AC-4`, atomic `AuditLog`, integer RON).
  - `#69` (`G1-09`): Official 8-project catalog + additive form/currency/redaction contract (`ADR-0004`).
  - `#71` (`G1-11`): Clean hackathon PDF (`v1-rospin-hackathon`, `Asociația Romanian Space Initiative`, `CIF/CUI 45667935`) + XLSX/CSV alignment.
  - `#73` (`G1-13`): Official CUI reminder (`45667935`), BP-01 PDF labels, 8 projects, form/currency UI.
  - `#21` (`G1-04`) + `#23` (`G1-06`): OCR reliability, Docker `E13` smoke check, and **streamlined upload -> auto-OCR -> editable pre-fill** volunteer UX.
  - `#25` (`G1-08` Track 1): Independent QA verification of unblocked G1 demo profile.
  - `#32` (`G3-01` / `#5`): Reconciled README, OCR-first 5-min demo guide, clean-machine start, 15-min handover.
- **`P1` — High-Value Automation & Product Maturity:**
  - `#70` (`G1-10`, `BP-03`): Automatic IBAN/CNP detection + irreversible pixel/flattened-PDF redaction (`AUTO_REDACTION_ENABLED`, fail-closed; **may be elevated to `P0`** if needed to safely demonstrate sensitive-attachment coordinator review).
  - `#22` (`G1-05`): Advisory duplicate detection (`DUPLICATE_REVIEW_ENABLED`).
  - `#72` (`G1-12`): Foreign currency (`RON`/`EUR`/`Other`) BNR manual conversion workflow + `supplierCui` / `description`.
  - `#26`–`#31` (`G2`): Independent G2 QA matrix (`#31`) across reconciled profile (`XLSX`, revisions, notifications, `/api/health`, `/api/ready`, backup/restore).
- **`P2` — Simplified Optional Extensions (Deferred / Policy-Gated):**
  - `#19` (`G1-02`): Simplified human-controlled budget visibility (strict caps removed; behind `PROJECT_BUDGETS_ENABLED=false` until `#36`).
  - `#20` (`G1-03`): Simplified single-advance + final-payment tracking (multi-tranche removed; behind `ADVANCES_ENABLED=false` until `#37`).
  - `#24` (`G1-07`): Minimal budget/advance UI (`PROJECT_BUDGETS_ENABLED=false`, `ADVANCES_ENABLED=false`).

---

## 4. Shared Contract Changes Requiring `ADR-0004` + DEV1/Maintainer Approval

All shared schema, migration, Zod, DTO, project catalog, and feature-flag changes are consolidated into **`#69` (`G1-09` / `dev1`)** and MUST be published via `docs/decisions/ADR-0004-*.md` + `docs/api-contract.md` + `docs/domain-contracts/README.md` BEFORE `dev2`/`dev3`/`dev4` merge downstream code:
1. Preserve `ROSDC`, `MASTERCLASS`, `ROSPIN_ACADEMY` inside `G0_DEMO_PROJECTS` while additively adding the 7 missing Google Form projects (`ROSPIN_SAT_1`, `FAST_EXPO`, `ADMIN_HQ`, `RIVER_ROVER`, `ROSPIN_SCHOOL`, `FILIALA_CLUJ_NAPOCA`, `OTHER`) and syncing `prisma/seed.ts`.
2. Add nullable `ExpenseLine` columns (`supplierCui`, `description`, `originalCurrency`, `originalAmountMinor`, `exchangeRateMicros`, `exchangeRateDate`, `exchangeRateSource`, `exchangeRateVerifiedById`, `exchangeRateVerifiedAt`) with coherent PostgreSQL `CHECK` constraints (`prisma migrate dev`/`deploy`).
3. Add `AUTO_OCR_REDACTION` to `AttachmentClassificationSource` + `autoRedactionStatus` + `autoRedactionDetectedKinds` (category codes only, `CHECK` rejecting PII patterns) + `AUTO_REDACTION_ENABLED` flag (default `false`).
4. Add optional `supplierCui`, `detectedCurrency`, `foreignAmountMinor` to `ReceiptExtractionV2` / `ReceiptExtractionSuggestionsSchema`.
5. Keep `MAX_UPLOAD_SIZE_BYTES = 10485760` (`10 MiB`) and `PROJECT_BUDGETS_ENABLED = false`, `ADVANCES_ENABLED = false`.

---

## 5. Prioritized Dependency Graph

```mermaid
flowchart TD
  G0["G0 Closed Baseline (#2, #17)"] --> C1["#69 [G1-09] ADR-0004 Contracts & 8 Projects (dev1, P0)"]
  C1 --> PDF["#71 [G1-11] Clean PDF + XLSX/CSV Align (dev3, P0)"]
  C1 --> FX["#72 [G1-12] Currency BNR + Form Fields (dev2, P1)"]
  C1 --> RED["#70 [G1-10] Auto-Redaction IBAN/CNP (dev3, P1/P0-opt)"]
  C1 --> UIA["#73 [G1-13] CUI 45667935 + Projects + UI Fields (dev4, P0)"]
  FX --> UIA
  UIA --> OCRUX["#23 [G1-06] Streamlined OCR-First Pre-Fill UX (dev4, P0)"]
  RED --> OCRUX
  OCR["#21 [G1-04] OCR Reliability & E13 Smoke (dev3, P0)"] --> OCRUX
  DUP["#22 [G1-05] Duplicate Signals (dev3, P1)"] --> QA1
  PDF --> QA1["#25 [G1-08] Track 1 Independent G1 QA (QA, P0)"]
  OCRUX --> QA1
  RED --> QA1
  FX --> QA1
  QA1 --> QA2["#31 [G2-06] Independent G2 QA Matrix (QA, P1)"]
  QA1 --> DOCS["#32 [G3-01] OCR-First README, Demo & Handover (dev4, P0)"]
  QA2 --> DOCS

  BP4["#36 BP-04 Policy"] -.->|"Disabled until confirmed"| BUD["#19 / #24 Simplified Budgets (P2 Deferred)"]
  BP5["#37 BP-05 Policy"] -.->|"Disabled until confirmed"| ADV["#20 / #24 Single Advance (P2 Deferred)"]
```

---

## 6. Developer Allocation & Strict Merge Order

### Lane Ownership (Zero Overlapping File Edits)
- **`dev1` (Foundation & Contracts):** `#69` (`G1-09` / `ADR-0004`: `prisma/schema.prisma`, `prisma/migrations/**`, `prisma/seed.ts`, `src/shared/**`, `docs/api-contract.md`, `docs/domain-contracts/**`, `.env.example`, `docker-compose.yml`). Also coordinates CI workflow update (`E13` OCR container smoke test).
- **`dev3` (Documents, OCR & Reporting — two strictly disjoint PRs):**
  - PR A (`#71` `G1-11`, `P0`): `src/modules/reporting/pdf/**`, `src/modules/reporting/export/**`, `tests/*/reporting/**`.
  - PR B (`#70` `G1-10` + `#21` reliability, `P1` / `P0-elevatable`): `src/modules/attachments/**`, `src/modules/ocr/**`, `src/app/api/attachments/**`, `tests/*/{attachments,ocr}/**`.
- **`dev2` (Core Backend & Currency):** `#72` (`G1-12`, `P1`): `src/modules/expenses/**`, `src/modules/read-models/**`, `src/app/api/expenses/**` (excluding attachment/document/duplicate subroutes), `tests/*/expenses/**`. Does NOT start `#19`/`#20` unless P0/P1 are complete AND `#36`/`#37` are resolved.
- **`dev4` (Frontend, Localization & Handover — sequential PRs in `dev4` lane):**
  - PR 1 (`#73` `G1-13`, `P0`): `messages/{ro,en}.json`, `RospinCuiReminder.tsx`, `PdfRegistryPanel.tsx`, `ExpenseFormView.tsx` / `ExpenseDetailView.tsx` (CUI `45667935`, 8 projects, optional `supplierCui`/`description`/currency UI), `tests/unit/ui/**`.
  - PR 2 (`#23` `G1-06`, `P0`): `src/components/receipt-review/**`, `src/components/volunteer/**`, `src/lib/client/receipt-review.ts` (streamlined auto-OCR pre-fill + auto-redaction status UX).
  - PR 3 (`#32` `G3-01`, `P0`): `README.md`, `docs/demo-guide.md`, `docs/handover.md`, `docs/limitations.md`, `docs/licenses.md` after `#25` Track 1 & `#31` pass.
- **`QA/orchestrator` (Independent Verification):** `#25` (`G1-08` Track 1) and `#31` (`G2-06`) modifying ONLY `tests/acceptance/**`, `tests/security/**`, `tests/fixtures/qa/**`, `docs/qa-reports/**`.

### Merge Order Waves
1. **Wave 1 (Contract Freeze):** `#69` (`G1-09` / `ADR-0004` + DEV1 & maintainer sign-off).
2. **Wave 2 (Parallel Backend & Reporting):** `#71` (`G1-11` PDF/XLSX), `#72` (`G1-12` currency/form fields), and `#70` (`G1-10` auto-redaction + `#21` OCR reliability).
3. **Wave 3 (Frontend Alignment & OCR-First Demo UX):** `#73` (`G1-13` official CUI/PDF labels/projects/form UI) -> `#23` (`G1-06` streamlined upload -> auto-OCR -> editable pre-fill + masking UX).
4. **Wave 4 (Independent QA & Demo Profile Activation):** `#25` (`G1-08` Track 1, including `E13` Docker OCR smoke + irreversible redaction verification) -> `#31` (`G2-06` full regression matrix). Only after green QA reports may the documented OCR-first demo env profile enable `OCR_ENABLED`, `PDF_EXTRACTION_ENABLED`, `DUPLICATE_REVIEW_ENABLED`, `AUTO_REDACTION_ENABLED`, `XLSX_EXPORT_ENABLED`, `NOTIFICATIONS_ENABLED` — while `PROJECT_BUDGETS_ENABLED` and `ADVANCES_ENABLED` remain `false`.
5. **Wave 5 (Delivery Freeze):** `#32` (`G3-01` clean-machine `README.md` walkthrough, 5-min OCR-first demo, 15-min technical handover) -> close `#5`, `#4`, `#3`.

---

## 7. Simplified & Deferred Scope Register

- **Eliminated:** Automated overspend rejection / strict budget hard-caps (`409 BUDGET_EXCEEDED`), multi-tranche / multi-expense advances, banking/SEPA payment execution, complex PKI eIDAS signature infrastructure, gapless PDF accounting sequence tables, live external BNR API requirement, and `100 MB` upload copying.
- **Deferred (Post-Hackathon or Policy-Gated):**
  - Google Form "Already paid (`Plătită`)" second organizational accounting workflow.
  - Production PII retention schedule, complete PII taxonomy, and production SLA (`#35`).
  - Project budget allocation administration, periods, cross-branch rules, reservation timing (`#36`, `#19`, `#24`).
  - Advance gross-vs-net final payment, unused return workflows, deadlines, overpayment accounting (`#37`, `#20`, `#24`).
  - Export reference date, summary vs line-level granularity, exact accounting columns, FINANCIAR full-IBAN export toggle, formal rejection matrix confirmation (`#39`).
  - Official BNR reference date policy and Finance rate-edit vs reject confirmation (`#72`).

---

## 8. Release Gates & Remaining Implementation Risks

- **Release Gates:** `G0` (`#17` — already green, zero regressions tolerated via `REG-01`/`REG-02`) -> `G1` Track 1 (`#25` — mandatory for OCR-first demo & auto-redaction) -> `G2` (`#31`) -> `G3` (`#32`).
- **Key Risks & Mitigations:**
  1. **OCR + Redaction inside Docker (`E13`):** PDFium/Tesseract worker paths or memory bounds in `node:22-bookworm-slim` could behave differently than host dev. *Mitigation:* Run `#25` Track 1 `E13` smoke test inside the built container before flipping `OCR_ENABLED` / `AUTO_REDACTION_ENABLED`.
  2. **Incomplete PDF Redaction (`#70`):** Drawing black overlays leaves selectable underlying text in PDF streams. *Mitigation:* Enforce rasterize -> pixel blackout -> flattened image-PDF rebuild + strip metadata, verified by stream/PDFium/OCR re-read tests + fail-closed `403`/`409`.
  3. **G0 Test Coupling (`ROSPIN_ACADEMY`, `'Asociația ROSPIN'`, `'v0-provisional-bp01'`):** Updating copy/projects carelessly could break protected tests or unit assertions. *Mitigation:* Retain all 3 legacy G0 codes additively in `G0_DEMO_PROJECTS`; update unit UI/PDF assertions intentionally in `#71`/`#73` without weakening `tests/acceptance/**` or `tests/security/**`.
  4. **Scope Creep into P2 Accounting:** Spending weekend hours on `#19`/`#20`/`#24` starves `#23` OCR-first UX and `#70` auto-redaction. *Mitigation:* Strictly lock `PROJECT_BUDGETS_ENABLED=false` and `ADVANCES_ENABLED=false` and bar P2 coding until P0+P1+QA pass.
