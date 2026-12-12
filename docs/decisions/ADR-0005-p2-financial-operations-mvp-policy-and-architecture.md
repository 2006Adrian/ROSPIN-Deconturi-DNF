# ADR-0005 — P2 Financial Operations: MVP Policy Defaults and Architecture

- **Date:** `2026-12-13`
- **Status:** Proposed — Pending Maintainer (`2006Adrian`) & Cross-Team (`RaresGruia`) Sign-Off
- **Baseline Audited:** `main` @ `c990218` (G0 `#2` closed `16/16`; G1 Track 1 `#25` / PR `#90` merged; open docs/sign-off PRs `#91` & `#92` non-conflicting)
- **Milestone & Issues:** `G4 — Financial Operations (P2)` (Milestone `#6`), Epic `#106`, Governance `#94` (`P2-01`), Contract Freeze `#95` (`P2-02`), Implementation & QA `#19`, `#96`, `#20`, `#97`, `#98`, `#24`, `#99`–`#105`; Policy Gates `#36` (`BP-04`) & `#37` (`BP-05`); Production Validation Follow-Up `#93`
- **Protected Historical Baselines Preserved Unmodified:**
  - `docs/ROSPIN 3.docx.pdf` (`[OFFICIAL_PDF]` — immutable)
  - `docs/ROSPIN_Deconturi_Plan_V1.md` (`V1`)
  - `docs/ROSPIN_Deconturi_Plan_V2_Addendum.md` (`V2`)
  - `docs/ROSPIN_Deconturi_Technical_Errata.md` (`Technical Errata`)
  - `docs/decisions/2026-12-12-mentor-feedback-product-direction.md` (`[CONFIRMED_MENTOR]`)
  - `docs/decisions/ADR-0001-g1-additive-schema.md` through `ADR-0004-mentor-feedback-contracts-schema.md`

---

## 0. Authority Taxonomy & Non-Claims

This ADR establishes documented, reversible `[TEAM_DEFAULT]` operational policies for **synthetic-data MVP development and full-demo verification** of **P2 Financial Operations** (**BP-04 Project Budget Management** and **BP-05 Advance Management**).

Every policy in this document is strictly categorized and **must never be misrepresented**:

- **`[OFFICIAL_PDF]`** — Mandatory requirements and acceptance criteria from `docs/ROSPIN 3.docx.pdf` (pp. 1–8). Immutable.
- **`[CONFIRMED_MENTOR]`** — Direct clarifications confirmed by Maria Podea and the ROSPIN mentors on December 12, 2026 (`docs/decisions/2026-12-12-mentor-feedback-product-direction.md`).
- **`[TEAM_DEFAULT]`** — Documented, reversible engineering and product defaults adopted by the engineering team for synthetic-data MVP implementation where ROSPIN has not specified exact policies. **NOT** official ROSPIN policy.
- **`[PRODUCTION_VALIDATION_REQUIRED]`** — Unconfirmed organizational, accounting, privacy, or legal questions tracked in `#35`, `#39`, and `#93` that **must** receive written ROSPIN sign-off before handling real volunteer data or production deployment.

> **Guiding Principle (`[CONFIRMED_MENTOR]`):** **Automate bureaucracy, calculations, visibility, documentation, and internal controls. Preserve human financial authority.**
>
> **Explicit Non-Claims:** Nothing in this ADR or in Milestone `G4` claims statutory accounting certification, GDPR compliance certification, legal compliance guarantees, banking execution readiness, or official ROSPIN policy adoption.

---

## 1. Targeted Supersession of `ADR-0003` (Synthetic-Data MVP Scope Only)

`ADR-0003` deferred `#19`, `#20`, and `#24` to `P2` and locked `PROJECT_BUDGETS_ENABLED=false` and `ADVANCES_ENABLED=false` pending `#36`/`#37` during the initial hackathon critical path. Because Track 1 (`#25` / PR `#90` at `c990218`) is complete and the team has remaining development capacity with parallel subagents, this ADR supersedes **only** those synthetic-MVP deferral holds as follows:

