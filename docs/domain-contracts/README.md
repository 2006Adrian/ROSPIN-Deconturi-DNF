# Frozen Domain Contracts (G0)

Owner: **DEV1 (`#6` / `G0-01`)**  
Post-freeze modifications require a `CONTRACT_CHANGE` issue + ADR in `docs/decisions/`.

## Frozen TypeScript Contracts (`src/shared/contracts/`)

1. **`errors.ts`** — `ERROR_CODES`, `AppError`, `toErrorResponse` (`E08`).
2. **`projects.ts`** — `G0_DEMO_PROJECTS` static fictional catalog (`ROSDC`, `MASTERCLASS`, `ROSPIN_ACADEMY`), `isValidG0ProjectCode`. G0 uses string/code values in `Expense.project`; the persistent G1 `Project` table (`#18`) is seeded from this catalog.
3. **`feature-flags.ts`** — `getFeatureFlags()`; all G1/G2 flags default `false` in G0.
4. **`storage.ts`** — `StorageProvider` interface (`stage`, `finalize`, `read`, `delete`, `exists`, `cleanupOrphans`) implemented by DEV3 (`#10`) on private local storage outside `public/`. Generated PDFs stay in PostgreSQL `bytea` (`E10`).
5. **`ocr.ts`** — `ReceiptExtractor`, `ReceiptExtractionResult`, `ReceiptExtractionV2`, `ExtractionEvidence` (advisory only; G1 `#21`).
6. **`workflow.ts`** — `WorkflowHook`, `WorkflowHookContext`, `WorkflowHookRegistryInterface` (`E11`; G0 `#9` runs with an empty registry and zero imports to G1/G2 modules).
7. **`minor-eligibility.ts`** — `checkMinorAccountEligibility(birthDate, parentalConsentRecorded)` (`E04`).

## Auth, Privacy, DTO & Validation Contracts (`#7` / `G0-02`)

- **`src/modules/auth/session.ts`** — Demo signed cookie session (`HttpOnly`, `SameSite=Lax`, expiry, `Secure` on HTTPS), `requireAuth`.
- **`src/modules/auth/csrf.ts`** — `issueCsrfToken`, `requireCsrf` (`E08`).
- **`src/modules/auth/branch-scope.ts`** — Deterministic `E15` branch resolver (`resolveVolunteerBranches`, `resolveRoleScope`, `validateCreateBranch`).
- **`src/modules/auth/rbac.ts`** — `canViewExpense`, `canViewFullIban`, `assertCanEditExpense`, `assertCanTransitionExpense`, `assertCanExportReports`.
- **`src/shared/privacy/iban-detector.ts`** — Strict `E06` IBAN-in-free-text detector (`detectForbiddenIbanInText`, `assertNoForbiddenIbanInFreeText`).
- **`src/shared/privacy/iban-mask.ts`** — `maskIban`, `isMaskedIbanPlaceholder`, `noStoreHeaders`.
- **`src/shared/dto/expense-dto.ts`** — Single `toExpenseDto(expense, viewer)` boundary (`E07`).
- **`src/shared/validation/expense-schemas.ts`** — `DraftExpenseInput`, `SubmitExpenseInput`, `ExpensePatchInput` (`E07` 5-case IBAN rules), `RejectExpenseInput`, `SessionLoginInput`.

## Shared Backend Ownership Boundaries

- **`#8` (`dev2`)** owns `src/modules/expenses/**` AND the shared transactional `AuditService` (`src/modules/audit/**`).
- **`#9` (`dev2`)** owns `src/modules/workflow/**` and consumes `#8` (`ExpenseService`, `validateExpenseForSubmission`, `AuditService`).
- **`#10`, `#11`, `#12` (`dev3`)** consume `#8`'s `AuditService` directly (no dependency on `#9`).

## G1 Additive Contracts (`#18` / `G1-01`, ADR-0001)

Models in `prisma/schema.prisma`; manual SQL in `prisma/migrations/20261212120000_g1_additive_schema` and `20261212130000_g1_attachment_perceptual_hash`. All flags stay `false` by default.

