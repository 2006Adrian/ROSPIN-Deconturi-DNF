# ROSPIN Deconturi — Frozen API Contract (G0)

**Status:** Frozen (`#6` / `G0-01` + `#7` / `G0-02`); G1 additions in §4 (`#18` / `G1-01`)  
**Owner:** DEV1 (Contract Freeze & Foundation Owner)  
**Change Policy:** Any post-freeze modification requires an explicit `CONTRACT_CHANGE` issue + short ADR in `docs/decisions/` approved by DEV1 and the project maintainer (`Technical Errata` §19, `AGENTS.md` §5).

---

## 1. Conventions & Security Boundaries

- **Validation:** Every request body, route param, query param, and upload metadata payload is validated server-side with Zod (`[PDF]` p. 2).
- **Serialization (`E07`):** All Expense reads pass exclusively through `toExpenseDto(expense, viewer)` (`src/shared/dto/expense-dto.ts`). Raw Prisma models MUST NEVER be returned or passed to Client Components / RSC props.
- **Privacy (`AC-4`, `E07`):** Full `iban` is returned ONLY to an authorized `FINANCIAR` in branch scope. All other roles receive `ibanMasked` (e.g. `RO00 **** 1234`) and `hasIban: boolean` with `iban` omitted. Sensitive responses MUST include `Cache-Control: private, no-store`.
- **CSRF (`E08`):** Every mutating request (`POST`, `PATCH`, `DELETE`, including multipart uploads) MUST carry a valid session-bound or pre-auth `X-CSRF-Token` header and, if `Origin` is present, a matching `APP_ORIGIN`. CSRF executes BEFORE domain RBAC.
- **Branch Scope (`E15`):** `User.branch` NEVER grants permissions. Scope is derived exclusively from `UserRole` (`branch = null` means all 5 `Branch` enum values).
- **Money (`[PDF]` p. 7, `[V1]` §3.3):** Integer minor units (`amountMinor`, `totalMinor`) only; never floating-point arithmetic. Limits are strictly below PostgreSQL 32-bit `INT4` max (`2,147,483,647`): `MAX_LINE_AMOUNT_MINOR = 1,000,000,000` (10,000,000.00 RON) and `MAX_EXPENSE_TOTAL_MINOR = 2,000,000,000` (20,000,000.00 RON), enforced on both individual lines and aggregate sums.
- **Demo IBANs (`[V1]` §4.3):** Demo persistence accepts ONLY clearly synthetic IBANs containing the `TEST` bank marker (e.g. `RO00TEST0000000000001234`, `RO49TEST0000000000001234`). Real-looking IBANs are strictly rejected.
- **G0 Project Catalog (`[V1]` §§1, 3.2, 17):** `Expense.project` is a V1-compatible string/code validated against the static fictional G0 demo catalog (`ROSDC`, `MASTERCLASS`, `ROSPIN_ACADEMY` in `src/shared/contracts/projects.ts`). The persistent `Project` table added in G1 (`#18`) is seeded with the same codes; `Expense.project` remains a string without a foreign key.

---

## 2. Stable Error Envelope & Codes (`E08`)

```json
{
  "error": {
    "code": "SELF_APPROVAL_FORBIDDEN",
    "message": "Human-readable non-sensitive error message"
  }
}
```

