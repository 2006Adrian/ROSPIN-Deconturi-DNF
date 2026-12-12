# G2 release gate report (`#31` / `G2-06`)

- **Verified `main`:** `8515533` (includes `#72` / PR `#76`, `#70` / PR `#79`, `#71` / PR `#78`, and `#73` / PR `#77`)
- **Date:** 2026-12-12
- **Environment (latest re-run on `8515533`):** Windows 11, Node.js, local PostgreSQL 18.6 (`rospin_deconturi`, 6 applied migrations, zero mocked DB layers); original Docker Compose / backup-restore / Chromium 131 run recorded below on `6b5fbb8`
- **G2 profile under test:** `XLSX_EXPORT_ENABLED` and `NOTIFICATIONS_ENABLED` on (`AUTO_REDACTION_ENABLED`, `OCR_ENABLED`, and `PDF_EXTRACTION_ENABLED` also verified in `SEC-02` for `#70`), `PROJECT_BUDGETS_ENABLED` and `ADVANCES_ENABLED` off
- **Application files changed on this branch:** none

## Status

**The gate is not signed off.** The automated matrix passes on `8515533` (including merged PRs `#77`, `#78`, and `#79`, with `REP-01`/`REP-02` extended for `#71`/`#72` and `SEC-02` extended for `#70` auto-redaction). Three items remain before `#31` can close:

1. **Independent human reviewer sign-off (`E17`).** These tests were originally prepared from an account that also authored part of the G2 code (`#58`, and the first versions of `#65`–`#68`) and hardened in follow-up review. An independent reviewer who did not write the G2 code has to verify and sign off in the table below.
2. **Restore defect (`OPS-01`).** Restoring into a new Compose project still fails on `8515533` while PR `#83` remains open.
3. **Keyboard-only accessibility walk (`UX-01`) & post-`8515533` Docker/browser spot-check.** A manual keyboard-only walk was not performed, and the Docker Compose + Chromium 131 walkthrough below was executed on `6b5fbb8` (re-run in Docker once `#83` merges).

## Results

| Gate | Result | Evidence |
|---|---|---|
| `REG-01` G0 unchanged with G2 off and on | Pass | `g0-acceptance`, `g0-security-privacy`, `g1-acceptance`, `g1-security-privacy`; `g2-acceptance` runs the full lifecycle (with edit-after-reject revision immutability) with G2 on, and checks that with G2 / auto-redaction flags off the routes return `403 FEATURE_DISABLED`, no G2 rows or export audit entries are written, and CSV still works |
| `REG-02` Repeated seed and upgrade of populated databases | Pass | `g1-upgrade`, seed run on each suite start |
| `REP-01` XLSX, CSV and PDF content | Pass | Exact `Expenses` (7 columns) and `#78` `ExpenseLines` (12 columns including `supplierCui`, `description`, `originalCurrency`, `originalAmount`, `exchangeRate`, `exchangeRateDate`) headers verified; Finance BNR exchange-rate verification and finalized `#78` PDF template (`v1-rospin-hackathon`) verified; 1-to-1 CSV/XLSX paid row parity, unpaid excluded, formulas stored as text across supplier and description, zero formula cells, `decont.exported` audited |
| `REP-02` Totals reconcile | Pass | XLSX `Expenses.grossRon`, `ExpenseLines.amountRon`, CSV `totalRon`, and dashboard `grossPaidMinor` / `netReimbursedMinor` reconcile in exact bani, including a BNR-converted `EUR` line (`4.00 EUR × 5.0500 = 20.20 RON`) and penny-rounding lines (`0.01 + 10.10 + 20.20 = 30.31 RON`). Advance cash flows do not apply while `#37` is open |
| `SEC-01` Scope on G2 resources | Pass | Another branch coordinator, another volunteer, cross-branch `FINANCIAR` (`CLUJ_NAPOCA` vs `BUCURESTI`), an editor and a participant get identical `404` bodies for existing vs missing expenses and notifications; inbox, queue and dashboard stay empty for them. `ADMIN` can view queue, detail (masked IBAN only) and history, but gets `403 FORBIDDEN` on export and all workflow transitions (`approve`, `reject`, `verify`, `pay`) |
| `SEC-02` Full IBAN & auto-redaction (`#70`) | Pass | Full IBAN (compact and spaced, including legacy free-text `supplier`, `supplierCui`, `description`, `documentNumber`) absent from XLSX workbook, CSV, `#78` redacted PDF (text + raw bytes), revisions, inbox, dashboard, stored snapshots/events, audit rows and console logs. With `AUTO_REDACTION_ENABLED=true`, synthetic IBAN + CNP PDFs are automatically escalated to `RESTRICTED_SENSITIVE` / `REDACTED` with category-only metadata, non-finance downloads yield flattened bytes with zero PDFium text and zero OCR PII detections, `?variant=original` returns `403`, and redaction failures fail closed (`UNCLASSIFIED` / `FAILED`, `403` download, `422` submit) |
| `SEC-03` Hostile input | Pass | Missing session `401 UNAUTHENTICATED` across all G2 routes (including `POST /api/notifications/:id/read`), missing CSRF `403 CSRF_INVALID`, cross-origin `403 CSRF_ORIGIN_INVALID`, malformed IDs `404 RESOURCE_NOT_FOUND`, and invalid/repeated/unknown query params (`400 INVALID_QUERY`) across notifications, exports, summary, revisions and queue (`sort=iban`). Upload checks are covered by `g0-security-privacy` |
| `NOT-01` Notifications | Pass | Five concurrent submissions give `[200, 409×4]` (`CONFLICT`), one revision, one retained attachment, and one event per authorized coordinator (excluding actor, other branch and finance); concurrent reads keep one `readAt` matching PostgreSQL and flip `unread=true` / `unread=false`; unauthorized recipients get anti-enumerated `404` |
| `OPS-01` Backup and restore | **Fail on `main`, pass with `#83`** | See Docker and browser run below (`#83` still open) |
| `OPS-02` Faults | Pass | Lost storage turns `/api/ready` to `503` (`Cache-Control: no-store`, logs `READY_STORAGE_UNAVAILABLE` without exposing the path) while `/api/health` stays `200`; a failed audit write returns `500 INTERNAL_ERROR` without leaking error details, withholds the XLSX workbook, and rolls back both `submit` (status, revisions, retained attachments, notifications) and `approve` (status, notifications) |
| `UX-01` 360 px and 200% zoom, RO and EN | Pass, with one gap | No horizontal page overflow on the form (RO, 360 px), inbox, coordinator, expense detail and finance pages (RO and EN, both widths) on `6b5fbb8`. A keyboard-only walk was not done |
| Policy guard (`#36`, `#37`) | Pass | Budgets and advances stay `false` in `G2_PROFILE`, empty-env defaults (`getFeatureFlags({})` / `assertFeatureEnabled`), `.env.example`, and `docker-compose.yml` |