| Model | Used by | Rule to respect |
|---|---|---|
| `Project` | `#19`, `#20` | `code` equals the `Expense.project` string. Deactivate, never delete. |
| `ProjectBudget` | `#19` | Inclusive `DATE` periods; no overlap per project and branch (`E02`, database). Lock the `Project` row before insert or period change (ADR-0001). |
| `BudgetEntry` | `#19`, `#20` | Append-only; corrections are new rows; `idempotencyKey` = operation + entity + version. |
| `Advance` | `#20` | Own `AdvanceStatus`; `issuedMinor` and `issuedAt` are set together at `ISSUED`. |
| `AdvanceSettlement` | `#20` | Unlink sets `unlinkedAt`, relink inserts a row (`E03`, database). Settled rows are never changed. |
| `ReceiptExtraction` | `#21` | Write `suggestions` only through `toStoredReceiptSuggestions`; `errorCode` is a code, not a message. |
| `AttachmentPerceptualHash` | `#22` | Validate `pageHashes` with `PageHashesSchema`. A row with `[]` or only `null` means "processed, nothing to compare"; no row means "not processed". Do not store a row when decoding failed. |
| `DuplicateReview` | `#22` | Validate `signals` with `DuplicateSignalsSchema`; insert with `createMany({ skipDuplicates: true })`; read both sides of the pair. |

- **`feature-flags.ts`** — `assertFeatureEnabled(flags)`: `403 FEATURE_DISABLED` unless every listed flag is `true`.
- **`errors.ts`** — `G1_ERROR_CODES`, `ApiErrorCode`.
- **`ocr.ts`** — `ReceiptExtractionSuggestions`. `engineVersion` must also identify the OCR model and the configuration, because it is part of the cache key. An abandoned `PENDING` row is recognised by an old `updatedAt` and is retried in place.
- **`duplicates.ts`** — `DuplicateSignal`: codes, field names and distances, never values of a document. `PageHashes`: one `<version>:<hex>` or `null` per page, at most 10.
- **`src/shared/validation/g1-schemas.ts`** — `ReceiptExtractionSuggestionsSchema`, `DuplicateSignalsSchema`, `PageHashesSchema`, `ResolveDuplicateReviewInputSchema`.
- **`src/infrastructure/db/constraint-errors.ts`** — `mapG1ConstraintError`.

**Perceptual hash cache.** Look a row up by `attachmentId`, the current content hash and the current `algorithmVersion`. `algorithmVersion` must change when the algorithm or the image decoder changes. Insert with `createMany({ skipDuplicates: true })`; rows are never updated. Hashes are internal: never return them to a client or log them.

**Duplicate re-evaluation.** `inputFingerprint` is the SHA-256 of the normalized inputs of both attachments. If it or `ruleVersion` differs from the fresh value, set `supersededAt` on the current row and insert a new one in the same transaction.

**Privacy of pairs.** A row may connect two authors or branches. A viewer may learn of it (including through a count) only when they may read both attachments' expenses; a `VOLUNTAR` only when they own both.
## G2 revision and notification contracts (#26)

- `ExpenseRevisionSnapshotSchema` is an explicit allowlist of submitted project, branch, totals and line metadata. It excludes IBAN, raw OCR, attachment paths and contents. Writers must also omit document text containing IBANs from the optional snapshot metadata.
- A revision is identified uniquely by `(expenseId, expenseVersion)`. Revisions are recorded following submit or resubmit in the workflow transaction. Foreign keys restrict deletion of financial history. `ExpenseRevisionAttachment` retains private server-side storage keys (`storageKey`, `redactedStorageKey`) for submitted files across later edits/replacements; storage keys are never exposed in DTOs.
- Notifications use a stable event key for the expense, version and transition, with a database uniqueness constraint per recipient. Only typed event metadata is stored. Current visibility and recipient checks apply to inbox and marking an item read.
- `G2_WORKFLOW_HOOK_ORDER` fixes revision before notification. Both effects run inside the same transaction as the workflow transition (E11).

## Post-Mentor Additive Contracts (`#69` / `G1-09`, ADR-0004)

Migration: `prisma/migrations/20261212160000_g1_09_mentor_contracts/migration.sql`.

