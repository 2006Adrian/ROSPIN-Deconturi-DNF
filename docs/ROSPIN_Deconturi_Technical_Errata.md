# ROSPIN Deconturi — Technical Errata

**Document complementar pentru V1 și V2**  
**Proiect:** ROSPIN Platform — Modulul 3: Deconturi  
**Eveniment:** Code & Cookies 2026  
**Beneficiar:** Romanian Space Initiative (ROSPIN), filiala
Cluj-Napoca  
**Sursa normativă:** `ROSPIN 3.docx.pdf`, 8 pagini  
**Documente de bază:** `ROSPIN_Deconturi_Plan_V1.md` și
`ROSPIN_Deconturi_Plan_V2_Addendum.md`  
**Status:** specificație tehnică propusă pentru contract freeze; nu
reprezintă aprobare ROSPIN, opinie juridică sau validare contabilă.

------------------------------------------------------------------------

## 0. Scop, autoritate și reguli de interpretare

Acest document **completează și corectează punctual** V1 și V2. Nu le
înlocuiește și nu introduce un V3. V1 rămâne fundația MVP-ului; V2
rămâne addendum-ul de maturizare și extensii.

Ordinea de autoritate:

1.  PDF-ul oficial ROSPIN — cerințe și criterii de acceptare.
2.  Clarificări documentate ale mentorilor ROSPIN, numai dacă sunt
    compatibile cu PDF-ul.
3.  V1 — fundația tehnică.
4.  V2 — extensii aditive.
5.  Acest Technical Errata — suprascrie **numai** punctele V1/V2
    identificate explicit mai jos.

Dacă două cerințe par incompatibile, implementarea se oprește la acel
punct și se înregistrează `BLOCKED_POLICY`; agentul nu inventează o
regulă financiară, juridică sau de acces.

### 0.1 Etichete

- **\[PDF\]** — cerință explicită sau criteriu oficial din PDF.
- **\[V1\]** — contract de bază deja stabilit în V1.
- **\[V2\]** — extensie deja stabilită în V2.
- **\[DECISION\]** — decizie tehnică adoptată pentru implementare.
- **\[BLOCKED_POLICY\]** — necesită confirmarea mentorilor înainte de
  activare.

### 0.2 Invariante care nu se negociază

- Modelul comun ROSPIN și numele câmpurilor sale nu se redenumesc.
- Se folosesc numai date fictive; fără CNP, IBAN, adresă sau alte date
  reale.
- Stările `Expense` rămân exact `DRAFT`, `SUBMITTED`, `APPROVED`,
  `VERIFIED`, `PAID`, `REJECTED`.
- Sumele se stochează și se calculează în bani întregi, nu `float`.
- `COORDONATOR_FILIALA` aprobă, `FINANCIAR` verifică și marchează plata,
  conform fluxului de bază.
- Nimeni nu își poate aproba propriul decont, inclusiv prin request HTTP
  direct și indiferent de rolurile multiple.
- IBAN-ul complet apare numai pentru `FINANCIAR` autorizat.
- Acțiunile importante și `AuditLog` sunt atomice în aceeași tranzacție
  DB.
- Orice input se validează server-side cu Zod.
- OCR-ul și semnalele de duplicate sunt asistive; nu aprobă, nu plătesc
  și nu schimbă singure date financiare confirmate.
- Aplicația rulează local, fără deploy pe conturi personale și fără
  acces la sistemele reale ROSPIN.

------------------------------------------------------------------------

## 1. Rezumatul deciziilor obligatorii pentru contract freeze

| ID  | Decizie                                                                  | Nivel                | Efect                                              |
|-----|--------------------------------------------------------------------------|----------------------|----------------------------------------------------|
| E01 | Clasificarea accesului la atașamente și fluxul `UNCLASSIFIED → STANDARD` | \[DECISION\]         | Elimină blocajul aprobării coordonatorului         |
| E02 | Excluderea suprapunerii perioadelor `ProjectBudget` prin SQL PostgreSQL  | \[DECISION\]         | Integritate concurentă în DB                       |
| E03 | Unlink/relink `AdvanceSettlement` prin istoric și partial unique indexes | \[DECISION\]         | Fără ștergere de istoric și fără blocaj la relink  |
| E04 | Fixture-uri pentru minorii de 15 și 17 ani și test negativ fără acord    | \[PDF\]/\[DECISION\] | Seed conform și demonstrație corectă               |
| E05 | Ciclu de viață explicit pentru PDF, revizii și `VOIDED`                  | \[DECISION\]         | Fără documente contradictorii sub același număr    |
| E06 | Detectare IBAN strictă în câmpurile text libere                          | \[DECISION\]         | Protecție fără regex excesiv de larg               |
| E07 | DTO unic și contract explicit pentru PATCH IBAN                          | \[DECISION\]         | Fără scurgere RSC și fără suprascriere accidentală |
| E08 | CSRF cu token obligatoriu și cod distinct de eroarea de domeniu          | \[DECISION\]         | Test curl autentic, sigur și reproductibil         |
| E09 | Validare diferită pentru salvarea `DRAFT` și `submit`                    | \[DECISION\]         | Draft-uri parțiale permise, submit complet         |
| E10 | `StorageProvider` pentru atașamente; PDF-uri generate în PostgreSQL      | \[DECISION\]         | Storage izolat și audit atomic                     |
| E11 | Hook-uri tranzacționale prin dependency injection                        | \[DECISION\]         | G0 decuplat de extensiile V2                       |
| E12 | Font local cu diacritice românești pentru PDF                            | \[DECISION\]         | PDF valid în română                                |
| E13 | Test OCR executat în containerul Docker final                            | \[DECISION\]         | Fără „merge în dev, crapă în Docker”               |
| E14 | Teste PostgreSQL reale pentru atomicitate și concurență                  | \[DECISION\]         | Dovadă reală, nu mock                              |
| E15 | Algoritm determinist pentru `Expense.branch` multi-filială               | \[DECISION\]         | Scope clar pentru roluri globale și locale         |
| E16 | Licențe și resurse verificate automat și documentate                     | \[PDF\]/\[DECISION\] | Predare MIT fără dependențe neverificate           |
| E17 | Protecția testelor și release gates G0/G1/G2                             | \[DECISION\]         | Integrare controlată a agenților                   |

------------------------------------------------------------------------

## 2. E01 — Clasificarea documentelor și accesul coordonatorului

### 2.1 Problema corectată

V2 §12 restricționează originalele neverificate/suspecte la `FINANCIAR`.
Dacă orice upload nou este implicit `UNCLASSIFIED`, coordonatorul nu
poate consulta bonul înainte de aprobarea `SUBMITTED → APPROVED`. Acest
lucru poate bloca testul oficial AC-1/AC-2.

PDF-ul cere ca voluntarul să atașeze fotografia/PDF-ul documentului, iar
coordonatorul să aprobe înainte de intervenția financiarului (PDF
pp. 6–8). Prin urmare, profilul de demo trebuie să aibă o cale explicită
și sigură pentru documentele standard.

### 2.2 Contractul de clasificare

Se adaugă pe `Attachment`:

``` text
sensitivityStatus:
  STANDARD
  RESTRICTED_SENSITIVE
  UNCLASSIFIED

classificationSource:
  UPLOADER_ATTESTATION
  FINANCE_REVIEW
  DEMO_FIXTURE

classifiedById?
classifiedAt?
redactedStorageKey?
redactedSha256?
redactionVerifiedById?
redactionVerifiedAt?
```

Aceste câmpuri sunt extensii tehnice, nu câmpuri impuse de PDF.

| Stare                  | Acces la original                               | Acces nefinanciar                              |
|------------------------|-------------------------------------------------|------------------------------------------------|
| `STANDARD`             | Autor, coordonator în scope, financiar în scope | Originalul, prin ruta autorizată               |
| `RESTRICTED_SENSITIVE` | Numai `FINANCIAR` autorizat                     | Copie redactată verificată; altfel placeholder |
| `UNCLASSIFIED`         | Numai `FINANCIAR` autorizat                     | Copie redactată verificată; altfel placeholder |

