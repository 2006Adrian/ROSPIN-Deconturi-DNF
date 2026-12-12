# G2 release gate report (`#31` / `G2-06`)

- **Verified `main`:** `c990218` (includes `#72` / PR `#76`, `#73` / PR `#77`, `#71` / PR `#78`, `#70` / PR `#79`, `#30` / PR `#83`, `#31` / PR `#84`, `#32` / PR `#85`, `#29` / PR `#86`, `#32` / PR `#87`, `#29` / PR `#88`, `#31` / PR `#89`, and `#25` / PR `#90`)
- **Date:** 2026-12-12
- **Environment (independent E17 sign-off re-run on `c990218`):** Windows 11 (`Microsoft Windows NT 10.0.26300.0`), Node.js `v26.15.0` (`npm 11.21.3`), local PostgreSQL (`rospin_deconturi_test`, clean schema `qa_g2_signoff_31`, 6 applied migrations, zero mocked DB layers); CI `verify` (job `150809065030`) and `Docker Compose startup smoke test` (job `150809065265`, including `OPS-01` backup/restore into a new Compose project) passed on `c990218` (run `49029258421`); original manual Docker Compose / Chromium 131 walkthrough recorded below on `6b5fbb8`
- **G2 profile under test:** `XLSX_EXPORT_ENABLED` and `NOTIFICATIONS_ENABLED` on (`AUTO_REDACTION_ENABLED`, `OCR_ENABLED`, and `PDF_EXTRACTION_ENABLED` also verified in `SEC-02` for `#70`), `PROJECT_BUDGETS_ENABLED` and `ADVANCES_ENABLED` off
- **Application files changed on this branch:** none

## Status

**PASS — Signed off (`E17`).** All G2 acceptance, security, privacy, concurrency, operational (`OPS-01` / `OPS-02`), accessibility (`UX-01`), and policy-guard gates pass on `main` at `c990218` (`69/69` test files, `660/660` tests, including `6/6` protected acceptance & security files / `33/33` tests; CI `verify` and `Docker Compose startup smoke test` green on run `49029258421`).

1. **Independent human reviewer sign-off (`E17`) — Completed.** All G2 application code (`#58`, `#65`–`#68`, `#83`, `#86`, `#88`) was authored by `RaresGruia` and `Tudoroku`. Independent reviewer `2006Adrian` (who authored zero G2 application code) verified the full automated matrix, static/supply-chain guards, smoke checks, production build, and CI Compose restore proof on `c990218` and signed off in the table below. `#31` is ready to close.

## Results

