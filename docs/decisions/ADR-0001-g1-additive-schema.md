# ADR-0001 — Additive G1 schema and PostgreSQL integrity constraints

- **Issue:** `#18` / `G1-01` (`CONTRACT_CHANGE`)
- **Date:** 2026-12-12
- **Status:** Proposed — needs independent QA review and maintainer approval (`AGENTS.md` §5.1, §18.1)
- **Sources:** V2 §§2.1, 3–7; Technical Errata `E02`, `E03`, `E14`; `AGENTS.md` §6

## Decision

One migration, `20261212120000_g1_additive_schema`, adds `Project`, `ProjectBudget`, `BudgetEntry`, `Advance`, `AdvanceSettlement`, `ReceiptExtraction` and `DuplicateReview`. No G0 table, column, index or row changes. The new fields on `User`, `Expense` and `Attachment` in `schema.prisma` are Prisma back-relations without a database column.

Constraints that Prisma cannot express are in the same migration as their table and are listed as `SQL:` comments above each model. `prisma migrate diff` reports no drift between the migrated database and `schema.prisma`.

## Choices that go beyond the specification text

| # | Choice | Reason |
|--:|---|---|
| 1 | The `E02` exclusion compares `"branch" WITH =` instead of `("branch"::text) WITH =`. | PostgreSQL 16 rejects the Errata sketch: `functions in index expression must be marked IMMUTABLE`. `btree_gist` supports enums directly and the rule is the same. |
| 2 | `Expense.project` has no foreign key; `Advance.project` references `Project.code`. | Historical deconts may hold any V1 code. `Advance` has no legacy rows. |
| 3 | `Project.name` holds the Romanian catalog name. The seed updates `name` but never `active`. | V2 §3 defines a single `name`; the English label stays in the static catalog. The seed runs at every container start and must not reactivate a project. |
| 4 | Settlement snapshot columns stay `NULL` until `settledAt`; then a `CHECK` requires all of them and the exact differences of V2 §7.2. | A partial or wrong financial snapshot cannot be stored. |
| 5 | `ReceiptExtraction` is unique per attachment + content hash + engine + parser. | It serves as the cache, and it is bound to the attachment, so an equal file of another user never shares a result. |
| 6 | `ReceiptExtraction.suggestions` accepts only the `ReceiptExtractionV2` keys, at most 16 KiB, and no Romanian IBAN pattern. | Raw OCR text has no place to be stored. The complete `E06` detector runs in `toStoredReceiptSuggestions`. |
| 7 | `ReceiptExtraction` and `DuplicateReview` are deleted with their attachment (`CASCADE`). | They are derived data, not financial history. `RESTRICT` would block a volunteer's delete and reveal that someone else's document matches. Decisions remain in the append-only `AuditLog`. |
| 8 | `DuplicateReview` allows one current row per unordered pair. A re-evaluation sets `supersededAt` and inserts a new row. | A changed document does not keep a stale warning, and an earlier human decision is not overwritten. |
| 9 | G1-only error codes are in `G1_ERROR_CODES`, apart from `ERROR_CODES`. | The G0 UI dictionaries are exhaustive over `ERROR_CODES` and belong to another owner. |
| 10 | `AttachmentPerceptualHash` is a separate table, added by a second migration. V2 §3 does not list it. | See the amendment below. |

## Amendment — perceptual hash cache (requested for `#22`, 2026-12-12)

Migration `20261212130000_g1_attachment_perceptual_hash` adds one table, `AttachmentPerceptualHash`. The first G1 migration is not edited.

- **Why:** without stored hashes, `#22` would have to decode every candidate file again on each evaluation.
- **Why not a column on `Attachment`:** `#18` requires the V1 tables to stay intact.
- **Key:** attachment + content hash + algorithm version. A changed file or a new algorithm gives a new row; an equal file of another user never shares one.
- **Shape:** at most 10 entries, each `null` or `<version>:<hex>` (today 153 characters, limit 225). Free text does not fit. `[]` and all-`null` are valid and mean "nothing usable to compare".
- **Delete:** `CASCADE` with the attachment, for the same reason as choice 7.

## Not decided here

Budget reservation policy and strict caps (`#36`) and advance policy (`#37`) still wait for the mentors. The schema supports the V2 proposal, but both flags stay `false`. `returnRecordedAt` is stored but not enforced, because its rule is part of `#37`.

## Consequences

- The database role that runs migrations must be allowed to create the `btree_gist` extension (trusted since PostgreSQL 13: `CREATE` on the database is enough). Otherwise the migration fails, as `E02` requires.
- Two overlapping budgets inserted at the same moment often end in a PostgreSQL deadlock (`40P01`, after a one second wait) instead of `23P01`. Never two rows, but the loser would get a `500`. `#19` should lock the project first, in the same transaction: `SELECT id FROM "Project" WHERE id = … FOR UPDATE`. The loser then always gets `409 BUDGET_PERIOD_OVERLAP` (covered by a test).
- A draft that was ever linked to an advance cannot be physically deleted (`RESTRICT`, `E03`). `#20` must give that case a clean `409`.
- Application rules that a row constraint cannot hold remain with the services: append-only `BudgetEntry`, immutable settled rows, matching author/project/branch, self-approval.
- Rollback is disabling the flags. The tables can stay, since G0 never reads them.