Accesul rămâne condiționat de rol, filială, autor și resursa concretă.
Clasificarea nu înlocuiește RBAC.

### 2.3 Regula pentru profilul de hackathon/demo

- La upload, voluntarul trebuie să facă o alegere explicită:
  - confirmă că a verificat documentul și că acesta nu conține date care
    trebuie restricționate → serverul setează `STANDARD`;
  - declară că documentul conține date sensibile → serverul setează
    `RESTRICTED_SENSITIVE`;
  - nu oferă nicio confirmare → serverul păstrează `UNCLASSIFIED`.
- Checkbox-ul de confirmare nu este bifat implicit.
- Clientul nu poate trimite arbitrar `sensitivityStatus=STANDARD`;
  serverul derivează starea din acțiunea explicită și verifică autorul.
- În AC-1/AC-2, voluntarul confirmă explicit `STANDARD` pentru cele două
  bonuri fictive. Astfel, coordonatorul poate vedea justificativele și
  poate aproba fără să aștepte `FINANCIAR`.
- Fixture-urile sintetice sensibile sunt marcate `RESTRICTED_SENSITIVE`
  prin seed (`DEMO_FIXTURE`), nu printr-o detecție OCR pretins
  infailibilă.
- `UNCLASSIFIED` rămâne o cale de siguranță și o extensie pentru un flux
  de producție; nu este starea implicită a bonurilor standard din demo.

### 2.4 Schimbarea clasificării

- Autorul poate trece un atașament `UNCLASSIFIED` în `STANDARD` numai în
  `DRAFT` sau `REJECTED`, printr-o nouă confirmare explicită.
- Autorul poate declara un atașament `RESTRICTED_SENSITIVE` în orice
  stare în care are dreptul să îl atașeze sau să îl înlocuiască.
- `FINANCIAR` poate clasifica un document ca `RESTRICTED_SENSITIVE` după
  revizuire și poate înregistra verificarea unei copii redactate.
- O clasificare `RESTRICTED_SENSITIVE` nu poate fi coborâtă automat la
  `STANDARD` de OCR sau de autor.
- Orice schimbare de clasificare, generare/verificare a copiei redactate
  și acces la originalul restricționat se auditează fără a copia
  conținutul sensibil în `AuditLog.details`.

Dacă un document `UNCLASSIFIED` sau `RESTRICTED_SENSITIVE` nu are copie
redactată verificată, coordonatorul nu poate aproba decontul pe baza
unui placeholder. API-ul returnează `409 ATTACHMENT_REVIEW_REQUIRED`,
fără schimbarea stării. Această situație nu apare în fluxul oficial de
demo, unde bonurile sunt `STANDARD` prin confirmare explicită.

**Limitare importantă:** confirmarea voluntarului este suficientă pentru
fixture-urile fictive ale hackathonului, nu reprezintă o garanție de
protecție pentru documente reale. În producție, ROSPIN trebuie să aprobe
politica de clasificare, revizuire și redactare.

### 2.5 Teste de acceptare E01

- AC-1: upload-ul standard confirmat de voluntar este vizibil
  coordonatorului autorizat înainte de aprobare.
- Upload fără confirmare → `UNCLASSIFIED`; originalul nu este returnat
  coordonatorului.
- Fixture `RESTRICTED_SENSITIVE` → originalul este disponibil numai
  financiarului.
- Copia redactată este disponibilă nefinanciar numai după verificare
  explicită.
- Un coordonator nu poate aproba un decont dacă justificativul
  restricționat necesar nu are copie verificată.
- Niciun endpoint alternativ, Server Component, export sau URL direct nu
  ocolește clasificarea.

------------------------------------------------------------------------

## 3. E02 — Integritatea perioadelor `ProjectBudget`

V2 §3 propune `ProjectBudget(periodStart, periodEnd)` fără suprapuneri
ambigue. Verificarea numai în TypeScript este vulnerabilă la două
inserări concurente.

### 3.1 Decizie

**\[DECISION\]** Integritatea este impusă de PostgreSQL printr-o migrare
SQL manuală, versionată prin Prisma Migrate.

- `periodStart` și `periodEnd` sunt coloane PostgreSQL `DATE`
  (`DateTime @db.Date` în Prisma).
- Ambele sunt obligatorii.
- `branch` și `projectId` sunt obligatorii.
- Intervalele sunt inclusive la ambele capete (`daterange(..., '[]')`).
- Pentru aceeași pereche `(projectId, branch)`, două intervale nu se pot
  suprapune.
- `periodStart` trebuie să fie mai mic sau egal cu `periodEnd`.

### 3.2 Migrare SQL orientativă

Numele de tabel/coloane de mai jos presupun numele Prisma fără
`@@map`/`@map`; dacă naming map-ul este schimbat înainte de Contract
Freeze, migrarea se adaptează o singură dată și apoi se îngheață.

``` sql
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE "ProjectBudget"
  ADD CONSTRAINT "ProjectBudget_period_valid"
  CHECK ("periodStart" <= "periodEnd");

ALTER TABLE "ProjectBudget"
  ALTER COLUMN "projectId" SET NOT NULL,
  ALTER COLUMN "branch" SET NOT NULL,
  ALTER COLUMN "periodStart" SET NOT NULL,
  ALTER COLUMN "periodEnd" SET NOT NULL;

ALTER TABLE "ProjectBudget"
  ADD CONSTRAINT "ProjectBudget_no_overlapping_periods"
  EXCLUDE USING gist (
    "projectId" WITH =,
    ("branch"::text) WITH =,
    daterange("periodStart", "periodEnd", '[]') WITH &&
  );
```

Migrarea reală trebuie să verifice și să curețe orice intervale istorice
suprapuse înainte de adăugarea constrângerii. Nu se șterg sau ajustează
automat date financiare pentru a face migrarea să treacă.

### 3.3 Reguli Prisma

- Prisma nu exprimă nativ `EXCLUDE USING gist`.
- Constrângerea rămâne în migrarea SQL și este verificată prin teste
  PostgreSQL reale.
- În `schema.prisma` se păstrează modelul și tipurile coloanelor;
  comentariile/documentația indică explicit constrângerea SQL
  suplimentară.
- Nu se folosește `prisma db push`; vezi `AGENTS.md`.
- Dacă `btree_gist` nu poate fi creat în mediul de test, migrarea
  trebuie să eșueze clar; nu se înlocuiește cu o verificare concurentă
  numai în TypeScript.

### 3.4 Teste E02

- Perioade adiacente fără zile comune sunt acceptate.
- Perioade care se suprapun pentru același proiect și aceeași filială
  sunt respinse de DB.
- Perioade identice pentru proiecte diferite sunt permise.
- Perioade identice pentru filiale diferite sunt permise.
- `periodStart > periodEnd` este respins.
- Două inserări concurente suprapuse: cel mult una reușește.
- Migrarea funcționează de la DB goală în Docker Compose.

------------------------------------------------------------------------

## 4. E03 — Ciclul de viață `AdvanceSettlement` și unlink/relink

V2 §3 propune `advanceId` și `expenseId` unice. Unicitatea permanentă nu
permite relink după un unlink valid, iar hard-delete-ul ar distruge
istoricul financiar.

### 4.1 Decizie

**\[DECISION\]** `AdvanceSettlement` este istoric, nu un rând care se
șterge la unlink.

Câmpuri suplimentare:

``` text
linkedAt: DateTime
unlinkedAt: DateTime?
settledAt: DateTime?
```

- Asocierea este activă când `unlinkedAt IS NULL`.
- Unlink-ul setează `unlinkedAt`; nu șterge rândul.
- Relink-ul creează un rând nou.
- Un settlement finalizat (`settledAt IS NOT NULL`) este imutabil și nu
  poate fi unlink-uit sau relink-uit.
- Un rând unlink-uit nu poate fi settled.
- Nu se șterge niciun istoric financiar prin cascade.

### 4.2 Partial unique indexes

Prisma nu exprimă nativ partial unique indexes. Se elimină
`@unique`/`@@unique` permanente de pe `advanceId` și `expenseId` din
schema Prisma și se păstrează integritatea în migrarea SQL.