|  HTTP | Code                                   | Meaning                                                                                                     |
| ----: | -------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `400` | `VALIDATION_ERROR` / `INVALID_QUERY`   | Zod input validation failure                                                                                |
| `400` | `IBAN_EMPTY`                           | `PATCH` received `iban: ""` or whitespace (`E07`)                                                           |
| `400` | `IBAN_MASKED_PLACEHOLDER_NOT_ACCEPTED` | `PATCH` received masked placeholder e.g. `RO49 **** 1234` (`E07`)                                           |
| `400` | `SENSITIVE_DATA_FORBIDDEN_IN_TEXT`     | IBAN detected in free-text field (`E06`); value never logged                                                |
| `401` | `UNAUTHENTICATED`                      | Missing, invalid, or expired demo session cookie                                                            |
| `403` | `CSRF_INVALID`                         | Missing or invalid `X-CSRF-Token` (`E08`)                                                                   |
| `403` | `CSRF_ORIGIN_INVALID`                  | Mismatched `Origin` header (`E08`)                                                                          |
| `403` | `SELF_APPROVAL_FORBIDDEN`              | Actor attempted to approve/verify/pay/reject own expense (`AC-3`, `E08`)                                    |
| `403` | `FORBIDDEN`                            | Insufficient role for action on visible resource                                                            |
| `403` | `BRANCH_NOT_ALLOWED`                   | Requested create branch outside server-computed `VOLUNTAR` scope (`E15`)                                    |
| `403` | `FEATURE_DISABLED`                     | Extension feature flag is `false`                                                                           |
| `404` | `RESOURCE_NOT_FOUND`                   | Missing or out-of-scope resource (no existence leak)                                                        |
| `409` | `CONFLICT`                             | Optimistic lock `version` mismatch or invalid state transition                                              |
| `409` | `ATTACHMENT_REVIEW_REQUIRED`           | Coordinator approve blocked by `UNCLASSIFIED`/`RESTRICTED_SENSITIVE` doc without verified redaction (`E01`) |
| `409` | `FINAL_DOCUMENT_NOT_GENERATED`         | `PAID` expense only has `PRE_PAYMENT` PDF revision (`E05`)                                                  |
| `413` | `PAYLOAD_TOO_LARGE`                    | Uploaded file exceeds `MAX_UPLOAD_SIZE_BYTES`                                                               |
| `415` | `UNSUPPORTED_MEDIA_TYPE`               | Invalid MIME or magic bytes (JPEG/PNG/PDF only; SVG/HTML blocked)                                           |
| `422` | `EXPENSE_INCOMPLETE`                   | `submit`/`resubmit` failed full `E09` completeness check                                                    |

---

## 3. Frozen G0 Endpoints & Lane Ownership