| Gate                                                      | Result | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `REG-01` G0 unchanged with G2 off and on                  | Pass   | `g0-acceptance` (including `#38` equal minor eligibility alongside `minor-eligibility.test.ts` 5/5), `g0-security-privacy`, `g1-acceptance`, `g1-security-privacy`; `g2-acceptance` runs the full lifecycle (with edit-after-reject revision immutability) with G2 on, and checks that with G2 / auto-redaction flags off the routes return `403 FEATURE_DISABLED`, no G2 rows or export audit entries are written, and CSV still works                                                                                                                                                                                                                                                                                      |
| `REG-02` Repeated seed and upgrade of populated databases | Pass   | `g1-upgrade`, idempotent `npm run prisma:seed` run twice back-to-back in CI `verify` and on each suite start                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `REP-01` XLSX, CSV and PDF content                        | Pass   | Exact `Expenses` (7 columns) and `#78` `ExpenseLines` (12 columns including `supplierCui`, `description`, `originalCurrency`, `originalAmount`, `exchangeRate`, `exchangeRateDate`) headers verified; Finance BNR exchange-rate verification and finalized `#71` / `#78` PDF template (`v1-rospin-hackathon` with official ROSPIN CUI `45667935`, `#38` / `#73`) verified; 1-to-1 CSV/XLSX paid row parity, unpaid excluded, formulas stored as text across supplier and description, zero formula cells, `decont.exported` audited                                                                                                                                                                                          |
| `REP-02` Totals reconcile                                 | Pass   | XLSX `Expenses.grossRon`, `ExpenseLines.amountRon`, CSV `totalRon`, and dashboard `grossPaidMinor` / `netReimbursedMinor` reconcile in exact bani, including a BNR-converted `EUR` line (`4.00 EUR × 5.0500 = 20.20 RON`) and penny-rounding lines (`0.01 + 10.10 + 20.20 = 30.31 RON`). Advance cash flows do not apply while `#37` is open                                                                                                                                                                                                                                                                                                                                                                                 |
| `SEC-01` Scope on G2 resources                            | Pass   | Another branch coordinator, another volunteer, cross-branch `FINANCIAR` (`CLUJ_NAPOCA` vs `BUCURESTI`), an editor and a participant get identical `404` bodies for existing vs missing expenses and notifications (leaving `readAt` untouched); inbox, queue and dashboard stay empty for them. `ADMIN` (`#34`) can view queue, detail (masked IBAN only) and history, but gets `403 FORBIDDEN` on XLSX/CSV export, PDF generation, `#72` FX verification and all workflow transitions (`approve`, `reject`, `verify`, `pay`)                                                                                                                                                                                                |
| `SEC-02` Full IBAN & auto-redaction (`#70`)               | Pass   | Full IBAN (compact and spaced, including legacy free-text `supplier`, `supplierCui`, `description`, `documentNumber`) absent from XLSX workbook, CSV, `#78` redacted PDF (text + raw bytes), revisions, inbox, dashboard, stored snapshots/events, audit rows and console logs. With `AUTO_REDACTION_ENABLED=true`, synthetic IBAN + CNP PDFs are automatically escalated to `RESTRICTED_SENSITIVE` / `REDACTED` with category-only metadata, non-finance downloads (`volunteer`, `coordinator`, `admin`) yield identical flattened bytes with zero PDFium text and zero OCR PII detections, `?variant=original` returns `403`, and redaction failures fail closed (`UNCLASSIFIED` / `FAILED`, `403` download, `422` submit) |
| `SEC-03` Hostile input                                    | Pass   | Missing session `401 UNAUTHENTICATED` across all G2 routes (including `POST /api/notifications/:id/read`), missing CSRF `403 CSRF_INVALID`, cross-origin `403 CSRF_ORIGIN_INVALID`, malformed IDs `404 RESOURCE_NOT_FOUND`, and invalid/repeated/unknown query params (`400 INVALID_QUERY`) across notifications, exports, summary, revisions and queue (`sort=iban`). Upload checks are covered by `g0-security-privacy`                                                                                                                                                                                                                                                                                                    |
| `NOT-01` Notifications                                    | Pass   | Five concurrent submissions give `[200, 409×4]` (`CONFLICT`), one revision, one retained attachment, and one event per authorized coordinator (excluding actor, other branch and finance); concurrent reads keep one `readAt` matching PostgreSQL and flip `unread=true` / `unread=false`; unauthorized recipients get anti-enumerated `404`                                                                                                                                                                                                                                                                                                                                                                                 |
| `OPS-01` Backup and restore                               | Pass   | PR `#83` (`7f47d14`, merged on `main`) builds the app image before capturing tar output in `scripts/restore.mjs`; verified in CI `Docker Compose startup smoke test` on `158e121` (run `49014043333`, job `150759837873`) and re-verified on `c990218` (run `49029258421`, job `150809065265`: backup, restore into new project `rospin-restore-check`, manifest proof, `backup-reconcile.mjs`, and `/api/ready`) and `tests/unit/contracts/restore.test.ts` (6/6). See Docker and browser run below for original `6b5fbb8` walkthrough                                                                                                                                                                                      |
| `OPS-02` Faults                                           | Pass   | Lost storage turns `/api/ready` to `503` (`Cache-Control: no-store`, logs `READY_STORAGE_UNAVAILABLE` without exposing the path) while `/api/health` stays `200`; a failed audit write returns `500 INTERNAL_ERROR` without leaking error details, withholds the XLSX workbook, and rolls back both `submit` (status, revisions, retained attachments, notifications) and `approve` (status, notifications)                                                                                                                                                                                                                                                                                                                  |
| `UX-01` 360 px and 200% zoom, RO and EN                   | Pass   | No horizontal page overflow on the form (RO, 360 px), inbox, coordinator, expense detail and finance pages (RO and EN, both widths) on `6b5fbb8`; keyboard-only walk recorded on `#29` (`issuecomment-7657855119`: volunteer create, upload and submit plus coordinator approve at 360 px and 1280 px, zero horizontal overflow at 360 px / 640 px in RO and EN); PR `#86` (`158e121`) fixed `RejectModal` focus restoration on Escape and Cancel and PR `#88` (`f672c42`) fixed sibling panel keys, shared `rospin-*` styles, and `AbortController` cleanup (covered in `g010-review-guards.test.ts` and `expense-detail-panels.test.ts`)                                                                                   |
| Policy guard (`#36`, `#37`)                               | Pass   | Budgets and advances stay `false` in `G2_PROFILE`, empty-env defaults (`getFeatureFlags({})` / `assertFeatureEnabled`), `.env.example`, `docker-compose.yml`, and `docker-compose.demo.yml` (`#85`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

### Do the tests catch a regression?

Each protection below was removed temporarily during initial verification on `b1eff03`. Exactly one test failed each time, the one meant to guard it:

| Protection removed            | Test that failed  |
| ----------------------------- | ----------------- |
| IBAN filter in the workbook   | `SEC-02 / E07`    |
| Recipient filter in the inbox | `REG-01 / NOT-01` |
| Visibility check on revisions | `SEC-01`          |

## Commands and output (independent E17 re-run on `main` `c990218`)

```text
$ npm run prisma:migrate:deploy
6 migrations found in prisma/migrations
All migrations have been successfully applied.

$ npm run prisma:seed
Seed completed successfully (idempotent fictional demo data).

$ npm run prisma:seed
Seed completed successfully (idempotent fictional demo data).

$ npm test
 Test Files  69 passed (69)
      Tests  660 passed (660)
   Duration  169.08s

$ npx vitest run tests/acceptance tests/security --no-file-parallelism
 Test Files  6 passed (6)
      Tests  33 passed (33)
   Duration  47.19s

$ npm run typecheck               0 errors
$ npm run lint                    0 errors
$ npm run build                   Compiled successfully in 5.5s (Next.js 15.5.29, 10/10 static pages)
$ npm run check:guards            OK: Policy & secret guards passed (no prisma db push, MIT LICENSE present, no secrets).
$ npm run check:licenses          OK: Verified 567 locked packages against allowlist.
$ node scripts/smoke-pdf-fonts.mjs
OK: generated 11141-byte PDF from bundled fonts with Romanian diacritics.
$ node scripts/smoke-ocr-docker.mjs
OK: offline local OCR/PDFium smoke passed in 2427ms (models=ron.traineddata,eng.traineddata; digital PDF_TEXT + PNG OCR + scanned PDF OCR + decode-worker verified with zero network calls).
```

## Docker and browser run (recorded on `6b5fbb8`)

Built from a clean volume at `6b5fbb8` with OCR, PDF extraction, duplicate review, XLSX and notifications on:

1. A volunteer at 360 px uploaded `dev-01-clear.png` and `dev-02-clear.jpg` from `tests/fixtures/ocr-benchmark/files`. Each was read in about 1.4 seconds and all fields matched the labels. The total was 150.00 RON.
2. The coordinator received the notification, saw only `RO00 **** 1234` and approved.
3. Finance verified, generated the numbered PDF, recorded the payment and downloaded the XLSX with the 150.00 RON expense.
4. `scripts/backup.mjs` completed and the application resumed with the same flags.
5. `scripts/restore.mjs` into a new project failed with `The attachment archive contains entries other than directories or regular files`. The archive was valid. The script had captured Docker build output as part of the archive listing. With `#83` (merged on `main` at `7f47d14` and verified in CI run `49014043333` on `158e121`) the same backup restored with matching row counts, file hashes and audit digest.

## Rerun

```sh
npm run prisma:generate
npm run prisma:migrate:deploy
npm run prisma:seed
npx vitest run tests/acceptance tests/security --no-file-parallelism
```

`DATABASE_URL` must point to a PostgreSQL database used only for tests.

## Sign-off

| Reviewer (not a G2 author) | Commit    | Date       | Decision        |
| -------------------------- | --------- | ---------- | --------------- |
| `2006Adrian`               | `c990218` | 2026-12-12 | Approved (PASS) |
