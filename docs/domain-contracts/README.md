# Frozen Domain Contracts (G0)

Owner: **DEV1 (`#6` / `G0-01`)**  
Post-freeze modifications require a `CONTRACT_CHANGE` issue + ADR in `docs/decisions/`.

## Frozen TypeScript Contracts (`src/shared/contracts/`)

1. **`errors.ts`** — `ERROR_CODES`, `AppError`, `toErrorResponse` (`E08`).
2. **`projects.ts`** — `G0_DEMO_PROJECTS` static fictional catalog (`ROSDC`, `MASTERCLASS`, `ROSPIN_ACADEMY`), `isValidG0ProjectCode`. G0 uses string/code values in `Expense.project`; persistent `Project` table is additive in G1 (`#18`).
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