| Item                                               | Previous `ADR-0003` State                                                                                                    | Reconciled `ADR-0005` State (Synthetic MVP / G4)                                                                                                                                   | Preserved Unchanged                                                                                            |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `#36` (`BP-04` Budgets)                            | `BLOCKED_POLICY` blocking all implementation                                                                                 | Resolved for **synthetic-data MVP** via `TEAM_DEFAULT` §3 below once this ADR PR merges; production sign-off split into `#93`                                                      | Dec 12 elimination of strict hard caps (`409 BUDGET_EXCEEDED`) and automated overspend rejections              |
| `#37` (`BP-05` Advances)                           | `BLOCKED_POLICY` blocking all implementation                                                                                 | Resolved for **synthetic-data MVP** via `TEAM_DEFAULT` §4 below once this ADR PR merges; production sign-off split into `#93`                                                      | Dec 12 elimination of banking APIs, real transfers, and multi-tranche advances                                 |
| `#19`, `#20`, `#24`                                | Deferred indefinitely                                                                                                        | Scheduled into `G4 — Financial Operations (P2)` (`#19` `P2-03`, `#20` `P2-05`, `#24` `P2-08`) + decomposed parallel issues `#95`–`#105`                                            | Decoupled `G0`–`G3` baselines; `AC-1`–`AC-4` unweakened                                                        |
| Feature-flag defaults                              | `PROJECT_BUDGETS_ENABLED=false`, `ADVANCES_ENABLED=false` in `.env.example`, `docker-compose.yml`, `docker-compose.demo.yml` | **Default-off flags preserved in baseline & demo profiles;** enabled ONLY in a new documented `docker-compose.full-demo.yml` profile in Wave 5 (`#105`) after Wave 4 QA gates pass | Baseline `docker compose up --build` (`G0`) and `docker-compose.demo.yml` (`OCR-first`) stay safe & reversible |
| `#35` (`BP-03` Prod PII) & `#39` (`BP-07` Exports) | Open in Milestone `#5` (`Deferred / Post-Hackathon`)                                                                         | **Untouched & preserved open** — NOT bypassed by `ADR-0005`                                                                                                                        | Production PII retention/taxonomy (`#35`) and official accountant sign-off (`#39`)                             |

---

## 2. Policy Research & Design Rationale

The P2 design draws upon two clearly separated reference layers: (A) Romanian legal/accounting context applicable to nonprofit volunteer expenses, and (B) international nonprofit internal-control frameworks and mature ERP patterns used strictly as **non-binding software design references**.

### 2.1 Romanian Statutory & Regulatory Context (Contextual Basis Only)

1. **Law no. 78/2014 on Volunteering (art. 15, as amended by Law no. 175/2016):** Establishes that the host organization may cover volunteer food, accommodation, transport, and other activity-related expenses within allocated budgets (explicitly cited in `[OFFICIAL_PDF]` p. 6). Reimbursements and advances under this module strictly cover substantiated operational costs, never remuneration for volunteer work.
2. **Government Ordinance (OG) no. 26/2000 on Associations and Foundations & Accounting Law no. 82/1991:** Establish legal accountability for nonprofit associations' asset stewardship, double-entry accounting obligations, revenue/expenditure tracking, and documentary substantiation — reinforcing why our system preserves immutable `AuditLog` trails, integer precision, gross expenditure retention, and explicit external transfer confirmations rather than undocumented net overrides.
3. **OMFP no. 2634/2015 on Financial-Accounting Documents:** Regulates standard Romanian forms including _Ordin de deplasare (delegație)_ (14-5-4 / 14-5-4/a), _Dispoziție de plată/încasare către casierie_ (14-4-4), and _Decont de cheltuieli_ (14-4-5) for recording advances, additional reimbursements, and unspent cash returns. Crucially, unlike public-sector **Decree no. 209/1976** (which imposed a rigid 3–4 day settlement rule and daily penalties on public institutions), OMFP no. 2634/2015 does **not** mandate a single universal statutory settlement deadline for private NGOs — deadlines are set through internal NGO policies. This justifies modeling `ADVANCE_DEFAULT_SETTLEMENT_DAYS=30` as a configurable `TEAM_DEFAULT` with persisted per-advance `settlementDueDate` rather than an invented statutory penalty rule. _(Note for `#93` production validation: prolonged unclosed balances in statutory account `542` carry ANAF fiscal reclassification risk, and physical cash disbursements are subject to Law no. 70/2015 daily ceilings.)_
4. **OMFP no. 3103/2017 on Nonprofit Accounting Regulations:** Governs nonprofit financial reporting in Romania (effective 2018), separating asset/cash movements from recognized operational expenses. This directly supports separating our reporting perspectives (§6): gross justified expenditure (`Expense.totalMinor` / `paidAt`) is never conflated or summed with cash advance disbursements (`FinancialMovement` / `transactionDate`).

### 2.2 International Nonprofit Controls & ERP Design References (Non-Binding)

