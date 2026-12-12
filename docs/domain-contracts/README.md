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
