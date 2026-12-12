# Mentor Feedback & Product Direction Reconciliation (2026-12-12)

- **Date:** `2026-12-12`
- **Source:** Clarification session with Maria Podea and the ROSPIN mentors (December 12, 2026) + shared official ROSPIN Google Form (`https://docs.google.com/forms/d/1gRAXJWJd29kJokZpeuaRJAB-O1XUdMkfa00agRoQMoM/edit`)
- **Repository:** `2006Adrian/ROSPIN-Deconturi-DNF` (baseline commit `5b32fbd`)
- **Status:** Active — reconciles hackathon scope, priorities, and GitHub backlog without modifying the official ROSPIN specification PDF (`docs/ROSPIN 3.docx.pdf`)
- **Privacy Notice:** Strictly zero private phone numbers, personal contacts, real CNPs/IBANs, or ROSPIN donation IBANs are recorded in this document.

---

## Authority & Attribution Rules

Per `AGENTS.md` §1, every statement below is explicitly categorized so team technical defaults and tentative mentor remarks are never misrepresented as authoritative ROSPIN policy:

- **`[OFFICIAL_PDF]`** — Mandatory requirements and acceptance criteria from `docs/ROSPIN 3.docx.pdf` (pp. 1–8). Cannot be weakened.
- **`[CONFIRMED_MENTOR]`** — Direct statements confirmed by Maria Podea and the ROSPIN mentors on December 12, 2026 (within PDF bounds).
- **`[TENTATIVE_MENTOR]`** — Informal/personal mentor ideas or tentative suggestions (not authoritative overrides of the written specification).
- **`[TEAM_DEFAULT]`** — Engineering/product defaults proposed by the team (including P0/P1/P2 priorities and conservative security/accounting fallbacks).
- **`[DEFERRED_UNRESOLVED]`** — Policies explicitly unconfirmed on December 12, deferred from hackathon scope or gated before production/flag activation.

---

## 1. Revised Product Vision & Central Demo Flow

### Core Product Direction
- **`[CONFIRMED_MENTOR]` Automate bureaucracy, not financial accounting:** The application's primary purpose is to reduce the amount of information volunteers must extract and type manually. Mentors explicitly do **not** want a sophisticated automated accounting system and advised against overcomplicating the product given the limited hackathon duration.
- **`[CONFIRMED_MENTOR]` Human financial authority:** Coordinators and Finance retain human decision-making control over approvals, rejections, budget exceptions, and payments.
- **`[TEAM_DEFAULT]` Central Product Narrative & Demo Flow:** While local OCR is formally optional in `[OFFICIAL_PDF]` p. 7 §6, it becomes central to the volunteer user experience and 5-minute demo **without** weakening `AC-1`–`AC-4` or manual fallback:
  1. Volunteer photographs or uploads a receipt/invoice.
  2. Local OCR (`tesseract.js` / `@hyzyla/pdfium`) automatically extracts relevant information (`#21`).
  3. The application pre-fills an **editable** expense form (`#23`).
  4. Volunteer reviews and corrects any incorrectly extracted fields (`#23`).
  5. Volunteer submits the expense (`#8`, `#9`).
  6. The appropriate branch coordinator reviews (seeing redacted copies where sensitive data was masked, `#70`) and approves or rejects with a mandatory reason (`#9`, `#14`).
  7. Finance (`FINANCIAR`, full IBAN access per `AC-4`) verifies the expense and records payment manually (`#9`, `#14`).
  8. The application generates the numbered reimbursement PDF, supports accounting CSV/XLSX reporting, and archives historical revisions (`#11`, `#12`, `#27`, `#28`, `#71`).

---

## 2. Strict Decision Classification Matrix