| Method                     | Endpoint                                        | Owner          | Auth & Notes                                                                                                                                                                                                  |
| -------------------------- | ----------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`                      | `/api/csrf`                                     | `dev1` (`#7`)  | Issues pre-auth or session-bound CSRF token (`{ token }`, `no-store`)                                                                                                                                         |
| `GET`                      | `/api/session`                                  | `dev1` (`#7`)  | Returns current authenticated `ViewerSessionDto` + allowed volunteer branches (`401` if unauthenticated)                                                                                                      |
| `POST`                     | `/api/session`                                  | `dev1` (`#7`)  | Body `{ seedUserId }` + pre-auth `X-CSRF-Token`; sets `HttpOnly`, `SameSite=Lax` session cookie                                                                                                               |
| `DELETE`                   | `/api/session`                                  | `dev1` (`#7`)  | Requires `X-CSRF-Token`; clears session cookie                                                                                                                                                                |
| `GET` / `POST`             | `/api/expenses`                                 | `dev2` (`#8`)  | Scoped list / create `DRAFT` (server assigns `authorId`, `branch` via `E15`, `status=DRAFT`)                                                                                                                  |
| `GET` / `PATCH` / `DELETE` | `/api/expenses/:id`                             | `dev2` (`#8`)  | Detail (`toExpenseDto`), partial `DRAFT`/`REJECTED` edit (`E07` PATCH IBAN), own-`DRAFT` delete                                                                                                               |
| `POST`                     | `/api/expenses/:id/lines`                       | `dev2` (`#8`)  | Add line in `DRAFT`/`REJECTED`; recalculates `totalMinor` server-side                                                                                                                                         |
| `PATCH` / `DELETE`         | `/api/expenses/:id/lines/:lineId`               | `dev2` (`#8`)  | Edit/remove line in `DRAFT`/`REJECTED`                                                                                                                                                                        |
| `POST`                     | `/api/expenses/:id/submit`                      | `dev2` (`#9`)  | Body `{ version }` ONLY (`WorkflowActionInputSchema`); server loads persisted expense/lines/attachments from PostgreSQL and runs `validatePersistedExpenseForSubmit` (`E09`); `DRAFT`/`REJECTED -> SUBMITTED` |
| `POST`                     | `/api/expenses/:id/approve`                     | `dev2` (`#9`)  | `COORDONATOR_FILIALA` in scope, `actorId !== authorId`, checks `E01`                                                                                                                                          |
| `POST`                     | `/api/expenses/:id/reject`                      | `dev2` (`#9`)  | Mandatory `reason` (`E06` checked); `VERIFIED -> REJECTED` marks active PDF `VOIDED` (`E05`)                                                                                                                  |
| `POST`                     | `/api/expenses/:id/verify`                      | `dev2` (`#9`)  | `FINANCIAR` in scope, `actorId !== authorId`                                                                                                                                                                  |
| `POST`                     | `/api/expenses/:id/pay`                         | `dev2` (`#9`)  | `FINANCIAR` in scope, `actorId !== authorId`, terminal `PAID`                                                                                                                                                 |
| `POST`                     | `/api/expenses/:id/lines/:lineId/attachments`   | `dev3` (`#10`) | Multipart + CSRF; magic bytes; `E01` checked confirmation -> `STANDARD`, unchecked -> `UNCLASSIFIED`, sensitive -> `RESTRICTED_SENSITIVE`                                                                     |
| `GET` / `DELETE`           | `/api/attachments/:id`                          | `dev3` (`#10`) | Authorized download enforcing `E01` / author delete in `DRAFT`/`REJECTED`                                                                                                                                     |
| `POST` / `GET`             | `/api/expenses/:id/documents`                   | `dev3` (`#11`) | `FINANCIAR` generates `PRE_PAYMENT`/`FINAL` PDF in PostgreSQL `bytea` (`E05`, `E10`, `E12`)                                                                                                                   |
| `GET`                      | `/api/documents/:id`                            | `dev3` (`#11`) | Byte-exact archived download (`fullPdfBytes` `FINANCIAR` only; `redactedPdfBytes` non-finance)                                                                                                                |
| `GET`                      | `/api/reports/export?project=...&month=YYYY-MM` | `dev3` (`#12`) | `FINANCIAR` scoped CSV (`PAID` by `paidAt` in `Europe/Bucharest`, formula-injection safe, IBAN omitted)                                                                                                       |

---

## 4. G1 Extension Contract (`#18`, ADR-0001)

### 4.1 Flags and guard

`OCR_ENABLED`, `PDF_EXTRACTION_ENABLED`, `DUPLICATE_REVIEW_ENABLED`, `PROJECT_BUDGETS_ENABLED` and `ADVANCES_ENABLED` default to `false`; only the text `true` enables a flag. The two financial flags stay `false` until `#36` / `#37` are answered.

Every G1 handler and service calls `assertFeatureEnabled(flag | flags[])` from `src/shared/contracts/feature-flags.ts`. Order: `requireAuth` (`401`) → `requireCsrf` for mutations (`403 CSRF_*`) → `assertFeatureEnabled` (`403 FEATURE_DISABLED`) → role, branch scope (`E15`) and resource checks. An enabled flag grants no right.

### 4.2 Error codes

|  HTTP | Code                               | Meaning                                                                                  |
| ----: | ---------------------------------- | ---------------------------------------------------------------------------------------- |
| `403` | `FEATURE_DISABLED`                 | The extension flag is `false`                                                            |
| `409` | `BUDGET_PERIOD_OVERLAP`            | `ProjectBudget` period overlaps for the same project and branch (`E02`)                  |
| `409` | `ADVANCE_ALREADY_LINKED`           | The advance or the expense already has an active link (`E03`)                            |
| `409` | `BUDGET_EXCEEDED`                  | Strict cap only, if confirmed through `#36` (`#19`)                                      |
| `409` | `SETTLEMENT_CONFIRMATION_REQUIRED` | Finance has not confirmed the payment/return/zero difference (`#20`)                     |
| `409` | `SCOPE_MISMATCH`                   | Advance and expense differ in author, project or branch (`#20`)                          |
| `504` | `OCR_TIMEOUT`                      | Local extraction exceeded its time limit; manual entry stays available (`#21`)           |