1. **Charity Commission CC8 (_Internal financial controls for charities_) & National Council of Nonprofits (_Internal Controls for Nonprofits_):** Emphasize strict segregation of duties (no single person initiates, approves, issues, and reconciles a disbursement), authorization trails for budget changes, regular budget-vs-actual monitoring, and compensating visibility controls in lean volunteer organizations. This motivates enforcing `AC-3` anti-self-approval across every advance/settlement action, requiring `reason` + `authorizationRef` on budget modifications, keeping `ADMIN` read-only on financial execution, and adopting `WARN_ONLY` overspend visibility with auditable justifications.
2. **Odoo Analytic Budget Management:** Separates _Planned/Allocated_ budgets from _Committed_ obligations and _Achieved_ actual expenditure across project/analytic dimensions, inspiring our disjoint `R` (committed/reserved), `S` (finalized expenditure), and `A` (unsettled advances) buckets over `BudgetEntry`.
3. **ERPNext / Frappe HR (_Employee Advance_ & _Expense Claim_):** Models the advance as a distinct pre-expenditure receivable/balance separate from the gross expense claim, settles the linked claim against the advance to derive net payable (`E > A`) or return due (`A > E`), and preserves gross expense accounting without double counting.
4. **UNDP POPP (_Project Cash Advances_):** Models single-activity operational cash advances with a **30-day** post-issuance accountability window, explicit overdue monitoring, and warning/assurance checks on unclosed balances without automated statutory penalties.

---

## 3. BP-04 — Project Budget Management (`#36`, `[TEAM_DEFAULT]`)

### 3.1 Authorization Matrix

- **Scoped `FINANCIAR`:** Creates and modifies `ProjectBudget` allocations within authorized `E15` branch scope. Creation and modification strictly require a non-empty `reason` (`E06` IBAN-free checked) and support an optional `authorizationRef` (e.g., internal board/budget reference ID).
- **`ADMIN`:** Holds authorized oversight read access across budgets and ledger entries (masked IBAN invariant preserved), and does **NOT** automatically acquire financial execution permissions (cannot create/modify budgets, approve, issue, or settle).
- **`COORDONATOR_FILIALA`:** Views budgets, consolidated rollups, pre-approval impacts, and ledger entries strictly within authorized `E15` branch scope; cannot create/modify allocations.
- **`VOLUNTAR`:** Cannot inspect branch budget ledgers or other volunteers' financial figures (`403`/`404`). Volunteers receive non-identifying workflow behavior (missing budgets or branch overspends never reveal colleagues' expenses).
- **Existing Guarantees:** Preserves the 9 official ROSPIN roles, `E15` branch scoping (`User.branch` never grants access), and `AC-3` anti-self-approval (`403 SELF_APPROVAL_FORBIDDEN`).

### 3.2 Budget Periods, National Consolidation & Allocation Binding

- Budgets are configured per `(projectId, branch, inclusive [periodStart, periodEnd])` (`DATE` columns).
- Preserves PostgreSQL `E02` constraint `ProjectBudget_no_overlapping_periods` (`EXCLUDE USING gist`) and `ProjectBudget_period_valid` (`periodStart <= periodEnd`). Mutation transactions lock the parent `Project` row (`SELECT id FROM "Project" WHERE id = $1 FOR UPDATE`) before inserting or resizing a `ProjectBudget`, guaranteeing deterministic `409 BUDGET_PERIOD_OVERLAP` instead of deadlocks (`ADR-0001`).
- **National / Multi-Branch Projects:** Read endpoints compute consolidated multi-branch totals aggregated exclusively across authorized branch `ProjectBudget` allocations in the viewer's scope. **Never** invent or allocate against a synthetic "shared national funding pool".
- **Missing Budgets:** Represented explicitly as `status: 'NOT_CONFIGURED'` (never `0 RON` available). Missing budgets **must never** block ordinary expense reimbursement workflows or advance creation.
- **Deterministic Assignment & Immutability:** `Expense.budgetId` / `Advance.budgetId` is bound at the **first successful reservation** using the active inclusive period covering the authoritative operational reference date (for advances: approval date in `Europe/Bucharest`; for ordinary expenses without linked advance: earliest valid `ExpenseLine.date` falling inside an active period, or `submittedAt` / approval date in `Europe/Bucharest` if lines span/precede). Once bound, historical allocation references are immutable: subsequent transitions (`VERIFIED`, `REJECTED`, `PAID`, `ISSUED`, `SETTLED`) post compensating `BudgetEntry` rows against that **exact** `budgetId` and never silently migrate commitments to another period, even after `periodEnd` expires.

### 3.3 Integer Financial Model (`B - R - S - A`)

Reuses the append-only `BudgetEntry` ledger (never `UPDATE` or `DELETE` historical entries; corrections are compensating entries). Let:

- `B` = `ProjectBudget.limitMinor` (allocated budget)
- `R` = `SUM(reservedDeltaMinor)` (active commitments & reservations)
- `S` = `SUM(spentDeltaMinor)` (finalized justified expenditure)
- `A` = `SUM(advanceDeltaMinor)` (issued and unsettled advances)