| Topic | Confirmed Mentor Statements (`[CONFIRMED_MENTOR]`) | Tentative Mentor Suggestions (`[TENTATIVE_MENTOR]`) | Official PDF Requirements (`[OFFICIAL_PDF]`) | Team Technical Defaults (`[TEAM_DEFAULT]`) | Deferred / Unresolved Policies (`[DEFERRED_UNRESOLVED]`) | Affected Issues |
|---|---|---|---|---|---|---|
| **Product Direction & Scope** | Reduce manual volunteer entry; automate bureaucracy, not financial decisions; avoid hackathon overcomplication | — | MVP + 5-min demo + `AC-1`–`AC-4` (`pp. 3, 8`); local OCR optional (`p. 7`) | Elevate OCR-first upload-to-prefill flow to central P0 demo experience; manual entry always works | Post-hackathon accounting ERP features | `#3`, `#5`, `#21`, `#23`, `#32` |
| **Google Form & Projects** | Shared current Google Form fields & 8 active ROSPIN project options | — | Multiple expense lines, attachments, auto-calculated totals (`p. 7`), `AC-1` (`p. 8`) | Additively expand project catalog + add optional `supplierCui`/`description`; retain legacy G0 project codes; keep 10 MiB max upload (not 100 MB); preserve multi-line model | Second accounting workflow for already-paid (`Plătită`) organizational expenses | `#69`, `#71`, `#72`, `#73` |
| **BP-01: Official PDF (`#33`)** | No official PDF template exists; Google Form is used today; simple clean PDF accepted; no sophisticated formal accounting layout expected | — | Numbered "Decont de cheltuieli" PDF for signing and archive (`p. 7`), `AC-4` IBAN privacy (`p. 8`) | Keep DB sequence (`DEC-YYYY-NNNNNN`), `PRE_PAYMENT`/`FINAL`/`VOIDED` (`E05`), role-based IBAN masking, clean 3-column signature block, remove provisional banner (`v1-rospin-hackathon`) | Formal signature order, gapless accounting numbering, signed-PDF IBAN exceptions | `#33` (Closed), `#11`, `#14`, `#71`, `#73` |
| **BP-02: `ADMIN` Permissions (`#34`)** | Proposed `ADMIN` oversight model is acceptable | Maria personally noted `ADMIN` IBAN visibility might be useful, while acknowledging written spec restricts full IBAN to `FINANCIAR` | `ADMIN: tot` (`p. 4`) vs `AC-3` no self-approval & `AC-4` full IBAN strictly `FINANCIAR` (`p. 8`) | Preserve conservative RBAC: `ADMIN` gets oversight/audit read with masked IBAN only (unless also scoped `FINANCIAR`), no self-approval bypass, no workflow bypass, strict branch scope; zero test weakening | Any future formal ROSPIN amendment to `AC-4` | `#34` (Closed), `#7`, `#9`, `#14`, `#17`, `#31` |
| **BP-03: Sensitive Attachments (`#35`)** | Branch-scoped coordinator routing confirmed (e.g. Bucharest -> Bucharest coordinator); **app should perform sensitive info masking automatically** rather than manual redaction | — | Minimization/masking (`p. 3`); private authorized route (`p. 7`); coordinator approves before Finance (`pp. 7–8`) | Reuse local OCR/PDFium bounding boxes for IBAN/CNP detection + **irreversible** pixel/flattened-PDF redaction (strip text/metadata); fail closed (`403`/`409`) on error; originals `FINANCIAR`-only; keep `E01` safeguards until verified; 0 detections never proves document safe | Retention policy, complete PII taxonomy, production verification guarantees | `#35` (Open — Prod `BLOCKED_POLICY`), `#10`, `#21`, `#23`, `#69`, `#70`, `#31` |
| **BP-04: Project Budgets (`#36`)** | Budget decisions stay with coordinators; coordinator may reject with reason on overspend; do not automate budget decisions or overcomplicate | — | Optional project budget with remaining amount (`p. 7 §6`) | Eliminate strict-cap hard-block (`409 BUDGET_EXCEEDED`) & auto-reject; prioritize simple allocated/spent/remaining visibility at `P2` + optional non-blocking warning; keep `#18` DB tables safely; keep `PROJECT_BUDGETS_ENABLED=false` | Who creates/edits allocations, exact budget periods, cross-branch rules, accounting reservation timing | `#36` (Open `BLOCKED_POLICY`), `#19`, `#24`, `#25`, `#69` |
| **BP-05: Advances (`#37`)** | App manages bureaucracy, not real money transfers; advance transferred externally; simple flow = advance + final payment (max 2 transactions); no multi-tranche | — | Optional advance (`p. 7 §6`) | Eliminate banking integration, multi-tranche, and complex settlement; keep single advance + final payment concept at `P2`; keep `#18` schema safely; keep `ADVANCES_ENABLED=false` | Gross vs net interpretation of `"final payment"` / `"plata integrală"`, unused advance returns, settlement deadlines, overpayment accounting | `#37` (Open `BLOCKED_POLICY`), `#20`, `#24`, `#25` |
| **BP-06: Fiscal Info & Minors (`#38`)** | Minors submit reimbursements under same conditions as adults (no extra restrictions); legal name **`Asociația Romanian Space Initiative`**, **`CIF/CUI 45667935`** | — | `<16` parental consent for account creation (`p. 3`), 15yo/17yo seed users (`p. 4`), name + CUI reminder beside docs (`p. 7`) | Display `Asociația Romanian Space Initiative` and `CIF/CUI 45667935` in RO/EN reminder + PDF; preserve separate `E04` `<16` account rule; keep synthetic volunteer data/IBANs; never include ROSPIN donation IBAN | — | `#38` (Closed), `#6`, `#13`, `#15`, `#71`, `#73` |
| **BP-07: Exports & Rejections (`#39`)** | Google Form confirms collected fields; manual coordinator rejection authority confirmed | — | CSV or XLSX by project & month (`p. 7`); reject from `SUBMITTED`/`APPROVED`/`VERIFIED`; `AC-2`/`AC-4` (`p. 8`) | Reclassify from `BLOCKED_POLICY` to non-blocking defaults: Coordinator rejects `SUBMITTED`, Finance rejects `APPROVED`/`VERIFIED` (mandatory reason); export `PAID` by `paidAt` (`Europe/Bucharest`); omit IBAN by default; align XLSX `ExpenseLines` columns | Official accounting reference date, summary vs line-level format, exact accounting columns, FINANCIAR full-IBAN export rule, complete rejection matrix | `#39` (Open — Reclassified), `#9`, `#12`, `#28`, `#71` |
| **Foreign Currency & BNR** | Official form collects `RON`, `EUR`, `Other` | Reimbursement should probably be recorded in RON using BNR exchange rate | Integer minor units (`p. 7`) | Lightweight workflow (`P1`): preserve `originalCurrency`, `originalAmountMinor`, explicit `exchangeRateMicros`, explicit `exchangeRateDate`, `exchangeRateSource`, compute deterministic RON `BigInt`, require human/Finance verification, keep history immutable, zero external BNR API dependency, keep RON workflow always functional | Exact BNR reference date policy (doc date vs prior business day vs submit date vs pay date); Finance rate-edit vs reject rule | `#69`, `#71`, `#72`, `#73`, `#25` |
| **Priorities (`P0`/`P1`/`P2`)** | — *(Mentors did NOT formally assign P0/P1/P2 tiers)* | — | Mandatory `AC-1`–`AC-4` (`p. 8`) | Team-proposed P0 (G0 + OCR-first demo + PDF/CUI/projects), P1 (auto-masking, duplicates, currency, OCR reliability), P2 (simplified budgets/advances) | Future post-hackathon roadmap | `#3`–`#5`, `#18`–`#32`, `#69`–`#73` |