- **`projects.ts`:** `G0_DEMO_PROJECTS` exposes all 8 official ROSPIN Google Form projects (`ROSPIN_SAT_1`, `FAST_EXPO`, `ROSDC`, `ADMIN_HQ`, `RIVER_ROVER`, `ROSPIN_SCHOOL`, `FILIALA_CLUJ_NAPOCA`, `OTHER`) while retaining G0 demo codes (`MASTERCLASS`, `ROSPIN_ACADEMY`).
- **`feature-flags.ts`:** adds `AUTO_REDACTION_ENABLED` (default `false`). Minimal G0 profile keeps all flags `false`.
- **`ExpenseLine` additive columns:** nullable `supplierCui`, `description`, `originalCurrency`, `originalAmountMinor`, integer `exchangeRateMicros` (scaled × `1,000,000`), `exchangeRateDate`, `exchangeRateSource`, `exchangeRateVerifiedById`, `exchangeRateVerifiedAt`.
  - Shared `convertForeignAmountToRonMinor` (`src/shared/validation/expense-schemas.ts`) enforces deterministic `BigInt` half-up rounding `(BigInt(originalAmountMinor) * BigInt(exchangeRateMicros) + 500_000n) / 1_000_000n` bounded to `1..MAX_LINE_AMOUNT_MINOR`, mirrored by PostgreSQL `CHECK` `ExpenseLine_foreign_currency_coherent` (`BETWEEN 1 AND 1000000000`). `amountMinor` and `Expense.totalMinor` remain authoritative RON minor units.
  - Downstream `.extend()` line parsers (`AddLineInputSchema`, `PatchLineInputSchema`) inherit base E06 IBAN checks on `description`/`supplierCui`/`exchangeRateSource` and should invoke exported `assertLineFreeTextSafe` + `validateForeignCurrencyLineCoherence` (merging existing DB row fields on `PATCH`).
  - `PersistedSubmitExpenseSnapshotSchema` (`expense-schemas.ts`) and `ExpenseRevisionSnapshotSchema` (`g2-schemas.ts`) additively accept optional form and foreign-currency metadata for `#72`.
  - `toExpenseDto` (`expense-dto.ts`) masks IBANs defensively across `description`, `supplierCui`, and `exchangeRateSource`.
- **`Attachment` auto-redaction columns:** adds `AUTO_OCR_REDACTION` to `AttachmentClassificationSource`, `autoRedactionStatus` (`NONE | REDACTED | FAILED`), and `autoRedactionDetectedKinds` validated by `AutoRedactionDetectedKindsSchema` and strict PostgreSQL `jsonb_path_exists` allowlist `Attachment_autoRedactionDetectedKinds_safe` (deduplicated `'IBAN' | 'CNP'` category codes only). `isAttachmentReadyForCoordinatorReview` (`attachment-e01.ts`) fails closed on `autoRedactionStatus === 'FAILED'` unless a verified redacted copy exists.
- **`ocr.ts` & `g1-schemas.ts`:** additively allow optional `supplierCui`, `detectedCurrency`, and `foreignAmountMinor` (requiring non-`RON` `detectedCurrency`) in `ReceiptExtractionResult` and `ReceiptExtraction.suggestions`.

## P2 Financial Operations Contracts (`#95` / `P2-02`, ADR-0005, `[TEAM_DEFAULT]`)

Migration: `prisma/migrations/20261213000000_p2_financial_operations/migration.sql` (strictly additive; `prisma migrate deploy` only, never `prisma db push`).

### Canonical PostgreSQL Row-Locking Order (`P2_CANONICAL_LOCK_ORDER`)

Every multi-entity transaction acquiring row locks (`SELECT ... FOR UPDATE`) MUST acquire locks in this exact order to eliminate circular deadlocks (`src/shared/contracts/p2-contracts.ts`):

```text
Project -> ProjectBudget -> Advance -> Expense
```

### Transactional Hook Ordering (`E11`)

- `P2_WORKFLOW_HOOK_ORDER` (`src/shared/contracts/workflow.ts`): `advanceSettlement: 100`, `budgetAccounting: 110` — runs before `G2_WORKFLOW_HOOK_ORDER` (`expenseRevision: 200`, `notification: 210`) inside the caller's single `Prisma.TransactionClient`.
- `WorkflowHookContext.metadata` carries optional validated opaque inputs (`overspendJustification`, `settlementConfirmation`) so `WorkflowService` remains 100% free of P2 module imports (`E11`).

### Schema & PostgreSQL Constraint Invariants