The last four are in `G1_ERROR_CODES`. `mapG1ConstraintError` (`src/infrastructure/db/constraint-errors.ts`) turns the `E02` / `E03` database violations into the `409` codes without naming the conflicting row.

### 4.3 Reserved endpoints

Request and response details are completed by the owning issue.

| Method           | Endpoint                                          | Owner | Flag                       |
| ---------------- | ------------------------------------------------- | ----- | -------------------------- |
| `GET`            | `/api/projects`                                   | `#19` | `PROJECT_BUDGETS_ENABLED`  |
| `GET` / `POST`   | `/api/budgets`                                    | `#19` | `PROJECT_BUDGETS_ENABLED`  |
| `GET` / `PATCH`  | `/api/budgets/:id`                                | `#19` | `PROJECT_BUDGETS_ENABLED`  |
| `GET`            | `/api/budgets/:id/entries`                        | `#19` | `PROJECT_BUDGETS_ENABLED`  |
| `GET` / `POST`   | `/api/advances`                                   | `#20` | `ADVANCES_ENABLED`         |
| `GET` / `PATCH`  | `/api/advances/:id`                               | `#20` | `ADVANCES_ENABLED`         |
| `POST`           | `/api/advances/:id/{submit,approve,reject,issue}` | `#20` | `ADVANCES_ENABLED`         |
| `POST`/`DELETE`  | `/api/expenses/:id/advance`                       | `#20` | `ADVANCES_ENABLED`         |
| `POST`           | `/api/attachments/:id/extract`                    | `#21` | `OCR_ENABLED`; PDF input also `PDF_EXTRACTION_ENABLED` |
| `GET`            | `/api/expenses/:id/duplicate-reviews`             | `#22` | `DUPLICATE_REVIEW_ENABLED` |
| `POST`           | `/api/duplicate-reviews/:id/resolve`              | `#22` | `DUPLICATE_REVIEW_ENABLED`; body `ResolveDuplicateReviewInputSchema` |

## 5. G2 request contracts (#26)

The schemas in `src/shared/validation/g2-schemas.ts` define the endpoints below.
Access is evaluated from the current session, role grants and branch scope for every request.
All paginated reads default to page 1 and 25 entries, with a maximum of 100 per page.

| Method and endpoint | Inputs | Contract |
| ------------------- | ------ | -------- |
| GET `/api/expenses/:id/revisions` | Expense ID, optional `page`, `pageSize` | Current expense visibility, submitted snapshots ordered by version descending. |
| GET `/api/reports/summary` | Optional `month`, `project`, `branch` | Scoped counts and totals in integer minor units, with the monthly paid period based on `paidAt` in Europe/Bucharest. |
| GET `/api/notifications` | Optional `page`, `pageSize`, `unread` | Recipient only, with live visibility of the referenced expense. Requires `NOTIFICATIONS_ENABLED`. |
| POST `/api/notifications/:id/read` | Notification ID and CSRF token | Recipient and current expense visibility; idempotently sets `readAt`. Requires `NOTIFICATIONS_ENABLED`. |
| GET `/api/reports/export` | Existing filters plus optional `format=csv\|xlsx` | CSV remains default. XLSX requires `XLSX_EXPORT_ENABLED`; finance scope still applies. |
| GET `/api/expenses` | Optional paginated staff queue filters `page`, `pageSize`, `status`, `branch`, `q`, `sort`, `direction` | Scope precedes pagination. Sort by `createdAt` or `totalMinor` with ID tie-breaker. Existing unpaginated callers retain their response. |