---

## 3. Official ROSPIN Google Form Field-by-Field Evaluation

Evaluated against `prisma/schema.prisma` and `src/` on commit `5b32fbd` (`[OFFICIAL_PDF]` multi-line reimbursement model preserved):

| Google Form Field | Existing Support on `main` (`5b32fbd`) | Reconciled Decision & Action |
|---|---|---|
| **Full name** | `User.name` (`Common Model`, `p. 4`) | **Preserved** (`User` + DTO `authorName`). |
| **Month** | Derived server-side via `paidAt` (`Europe/Bucharest`) in exports (`#12`, `#28`) and `ExpenseLine.date` | **Preserved** (`ExpenseLine.date` + `paidAt` reporting default in `#39`). |
| **Registration type (`Plătită` vs `Decont`)** | Only reimbursement (`Decont`) implemented in MVP (`Expense`) | **Deferred:** Do NOT introduce a second organizational-expense accounting workflow in MVP without explicit scope approval. |
| **Document type (`Invoice` / `Fiscal receipt`)** | `DocumentType`: `FISCAL_RECEIPT`, `INVOICE`, `RECEIPT` | **Preserved** (supports both Google Form types plus `[PDF]` p. 7 `Chitanță`). |
| **Document date** | `ExpenseLine.date` | **Preserved** across `ExpenseLine`, OCR, PDF, XLSX. |
| **Document series and number** | `ExpenseLine.documentNumber` (and OCR `SERIES_RE` extracts series + number combined) | **Preserved** (`documentNumber` stores series + number cleanly). |
| **Supplier name and CIF/CUI** | `ExpenseLine.supplier` exists; supplier `CIF/CUI` missing on `ExpenseLine` (`ocr.ts` only had `beneficiaryCui`) | **Added (nullable):** `ExpenseLine.supplierCui` + optional OCR suggestion (`#69`, `#70`, `#72`, `#71`, `#73`). |
| **Short description** | Missing on `ExpenseLine` | **Added (nullable):** `ExpenseLine.description` with strict `E06` free-text IBAN guard (`#69`, `#72`, `#71`, `#73`). |
| **Currency (`RON`, `EUR`, `Other`) & Amount** | `ExpenseLine.amountMinor` & `Expense.totalMinor` (RON minor units) | **Preserved + Extended:** Keep RON minor units authoritative; add nullable foreign-currency fields + deterministic `BigInt` conversion (`#69`, `#72`, `#71`, `#73`). |
| **Project (`8` options)** | Static 3 codes (`ROSDC`, `MASTERCLASS`, `ROSPIN_ACADEMY`) + `Project` table (`#18`) | **Expanded additively:** Add `ROSPIN-SAT-1`, `FAST Expo`, `Admin/HQ`, `RIVER Rover`, `ROSPIN School`, `Filiala Cluj-Napoca`, `Other` while keeping `ROSDC`, `MASTERCLASS`, `ROSPIN_ACADEMY` intact (`#69`, `#73`). |
| **Supporting document upload (`100 MB`)** | Multi-attachment per line, `MAX_UPLOAD_SIZE_BYTES = 10485760` (`10 MiB`) | **Preserved multi-line uploads & `10 MiB` bound** (do NOT copy 100 MB limit). |
| **Reimbursement IBAN (not mandatory on form)** | `Expense.iban` nullable in `DRAFT`, required on `submit` (`E09`, `AC-4`) | **Preserved** (`[OFFICIAL_PDF]` p. 7 requires IBAN on reimbursement submission; `E09` keeps `DRAFT` partial and `AC-4` strict). |