``` sql
-- Eliminați indexurile/constraint-urile permanente create anterior,
-- folosind numele exacte din migrarea deja aplicată.
DROP INDEX IF EXISTS "AdvanceSettlement_advanceId_key";
DROP INDEX IF EXISTS "AdvanceSettlement_expenseId_key";

CREATE UNIQUE INDEX "AdvanceSettlement_one_active_per_advance"
  ON "AdvanceSettlement" ("advanceId")
  WHERE "unlinkedAt" IS NULL;

CREATE UNIQUE INDEX "AdvanceSettlement_one_active_per_expense"
  ON "AdvanceSettlement" ("expenseId")
  WHERE "unlinkedAt" IS NULL;

ALTER TABLE "AdvanceSettlement"
  ADD CONSTRAINT "AdvanceSettlement_unlinked_not_settled"
  CHECK ("unlinkedAt" IS NULL OR "settledAt" IS NULL);
```

Dacă migrarea existentă a creat unique constraints în loc de indexuri
independente, acestea se elimină cu `ALTER TABLE ... DROP CONSTRAINT`
folosind numele reale. Nu se presupune numele fără inspectarea
migrațiilor aplicate.

### 4.3 Reguli operaționale

- Un avans are maximum o asociere activă.
- Un decont justifică maximum un avans activ.
- Unlink este permis numai cât timp `settledAt IS NULL` și decontul se
  află în `DRAFT` sau `REJECTED`.
- Unlink-ul și auditul sunt în aceeași tranzacție.
- Relink-ul validează autorul, proiectul, filiala, statusul avansului și
  statusul decontului.
- După settlement, rândul și valorile sale snapshot nu se modifică.
- `DELETE /api/expenses/:id/advance` este o acțiune de unlink logic, nu
  `DELETE` fizic.
- Erorile de unicitate DB se mapează la `409 ADVANCE_ALREADY_LINKED`,
  fără divulgarea altor resurse.

### 4.4 Teste E03

- Unlink înainte de settlement păstrează rândul istoric.
- Același avans poate fi legat ulterior de un alt decont eligibil.
- Un al doilea link activ pentru același avans eșuează.
- Un al doilea avans activ pentru același decont eșuează.
- Unlink după settlement e refuzat.
- Relink și settlement concurente nu pot crea două asocieri active sau
  două finalizări.
- Rollback-ul auditului anulează unlink-ul/relink-ul.

------------------------------------------------------------------------

## 5. E04 — Minorii din seed și regula acordului parental

PDF-ul comun (p. 3) spune că un utilizator sub 16 ani își poate face
cont doar cu acordul unui părinte și cere păstrarea `birthDate`. PDF-ul
(p. 4) cere doi utilizatori minori în seed: unul de 15 ani și unul de 17
ani.

### 5.1 Seed corect

- Seed-ul conține un utilizator fictiv de 15 ani, cu un marker sintetic
  că acordul parental a fost consemnat pentru fixture-ul demo.
- Seed-ul conține un utilizator fictiv de 17 ani; regula de acord pentru
  sub 16 ani nu se aplică acestui fixture.
- Nu se colectează nume, email, semnătură, document sau alte date ale
  unui părinte real.
- Nu se creează în seed un utilizator activ de 15 ani fără acord.
- Nu se modifică modelul comun `User` prin redenumirea sau eliminarea
  câmpurilor oficiale. Dacă este necesar un marker pentru demo, se
  folosește un fixture separat sau un câmp aditiv clar documentat ca
  sintetic.

### 5.2 Test negativ

Se testează funcția pură de eligibilitate folosită de un eventual flux
de creare cont:

``` text
age < 16 AND parentalConsentRecorded = false  -> reject
age < 16 AND parentalConsentRecorded = true   -> allow
age >= 16                                     -> allow under this specific rule
```

Testul pentru 15 ani fără acord nu persistă un `User` activ. Nu se
implementează un sistem real de înregistrare a conturilor în acest
modul.

### 5.3 Limita interpretării

Aceasta implementează numai regula explicită din PDF pentru pragul sub
16 ani. Nu reprezintă o evaluare completă GDPR și nu inventează
restricții suplimentare pentru depunerea deconturilor de către minori.
Orice politică suplimentară se clarifică cu mentorii.

------------------------------------------------------------------------

## 6. E05 — Numerotarea, reviziile și invalidarea PDF-urilor

PDF-ul cere documentul „Decont de cheltuieli”, cu număr, pentru semnare
și arhivă (p. 7). V1 permite generarea în `VERIFIED` sau `PAID` și
prevede că re-descărcarea nu regenerează/renumerotează documentul.
PDF-ul oficial nu stabilește momentul exact sau politica reviziilor;
următoarele sunt decizii tehnice.

### 6.1 Model de registru

Se separă identitatea documentului de reviziile sale:

`ExpenseDocument`:

- `id`, `expenseId`, `documentNumber` (unic global),
- `expenseContentVersion` (versiunea conținutului depus; distinctă de
  `Expense.version`, care protejează concurența),
- `lifecycleStatus: ACTIVE | VOIDED`,
- `createdAt`, `voidedAt?`, `voidReason?`.

`ExpenseDocumentRevision`:

- `id`, `expenseDocumentId`, `revision` (unic în cadrul documentului),
- `kind: PRE_PAYMENT | FINAL`,
- `statusAtGeneration: VERIFIED | PAID`,
- `expenseRowVersionAtGeneration`,
- `templateVersion`, `generatedById`, `generatedAt`,
- `fullPdfBytes` (`Bytes`/PostgreSQL `bytea`),
- `redactedPdfBytes` (`Bytes`/PostgreSQL `bytea`),
- `fullSha256`, `redactedSha256`.

Câmpurile și tabelul de revizie sunt extensii tehnice. IBAN-ul complet
nu se copiază în snapshot-uri JSON generice sau în `AuditLog.details`.

### 6.2 Reguli de generare

1.  Prima generare în `VERIFIED`:
    - alocă un număr unic dintr-o secvență DB;
    - creează `ExpenseDocument` cu `expenseContentVersion` curent;
    - creează revision `1`, `kind=PRE_PAYMENT`.
2.  Dacă nu s-a generat PDF în `VERIFIED`, prima generare după `PAID`
    creează revision `1`, `kind=FINAL`.
3.  Dacă există revision `PRE_PAYMENT` și decontul ajunge `PAID`,
    acțiunea explicită „Generează PDF final” creează revision `2`,
    `kind=FINAL`, sub același număr. Ambele revizii păstrează același
    `expenseContentVersion`; `statusAtGeneration` și
    `expenseRowVersionAtGeneration` arată diferența dintre versiunea
    pentru semnare și cea finală.
4.  Dacă `Expense` este `PAID`, dar revizia `FINAL` nu a fost încă
    generată, endpoint-ul pentru „document curent/final” returnează
    `409 FINAL_DOCUMENT_NOT_GENERATED`; nu prezintă în tăcere revizia
    `PRE_PAYMENT` drept document final. Revizia pre-payment rămâne
    disponibilă în arhivă, etichetată clar.
5.  Re-descărcarea unei revizii returnează exact bytes arhivați; nu
    regenerează și nu renumerotează.
6.  O schimbare de template nu rescrie artefactele istorice. Se
    înregistrează `templateVersion` pentru fiecare revizie.
7.  PDF-ul complet, dacă include IBAN complet, este accesibil exclusiv
    `FINANCIAR` autorizat. PDF-ul redactat este accesibil autorului și
    coordonatorului numai dacă au dreptul asupra decontului și
    documentul este `STANDARD` sau copia redactată a fost verificată.
8.  Până la primirea modelului oficial separat menționat în PDF,
    layout-ul rămâne provizoriu și este etichetat ca atare.

### 6.3 Respingere după `VERIFIED`

- Dacă un decont cu document generat în `VERIFIED` este respins prin
  tranziția oficială `VERIFIED → REJECTED`, registrul marchează
  documentul curent `VOIDED`.
- Bytes-urile și hash-urile reviziilor nu se șterg; rămân arhivate
  pentru trasabilitate.