Both G2 feature flags default to false. #27 and #28 implement the services on these contracts.

## 6. Post-Mentor Additive Contracts (`#69` / `G1-09`, ADR-0004)

- **Feature flag:** `AUTO_REDACTION_ENABLED` defaults to `false` in `.env.example`, `docker-compose.yml`, and `getFeatureFlags()`. `PROJECT_BUDGETS_ENABLED` and `ADVANCES_ENABLED` remain `false`; `MAX_UPLOAD_SIZE_BYTES` remains `10485760` (10 MiB).
- **Opt-in OCR-first demo profile (post-QA `#25` Track 1):** `OCR_ENABLED=true`, `PDF_EXTRACTION_ENABLED=true`, `DUPLICATE_REVIEW_ENABLED=true`, `AUTO_REDACTION_ENABLED=true`.
- **Official ROSPIN project catalog (`src/shared/contracts/projects.ts`):** adds `ROSPIN_SAT_1`, `FAST_EXPO`, `ADMIN_HQ`, `RIVER_ROVER`, `ROSPIN_SCHOOL`, `FILIALA_CLUJ_NAPOCA`, and `OTHER` while retaining `ROSDC`, `MASTERCLASS`, and `ROSPIN_ACADEMY`.
- **Additive `ExpenseLine` inputs (`DraftExpenseLineInputSchema` / `parseDraftExpenseLineInput` / `assertLineFreeTextSafe`):** optional `supplierCui`, `description`, and coherent foreign-currency fields (`originalCurrency`, `originalAmountMinor`, integer `exchangeRateMicros` × `1,000,000`, `exchangeRateDate`, `exchangeRateSource`).
  - **E06 guard:** `description`, `supplierCui`, and `exchangeRateSource` reject IBANs (`400 SENSITIVE_DATA_FORBIDDEN_IN_TEXT`) on both direct parsers and `.extend()` schemas (`AddLineInputSchema`, `PatchLineInputSchema`), and `toExpenseDto` scrubs them defensively (`'•••'`).
  - **Deterministic `BigInt` conversion (`convertForeignAmountToRonMinor`):** `(BigInt(originalAmountMinor) * BigInt(exchangeRateMicros) + 500_000n) / 1_000_000n` (half-up rounding, result bounded to `1..MAX_LINE_AMOUNT_MINOR`, aggregate total `<= MAX_EXPENSE_TOTAL_MINOR`). When `originalCurrency` is non-`RON`, the server computes/validates authoritative RON `amountMinor` from `originalAmountMinor` & `exchangeRateMicros` (never `float`).
  - **Partial line `PATCH` & clearing semantics (`#72`):** `PATCH /api/expenses/:id/lines/:lineId` merges present fields with the persisted line before validating `validateForeignCurrencyLineCoherence`. Setting `originalCurrency: 'RON'` or `originalCurrency: null` clears all foreign-currency metadata (`originalAmountMinor`, `exchangeRateMicros`, `exchangeRateDate`, `exchangeRateSource`, `exchangeRateVerifiedById`, `exchangeRateVerifiedAt`). Any author edit to a foreign-currency line in `DRAFT`/`REJECTED` clears `exchangeRateVerifiedById` and `exchangeRateVerifiedAt`.
- **Finance exchange-rate verification endpoint (`#72` / `#73`):**
  - `POST /api/expenses/:id/lines/:lineId/verify-exchange-rate` — CSRF-checked, body `WorkflowActionInputSchema` (`{ version }`), scoped `FINANCIAR` in expense branch, strict anti-self-verification (`actorId !== authorId` -> `403 SELF_APPROVAL_FORBIDDEN`), out-of-scope `404 RESOURCE_NOT_FOUND`, wrong role `403 FORBIDDEN`, stale version / non-foreign line / `PAID` expense `409 CONFLICT`. Sets `exchangeRateVerifiedById` and `exchangeRateVerifiedAt`, bumps `Expense.version`, writes atomic `AuditLog` (`decont.currency_conversion_verified`), and returns `ExpenseDto`.