| Model / Object | Owner / Consumers | Invariant |
| --- | --- | --- |
| `ProjectBudget` | `#19`, `#96`, `#98` | Adds nullable `authorizationRef`, `createdById`; retains `E02` `ProjectBudget_no_overlapping_periods` (`EXCLUDE USING gist`) and `Project` `FOR UPDATE` locking. |
| `BudgetAllocationEvent` | `#19` | Append-only audit log of budget creation/updates (`reason` non-empty, `limits >= 0`). |
| `Expense` | `#96`, `#98`, `#102` | Nullable `budgetId` (`ON DELETE RESTRICT`) and `budgetOverspendJustification` (both `NULL` in G0/disabled profiles). |
| `Advance` | `#20`, `#97`, `#98`, `#101` | Adds `settlementDueDate`, `issuedTransactionDate`, `issuedReference`, `issuedById`, `approvedById`, `budgetOverspendJustification`; DB CHECKs enforce `issuedMinor = requestedMinor`, `issuedById <> authorId`, `approvedById <> authorId`, and atomic issuance consistency across all 6 issuance columns. |
| `AdvanceDeadlineExtension` | `#20` | Append-only extension history (`newDueDate > previousDueDate`, non-empty `reason`). |
| `AdvanceSettlement` | `#97`, `#98` | Scenario 4 safe design: `AdvanceSettlementMode = EXPENSE_RECONCILIATION | FULL_RETURN_WITHOUT_EXPENSE`; `expenseId` nullable ONLY in `FULL_RETURN_WITHOUT_EXPENSE` (`AdvanceSettlement_mode_expense_coherent`); refined E03 partial unique index `AdvanceSettlement_one_active_per_expense` (`WHERE unlinkedAt IS NULL AND expenseId IS NOT NULL`); dual-mode `AdvanceSettlement_settled_snapshot` CHECK enforces exact bani arithmetic in both modes. |
| `FinancialMovement` | `#20`, `#97`, `#98`, `#100` | Append-only actual external transfer record (`amountMinor > 0`, non-empty `reference`, unique `idempotencyKey`). Scenario 2 (`E == A`) creates ZERO rows. |
| `AdvanceDocument` / `AdvanceDocumentRevision` | `#100` | PostgreSQL `bytea` `fullPdfBytes` / `redactedPdfBytes` with `advance_document_number_seq` (`ADV-YYYY-NNNNNN`), `sha256` format CHECKs, and non-certified operational disclaimers. |
| `NotificationType` | `#101` | Additive enum values `ADVANCE_{SUBMITTED,RESUBMITTED,APPROVED,REJECTED,ISSUED,SETTLED,DEADLINE_UPCOMING,DEADLINE_DUE,OVERDUE}` and `BUDGET_{THRESHOLD_WARNING,OVERSPEND_ALERT}`. |

### Frozen Shared Modules (`#95`)

- **`src/shared/contracts/errors.ts`** — `P2_ERROR_CODES` (strictly separate from `ERROR_CODES`), `P2ErrorCode`, `ApiErrorCode`.
- **`src/shared/contracts/feature-flags.ts`** — `getP2FinancialConfig()` (`BUDGET_WARNING_THRESHOLDS`, `ADVANCE_DEFAULT_SETTLEMENT_DAYS`, `ADVANCE_REMINDER_DAYS_BEFORE`); `PROJECT_BUDGETS_ENABLED` and `ADVANCES_ENABLED` remain `false` by default.
- **`src/shared/contracts/p2-contracts.ts`** — `P2_CANONICAL_LOCK_ORDER`, `evaluateBudgetThresholds`, `formatAdvanceDocumentNumber`, `addCalendarDaysIso`, `diffCalendarDaysIso`, operational PDF disclaimers.
- **`src/shared/dto/budget-dto.ts`** — `BudgetDto`, `BudgetSummaryDto`, `BudgetEntryDto`, `BudgetImpactDto`, `computeBudgetBalance`, `toBudgetDto`, `toBudgetEntryDto` (integer/BigInt `B - R - S - A`, honest negative availability, E06 scrubbing).
- **`src/shared/dto/advance-dto.ts`** — `AdvanceDto`, `AdvanceSettlementDto`, `FinancialMovementDto`, `AdvanceDocumentRegistryDto`, `OutstandingAdvanceDto`, `computeAdvanceDueMetrics`, `toAdvanceDto`, `toOutstandingAdvanceDto` (derived `OVERDUE` in `Europe/Bucharest`, zero PDF bytes or IBANs exposed).
- **`src/shared/validation/p2-budget-schemas.ts` & `p2-advance-schemas.ts`** — strict Zod schemas + E06 parsers for all P2 endpoints plus backward-compatible `ApproveExpenseInputSchema` and `PayExpenseInputSchema`.
- **`src/modules/auth/rbac.ts`** — additive `canViewBudget`, `assertCanListBudgets`, `assertCanViewBudget`, `assertCanManageBudget`, `canViewAdvance`, `assertCanViewAdvance`, `assertCanEditAdvance`, `assertCanTransitionAdvance`, `assertCanGenerateAdvancePdf`, `assertCanLinkAdvanceToExpense` (read-only `ADMIN`, strict `AC-3` anti-self-approval).
- **`src/infrastructure/db/constraint-errors.ts`** — maps `E02`, `E03`, `AdvanceSettlement_expenseId_fkey` (`409 EXPENSE_HAS_ADVANCE_HISTORY`), `Advance_issuedMinor_matches_requested` (`409 ADVANCE_ISSUED_AMOUNT_MISMATCH`), and `Advance_{issuedBy,approvedBy}_not_author` (`403 SELF_APPROVAL_FORBIDDEN`).