$$\text{availableMinor} = B - R - S - A$$

All arithmetic uses integer minor units (bani) with `BigInt` overflow validation against PostgreSQL `INT4` bounds (`MAX_LINE_AMOUNT_MINOR = 1,000,000,000`, `MAX_EXPENSE_TOTAL_MINOR = 2,000,000,000`). `availableMinor` is an operational management metric, **not** a bank account balance or statutory general-ledger balance.

### 3.4 Ordinary Expense Transitions (No Linked Advance, `PROJECT_BUDGETS_ENABLED=true`)

- `DRAFT` / `SUBMITTED`: no reservation (`R` unchanged).
- `APPROVED`: reserve `Expense.totalMinor` (`reservedDeltaMinor = +E`, bind `Expense.budgetId` if configured) using deterministic idempotency key `expense:${id}:v${expenseContentVersion}:approve:reserve`. Retries or resubmissions after rejection MUST NEVER reserve the same expense twice (`SELECT`/idempotency check ensures net `R` equals `E` once per active approval).
- `VERIFIED`: maintain reservation (`R` unchanged).
- `REJECTED` (from `APPROVED` or `VERIFIED`): release active reservation (`reservedDeltaMinor = -E`) against the bound `budgetId`. Rejecting from `SUBMITTED` creates zero ledger entries.
- `PAID`: convert active reservation into finalized expenditure (`reservedDeltaMinor = -E`, `spentDeltaMinor = +E`, net effect on `availableMinor = 0`).

### 3.5 Overspending & Allocation Reduction Policy (`WARN_ONLY`)

- **`WARN_ONLY` Policy:** Never automatically reject an expense or advance due to budget overspending (`409 BUDGET_EXCEEDED` is **not** used in synthetic MVP).
- **Pre-Approval Impact & Auditable Justification:** Before coordinator approval (`POST /api/expenses/:id/approve` or `POST /api/advances/:id/approve`), `GET /api/budgets/impact` previews current `B/R/S/A`, `availableMinor`, utilization %, crossed thresholds, and projected post-operation `availableMinor`. When an operation causes projected `availableMinor < 0` (or deepens negative availability), approval requires a non-empty, `E06`-checked `overspendJustification` persisted on the entity and recorded in `AuditLog` (`409 OVERSPEND_JUSTIFICATION_REQUIRED` if missing; NEVER auto-rejected!).
- **Honest Negative Balances & Thresholds:** Negative `availableMinor` is valid and displayed honestly (never clamped to `0`). Default configurable warning thresholds (`BUDGET_WARNING_THRESHOLDS`): **`80%`, `90%`, `100%`**.
- **Downward Allocation Changes:** Reducing `limitMinor` below current `R + S + A` is permitted for scoped `FINANCIAR` ONLY with an explicit non-empty `reason` and explicit warning acknowledgement (`confirmBelowCommitments: true`; otherwise `409 ALLOCATION_REDUCTION_REASON_REQUIRED`), appended to `BudgetAllocationEvent` + `AuditLog` without silently rewriting historical commitments.

---

## 4. BP-05 — Advance Management (`#37`, `[TEAM_DEFAULT]`)

### 4.1 State Machine & Roles

Preserves the existing `AdvanceStatus` state machine (`Advance` model — strictly separate from `ExpenseStatus`):

$$\text{DRAFT} \rightarrow \text{SUBMITTED} \rightarrow \text{APPROVED} \rightarrow \text{ISSUED} \rightarrow \text{SETTLED}$$

Supporting authorized rejection before issuance (`SUBMITTED -> REJECTED`, `APPROVED -> REJECTED` with mandatory `E06`-checked `rejectionReason`) and author correction & re-submission (`REJECTED -> SUBMITTED`, requiring renewed approval):

- **`VOLUNTAR`:** Creates, edits (`DRAFT`/`REJECTED`), and submits/resubmits own advances within `E15` branch scope.
- **`COORDONATOR_FILIALA`:** Approves or rejects (`SUBMITTED`) within authorized `E15` branch scope.
- **`FINANCIAR`:** Can reject (`APPROVED` before issuance), records external issuance (`APPROVED -> ISSUED`), extends deadlines, and confirms final reconciliation (`SETTLED` / Scenario 4 full return) within `E15` scope.
- **`ADMIN`:** Read-only oversight; cannot approve, reject, issue, extend deadlines, or settle.
- **Strict `AC-3` Guarantee:** `actorId !== authorId` enforced before role/state checks on `approve`, `reject`, `issue`, `extend-deadline`, and settlement/full-return -> `403 SELF_APPROVAL_FORBIDDEN` (UI + DB CHECK + API).
- **Single Immutable Issuance:** Default to one issuance per advance; `issuedMinor` MUST equal `requestedMinor` (`409 ADVANCE_ISSUED_AMOUNT_MISMATCH`). Amount changes before issuance require rejection/correction/re-approval. Once `ISSUED`, `issuedMinor`, `issuedAt`, `issuedTransactionDate`, and `issuedReference` are immutable. Zero payment execution APIs.