- **Submit & revision snapshot compatibility:** `PersistedSubmitExpenseSnapshotSchema` (`expense-schemas.ts`) and `ExpenseRevisionSnapshotSchema` (`g2-schemas.ts`) accept optional additive `supplierCui`, `description`, and foreign-currency fields while preserving 100% backward compatibility for G0/G2 RON-only rows.
- **Auto-redaction metadata (`Attachment`):** `AttachmentClassificationSource.AUTO_OCR_REDACTION`, `autoRedactionStatus` (`NONE | REDACTED | FAILED`, default `NONE`), and `autoRedactionDetectedKinds` (deduplicated `'IBAN' | 'CNP'` category codes only; never raw values). Client requests cannot arbitrarily set `sensitivityStatus` or `autoRedactionStatus`; `autoRedactionStatus === 'FAILED'` fails closed in `isAttachmentReadyForCoordinatorReview` unless a verified redacted copy exists.
- **OCR hints (`ReceiptExtractionResult` / `ReceiptExtractionSuggestionsSchema`):** optional `supplierCui`, `detectedCurrency`, and `foreignAmountMinor` (`foreignAmountMinor` requires a non-`RON` `detectedCurrency`).

---

## 7. P2 Financial Operations Contract Freeze (`#95` / `P2-02`, `ADR-0005`, `[TEAM_DEFAULT]`)

All P2 policies are reversible `[TEAM_DEFAULT]` operational defaults for synthetic-data MVP & demo profiles (`ADR-0005`), leaving `#35`, `#39`, and `#93` open as `[PRODUCTION_VALIDATION_REQUIRED]`.

### 7.1 Feature Flags & Configuration

- `PROJECT_BUDGETS_ENABLED` and `ADVANCES_ENABLED` remain **`false` by default** in `getFeatureFlags({})`, `.env.example`, `docker-compose.yml`, and `docker-compose.demo.yml`.
- `getP2FinancialConfig()` (`src/shared/contracts/feature-flags.ts`) exposes configurable `[TEAM_DEFAULT]` parameters:
  - `BUDGET_WARNING_THRESHOLDS`: ascending unique percentages, default `[80, 90, 100]` (`WARN_ONLY`).
  - `ADVANCE_DEFAULT_SETTLEMENT_DAYS`: positive integer calendar days, default `30` (NOT a statutory Romanian rule).
  - `ADVANCE_REMINDER_DAYS_BEFORE`: descending unique day offsets before `settlementDueDate`, default `[7, 3]`.

### 7.2 P2 Error Codes (`P2_ERROR_CODES`)

Placed exclusively in `P2_ERROR_CODES` (`src/shared/contracts/errors.ts`), keeping `ERROR_CODES` untouched so G0 i18n parity (`messages-parity.test.ts`) stays intact:

| HTTP | Code | Meaning |
| ---: | ---- | ------- |
| `409` | `OVERSPEND_JUSTIFICATION_REQUIRED` | Approval causes or deepens negative `availableMinor` (`WARN_ONLY`) without non-empty `overspendJustification` |
| `409` | `ALLOCATION_REDUCTION_REASON_REQUIRED` | Reducing `ProjectBudget.limitMinor` below `R + S + A` without `confirmBelowCommitments: true` |
| `409` | `ADVANCE_ALREADY_SETTLED` | Attempted mutation/unlink/settlement on an already `SETTLED` advance |
| `409` | `ADVANCE_NOT_ISSUED` | Operation requires an `ISSUED` advance |
| `409` | `ADVANCE_INVALID_STATUS` | Invalid advance lifecycle transition |
| `409` | `ADVANCE_ISSUED_AMOUNT_MISMATCH` | `issuedMinor` differs from approved `requestedMinor` |
| `409` | `ADVANCE_FULL_RETURN_BLOCKED_BY_LINKED_EXPENSE` | Scenario 4 full return refused while an active linked expense exists |
| `409` | `EXPENSE_HAS_ADVANCE_HISTORY` | Deleting a `DRAFT` expense blocked by historical `AdvanceSettlement` FK (`ON DELETE RESTRICT`) |
| `409` | `ADVANCE_SETTLEMENT_ACTIVE_WHILE_FLAG_DISABLED` | Fail-closed guard: `POST /api/expenses/:id/pay` blocked when `ADVANCES_ENABLED=false` on an expense with an unsettled advance link |
| `409` | `BUDGET_NOT_CONFIGURED` | Explicit code when an operation targets a non-existent/unconfigured budget context |