- Un document `VOIDED` nu este prezentat drept document curent.
  Descărcarea sa este permisă numai financiarului autorizat, cu marcaj
  vizibil `VOIDED`.
- Autorul corectează și retrimite decontul conform V1.
- La următoarea verificare, dacă se generează PDF, se alocă un **număr
  nou**. Nu se reutilizează numărul documentului invalidat.
- Respingerea din `SUBMITTED` sau `APPROVED`, înainte de generarea unui
  PDF, nu invalidează un document care nu există.
- `PAID` rămâne stare terminală conform V1; nu se definește o tranziție
  `PAID → REJECTED`.

`VOIDED` este status de registru pentru document, nu status nou pentru
`Expense`; stările `Expense` din PDF rămân neschimbate.

### 6.4 Atomicitate și stocare

- PDF-urile generate sunt mici și se păstrează în PostgreSQL ca
  `Bytes`/`bytea`; nu se stochează PDF-urile generate în
  `StorageProvider`.
- Cele două variante (`full` și `redacted`) și metadatele/hash-urile se
  inserează în aceeași tranzacție DB cu `AuditLog`.
- Randarea PDF se poate face înaintea tranzacției, în memorie, dar
  tranzacția trebuie să re-verifice versiunea, statusul și permisiunea
  înainte de insert. Dacă versiunea s-a schimbat, artefactul randat se
  abandonează și se returnează conflict.
- Numărul poate avea goluri la eșec/rollback; nu se folosește
  `count()+1`. Dacă ROSPIN cere serie fără goluri, mecanismul se
  blochează până la clarificare.
- Nu se include conținutul PDF, IBAN-ul sau text OCR brut în audit.

### 6.5 Teste E05

- Prima generare în `VERIFIED` → număr și revision 1.
- `PAID` după revision 1 → revision 2 final sub același număr.
- Prima generare în `PAID` → revision 1 final.
- Re-download → aceiași bytes și același hash.
- `VERIFIED → REJECTED` → document `VOIDED`, bytes păstrați.
- Corectare/retrimitere/reverificare → număr nou.
- Rol nefinanciar nu poate descărca varianta full.
- Eșec la inserarea AuditLog → nu rămâne document/revizie generată.
- Conflict de versiune între randare și insert → niciun artefact asociat
  versiunii greșite.

------------------------------------------------------------------------

## 7. E06 — Detectarea IBAN-ului în câmpuri text

Scopul este prevenirea scurgerii accidentale a IBAN-urilor în câmpuri
libere precum `rejectionReason`, note sau descrieri. Nu se aplică un
regex generic tuturor câmpurilor: numerele de factură și codurile de
proiect pot conține litere și cifre.

### 7.1 Domeniu

Detectorul se aplică numai câmpurilor text libere în care IBAN-ul nu are
motiv să apară, de exemplu:

- `rejectionReason`;
- note/descrieri libere adăugate în extensii;
- comentarii operaționale, dacă sunt activate.

Nu se aplică automat câmpurilor structurate `documentNumber`, cod
proiect sau furnizor, fără o regulă separată.

### 7.2 Algoritm

1.  Extrage candidați delimitați din text; nu concatena arbitrar
    întregul text.
2.  Normalizează candidatul la uppercase și elimină spațiile/cratimele
    interne.
3.  Detectează:
    - IBAN cu structură de țară/lungime cunoscută și checksum ISO 7064
      MOD-97 valid;
    - candidați românești cu structură exactă de 24 caractere (`RO` +
      două cifre + structură BBAN românească), chiar dacă checksum-ul
      este invalid, pentru a prinde greșeli de tastare;
    - valorile fictive exacte definite în fixtures.
4.  Nu folosește singur pattern-ul generic
    `[A-Z]{2}\d{2}[A-Z0-9]{11,30}` ca motiv suficient de respingere.
    Este doar un candidat, care trebuie verificat prin lungimea
    specifică țării/structura cunoscută, checksum sau fixture exact.
5.  Pentru țări în afara României, se folosește o listă locală,
    versionată, de lungimi/structuri IBAN; nu se face lookup extern la
    runtime.
6.  Detectorul returnează numai codul de rezultat și poziția/field-ul,
    nu valoarea sensibilă.

### 7.3 Răspuns API

Dacă se detectează IBAN într-un câmp interzis:

``` json
{
  "error": {
    "code": "SENSITIVE_DATA_FORBIDDEN_IN_TEXT",
    "message": "Câmpul conține date bancare care trebuie introduse numai în câmpul dedicat."
  }
}
```

HTTP `400`. Textul nu este modificat silențios. Valoarea detectată nu se
include în loguri, `AuditLog`, telemetry sau răspunsul API.

### 7.4 Fixtures și false positives

- Toate valorile persistente sunt evident fictive și etichetate `TEST`;
  nu se copiază IBAN-uri reale.
- Teste pozitive: IBAN sintetic valid pentru testul algoritmului, IBAN
  RO sintetic cu checksum invalid, variante cu spații/cratime și
  fixtures exacte.
- Teste negative: număr de factură, cod proiect, număr de comandă,
  identificatori alfanumerici și text obișnuit.
- Un test sintetic care trece checksum nu se folosește ca date de cont
  în seed sau UI; este izolat în testele unitare.
- Orice schimbare a regulii necesită teste de false positive și false
  negative.

------------------------------------------------------------------------

## 8. E07 — DTO unic, RSC și contractul PATCH pentru IBAN

### 8.1 Mapper obligatoriu

Se implementează un singur boundary de serializare pentru Expense:

``` ts
toExpenseDto(expense, viewer)
```

Toate citirile care pot ajunge la client trec prin mapper:

- Route Handlers;
- Server Components;
- React Server Components / hydration payload;
- Client Components;
- exporturi;
- răspunsuri de eroare care includ date de decont;
- read models și dashboard-uri.

Nu se pasează obiecte Prisma brute în Client Components și nu se
serializează `Expense` brut. Mapper-ul aplică autorizarea și mascarea
înainte de serializare. `FINANCIAR` primește IBAN complet numai în
scope; celelalte roluri primesc o mască sau câmp absent, conform
DTO-ului. Datele sensibile nu se pun în props ascunse, HTML, `data-*`,
cache sau payload RSC.

### 8.2 PATCH IBAN

Semantica exactă:

| JSON PATCH                            | Semnificație                                                           |
|---------------------------------------|------------------------------------------------------------------------|
| Proprietatea `iban` absentă           | Păstrează valoarea existentă                                           |
| `iban: "..."` non-empty               | Înlocuiește după validare server-side                                  |
| `iban: null`                          | Șterge numai în `DRAFT`/`REJECTED`, dacă politica formularului permite |
| `iban: ""` sau numai whitespace       | Respinge cu `400 IBAN_EMPTY`                                           |
| Valoare mascată, ex. `RO49 **** 1234` | Respinge cu `400 IBAN_MASKED_PLACEHOLDER_NOT_ACCEPTED`                 |

UI-ul nu trimite placeholder-ul mascat înapoi ca valoare. Pentru
înlocuire, utilizatorul introduce o valoare nouă. Proprietatea absentă
nu trebuie transformată în `null` de mapper sau formular.

Test obligatoriu: citire → editare alt câmp → salvare PATCH fără `iban`
nu modifică IBAN-ul din DB.

### 8.3 Cache și transport

Răspunsurile sensibile folosesc `Cache-Control: private, no-store`. Nu
se folosește cache shared pentru date decont. Testele inspectează JSON,
HTML, RSC/hydration, export, PDF și loguri pentru rolurile nefinanciare.

------------------------------------------------------------------------

## 9. E08 — CSRF și testarea directă cu curl

PDF-ul cere ca request-ul direct din curl să fie refuzat la fel ca
acțiunea neautorizată din UI. Nu cere ocolirea CSRF; testul trebuie să
ajungă la verificarea RBAC cu un token CSRF valid.

### 9.1 Reguli

- Cookie de sesiune `HttpOnly`, `SameSite=Lax`, `Secure` când aplicația
  este servită prin HTTPS.
- Fiecare request mutabil, inclusiv multipart, necesită token CSRF legat
  de sesiune.
