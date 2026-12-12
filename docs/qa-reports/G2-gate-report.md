# G2 release gate report (`#31` / `G2-06`)

- **Verified `main`:** `b1eff03` (includes `#72` from PR `#76`)
- **Date:** 2026-12-12
- **Environment:** Windows 11, Node.js 24.11.1, PostgreSQL in Docker on a fresh database, Docker Compose, headless Chromium 131
- **G2 profile under test:** `XLSX_EXPORT_ENABLED` and `NOTIFICATIONS_ENABLED` on, `PROJECT_BUDGETS_ENABLED` and `ADVANCES_ENABLED` off
- **Application files changed on this branch:** none

## Status

**The gate is not signed off.** The automated matrix passes. Three items remain before `#31` can close:

1. **Independent reviewer (`E17`).** These tests were prepared from the account that also authored part of the G2 code (`#58`, and the first versions of `#65`–`#68`). Someone who did not write that code has to review the assertions, rerun them and sign.
2. **Restore defect (`OPS-01`).** Restoring into a new Compose project fails on this `main`. PR `#83` fixes it.
3. **PRs `#77`, `#78` and `#79`.** They change the PDF, the XLSX columns, the form and attachment redaction. Rerun this matrix after they merge, and extend `SEC-02` to automatically redacted copies (`#70`).

## Results

| Gate | Result | Evidence |
|---|---|---|
| `REG-01` G0 unchanged with G2 off and on | Pass | `g0-acceptance`, `g0-security-privacy`; `g2-acceptance` runs the full lifecycle with G2 on, and checks that with G2 off the routes return `403 FEATURE_DISABLED`, no G2 rows are written and CSV still works |
| `REG-02` Repeated seed and upgrade of populated databases | Pass | `g1-upgrade`, seed run on each suite start |
| `REP-01` XLSX and CSV content | Pass | Same paid expenses in both, unpaid excluded, formulas stored as text, no formula cells |
| `REP-02` Totals reconcile | Pass | XLSX sum equals the dashboard total in exact bani, on amounts prone to rounding errors. Advance cash flows do not apply while `#37` is open |
| `SEC-01` Scope on G2 resources | Pass | Another branch, another volunteer, an editor and a participant get the same `404` for an existing and a missing expense; inbox, queue and dashboard stay empty for them. `ADMIN` can view history but cannot export, approve or see the IBAN |
| `SEC-02` Full IBAN | Pass | Searched, including spaced forms, in the workbook, revisions, inbox, dashboard, stored snapshots and events, audit rows and console logs |
| `SEC-03` Hostile input | Pass | Missing session `401`, missing CSRF `403`, invalid, repeated and unknown parameters `400`. Upload checks are covered by `g0-security-privacy` |
| `NOT-01` Notifications | Pass | Five concurrent submissions give one revision and one event per person; concurrent reads keep one read time; another recipient gets `404` |
| `OPS-01` Backup and restore | **Fail on `b1eff03`, pass with `#83`** | See below |
| `OPS-02` Faults | Pass | Lost storage turns readiness to `503` without exposing the path; a failed audit write withholds the workbook and rolls back the transition with its events |
| `UX-01` 360 px and 200% zoom, RO and EN | Pass, with one gap | No horizontal page overflow on the form (RO, 360 px), inbox, coordinator, expense detail and finance pages (RO and EN, both widths). A keyboard-only walk was not done |
| Policy guard (`#36`, `#37`) | Pass | Budgets and advances stay off |

### Do the tests catch a regression?

Each protection below was removed temporarily. Exactly one test failed each time, the one meant to guard it:

| Protection removed | Test that failed |
|---|---|
| IBAN filter in the workbook | `SEC-02 / E07` |
| Recipient filter in the inbox | `REG-01 / NOT-01` |
| Visibility check on revisions | `SEC-01` |

## Commands and output

```text
$ npm test
 Test Files  64 passed (64)
      Tests  605 passed (605)

$ npx vitest run tests/acceptance tests/security --no-file-parallelism
 Test Files  6 passed (6)
      Tests  24 passed (24)

$ npm run typecheck        0 errors
$ npm run lint             0 errors
$ npm run build            Compiled successfully
$ npm run check:guards     OK
$ npm run check:licenses   OK: Verified 567 locked packages against allowlist.
```

Lint and the two policy checks ran on `6b5fbb8`, before `#76` merged. CI repeats them on this PR.

## Docker and browser run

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