### Do the tests catch a regression?

Each protection below was removed temporarily during initial verification on `b1eff03`. Exactly one test failed each time, the one meant to guard it:

| Protection removed | Test that failed |
|---|---|
| IBAN filter in the workbook | `SEC-02 / E07` |
| Recipient filter in the inbox | `REG-01 / NOT-01` |
| Visibility check on revisions | `SEC-01` |

## Commands and output (re-run on `main` `8515533`)

```text
$ npm test
 Test Files  67 passed (67)
      Tests  642 passed (642)

$ npx vitest run tests/acceptance tests/security --no-file-parallelism
 Test Files  6 passed (6)
      Tests  25 passed (25)

$ npm run typecheck        0 errors
$ npm run lint             0 errors
$ npm run build            Compiled successfully
$ npm run check:guards     OK
$ npm run check:licenses   OK: Verified 567 locked packages against allowlist.
```

## Docker and browser run (recorded on `6b5fbb8`)

Built from a clean volume at `6b5fbb8` with OCR, PDF extraction, duplicate review, XLSX and notifications on:

1. A volunteer at 360 px uploaded `dev-01-clear.png` and `dev-02-clear.jpg` from `tests/fixtures/ocr-benchmark/files`. Each was read in about 1.4 seconds and all fields matched the labels. The total was 150.00 RON.
2. The coordinator received the notification, saw only `RO00 **** 1234` and approved.
3. Finance verified, generated the numbered PDF, recorded the payment and downloaded the XLSX with the 150.00 RON expense.
4. `scripts/backup.mjs` completed and the application resumed with the same flags.
5. `scripts/restore.mjs` into a new project failed with `The attachment archive contains entries other than directories or regular files`. The archive was valid. The script had captured Docker build output as part of the archive listing. With `#83` the same backup restored with matching row counts, file hashes and audit digest.

## Rerun

```sh
npm run prisma:generate
npm run prisma:migrate:deploy
npm run prisma:seed
npx vitest run tests/acceptance tests/security --no-file-parallelism
```

`DATABASE_URL` must point to a PostgreSQL database used only for tests.

## Sign-off

| Reviewer (not a G2 author) | Commit | Date | Decision |
|---|---|---|---|
| | | | |