- `Origin`, dacă este prezent, trebuie să corespundă originii
  configurate. Un `Origin` străin este respins.
- Absența `Origin` nu ocolește cerința de token CSRF.
- CORS nu se deschide către origini arbitrare.
- Tokenul CSRF nu este secret de autentificare și nu înlocuiește
  cookie-ul de sesiune.
- Validarea CSRF se execută înainte de autorizarea de domeniu; erorile
  au coduri distincte.

### 9.2 Coduri de eroare

| Situație                                 | HTTP | Cod                       |
|------------------------------------------|-----:|---------------------------|
| CSRF absent/invalid                      |  403 | `CSRF_INVALID`            |
| Origin străin                            |  403 | `CSRF_ORIGIN_INVALID`     |
| Autoaprobare                             |  403 | `SELF_APPROVAL_FORBIDDEN` |
| Rol insuficient                          |  403 | `FORBIDDEN`               |
| Resursă out-of-scope (citire)            |  404 | `RESOURCE_NOT_FOUND`      |
| Filială neautorizată la creare/selectare |  403 | `BRANCH_NOT_ALLOWED`      |

### 9.3 Flux curl obligatoriu în README

Contractul endpoint-urilor de bootstrap se îngheață astfel: -
`GET /api/csrf` — returnează token pre-auth și setează starea necesară
pentru login; - `POST /api/session` — primește `seedUserId` și tokenul
CSRF; setează cookie-ul HttpOnly; - `GET /api/csrf` cu sesiunea activă —
returnează token CSRF legat de sesiune; - requesturile mutabile trimit
cookie-ul și `X-CSRF-Token`.

Exemplu orientativ; README trebuie să folosească ID-uri reale din seed
și să fie testat cap-coadă:

``` bash
# 1. Obține token pre-auth.
curl -sS -c coordinator.cookies -b coordinator.cookies \
  http://localhost:3000/api/csrf > csrf-pre.json

CSRF_PRE=$(jq -r '.token' csrf-pre.json)

# 2. Intră ca utilizatorul seed (înlocuiește SEED_USER_ID cu ID-ul afișat de seed).
curl -i -c coordinator.cookies -b coordinator.cookies \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: ${CSRF_PRE}" \
  -d '{"seedUserId":"SEED_USER_ID"}' \
  http://localhost:3000/api/session

# 3. Obține tokenul legat de sesiunea autentificată.
curl -sS -b coordinator.cookies \
  http://localhost:3000/api/csrf > csrf-session.json

CSRF_SESSION=$(jq -r '.token' csrf-session.json)

# 4. Request direct de autoaprobare: CSRF valid, RBAC/domain rule trebuie să refuze.
curl -i -b coordinator.cookies \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: ${CSRF_SESSION}" \
  -d '{"version":1}' \
  http://localhost:3000/api/expenses/EXPENSE_ID/approve
```

Pentru AC-3, request-ul trebuie să returneze
`403 SELF_APPROVAL_FORBIDDEN`, nu `403 CSRF_INVALID`; starea decontului
rămâne neschimbată și nu se scrie un audit de aprobare reușită.
README-ul final trebuie să includă și comenzile de logout/curățare a
cookie-urilor.

------------------------------------------------------------------------

## 10. E09 — Salvarea DRAFT versus submit/resubmit

V1 trebuie să permită salvarea progresului fără a forța completarea
întregului formular. Validarea completă se execută la submit/resubmit.

### 10.1 DRAFT

- Autorul poate crea și salva un draft parțial.
- Draft-ul poate avea zero linii.
- O linie poate avea câmpuri încă necompletate.
- Atașamentele pot lipsi temporar.
- IBAN-ul poate lipsi temporar.
- Proiectul poate lipsi temporar dacă modelul DB permite
  `project = NULL` în `DRAFT`; dacă naming/schema freeze impune un câmp
  diferit, se păstrează aceeași semantică.
- `branch`, `authorId`, `status` și `version` sunt întotdeauna setate
  server-side.
- Totalul de draft este doar un preview calculat server-side din sumele
  valide deja introduse; nu este o valoare financiară finală.
- Autorul poate șterge numai propriul `DRAFT`, cu audit atomic. Nu se
  șterg deconturi depuse sau plătite.
- Nu se permite clientului să seteze direct `status`.

### 10.2 SUBMIT / RESUBMIT

La `submit` sau `resubmit`, serverul validează integral:

- proiect selectat și activ conform catalogului demo;
- filială validă și autorizată;
- minimum o linie;
- pentru fiecare linie: dată, furnizor, tip de document, număr și sumă
  strict pozitivă în bani întregi;
- minimum un atașament pentru fiecare linie;
- atașamente acceptate ca tip și dimensiune;
- IBAN prezent și validat conform regulilor de format pentru datele
  fictive ale demo-ului;
- total recalculat exclusiv pe server;
- toate condițiile de scope și autorizare;
- toate atașamentele au clasificare suficientă pentru etapa următoare;
  un document `UNCLASSIFIED`/`RESTRICTED_SENSITIVE` fără copie
  verificată nu poate fi expus coordonatorului.

Dacă orice validare eșuează, se returnează `422 EXPENSE_INCOMPLETE` sau
un cod specific; statusul rămâne `DRAFT`/`REJECTED`, fără AuditLog de
submit reușit.

### 10.3 Reguli pentru câmpuri DB

Dacă draft-ul poate fi parțial, coloanele care corespund câmpurilor încă
necompletate trebuie să permită `NULL` în starea `DRAFT`/`REJECTED`;
constrângerile de integritate la submit se verifică în serviciul de
domeniu și, unde se poate, prin constrângeri DB condiționate. Contractul
Prisma/Zod trebuie să reflecte explicit diferența dintre
`DraftExpenseInput` și `SubmitExpenseInput`.

------------------------------------------------------------------------

## 11. E10 — StorageProvider și separarea fișierelor

### 11.1 Atașamente încărcate

- Originalele justificative rămân în storage privat, în afara `public/`.
- Se definește interfața `StorageProvider` pentru operațiile de fișier:
  write/stage, read, delete, exists și finalize/cleanup, după contractul
  ales.
- `LocalDiskStorageProvider` este implementarea implicită pe volum
  Docker persistent.
- `MinioStorageProvider` este opțional și se activează numai dacă este
  testat și documentat.
- Niciun URL public permanent și nicio cale fizică nu ajung în browser.
- Descărcarea trece printr-o rută care verifică sesiunea, rolul,
  filiala, autorul și `sensitivityStatus`.
- Upload-ul validează server-side tipul real, magic bytes, dimensiunea,
  numele, permisiunile și path traversal.
- Fișierele se scriu în staging înainte de commit DB; după commit sunt
  asociate metadatele și auditul. La eșec se face compensare și cleanup;
  un job de reconciliere identifică fișiere orfane.
- DB și filesystem-ul nu formează o tranzacție atomică. Această limitare
  și procedura de recuperare se documentează și se testează.

### 11.2 PDF-uri generate

PDF-urile generate nu folosesc `StorageProvider` în V1/V2:

- bytes-urile `full` și `redacted` se păstrează în PostgreSQL
  (`Bytes`/`bytea`);
- metadatele, revizia, template version și SHA-256 sunt în DB;
- inserarea artefactelor și `AuditLog` se face în aceeași tranzacție;
- accesul se face prin endpoint autorizat, cu
  `Cache-Control: private, no-store`;
- fișierele `VOIDED` rămân în registru pentru financiar, nu sunt
  prezentate ca documente curente.

Această alegere este o decizie tehnică pentru artefactele PDF mici; nu
modifică regula PDF-ului că justificativele încărcate sunt în folder
local sau MinIO.

------------------------------------------------------------------------

## 12. E11 — Hook-uri tranzacționale și decuplarea G0 de V2

`WorkflowService` nu importă direct `BudgetService`, `AdvanceService`
sau `NotificationService`. Extensiile se conectează printr-un registry
de hook-uri injectat.

Contract conceptual:

``` ts
type WorkflowHookContext = {
  tx: Prisma.TransactionClient;
  actorId: string;
  expenseId: string;
  fromStatus: ExpenseStatus;
  toStatus: ExpenseStatus;
  expenseVersion: number;
};

interface WorkflowHook {
  name: string;
  order: number;
  beforeTransition?(ctx: WorkflowHookContext): Promise<void>;
  afterTransition?(ctx: WorkflowHookContext): Promise<void>;
}
```

Reguli:

1.  G0 construiește `WorkflowService` cu registry gol; nu are importuri
    către modulele V2.
2.  Hook-urile înregistrate sunt ordonate după `order` numeric, apoi
    după `name` pentru tie-break determinist; duplicatele de `name` sau
    `order` nepermise se resping la bootstrap dacă nu există o regulă
    explicită.
3.  Hook-urile primesc exclusiv tranzacția curentă `tx`; nu deschid
    tranzacții Prisma independente.
4.  Secvența unei tranziții este: autorizare și citire/lock → validare
    stare/versiune → `beforeTransition` ordonat → update condiționat al
    `Expense` → `afterTransition` ordonat → AuditLog și înregistrări
    interne necesare → commit.
5.  Orice eroare din hook sau AuditLog produce rollback complet.
6.  Hook-urile pot executa numai operațiuni DB deterministe în
    tranzacția curentă.
7.  Sunt interzise în tranzacție: HTTP, email, filesystem, OCR, randare
    PDF, cozi externe, plăți sau orice efect extern ireversibil.
8.  Efectele care trebuie executate după commit folosesc un outbox DB
    atomic și un dispatcher separat; pentru demo, notificările interne
    pot fi doar rânduri DB în aceeași tranzacție.
9.  Hook-urile nu pot modifica direct `Expense.status` în afara
    `WorkflowService`.
10. Feature flags controlează înregistrarea hook-urilor, nu autorizarea
    și nu invariantele comune.

Ordinea concretă a hook-urilor buget/avans/notificări se documentează în
contractul de workflow înainte de implementarea lor. G0 trebuie să
compileze și să treacă testele fără extensiile G1/G2.

------------------------------------------------------------------------

## 13. E12 — Diacritice românești în PDF

PDF-ul poate conține texte românești: `ă â î ș ț Ș Ț`. Fonturile
standard PDF precum Helvetica nu sunt suficiente pentru toate
caracterele Latin Extended.

**\[DECISION\]** - Se folosește un font TTF/OTF local cu suport pentru
toate caracterele necesare, inclus în repository și cu licență
compatibilă. - Dacă se folosește `pdf-lib`, se integrează
`@pdf-lib/fontkit` și se încorporează fontul. - Fontul și licența sa
apar în inventarul de licențe din README. - Testele extrag/verifică
textul PDF sau inspectează randarea pentru toate diacriticele
românești. - Nu se descarcă fonturi din internet la runtime.

------------------------------------------------------------------------

## 14. E13 — Tesseract.js în Docker

V2 §4 cere ca modelele OCR și resursele WASM să fie împachetate local la
build, fără CDN în runtime. Testarea numai cu `npm run dev` nu este
suficientă.

- Versiunea `tesseract.js`, worker-ul, WASM și fișierele `ron`/`eng` se
  fixează în lockfile și sunt incluse în imaginea Docker.
- Dacă versiunea Next.js fixată necesită configurare
  `serverExternalPackages` sau `outputFileTracingIncludes`, aceasta se
  adaugă numai după verificarea compatibilității cu versiunea instalată.
- Nu se presupune că Next.js include automat worker-ul sau `traineddata`
  în build-ul `standalone`.
- Se verifică dimensiunea imaginii și pornirea dintr-un mediu curat.
- Testul smoke OCR se execută **din containerul construit**, cu fixture
  fictiv, nu numai pe host.
- Dacă OCR nu funcționează în container, `OCR_ENABLED` rămâne
  dezactivat; AC-1–AC-4 trebuie să funcționeze integral fără OCR.

------------------------------------------------------------------------

## 15. E14 — Teste reale PostgreSQL și verificări de confidențialitate

Mock-urile sunt permise pentru teste unitare ale logicii pure. Nu sunt
dovadă pentru atomicitate, constrângeri, concurență sau comportamentul
Prisma/PostgreSQL.

### Teste obligatorii cu PostgreSQL real

1.  Eșecul inserării în `AuditLog` anulează tranziția `Expense` și toate
    intrările financiare asociate.
2.  Două aprobări concurente pe aceeași versiune: una reușește, cealaltă
    primește `409`; nu există audit duplicat.
3.  Două operațiuni concurente pe ultimul sold bugetar respectă
    constrângerea/politica bugetului.
4.  Unlink/relink/settlement concurente respectă partial unique indexes.
5.  Migrarea de la DB goală creează constrângerile SQL.
6.  `docker compose up --build` pornește aplicația și DB pe un volum
    nou.
7.  Restart-ul nu pierde date demo sau atașamente persistate.

### Teste anti-leak

Pentru rolurile nefinanciare, se caută valoarea sintetică integrală în:

- JSON brut;
- HTML;
- RSC/hydration payload;
- PDF descărcat;
- CSV/XLSX;
- mesaje de eroare;
- loguri;
- `AuditLog.details`;
- răspunsuri de preview/thumbnail și URL-uri.

Se testează și fixture-ul cu IBAN sintetic în justificativ. Un DTO
mascat nu demonstrează că imaginea/PDF-ul a fost redactat.

### Raport de testare

QA păstrează comanda, commit-ul, versiunea Docker/Node, mediul, numărul
de teste și rezultatul real. Nu se inventează numere de teste, coverage
sau benchmark-uri.

------------------------------------------------------------------------

## 16. E15 — Algoritmul exact pentru filială

PDF-ul permite `UserRole.branch = null` pentru rol global și roluri
multiple pentru același utilizator. `User.branch` este opțional și nu
înlocuiește scope-ul rolului.

### La crearea unui Expense

1.  Se caută rolurile active `VOLUNTAR` ale utilizatorului.
2.  Dacă nu are `VOLUNTAR`, nu poate crea/edita/depune un decont doar
    pentru că are alt rol.
3.  Un `UserRole` cu `role=VOLUNTAR` și `branch=null` autorizează toate
    valorile enum `Branch` din PDF.
4.  Rolurile `VOLUNTAR` cu branch-uri concrete autorizează reuniunea
    acelor filiale.
5.  Dacă reuniunea conține exact o filială, serverul o atribuie automat.
6.  Dacă reuniunea conține mai multe filiale, UI-ul cere alegerea uneia
    dintre opțiunile returnate de server.
7.  Dacă utilizatorul are rol global `VOLUNTAR`, lista permisă este
    toate filialele; clientul trebuie să aleagă una.
8.  Orice `branch` trimis de client este verificat față de setul
    calculat server-side.
9.  `Expense.branch` este întotdeauna nenul; nu se interpretează `null`
    ca „toate filialele”.

### La accesul coordonatorului și financiarului

- Scope-ul se calculează separat pentru rolul folosit la acțiune.
- Un rol global permite toate filialele; un rol local permite numai
  filiala sa.
- Rolurile multiple se unesc numai în cadrul aceleiași acțiuni și
  resurse; un rol global fără legătură cu acțiunea nu acordă acces.
- `User.branch` nu acordă permisiuni.
- Interdicția autoaprobării se verifică independent de branch și roluri.

Teste: voluntar pe o filială, voluntar global, voluntar cu două filiale,
rol fără voluntar, coordonator local, coordonator global, roluri
multiple și request cu filială neautorizată.

------------------------------------------------------------------------

## 17. E16 — Licențe și dependențe

PDF-ul cere repository public MIT, biblioteci cu licențe compatibile
listate în README și fără secrete în repository (pp. 1–3).

- Se inventariază dependențele directe și tranzitive, modelele OCR,
  fonturile, iconurile, imaginile și orice asset inclus.
- Se folosește un instrument de audit de licențe numai după verificarea
  licenței instrumentului și a versiunii.