---

## 4. Policy Blocker Disposition (`#33`–`#39`, `#19`, `#20`)

| Issue | Disposition (2026-12-12) | `BLOCKED_POLICY` Retained? | Rationale |
|---|---|---|---|
| `#33` (`BP-01`) | **Closed (`RESOLVED_FOR_HACKATHON`)** | No (Removed) | Mentors confirmed no official PDF template exists and a simple clean PDF is accepted; deferred signature order/gapless series are non-blocking. |
| `#34` (`BP-02`) | **Closed (`RESOLVED_FOR_HACKATHON`)** | No (Removed) | Mentors accepted proposed `ADMIN` oversight model; conservative `AC-3`/`AC-4` rules preserved unchanged. |
| `#38` (`BP-06`) | **Closed (`RESOLVED_FOR_HACKATHON`)** | No (Removed) | Legal name (`Asociația Romanian Space Initiative`), `CIF/CUI` (`45667935`), and equal minor reimbursement rules confirmed. |
| `#39` (`BP-07`) | **Open (`DEFERRED_ASSUMPTIONS`; moved to `Deferred / Post-Hackathon` milestone)** | No (Removed -> `question`, `deferred`) | Remaining export date/column/IBAN/matrix questions were unconfirmed on Dec 12 and are now classified as non-blocking team defaults / deferred accounting decisions; moved out of `G0 — Core MVP` (`phase:G0` removed) so G0 closes cleanly (`16/16`). |
| `#35` (`BP-03`) | **Open (`BLOCKED_POLICY — PRODUCTION`; moved to `Deferred / Post-Hackathon` milestone)** | **Yes (Production only)** | Hackathon automatic masking is unblocked (`#70`), but production retention policy, full PII taxonomy, and production SLA remain unconfirmed; moved out of `G0 — Core MVP` (`phase:G0` removed) so G0 closes cleanly (`16/16`). |
| `#36` (`BP-04`) | **Open (`BLOCKED_POLICY`)** | **Yes** | Overspend hard-block eliminated, but budget creator roles, exact periods, cross-branch rules, and reservation timing remain unconfirmed (`PROJECT_BUDGETS_ENABLED=false`). |
| `#37` (`BP-05`) | **Open (`BLOCKED_POLICY`)** | **Yes** | Multi-tranche eliminated, but gross-vs-net `"final payment"`, return procedures, deadlines, and overpayment accounting remain unconfirmed (`ADVANCES_ENABLED=false`). |
| `#19` (`G1-02`) | **Open (Simplified P2)** | **Yes** | Hard caps/auto-reject removed; simplified visibility remains behind `PROJECT_BUDGETS_ENABLED=false` pending `#36`. |
| `#20` (`G1-03`) | **Open (Simplified P2)** | **Yes** | Multi-tranche/banking/surplus-return complexity removed; single-advance tracking remains behind `ADVANCES_ENABLED=false` pending `#37`. |