### 4.2 Deadlines, Overdue Tracking & Notifications

- **Default Settlement Deadline:** `ADVANCE_DEFAULT_SETTLEMENT_DAYS=30` calendar days from `issuedTransactionDate` (explicitly configurable `TEAM_DEFAULT`, NOT a statutory Romanian rule).
- **Persisted Due Date:** `Advance.settlementDueDate` (`DATE`) is calculated and persisted at `ISSUED` so future configuration changes never silently mutate existing advances.
- **Extensions:** Scoped `FINANCIAR` (`actorId !== authorId`) can extend `settlementDueDate` (`newDueDate > currentDueDate`) with a mandatory `E06`-checked `reason`, appending an immutable `AdvanceDeadlineExtension` row + atomic `AuditLog`.
- **Derived `OVERDUE` Indicator:** Computed dynamically (`status === 'ISSUED' && currentBucharestDate > settlementDueDate`) — **never** a terminal enum state; overdue advances remain active and settleable.
- **Idempotent Alerts & Overdue Warnings:** `advance-deadline-scanner` emits deduplicated notifications before due date (`7` & `3` days `TEAM_DEFAULT`: `ADVANCE_DEADLINE_UPCOMING`), on due date (`ADVANCE_DEADLINE_DUE`), and after due date (`ADVANCE_OVERDUE`) keyed by `(recipientId, eventKey)`. Outstanding & overdue advances remain visible in the scoped register. Existing overdue advances trigger a **`WARN_ONLY`** warning on new volunteer advance requests — never automatic rejection or financial penalties.

### 4.3 Advance Association (`E03`)

Preserves all PostgreSQL `E03` invariants:

- Maximum 1 active advance per expense (`AdvanceSettlement_one_active_per_expense`) and 1 active expense per advance (`AdvanceSettlement_one_active_per_advance`).
- Linking requires `Advance.status === 'ISSUED'`, matching `(authorId, project, branch)` (`409 SCOPE_MISMATCH`), and `Expense.status IN ('DRAFT', 'REJECTED')`.
- Unlink/relink allowed ONLY while `Expense.status IN ('DRAFT', 'REJECTED')` and `AdvanceSettlement.settledAt IS NULL`. Logical unlink sets `unlinkedAt`; settled links are immutable; zero physical deletion of history. `ExpenseService` prevents changing `Expense.project` while actively linked (`409 ADVANCE_ALREADY_LINKED`) and maps `ON DELETE RESTRICT` draft deletion with settlement history to `409 EXPENSE_HAS_ADVANCE_HISTORY`.

### 4.4 Settlement Semantics & Scenario 4 Schema Design

Let $A = \text{issuedMinor}$ and $E = \text{expense.totalMinor}$:

$$\text{dueToVolunteerMinor} = \max(E - A, 0) \qquad \text{dueToOrganizationMinor} = \max(A - E, 0)$$

`Expense.totalMinor` ALWAYS remains the **gross** justified expenditure ($E$) — never overwritten by the net reimbursement amount. All four scenarios are mandatory:

1. **Scenario 1 (`A = 500`, `E = 650`):** Reimburse `150 RON` (`dueToVolunteerMinor = 15000`, `dueToOrganizationMinor = 0`). Requires transfer confirmation; records `FinancialMovement` (`ADVANCE_ADDITIONAL_REIMBURSEMENT`, `15000`).
2. **Scenario 2 (`A = 500`, `E = 500`):** Zero difference (`0`, `0`). Requires explicit zero-difference reconciliation confirmation without creating any fake `FinancialMovement` row.
3. **Scenario 3 (`A = 500`, `E = 350`):** Volunteer returns `150 RON` (`0`, `15000`). Requires return transfer confirmation; sets `returnRecordedAt` and records `FinancialMovement` (`ADVANCE_SURPLUS_RETURN`, `15000`).
4. **Scenario 4 (`A = 500`, activity cancelled):** Volunteer returns all `500 RON` **without creating any fictitious `Expense` or artificial `0 RON` receipt**. Because the existing G1 `AdvanceSettlement` schema defined `expenseId TEXT NOT NULL` and `justifiedMinor > 0`, `P2-02` (`#95`) implements a safe, additive PostgreSQL constraint design:
   - Add enum `AdvanceSettlementMode = EXPENSE_RECONCILIATION | FULL_RETURN_WITHOUT_EXPENSE` (default `EXPENSE_RECONCILIATION`).
   - Alter `AdvanceSettlement.expenseId` to nullable ONLY when `mode = 'FULL_RETURN_WITHOUT_EXPENSE'`, enforced by `CHECK AdvanceSettlement_mode_expense_coherent`:
     `("mode" = 'EXPENSE_RECONCILIATION' AND "expenseId" IS NOT NULL) OR ("mode" = 'FULL_RETURN_WITHOUT_EXPENSE' AND "expenseId" IS NULL AND "unlinkedAt" IS NULL)`.
   - Preserve `AdvanceSettlement_one_active_per_advance` (`UNIQUE ("advanceId") WHERE "unlinkedAt" IS NULL`) and refine `AdvanceSettlement_one_active_per_expense` (`UNIQUE ("expenseId") WHERE "unlinkedAt" IS NULL AND "expenseId" IS NOT NULL`) so E03 guarantees remain 100% intact.
   - Update `AdvanceSettlement_settled_snapshot` `CHECK` to enforce coherent arithmetic in BOTH modes (`EXPENSE_RECONCILIATION` requires `expenseVersion >= 1`, `justifiedMinor > 0`; `FULL_RETURN_WITHOUT_EXPENSE` requires `expenseVersion IS NULL`, `justifiedMinor = 0`, `dueToVolunteerMinor = 0`, `dueToOrganizationMinor = issuedMinor`, `returnRecordedAt IS NOT NULL`, `reconciliationConfirmedById IS NOT NULL`).
   - Refuses Scenario 4 (`POST /api/advances/:id/full-return`) if the advance still has an active linked expense (`409 ADVANCE_FULL_RETURN_BLOCKED_BY_LINKED_EXPENSE`).

### 4.5 Transfer Confirmations & `PAID` Contract

Every external monetary movement (`ADVANCE_ISSUED`, `ADVANCE_ADDITIONAL_REIMBURSEMENT`, `ADVANCE_SURPLUS_RETURN`, `ADVANCE_FULL_RETURN`) persists an immutable `FinancialMovement` row capturing integer `amountMinor > 0`, actual external `transactionDate`, server `recordedAt`, `E06`-checked `reference`, confirming actor `confirmedById`, and `idempotencyKey`. Full IBANs remain strictly hidden outside authorized `FINANCIAR` contexts.

An `Expense` actively linked to an `ISSUED` advance **cannot** reach `PAID` without `settlementConfirmation` (`409 SETTLEMENT_CONFIRMATION_REQUIRED`). In this context, `PAID` signifies that the reimbursement lifecycle is **financially reconciled** (not necessarily that an additional outgoing payment occurred). `POST /api/expenses/:id/pay` preserves backward-compatible `{ version }` for ordinary expenses and accepts optional `{ version, settlementConfirmation: { transactionDate?, reference?, note? } }` (`PayExpenseInputSchema` in `P2-02` / `docs/api-contract.md`).

---

## 5. Combined Budget–Advance Integration & Edge-Case Matrix

### 5.1 Mandatory Combined Transitions (Both Flags ON)

Executed atomically via injected `WorkflowHook`s (`P2_WORKFLOW_HOOK_ORDER`: `advanceSettlement: 100`, `budgetAccounting: 110`; G0 `WorkflowService` MUST NEVER import P2 modules per `E11`):

1. **Advance `APPROVED`:** Increase `R` by `requestedMinor` (bind `Advance.budgetId` if configured).
2. **Advance `ISSUED`:** Decrease `R` by `issuedMinor` and increase `A` by `issuedMinor`.
3. **Advance `REJECTED` before issuance (`APPROVED -> REJECTED`):** Release `R` (`-requestedMinor`).
4. **Linked Expense `APPROVED`:** Reserve **only** $\max(E - A, 0)$ (`+max(E - A, 0)` to `R`; do NOT re-reserve `A`!).
5. **Linked Expense `REJECTED` (from `APPROVED`/`VERIFIED`):** Release **only** its additional reservation (`-max(E - A, 0)` from `R`; keep `A` untouched).
6. **Final Settlement (`Expense -> PAID`):** Atomically remove `A` (`-A` from `A`), release additional reservation (`-max(E - A, 0)` from `R`), add gross `E` to `S` (`+E` to `S`), persist `AdvanceSettlement` snapshot, `FinancialMovement` (if $E \ne A$), `Advance -> SETTLED`, and `AuditLog`.
7. **Scenario 4 Full Return (`POST /api/advances/:id/full-return`):** Remove `A` (`-A` from `A`) ONLY after authorized return confirmation (`S` unchanged, `R` unchanged).