- Rezultatul automat se compară cu o allowlist documentată (de exemplu
  MIT, Apache-2.0, BSD, ISC, în măsura în care sunt compatibile cu
  distribuirea proiectului); orice licență necunoscută, copyleft sau
  incompatibilă se blochează pentru review.
- Nu se afirmă „toate licențele sunt compatibile” până când raportul a
  fost inspectat.
- README conține inventarul dependențelor și licențelor, inclusiv
  fonturi și modele.
- CI verifică fișiere `.env`, chei și tokenuri; `.env.example` conține
  numai valori placeholder.
- Licența proiectului este MIT și fișierul `LICENSE` este inclus.

------------------------------------------------------------------------

## 18. E17 — Protejarea testelor, ownership și release gates

### 18.1 Ownership protejat

| Cale                       | Owner              | Regula de modificare                                   |
|----------------------------|--------------------|--------------------------------------------------------|
| `prisma/schema.prisma`     | Foundation Owner   | Numai PR dedicat, review tehnic și aprobare maintainer |
| `prisma/migrations/**`     | Foundation Owner   | Migrare versionată, SQL inspectat, test PostgreSQL     |
| `tests/acceptance/**`      | QA/Security        | Feature agents nu modifică                             |
| `tests/security/**`        | QA/Security        | Feature agents nu modifică                             |
| `docs/api-contract.md`     | Contract Owner     | Contract freeze; schimbare prin ADR                    |
| `docs/domain-contracts/**` | Contract Owner     | Schimbare prin ADR                                     |
| `AGENTS.md`                | Project Maintainer | Modificare controlată, nu de către agentul de feature  |

Agenții de feature pot adăuga teste unitare/integration în zona lor, dar
nu pot modifica testele protejate pentru a face implementarea să treacă.

O modificare necesară a unui test protejat se face prin PR separat, cu
explicația motivului, dovada că testul este greșit/incomplet, review QA
independent și aprobare umană de la maintainer. Nu se blochează o
corecție legitimă, dar implementatorul nu își aprobă singur schimbarea.

### 18.2 Ce înseamnă QA approval

- **QA reviewer**: agent reviewer separat de agentul care a implementat
  PR-ul; verifică diff-ul, contractul, testele și rezultatele efectiv
  rulate.
- **Human maintainer**: aprobă merge-ul în `main` și orice schimbare a
  contractelor protejate, schemei comune, migrărilor sau testelor de
  acceptance/security.
- Pentru PR-uri obișnuite de feature, review-ul QA separat este
  obligatoriu; maintainer-ul poate grupa aprobarea merge-urilor, fără a
  participa la fiecare micro-decizie de implementare.
- Niciun agent nu poate declara propriul PR „independent QA approved”.

### 18.3 Gate-uri de merge

- Agenții pot dezvolta G1/G2 în branch-uri/worktrees separate în paralel
  cu G0.
- Niciun PR G1/G2 nu se face merge în `main` până când G0 trece:
  - pornire curată `docker compose up --build`;
  - AC-1, AC-2, AC-3, AC-4;
  - teste privacy/IBAN;
  - migrații și seed;
  - CI de bază.
- După G0, fiecare extensie intră incremental numai după gate-ul propriu
  și regresia G0.
- `main` trebuie să rămână pornibil și demonstrabil; dacă o extensie
  strică G0, se revert-ează sau se dezactivează până la remediere.
- Branch-urile pot conține muncă neterminată, dar nu se prezintă ca
  funcționalitate livrată.
- CI verde nu înlocuiește review-ul sursei oficiale și nici verificarea
  umană a release-ului.

------------------------------------------------------------------------

## 19. Contract Freeze — artefacte care trebuie aprobate înainte de paralelizare

Înainte ca agenții să implementeze în paralel, se îngheață următoarele:

1.  `prisma/schema.prisma` și toate migrațiile inițiale, inclusiv
    migrațiile SQL pentru constrângerile care nu pot fi exprimate în
    Prisma.
2.  Modelul comun ROSPIN exact: `Branch`, `User`, `UserRole`,
    `AuditLog`, `PointTransaction`, rolurile și semantica lor.
3.  Tipurile și schemele Zod pentru `DraftExpenseInput`,
    `SubmitExpenseInput`, `ExpensePatchInput`, `RejectExpenseInput`,
    upload și filtre.
4.  DTO-urile și mapper-ele, inclusiv `toExpenseDto(expense, viewer)` și
    politica IBAN.
5.  Mașina de stări și permisiunile pe rol + scope + resursă + acțiune.
6.  Codurile de eroare și statusurile HTTP.
7.  Contractele `StorageProvider`, `ReceiptExtractor` și `WorkflowHook`.
8.  Contractul `ExpenseDocument`/`ExpenseDocumentRevision`, numere,
    revizii, `VOIDED` și variante PDF.
9.  Feature flags și comportamentul profilului minim G0.
10. Structura repo, convențiile de import și ownership.
11. Testele AC-1–AC-4 și security/privacy baseline.

După freeze, orice schimbare cere ADR scurt:

- problema;
- motivul schimbării;
- contractele afectate;
- impactul DB/API/UI;
- migrare și compatibilitate;
- teste noi;
- aprobarea owner-ului și maintainer-ului.

------------------------------------------------------------------------

## 20. Matrice de conformitate cu PDF-ul ROSPIN

Matricea de mai jos păstrează distincția dintre cerințele oficiale și
deciziile tehnice propuse. Paginile se referă la `ROSPIN 3.docx.pdf`.

| Cerință oficială                                                     | Referință PDF | Acoperire în plan            | Verificare                              |
|----------------------------------------------------------------------|---------------|------------------------------|-----------------------------------------|
| Date exclusiv fictive; fără date reale                               | pp. 1, 3      | V1 §§0, 4; Errata §§4, 7, 17 | Scanare seed/fixtures/repo              |
| Repository public MIT                                                | pp. 1, 3      | V1 §§12, 16; Errata §17      | `LICENSE`, remote/repo și audit licențe |
| README pornește proiectul dintr-o comandă                            | pp. 1–3       | V1 §§12, 16; AGENTS.md       | Clean start `docker compose up --build` |
| Fără deploy pe conturi personale                                     | p. 2          | V1 §§0, 12; V2 §§0, 12       | Review config și README                 |
| Stack recomandat TS/Next App Router/PostgreSQL/Prisma/Docker Compose | p. 2          | V1 §2                        | Build și Compose                        |
| Input validat server-side cu Zod                                     | p. 2          | V1 §§2, 10; AGENTS.md        | Teste API cu input invalid              |
| Pagină „Intră ca…” și cookie de sesiune                              | p. 2          | V1 §4; Errata §9             | Test login/logout                       |
| Rol verificat server-side la fiecare acțiune; request direct refuzat | p. 2          | V1 §§4–5, 13; Errata §9      | curl cu CSRF valid                      |
| RO/EN, română implicită, traduceri în fișiere                        | p. 3          | V1 §11                       | Test locale RO/EN                       |
| Telefon 360 px și desktop                                            | p. 3          | V1 §11                       | Playwright viewport                     |
| Accesibilitate de bază                                               | p. 3          | V1 §11                       | Keyboard/labels/contrast checks         |
| Regula sub 16 ani și `birthDate`                                     | p. 3          | V1 §4; Errata §5             | Seed și test eligibilitate              |
| `AuditLog` în aceeași tranzacție                                     | p. 3          | V1 §9; Errata §§6, 12, 15    | Fault injection DB                      |
| Model comun și câmpuri păstrate exact                                | pp. 4–5       | V1 §3; V2 §2; AGENTS.md      | Schema review                           |
| Rolurile oficiale păstrate                                           | pp. 4–5       | V1 §3–4                      | Seed + RBAC tests                       |
| Voluntar depune de pe telefon și urmărește stadiul                   | p. 6          | V1 §§1, 11                   | E2E mobil                               |
| Formular proiect + linii + document + IBAN + total                   | p. 7          | V1 §1, §3, §11               | AC-1 și teste form                      |
| Flux de aprobare și motiv obligatoriu la respingere                  | p. 7          | V1 §5                        | Workflow tests                          |
| PDF numerotat pentru semnare/arhivă                                  | p. 7          | V1 §8; Errata §6             | PDF revision tests                      |
| Export CSV sau XLSX pe proiect și lună                               | p. 7          | V1 §8; V2 §8                 | AC-2/report tests                       |
| Avans, buget, OCR Tesseract.js, avertizare duplicate                 | p. 7          | V2 §§4–7                     | Gate-urile G1                           |
| Tabele `Expense`, `ExpenseLine`, `Attachment`                        | p. 7          | V1 §3                        | Prisma schema                           |
| Stările și respingerea din SUBMITTED/APPROVED/VERIFIED               | p. 7          | V1 §5                        | State-machine tests                     |
| Sume în bani întregi                                                 | p. 7          | V1 §3.3                      | Unit + DB tests                         |
| Fișiere în folder local sau MinIO, rută autorizată                   | p. 7          | V1 §6; Errata §11            | Upload/download/IDOR tests              |
| Reminder nume și CUI ROSPIN                                          | p. 7          | V1 §6, §11                   | UI RO/EN                                |
| AC-1: 45,50 + 104,50 = 150,00 lei                                    | p. 8          | V1 §13.1                     | Test E2E oficial                        |
| AC-2: coordonator aprobă, financiar marchează plătit, export lunar   | p. 8          | V1 §13.1                     | Test E2E oficial                        |
| AC-3: coordonatorul nu își aprobă decontul nici prin request direct  | p. 8          | V1 §13.1; Errata §9          | UI + curl                               |
| AC-4: IBAN complet numai FINANCIAR                                   | p. 8          | V1 §4.3, §13.1; Errata §8    | Test JSON/HTML/RSC/PDF/export           |