### 7.3 Frozen P2 Endpoints & Request/Response Contracts

All endpoints enforce `requireAuth` (`401`) → `requireCsrf` on mutations (`403 CSRF_*`) → `assertFeatureEnabled` (`403 FEATURE_DISABLED`) → RBAC & E15 branch scope → Zod validation (`p2-budget-schemas.ts`, `p2-advance-schemas.ts`) with E06 IBAN checks (`400 SENSITIVE_DATA_FORBIDDEN_IN_TEXT`).

| Method | Endpoint | Owner | Flag(s) | Contract Summary |
| ------ | -------- | ----- | ------- | ---------------- |
| `GET` | `/api/projects` | `#19` | `PROJECT_BUDGETS_ENABLED` | Scoped authenticated read of persistent `Project` catalog |
| `GET` / `POST` | `/api/budgets` | `#19` | `PROJECT_BUDGETS_ENABLED` | Scoped list + optional national consolidated rollup (`BudgetListQuerySchema`, `BudgetSummaryDto`, `NOT_CONFIGURED` when absent); `POST` (`FINANCIAR` only, `BudgetCreateInputSchema`) locks `Project FOR UPDATE` (`E02`) and appends `BudgetAllocationEvent` + `AuditLog` |
| `GET` / `PATCH` | `/api/budgets/:id` | `#19` | `PROJECT_BUDGETS_ENABLED` | Scoped detail (`BudgetDto`); `PATCH` (`FINANCIAR` only, `BudgetPatchInputSchema`) requires `reason`, enforces `confirmBelowCommitments: true` if `limitMinor < R + S + A`, bumps `version`, appends `BudgetAllocationEvent` + `AuditLog` |
| `GET` | `/api/budgets/:id/entries` | `#96` | `PROJECT_BUDGETS_ENABLED` | Paginated append-only `BudgetEntryDto[]` (`BudgetEntriesQuerySchema`; `VOLUNTAR` denied `403`/`404`) |
| `GET` | `/api/budgets/impact` | `#96` | `PROJECT_BUDGETS_ENABLED` | Pre-approval `WARN_ONLY` impact preview (`BudgetImpactQuerySchema` → `BudgetImpactDto`, `NOT_CONFIGURED` or `current`/`projected` `B-R-S-A`, `requiresOverspendJustification`) |
| `GET` / `POST` | `/api/advances` | `#20` | `ADVANCES_ENABLED` | Scoped list (`AdvanceListQuerySchema` → `AdvanceDto[]`); `POST` (`VOLUNTAR`, `AdvanceCreateInputSchema`, E15 branch scope) returns non-blocking overdue warning metadata if overdue advances exist |
| `GET` / `PATCH` | `/api/advances/:id` | `#20` | `ADVANCES_ENABLED` | Scoped detail (`AdvanceDto`); `PATCH` (author in `DRAFT`/`REJECTED`, `AdvancePatchInputSchema`) |
| `POST` | `/api/advances/:id/submit` | `#20` | `ADVANCES_ENABLED` | Author (`VOLUNTAR`, `AdvanceWorkflowActionInputSchema`) `DRAFT`/`REJECTED -> SUBMITTED` |
| `POST` | `/api/advances/:id/approve` | `#20` | `ADVANCES_ENABLED` | Scoped `COORDONATOR_FILIALA` (`actorId !== authorId`, `ApproveAdvanceInputSchema` with optional `overspendJustification`) |
| `POST` | `/api/advances/:id/reject` | `#20` | `ADVANCES_ENABLED` | Scoped `COORDONATOR_FILIALA` (`SUBMITTED`) or `FINANCIAR` (`APPROVED`), `actorId !== authorId`, mandatory `reason` (`RejectAdvanceInputSchema`) |
| `POST` | `/api/advances/:id/issue` | `#20` | `ADVANCES_ENABLED` | Scoped `FINANCIAR` (`actorId !== authorId`, `IssueAdvanceInputSchema`), enforces `issuedMinor === requestedMinor`, persists `settlementDueDate`, writes atomic `FinancialMovement` (`ADVANCE_ISSUED`) + `AuditLog` |
| `POST` | `/api/advances/:id/extend-deadline` | `#20` | `ADVANCES_ENABLED` | Scoped `FINANCIAR` (`actorId !== authorId`, `ExtendAdvanceDeadlineInputSchema`), `newDueDate > settlementDueDate`, appends `AdvanceDeadlineExtension` + `AuditLog` |
| `POST` / `DELETE` | `/api/expenses/:id/advance` | `#97` | `ADVANCES_ENABLED` | Author in `DRAFT`/`REJECTED` links (`LinkAdvanceToExpenseInputSchema`) or logically unlinks (`unlinkedAt`) an `ISSUED` advance matching `(authorId, project, branch)` (`E03`) |
| `POST` | `/api/advances/:id/full-return` | `#97` | `ADVANCES_ENABLED` | Scenario 4 (`FULL_RETURN_WITHOUT_EXPENSE`): scoped `FINANCIAR` (`actorId !== authorId`, `FullReturnAdvanceInputSchema`), blocked if linked expense exists, writes `AdvanceSettlement` (`expenseId=NULL`), `FinancialMovement` (`ADVANCE_FULL_RETURN`), `Advance -> SETTLED`, `AuditLog` |
| `POST` / `GET` | `/api/advances/:id/documents` | `#100` | `ADVANCES_ENABLED` | `FINANCIAR` generates operational PDFs (`GenerateAdvanceDocumentInputSchema`, `ADV-YYYY-NNNNNN`, PostgreSQL `bytea`, non-certified disclaimer); scoped `GET` lists `AdvanceDocumentRegistryDto[]` |
| `GET` | `/api/advance-documents/:id` | `#100` | `ADVANCES_ENABLED` | Archived byte-exact PDF download (`fullPdfBytes` `FINANCIAR`-only; `redactedPdfBytes` non-finance; `Cache-Control: private, no-store`) |
| `GET` | `/api/advances/outstanding` | `#101` | `ADVANCES_ENABLED` | Scoped register of `ISSUED` advances with derived `isOverdue`/`daysUntilDue`/`daysOverdue` (`OutstandingAdvancesQuerySchema` → `OutstandingAdvanceDto[]`) |
| `POST` | `/api/notifications/scan-deadlines` | `#101` | `ADVANCES_ENABLED`, `NOTIFICATIONS_ENABLED` | Authorized staff trigger for idempotent advance deadline notifications (`7`/`3` days before, due date, overdue) |

### 7.4 Backward-Compatible Expense Mutation Extensions (`#98`)

- `POST /api/expenses/:id/approve`: accepts `{ version }` (G0/G1/G2 unchanged) OR `{ version, overspendJustification? }` (`ApproveExpenseInputSchema`).
- `POST /api/expenses/:id/pay`: accepts `{ version }` (ordinary expenses unchanged) OR `{ version, settlementConfirmation?: { transactionDate?, reference?, note?, confirmZeroDifference? } }` (`PayExpenseInputSchema`). When an expense has an active unsettled `AdvanceSettlement`, `settlementConfirmation` is mandatory (`409 SETTLEMENT_CONFIRMATION_REQUIRED`) and `Expense.totalMinor` remains gross justified expenditure.