---

## 5. Non-Negotiable Engineering Invariants Preserved

All engineering quality, security, and governance constraints remain strictly binding across every follow-up issue (`#69`–`#73`, `#21`–`#32`):
- Official ROSPIN specification (`docs/ROSPIN 3.docx.pdf`) untouched and authoritative.
- Common platform model (`Branch`, `User`, `UserRole`, `AuditLog`, `PointTransaction`, 9 exact roles) preserved unchanged.
- `AC-1`–`AC-4` acceptance criteria and protected `tests/acceptance/**` & `tests/security/**` suites unweakened.
- Server-side RBAC, `E15` branch scoping, strict anti-self-approval (`403 SELF_APPROVAL_FORBIDDEN`), `E08` CSRF, `E07` single DTO boundary & full IBAN confidentiality (`FINANCIAR` only).
- Private attachment storage outside `public/`, magic-byte/size validation, `Cache-Control: private, no-store`, and fail-closed `E01` defaults.
- Atomic same-transaction `AuditLog` (`E14`), optimistic locking (`version`), integer minor units for RON (`amountMinor`, `totalMinor`), deterministic rounding without `float`.
- Versioned Prisma SQL migrations (`prisma migrate deploy`, never `prisma db push`), real PostgreSQL integration tests, RO/EN external localization, `360px` mobile responsiveness, one-command `docker compose up --build`, MIT `LICENSE`, license/secret guards (`E16`), and synthetic demo data only.

---

## 6. Cross-References
- Governance & execution plan addendum: [`ADR-0003-roadmap-reconciliation-post-mentor-feedback.md`](./ADR-0003-roadmap-reconciliation-post-mentor-feedback.md)
- New scoped issues: `#69` (`G1-09`), `#70` (`G1-10`), `#71` (`G1-11`), `#72` (`G1-12`), `#73` (`G1-13`)
- Reconciled open epics/issues: `#3`–`#5`, `#18`–`#32`, `#35`–`#37`, `#39`
- Reconciled closed issues: `#6`, `#7`, `#9`–`#15`, `#33`, `#34`, `#38`