### 20.1 Cerințe oficiale versus extensii

- PDF-ul spune că nu se așteaptă o aplicație terminată în 48 de ore; un
  MVP funcțional cu pași clari de continuare este acceptabil (p. 3).
- OCR, duplicate, bugete și avansuri sunt funcționalități opționale în
  PDF (p. 7). V2 le promovează ca obiective interne, dar ele nu pot
  întârzia sau compromite G0.
- PDF-ul cere CSV **sau** XLSX; V1 alege CSV, V2 adaugă XLSX.
- PDF-ul menționează un model de decont separat, dar acel model nu este
  inclus în cele 8 pagini ale fișierului primit. Până la primire,
  layout-ul este provizoriu.
- PDF-ul nu definește politica contabilă pentru avansuri, perioade
  bugetare, depășiri, settlement sau rambursări parțiale. Acestea rămân
  \[BLOCKED_POLICY\] până la confirmarea mentorilor.
- PDF-ul nu definește exact politica de acces la atașamentele care
  conțin IBAN în imagine. E01 este o măsură tehnică de protecție; nu
  pretinde că PDF-ul a definit clasificarea.
- PDF-ul definește `ADMIN: tot`, dar AC-4 spune că IBAN-ul complet apare
  numai pentru `FINANCIAR`. Politica conservatoare V1 se păstrează până
  la clarificare; nu se acordă bypass ADMIN.

------------------------------------------------------------------------

## 21. Clarificări `BLOCKED_POLICY` pentru mentori

Următoarele nu sunt complet definite în PDF și nu trebuie inventate de
agenți:

| Subiect              | Întrebare                                                                     | Default tehnic până la răspuns                                  |
|----------------------|-------------------------------------------------------------------------------|-----------------------------------------------------------------|
| Model PDF            | Care este șablonul oficial, seria, câmpurile și ordinea semnăturilor?         | Layout provizoriu, marcat ca atare                              |
| IBAN în PDF          | Este necesar în documentul pentru semnare?                                    | Două variante full/redacted; full numai financiar               |
| ADMIN                | Ce înseamnă „tot” în raport cu IBAN complet și autoaprobare?                  | Fără IBAN complet fără rol FINANCIAR; fără bypass self-approval |
| CUI ROSPIN           | Care este CUI-ul corect și textul oficial al reminder-ului?                   | Nu se inventează CUI; reminder generic conform PDF              |
| Atașamente sensibile | Cine clasifică în producție și cine aprobă copia redactată?                   | `UNCLASSIFIED` restricționat; nu se expune originalul           |
| Proiecte/bugete      | Cine creează proiecte, perioade, bugete și aprobă depășirea?                  | Extensie dezactivată până la confirmare                         |
| Avansuri             | Cine aprobă/emite, cum se returnează diferența și ce documente sunt necesare? | Extensie dezactivată până la confirmare                         |
| `PAID` cu avans      | Cum se interpretează zero plată sau returnarea către ROSPIN?                  | Nu se activează settlement fără acord                           |
| Export contabil      | Care sunt coloanele și data de referință oficială?                            | CSV V1 cu filtre proiect/lună și `paidAt` propus                |
| Minori               | Cum dorește ROSPIN demonstrarea acordului parental în demo?                   | Fixture sintetic; fără date reale de părinte                    |

Răspunsurile mentorilor se notează în `docs/decisions/` cu dată,
persoană/rol, decizie, sursă și impact.

------------------------------------------------------------------------

## 22. Testul oficial rămâne neschimbat

Nu se modifică și nu se relaxează AC-1–AC-4 din PDF p. 8.

| ID   | Scenariu                                                                      | Rezultat                              |
|------|-------------------------------------------------------------------------------|---------------------------------------|
| AC-1 | Voluntarul depune două bonuri: 45,50 lei și 104,50 lei                        | Total afișat 150,00 lei               |
| AC-2 | Coordonatorul aprobă; financiarul marchează plătit; exportul lunii îl conține | Flux complet și export corect         |
| AC-3 | Coordonatorul încearcă să își aprobe propriul decont din UI și request direct | Ambele refuzate; starea nu se schimbă |
| AC-4 | Se verifică IBAN-ul cu rolurile voluntar, coordonator, financiar              | Complet numai pentru FINANCIAR        |

Testul curl AC-3 trebuie să folosească cookie și token CSRF valide,
astfel încât refuzul să fie `SELF_APPROVAL_FORBIDDEN`, nu un refuz CSRF.

------------------------------------------------------------------------

## 23. Ordinea de implementare după Errata

1.  Contract Freeze: schema comună, DTO, Zod, RBAC, stări, erori,
    storage și hook interfaces.
2.  G0: autentificare demo, Expense, atașamente standard, workflow,
    audit, PDF/CSV, UI RO/EN, AC-1–AC-4.
3.  G0 hardening: PostgreSQL real, CSRF/curl, privacy/RSC, clean Docker
    start, font PDF și licențe.
4.  G1: OCR local + PDF text extraction, duplicate review, bugete și
    avansuri; fiecare cu propriul gate și cu politicile financiare
    confirmate.
5.  G2: XLSX, dashboard, timeline, notificări interne, UX extins,
    backup/restore și hardening.
6.  Release: regresie completă, README, limitări, inventar licențe, demo
    de 5 minute și handover de 15 minute.

G1/G2 pot fi dezvoltate în paralel pe branch-uri, dar nu se integrează
în `main` înainte ca G0 să fie verde. După G0, fiecare extensie intră
incremental numai după gate-ul său.

------------------------------------------------------------------------

## 24. Definition of Done pentru Technical Errata

- [ ] E01–E17 sunt reprezentate în contracte, teste și ownership.
- [ ] Nicio decizie tehnică nu este prezentată ca cerință oficială
  ROSPIN dacă PDF-ul nu o spune.
- [ ] AC-1–AC-4 sunt păstrate neschimbate.
- [ ] Modelul comun și rolurile nu sunt redenumite.
- [ ] Deciziile `BLOCKED_POLICY` sunt documentate și nu sunt activate
  implicit.
- [ ] `AGENTS.md` implementează regulile operaționale din acest
  document.
- [ ] Contractele comune sunt înghețate înainte de paralelizare.
- [ ] Testele și rezultatele sunt reale, nu presupuse.

**Principiu final:** PDF-ul ROSPIN definește ce trebuie livrat. V1
definește fundația. V2 extinde produsul. Technical Errata închide
ambiguitățile. Agenții implementează numai contracte explicite și nu
inventează reguli de domeniu.