**Canonical Proof (`Budget = 1,000`, `Advance = 300`, `Expense = 450`):**

- After Advance `ISSUED`: `A = 300, R = 0, S = 0, available = 700`
- After Expense `APPROVED`: `A = 300, R = 150, S = 0, available = 550`
- After Settlement (`PAID`): `A = 0, R = 0, S = 450, available = 550`

### 5.2 Deterministic Edge-Case Policy Table

| Edge Case                                               | Deterministic Behavior (`[TEAM_DEFAULT]`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Advance & Expense spanning different budget periods** | Binding is immutable at first reservation (`Advance.budgetId` set on advance approval). When an expense links an `ISSUED` advance with a non-null `budgetId`, the linked settlement and any net additional reservation (`max(E - A, 0)`) bind to **that same `Advance.budgetId`** so `A`, `R`, and `S` settle cleanly against one budget without cross-period ledger leakage (`A` cannot be cleared from Period 1 while `S` hits Period 2). If `Advance.budgetId` was `NULL` (`NOT_CONFIGURED`), `Expense` checks its own matching period if configured or stays `NOT_CONFIGURED`. |
| **Missing budget (`NOT_CONFIGURED`)**                   | Operations proceed normally; `budgetId` stays `NULL`; zero `BudgetEntry` rows written; UI/API display `NOT_CONFIGURED` honestly.                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| **Rejected & resubmitted expenses**                     | Rejecting from `APPROVED`/`VERIFIED` writes a single compensating `RELEASE` (`-E` or `-max(E-A,0)`) tied to the approval version. Resubmission does not reserve; subsequent re-approval writes a fresh `RESERVE` keyed to the new `expenseContentVersion` + transition sequence — never double-counting.                                                                                                                                                                                                                                                                           |
| **Relinking an advance**                                | Allowed only while `Expense.status IN ('DRAFT','REJECTED')` and unsettled (`settledAt IS NULL`). Because `DRAFT`/`REJECTED` expenses hold zero active budget reservation (`R = 0`), relinking creates zero ledger distortion.                                                                                                                                                                                                                                                                                                                                                      |
| **Period expiration (`today > periodEnd`)**             | Existing bound expenses and `ISSUED` advances **stay attached** to their historical `budgetId` and settle normally against it — never silently migrated to a newer period.                                                                                                                                                                                                                                                                                                                                                                                                         |
| **Concurrent approvals**                                | Canonical lock ordering (`Project -> ProjectBudget -> Advance -> Expense`) + optimistic `version` check (`WHERE id AND version AND status`). Only 1 succeeds; losers get `409 CONFLICT` with zero duplicate ledger entries.                                                                                                                                                                                                                                                                                                                                                        |
| **Concurrent settlements**                              | Row lock (`Advance -> Expense`) + `E03` partial unique constraints + `WHERE status = 'VERIFIED'` / `WHERE status = 'ISSUED'`. Concurrent `pay` + `pay` or `pay` + `full-return` lets strictly 1 win; losers get `409`.                                                                                                                                                                                                                                                                                                                                                             |
| **Duplicate requests & retries**                        | Every `BudgetEntry` and `FinancialMovement` carries a deterministic `idempotencyKey`; optimistic locking (`version`) rejects stale mutation replays cleanly (`409`).                                                                                                                                                                                                                                                                                                                                                                                                               |
| **Audit failure**                                       | All financial mutations, `BudgetEntry`, `FinancialMovement`, `AdvanceSettlement`, and `AuditLog` execute in ONE `prisma.$transaction`; any `AuditLog` failure (`scrubAuditDetails` or DB error) rolls back the entire transaction atomically (`E14`).                                                                                                                                                                                                                                                                                                                              |
| **Existing historical financial records**               | `P2-12` (`#102`) executes an idempotent dry-run/apply backfill ONLY after `P2-07` stabilizes, reconciling pre-existing `APPROVED`/`VERIFIED`/`PAID` expenses against configured periods while leaving unconfigured historical rows as `NOT_CONFIGURED`.                                                                                                                                                                                                                                                                                                                            |
| **Feature-flag changes on populated DB**                | Fail-closed: if `ADVANCES_ENABLED=false` while an `Expense` has an active unsettled `AdvanceSettlement`, `POST /api/expenses/:id/pay` refuses with `409 ADVANCE_SETTLEMENT_ACTIVE_WHILE_FLAG_DISABLED`. `P2-12` provides pre-switch safety diagnostics detecting open `ISSUED` advances or active commitments so flags are never toggled blindly on live obligations.                                                                                                                                                                                                              |

No external side effects (HTTP requests, email, filesystem writes, PDF rendering) are permitted inside any database transaction (`docs/AGENTS.md` §8.3).

---

## 6. Reporting, Exports & PDF Architecture (`#100` / `P2-10`)

- **Preserve G0/G2 Exports:** `GET /api/reports/export` keeps CSV (`paidAt` in `Europe/Bucharest`, formula-injection neutralized, IBAN omitted) as default and leaves G0/G2 output unchanged when P2 flags are `false`.
- **Three Distinct Reporting Perspectives (Zero Double Counting):**
  1. **Gross Justified Expenditure (`Expenses`, `ExpenseLines`):** Filtered by `paidAt` (`PAID` expenses), always reporting gross `Expense.totalMinor` (`paidToVolunteerRon` column shown separately for clarity).
  2. **Actual Recorded External Financial Movements (`Advances`, `Settlements`, `FinancialMovements`):** Filtered by `transactionDate` (`ADVANCE_ISSUED`, `ADVANCE_ADDITIONAL_REIMBURSEMENT`, `ADVANCE_SURPLUS_RETURN`, `ADVANCE_FULL_RETURN`); Scenario 2 (`E == A`) appears in `Settlements` as reconciled `0` without fabricating a transfer row.
  3. **Budget Allocations, Commitments & Availability (`Budgets`, `BudgetLedger`):** Snapshot of `B`, `R`, `S`, `A`, `availableMinor`, plus append-only `BudgetEntry` audit rows.
- **Extended PDF Architecture (`bytea`, Noto Sans `ă â î ș ț Ș Ț`, `ADV-YYYY-NNNNNN`):**
  - Adds Advance Request PDF, Advance Issuance Confirmation PDF, Gross Expense + Advance Reconciliation Breakdown on Expense PDF, and Final Settlement Record PDF (covering Scenarios 1–4).
  - Preserves `full` (`FINANCIAR`-only) vs `redacted` byte separation (`AC-4`), DB sequence numbering, immutable revision re-downloads, and explicit notice that generated PDFs are internal operational documents, **not** legally certified statutory accounting documents.

---

## 7. Feature-Flag Rules & Mandatory 4-Combination QA Matrix

All four combinations of financial feature flags **must** pass PostgreSQL integration & security verification in Wave 4 (`#103`, `#104`) before Wave 5 (`#105`) creates the opt-in `docker-compose.full-demo.yml` profile:

1. `PROJECT_BUDGETS_ENABLED=false`, `ADVANCES_ENABLED=false` (Baseline G0–G3 intact)
2. `PROJECT_BUDGETS_ENABLED=true`, `ADVANCES_ENABLED=false` (Budgets ON, Advances OFF)
3. `PROJECT_BUDGETS_ENABLED=false`, `ADVANCES_ENABLED=true` (Budgets OFF, Advances ON)
4. `PROJECT_BUDGETS_ENABLED=true`, `ADVANCES_ENABLED=true` (Full Combined Financial Operations)

`PROJECT_BUDGETS_ENABLED` and `ADVANCES_ENABLED` remain **`false` by default** across `getFeatureFlags({})`, `.env.example`, `docker-compose.yml`, and `docker-compose.demo.yml`.

---

## 8. Explicit Exclusions (Out of Scope for P2 MVP)

- Banking or payment execution APIs (SEPA, Open Banking, instant transfers)
- Real money transfers or cash-register custody integration
- Multi-tranche advances or 1-advance-to-many-expenses settlements
- Automated financial rejection on budget overspend
- Double-entry statutory general ledger / balance sheet accounting
- Automatic financial late penalties on overdue advances
- Full sponsor/grant restricted-fund accounting
- Generalized configurable workflow rule engines
- Legal, GDPR, or statutory accounting certification claims
- Silent rewriting or physical deletion of finalized financial history

---

## 9. Remaining Production Validation Blockers

The following open issues remain strictly enforced before any deployment with real ROSPIN personal or financial data and are **not** bypassed by `ADR-0005`:

- `#35` (`BP-03` Production PII Governance — retention schedule, full PII taxonomy, production SLA, real SSO/auth)
- `#39` (`BP-07` External Accountant Sign-Off — official export reference date, column specification, `FINANCIAR` IBAN toggle)
- `#93` (`PRODUCTION_VALIDATION_REQUIRED` — written ROSPIN sign-off on budget admin authority, period cadence, reservation timing, 30-day deadline, OMFP 2634/2015 / OMFP 3103/2017 documentary forms, and Law 70/2015 cash ceiling procedures)
