# 5-Minute OCR-First Demo & Technical Handover Guide

The demo starts from a receipt: the volunteer uploads it, the application reads it locally and fills
in the form, and people make every decision after that. All people, IBANs and receipts are fictional.

## Before the presentation

1. Start the demo profile from a clean checkout and wait for `Ready` in the log:
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.demo.yml up --build
   ```
   The plain `docker compose up --build` starts the G0 profile, where receipts are typed in by hand.
2. Open `http://localhost:3000`. It redirects to `/ro/login`.
3. Have these two files ready in a file picker, from `tests/fixtures/ocr-benchmark/files`:

   | File               | Supplier                    | Date       | Number | Amount     |
   | ------------------ | --------------------------- | ---------- | ------ | ---------- |
   | `dev-01-clear.png` | SC CAFENEA DEMO SRL         | 2026-11-05 | 0123   | 45.50 RON  |
   | `dev-02-clear.jpg` | PAPETĂRIE DEMO ȘI FIICA SRL | 2026-11-07 | 0457   | 104.50 RON |

4. Open a terminal with the `AC-3` commands from the
   [README](../README.md#ac-3-direct-curl-verification-cookie--csrf--403-self_approval_forbidden).
5. Rehearse once, then reset the data with `docker compose down -v` and start again with the demo
   command in step 1. Otherwise the second run shows duplicate warnings from the first.

## Five-minute flow

### 0:00–0:30 — The problem

- Volunteers type the same data from every receipt, and coordinators and finance check it by hand.
- Sign in as **`Demo Voluntar Cluj`**. Mention the **RO / EN** switch and that the form works on a phone.

### 0:30–2:00 — From receipt to submitted expense (`AC-1`)

1. Click **`Decont nou`**, choose **`ROSDC`** (from the official ROSPIN project catalog), click
   **`Completează IBAN fictiv demo`**, then **`Salvează ciorna`**.
2. Click **`+ Adaugă linie de cheltuială`** and, leaving the fields empty, **`Salvează linia`**.
   On a phone, open the **`Documente și linii`** step first. Point out the mandatory ROSPIN tax ID
   reminder (**`Asociația Romanian Space Initiative`**, **`CIF/CUI 45667935`**) beside the upload
   box (and note that foreign currency with manual BNR rate/date is also supported per line).
3. Choose `dev-01-clear.png`, confirm that it has no sensitive data and click **`Încarcă documentul`**.
4. The form fills itself in. Show the confidence badges and the text each value came from. Point out
   that nothing is saved until the volunteer checks it and clicks **`Salvează linia`**.
5. Repeat with `dev-02-clear.jpg`.
6. **`Total autoritar server`** shows **150,00 RON**. Click **`Depune decontul spre aprobare`**.
   On a phone the button is in the **`Verificare`** step.

### 2:00–2:45 — The coordinator decides (`AC-4`)

1. Switch to **`Demo Coordonator Cluj`** with **`Rol test`** in the top bar, open **`Notificări`** and then the expense.
2. The IBAN is masked: `RO00 **** 1234`.
3. Click **`Verifică duplicatele`**. On fresh data it finds no warnings. A warning would inform the
   coordinator and never block or reject. `Comparația vizuală a fost incompletă.` is expected here
   because the seeded sensitive receipt in Cluj (`RESTRICTED_SENSITIVE`) is excluded from visual
   comparison.
4. In **`Listă de verificare`**, `CUI beneficiar ROSPIN (45667935)` shows **`Avertizare`**. The
   second receipt was issued to another, fictional tax ID (`9999990014`) and the application noticed.
   The warning does not block approval; the coordinator decides.
5. Click **`Aprobă decontul`**.

### 2:45–3:45 — Finance verifies and pays (`AC-2`)

1. Switch to **`Demo Financiar Cluj`** (using **`Rol test`** keeps you on the same expense; otherwise
   open it from **`Financiar`**). Finance sees the full fictional IBAN.
2. Click **`Marchează verificat`**, then **`Generează PDF PRE_PAYMENT`** and open **`Descarcă PDF complet (FINANCIAR)`**
   to show the numbered PDF (`Asociația Romanian Space Initiative · CIF/CUI 45667935`, 3-column
   signature block, full IBAN only for Finance).
3. Click **`Înregistrează plata`** and **`Confirmă PAID`**. The payment itself happens outside the
   application (Finance can also click **`Generează PDF FINAL`** for `v2` under the same document
   number).
4. Open **`Financiar`** and download the month with **`Descarcă XLSX`**.

### 3:45–4:30 — Nobody approves their own expense (`AC-3`)

1. Switch to **`Demo Coordonator-Voluntar Cluj (AC-3)`** and open **`Coordonator`**. Approval is
   disabled on their own expense.
2. Run the `curl` commands. The server also answers `403 SELF_APPROVAL_FORBIDDEN`.

### 4:30–5:00 — Close

- OCR runs inside the container, with no API key and no document sent to an external service.
- Every transition and its audit entry are written together.
- State what stays off by default or deferred (`AUTO_REDACTION_ENABLED` stays off in G0 and the
  demo profile even after passing its `#25` Track 1 addendum in `#90`, budgets and advances
  remain deferred pending `#36`/`#37`, and independent G2 sign-off is tracked in `#31`), from
  [limitations](limitations.md).

## If something goes wrong

| Problem                                                          | What to do                                                                         |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Reading takes too long or fails                                  | Click **`Sari / completează manual`** and type the values from the table above     |
| A field is wrong                                                 | Correct it. Manual edits are kept, and this is a good moment to show human control |
| `CUI-ul beneficiarului lipsește` after reading the first receipt | Expected. That receipt has no buyer tax ID. Continue                               |
| Duplicate warning on a first upload                              | Data from a rehearsal is still there. Explain the warning and continue             |
| No upload reading, XLSX or notifications                         | The G0 profile is running. Restart with the command above                          |

---

## 15-Minute Technical Handover Talking Points

1. **Modular Monolith Structure:** Next.js 15 App Router + TypeScript + PostgreSQL 16 + Prisma (`prisma migrate deploy`, never `prisma db push`), cleanly separated into `src/modules/{auth,expenses,workflow,audit,attachments,reporting,ocr,duplicates,notifications,read-models}` and `src/shared/{contracts,dto,privacy,validation}`.
2. **Privacy & Security Boundaries (`E01`, `E06`, `E07`, `E08`, `E15`):**
   - Single `toExpenseDto(expense, viewer)` serializer enforces `AC-4` across JSON and SSR/RSC props.
   - `requireCsrf()` runs before domain RBAC on every mutating route; `Origin` checked against `APP_ORIGIN`.
   - `User.branch` never grants access; server computes scope strictly from `UserRole`.
   - Attachments stored outside `public/` via `StorageProvider` (`stage -> tx -> finalize`), validated by magic bytes, served with `Cache-Control: private, no-store` and `X-Content-Type-Options: nosniff`.
3. **Financial & Audit Integrity (`E05`, `E14`, `#71`, `#72`):** Integer minor units (`amountMinor`, `totalMinor`), deterministic `BigInt` foreign-currency BNR conversion with Finance verification, optimistic locking (`version`), atomic `AuditLog` inside the same PostgreSQL `$transaction` (verified by fault-injected rollback tests), and immutable `bytea` numbered PDF revisions (`v1-rospin-hackathon`, `Asociația Romanian Space Initiative · CIF/CUI 45667935`, `PRE_PAYMENT` → `FINAL` / `VOIDED`).
4. **Extensibility (`E11`):** `WorkflowService` accepts an injected `WorkflowHookRegistry` (no-op in G0 when G2 flags are off) so G1 Budgets/Advances and G2 Revisions/Notifications plug in without rewriting G0 workflow logic.
5. **Known Limitations & Open Policy Decisions:** Review [docs/limitations.md](limitations.md) (`#33`–`#39`) and [docs/licenses.md](licenses.md) (`E16`).
