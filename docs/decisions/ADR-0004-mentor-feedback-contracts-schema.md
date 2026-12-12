# ADR-0004 — Post-mentor official ROSPIN project catalog, additive form/currency fields, and auto-redaction contracts

- **Issue:** `#69` / `G1-09` (`CONTRACT_CHANGE`)
- **Date:** 2026-12-12
- **Status:** Accepted (Post-Review Hardened) — DEV1 contract freeze aligned with `ADR-0003` (`AGENTS.md` §5.1, §18.1)
- **Sources:** [2026-12-12-mentor-feedback-product-direction.md](2026-12-12-mentor-feedback-product-direction.md), [ADR-0003](ADR-0003-roadmap-reconciliation-post-mentor-feedback.md), `BP-01`, `BP-03` (`#35`), `BP-06`, `BP-07` (`#39`); Technical Errata `E01`, `E06`, `E07`, `E14`; `AGENTS.md` §§6, 17, 19

## Decision

One additive migration, `20261212160000_g1_09_mentor_contracts`, extends the frozen schema and shared TypeScript contracts to unblock `#70`, `#71`, `#72`, and `#73` while keeping `G0` (`AC-1`–`AC-4`), the Common ROSPIN model (`User`, `UserRole`, `Branch`, `AuditLog`, `PointTransaction`), `ExpenseStatus`, and default feature-flag safety 100% intact.

### 1. Official ROSPIN project catalog (`src/shared/contracts/projects.ts` & `prisma/seed.ts`)
- Additively expands `G0_DEMO_PROJECTS` with all 8 official ROSPIN Google Form projects: `ROSPIN_SAT_1` (`ROSPIN-SAT-1`), `FAST_EXPO` (`FAST Expo`), `ROSDC`, `ADMIN_HQ` (`Admin/HQ`), `RIVER_ROVER` (`RIVER Rover`), `ROSPIN_SCHOOL` (`ROSPIN School`), `FILIALA_CLUJ_NAPOCA` (`Filiala Cluj-Napoca`), and `OTHER` (`Altele (Other)` / `Other`).
- Retains existing G0 demo codes (`ROSDC`, `MASTERCLASS`, `ROSPIN_ACADEMY`) so protected QA suites (`tests/acceptance/**`, `tests/security/**`) remain unbroken.
- `prisma/seed.ts` mirrors `G0_DEMO_PROJECTS` idempotently into `Project` without overwriting manual deactivations.

### 2. Additive Google Form & foreign-currency fields on `ExpenseLine`
- Adds nullable columns: `supplierCui`, `description`, `originalCurrency`, `originalAmountMinor`, `exchangeRateMicros` (deterministic integer scaled × `1,000,000`; never float), `exchangeRateDate` (`DATE`), `exchangeRateSource`, `exchangeRateVerifiedById` (`FK -> User`, `ON DELETE RESTRICT`), `exchangeRateVerifiedAt`.
- `ExpenseLine.amountMinor` and `Expense.totalMinor` remain authoritative RON integer minor units (bani).
- PostgreSQL `CHECK` constraints (`ExpenseLine_foreign_currency_coherent` and `ExpenseLine_exchange_rate_verification_coherent`) enforce:
  - `RON` or `NULL` currency rows cannot carry partial foreign-currency or exchange-rate fields.
  - Non-`RON` ISO-4217 3-letter currency rows must carry positive integer `originalAmountMinor` (`<= 1,000,000,000`) and `exchangeRateMicros` (`<= 1,000,000,000`), a converted RON half-up result `((originalAmountMinor::bigint * exchangeRateMicros::bigint + 500000) / 1000000)` in `1..1,000,000,000` bani, `exchangeRateDate`, and a non-empty `exchangeRateSource`.
  - Verification actor (`exchangeRateVerifiedById`) and timestamp (`exchangeRateVerifiedAt`) are set atomically together or both `NULL`.
- Shared deterministic `BigInt` helper `convertForeignAmountToRonMinor`, exported `assertLineFreeTextSafe`, `DraftExpenseLineInputSchema` (with direct E06 IBAN checks), `PersistedSubmitExpenseSnapshotSchema`, and `ExpenseRevisionSnapshotSchema` (`g2-schemas.ts`) enforce end-to-end foreign-currency coherence and `E06` free-text IBAN rejection (`400 SENSITIVE_DATA_FORBIDDEN_IN_TEXT`) on `description`, `supplierCui`, and `exchangeRateSource`.
- Freezes Finance verification route `POST /api/expenses/:id/lines/:lineId/verify-exchange-rate` (`{ version }`, scoped `FINANCIAR`, `actorId !== authorId`, atomic `decont.currency_conversion_verified` audit) and line-edit verification reset semantics in `docs/api-contract.md`.

### 3. Automatic local OCR redaction metadata on `Attachment` (`BP-03` / `#70`)
- Adds `AUTO_OCR_REDACTION` to `AttachmentClassificationSource`.
- Adds `AttachmentAutoRedactionStatus` (`NONE`, `REDACTED`, `FAILED`; default `NONE`) and `autoRedactionDetectedKinds Json?` on `Attachment`.
- PostgreSQL `CHECK` constraint `Attachment_autoRedactionDetectedKinds_safe` enforces a strict `jsonb_path_exists` allowlist of deduplicated `'IBAN'` / `'CNP'` category strings (max 2 entries), rejecting raw IBAN/CNP values in any format, arbitrary strings, objects, and duplicates at the database layer. Application writes validate through `AutoRedactionDetectedKindsSchema`.
- Originals remain strictly restricted to scoped `FINANCIAR`; `E01` fail-closed semantics stay unchanged and additionally fail closed in `isAttachmentReadyForCoordinatorReview` whenever `autoRedactionStatus === 'FAILED'` without a verified redacted copy.

### 4. Optional OCR extraction hints & `AUTO_REDACTION_ENABLED` flag
- Additively extends `ReceiptExtractionResult` (`src/shared/contracts/ocr.ts`), `ReceiptExtractionSuggestionsSchema` (`src/shared/validation/g1-schemas.ts`), and the PostgreSQL `ReceiptExtraction_suggestions_shape` `CHECK` constraint with optional `supplierCui`, `detectedCurrency`, and `foreignAmountMinor`.
- Adds `AUTO_REDACTION_ENABLED` (default `false`) to `src/shared/contracts/feature-flags.ts`, `.env.example`, and `docker-compose.yml`.
- Keeps `MAX_UPLOAD_SIZE_BYTES=10485760` (10 MiB — does NOT adopt the Google Form's 100 MB limit), `PROJECT_BUDGETS_ENABLED=false`, and `ADVANCES_ENABLED=false`.

### 5. Opt-in OCR-First Demo Environment Profile
- Minimal G0 CI / default Docker profile keeps all G1/G2 flags `false`.
- Once QA `#25` Track 1 passes, teams may opt in locally to the OCR-first demo profile by setting:
  `OCR_ENABLED=true`, `PDF_EXTRACTION_ENABLED=true`, `DUPLICATE_REVIEW_ENABLED=true`, `AUTO_REDACTION_ENABLED=true` (while keeping `PROJECT_BUDGETS_ENABLED=false` and `ADVANCES_ENABLED=false`).

## Consequences
- Zero breaking changes for existing G0/G1/G2 rows, endpoints, or protected test suites.
- `prisma migrate deploy` applies cleanly on both an empty database and a populated G0/G1/G2 database.
- Rollback is disabling `AUTO_REDACTION_ENABLED=false`; additive nullable columns and enums remain inert in G0.
