# ROSPIN Platform — Modulul 3: Deconturi

**Plan tehnic și de implementare V1** | Code & Cookies 2026 | 11–13 decembrie 2026  
**Beneficiar:** Romanian Space Initiative (ROSPIN), filiala Cluj-Napoca  
**Prioritate oficială:** 1 — esențial | **Dificultate:** medie | **Profil:** full-stack  
**Status:** propunere pentru echipă; nu reprezintă o implementare verificată sau o aprobare din partea ROSPIN.

## 0. Sursa de adevăr și principiile proiectului

Sursa normativă a proiectului este documentul oficial `ROSPIN 3.docx.pdf` (8 pagini): regulile comune, pp. 1–5, și Tema 3, pp. 6–8. Dacă acest plan intră în conflict cu PDF-ul, prevalează PDF-ul; orice ambiguitate se discută cu mentorii. Nu se inventează reguli contabile în numele beneficiarului.

Terminologie utilizată în plan:

- **[O] Obligatoriu:** regulă explicită din PDF sau condiție oficială de acceptare.
- **[R] Recomandat:** funcționalitate ori tehnologie recomandată în PDF; o includem în MVP prin decizie de echipă.
- **[P] Propus:** decizie tehnică a acestui plan, nu cerință oficială.
- **[X] Opțional:** extensie, implementată numai după ce MVP-ul trece testele de acceptare.

Decizii V1 [P]: modular monolith, stack-ul recomandat ROSPIN, proces financiar determinist, OCR local asistiv, fără Gemini/LLM, fără API-uri AI externe, fără microservicii, MCP sau A2A. Orice decont poate fi procesat integral manual. Nu facem deploy pe conturi personale și nu accesăm sistemele reale ROSPIN.

## 1. Problema și obiectivul

Voluntarii plătesc materiale, transport și alte cheltuieli pentru activitățile ROSPIN. Procesul de rambursare necesită documente justificative și aprobări în ordine. Obiectivul este o aplicație în care un voluntar depune un decont de pe telefon, atașează bonuri/facturi/chitanțe, vede totalul și urmărește stadiul, iar coordonatorul și financiarul procesează cererea cu trasabilitate. Contextul legal este cel prezentat în PDF, p. 6; planul nu stabilește eligibilitatea juridică a cheltuielilor.

### Domeniul MVP

- [R] Formular: proiect (ex. ROSDC, Masterclass), dată, furnizor, tip document, număr document, sumă și imagine/PDF justificativ pentru fiecare linie, IBAN de rambursare, total automat.
- [O] Mașină de stări pe server, verificarea rolurilor și interdicția autoaprobării; respingere motivată, corectare și retrimitere.
- [R] PDF numerotat „Decont de cheltuieli”, pentru semnare și arhivă.
- [R/O] Export contabil CSV sau XLSX pe proiect și lună; prezența decontului plătit în export este criteriu de acceptare. Alegem CSV pentru V1.
- [O] Date fictive, acces la documente autorizat, IBAN complet numai pentru FINANCIAR, audit tranzacțional, traduceri RO/EN, accesibilitate, telefon de 360 px și desktop.
- [O] Pornire locală dintr-o singură comandă, licență MIT, teste, documentație și demo.

### Extensii, în ordinea propusă

1. [X] OCR local Tesseract.js pentru fotografii, cu confirmare umană.
2. [X] Avertizare pentru bonuri duplicate (hash și compararea metadatelor).
3. [X] Buget pe proiect cu suma rămasă și avans spre decontare — backlog, numai după clarificarea regulilor contabile.

Nu implementăm în V1: plăți bancare reale, semnătură electronică, login real, integrarea cu celelalte opt module, deconturi în valută, rambursare parțială sau detecție automată de fraudă. Acestea sunt delimitări propuse, nu interdicții generale din PDF.

## 2. Arhitectura generală [P]

Un singur serviciu de aplicație Next.js, PostgreSQL și un volum local privat pentru fișiere. Modulele interne au responsabilități separate; business logic nu depinde de UI și nu depinde de OCR.

```mermaid
flowchart TD
  UI[Next.js UI RO/EN] --> API[Route Handlers]
  API --> AUTH[Session + RBAC + Branch scope + Zod]
  AUTH --> EXP[Expense Service]
  AUTH --> WF[Workflow Service]
  AUTH --> ATT[Attachment Service]
  AUTH --> REP[Reporting Service]
  AUTH --> OCR[Local OCR Service - optional]
  OCR --> REV[Human review in form]
  REV --> UI
  EXP --> DB[(PostgreSQL / Prisma)]
  WF --> DB
  WF --> AUD[AuditLog in same transaction]
  EXP --> AUD
  REP --> DB
  REP --> AUD
  ATT --> DB
  ATT --> FS[(Private local storage)]
  OCR --> ATT
  AUD --> DB
```

Reguli de dependență:

- UI apelează API-ul; nu importă Prisma, chei de sesiune sau date brute sensibile.
- Route Handlers rezolvă sesiunea, validează inputul, apelează serviciile și serializează DTO-uri autorizate. Serviciile verifică regulile de domeniu și accesul la resurse; nu se bazează doar pe middleware.
- Workflow Service este singurul loc în care se schimbă statusul unui decont. Expense Service controlează editarea și totalurile.
- Audit Service primește clientul Prisma al tranzacției curente; nu face commit separat.
- Attachment Service gestionează conținutul privat, nu expune calea fizică în browser.
- OCR întoarce sugestii, fără drept de a scrie sume confirmate, schimba stări, aproba sau plăti.
- Integrarea viitoare se bazează pe modelul comun; celelalte module sunt simulate local acolo unde este necesar. Deconturile nu acordă puncte conform fluxului descris în PDF.

### 2.1 Stack

| Componentă | Alegere V1 | Statut |
|---|---|---|
| Limbaj, aplicație | TypeScript, Next.js App Router, React | [R] |
| API | Next.js Route Handlers, runtime Node.js | [P] |
| DB, ORM | PostgreSQL, Prisma | [R] |
| Validare server | Zod | [O] |
| Infrastructură | Docker Compose (app + postgres), volume persistente | [R/P] |
| UI | Tailwind CSS, componente accesibile; shadcn/ui dacă ajută | [P] |
| Traduceri | next-intl, `ro` implicit și `en` | [R/P] |
| PDF | pdf-lib (sau bibliotecă echivalentă compatibilă MIT) | [P] |
| Export | CSV cu escaping corect și protecție la formula injection | [P] |
| OCR | Tesseract.js, modele `ron`/`eng` locale, parser TypeScript; Sharp opțional | [X/P] |
| Teste | Vitest + Playwright, DB PostgreSQL de test | [P] |

Se fixează versiunile și lockfile-ul; se verifică licențele efective ale dependențelor, modelelor OCR, fonturilor și asset-urilor înainte de predare. Lista bibliotecilor și licențelor intră în README. Nu introducem dependențe externe doar pentru o funcționalitate marginală.

## 3. Modelul de date

### 3.1 Modelul comun ROSPIN [O] — păstrat exact ca nume și câmpuri

Toate numele din cod și câmpurile sunt în engleză. Se pot adăuga câmpuri/tabele, nu se redenumesc cele oficiale. `roles` reprezintă relația către `UserRole`, nu o listă de permisiuni furnizată de client.

| Entitate | Câmpuri din PDF (p. 4) |
|---|---|
| `Branch` (enum) | `BUCURESTI`, `CLUJ_NAPOCA`, `TIMISOARA`, `PITESTI`, `BUZAU` |
| `User` | `id`, `email` (unic), `name`, `birthDate` (opțional), `branch` (opțional), `roles`, `createdAt` |
| `UserRole` | `id`, `userId`, `role`, `branch` (null = toate filialele) |
| `AuditLog` | `id`, `actorId`, `action`, `entity`, `entityId`, `details` (JSON), `createdAt` |
| `PointTransaction` | `id`, `userId`, `points`, `reason`, `source`, `sourceId`, `idempotencyKey` (unic), `createdAt` |

Roluri exacte: `ADMIN`, `COORDONATOR_FILIALA`, `RESPONSABIL_VOLUNTARI`, `FINANCIAR`, `EDITOR_CURS`, `EDITOR_STIRI`, `STAFF_EVENIMENT`, `VOLUNTAR`, `PARTICIPANT`.

Rolurile pot fi multiple; fiecare `UserRole` este fie global, fie limitat la o filială. `User.branch` nu înlocuiește scope-ul rolului. Păstrăm semantica `PointTransaction` (puncte negative pentru anulare, fără ștergeri). Funcția comună `awardPoints(userId, points, reason, source, sourceId, idempotencyKey)` se implementează/simulează local dacă este necesară, cu cheia `<source>:<id>:<user>` (ex. `event:42:user_7`). Modulul de deconturi nu o invocă în fluxurile sale.

### 3.2 Tabelele de domeniu [R/P]

PDF-ul propune `Expense`, `ExpenseLine` și `Attachment`. Denumirile câmpurilor de mai jos sunt propunerea tehnică, cu excepția semanticii impuse de PDF.

| Entitate | Câmpuri propuse |
|---|---|
| `Expense` | `id`, `authorId` (FK User), `project`, `branch`, `status`, `iban`, `totalMinor`, `version`, `rejectionReason?`, `submittedAt?`, `approvedAt?`, `verifiedAt?`, `paidAt?`, `createdAt`, `updatedAt` |
| `ExpenseLine` | `id`, `expenseId` (FK Expense), `date`, `supplier`, `documentType`, `documentNumber`, `amountMinor`, `createdAt`, `updatedAt` |
| `Attachment` | `id`, `expenseLineId` (FK ExpenseLine), `storageKey` (unic), `originalName`, `mimeType`, `sizeBytes`, `sha256?`, `createdAt` |
| `ExpenseDocument` | `id`, `expenseId`, `documentNumber` (unic), `expenseVersion`, `generatedById`, `generatedAt`, `storageKey` sau bytes PDF în DB, metadate de generare |

`ExpenseDocument` este o extensie propusă pentru registru, numerotare și arhivă. Pentru atomicitatea generării în MVP se recomandă stocarea PDF-ului generat în DB, dacă dimensiunile sunt rezonabile; documentele justificative încărcate rămân pe volumul privat, conform PDF.

Enum-uri:

```text
ExpenseStatus = DRAFT | SUBMITTED | APPROVED | VERIFIED | PAID | REJECTED
DocumentType  = FISCAL_RECEIPT | INVOICE | RECEIPT
```

Relații: `User 1:N UserRole`, `User 1:N Expense`, `Expense 1:N ExpenseLine`, `ExpenseLine 1:N Attachment`, `Expense 1:N ExpenseDocument`, `User 1:N AuditLog`. `AuditLog.entity/entityId` este o referință generică, nu FK exclusiv către Expense.

### 3.3 Integritate și precizie financiară [O/P]

- Sumele se stochează ca numere întregi în bani (`amountMinor`, `totalMinor`), niciodată `float`. Ex.: 45,50 lei = 4550; 104,50 lei = 10450; total = 15000.
- UI trimite suma în format text zecimal validat sau în bani întregi. Conversia se face din cifre/șir, nu prin `parseFloat(x) * 100`. Se resping mai mult de două zecimale, valori negative/zero și depășirea limitelor convenite. Limita tehnică trebuie documentată și verificată înainte de persistare/sumare.
- Totalul este recalculat pe server din liniile curente, în aceeași tranzacție. Nu acceptăm total calculat de client ca adevăr financiar. UI poate afișa preview instant.
- `branch` al decontului se fixează server-side la creare, pe baza unei filiale autorizate; lipsa filialei se tratează explicit, nu ca acces global. Pentru V1 utilizatorii voluntari din demo au filiale definite.
- FK, unique constraints și indexuri pe `authorId`, `branch/status`, `project/paidAt`, `expenseId` și `sha256` dacă se implementează duplicatele. Integritatea câmpurilor nenegative se întărește prin constrângeri DB unde este posibil.
- `version` este folosit pentru optimistic locking. Toate modificările de draft, atașamente și tranzițiile verifică versiunea și starea actuală; o cerere concurentă pierde cu `409 Conflict`, fără audit duplicat.

## 4. Autentificare și autorizare

### 4.1 Autentificare de test [O]

Pagină „Intră ca...” / „Sign in as...” cu utilizatorii seed, nu login real. Serverul setează un cookie de sesiune, validat la fiecare request; propunere: token semnat sau identificator opac, `HttpOnly`, `SameSite=Lax`, expirare, `Secure` când se folosește HTTPS. Logout șterge sesiunea. Pentru acțiuni mutante se verifică originea/CSRF după caz. Nu acceptăm rolul sau identitatea declarată în body/header de client ca dovadă de autorizare. Schimbarea utilizatorului de test este permisă intenționat în demo, nu este autentificare potrivită pentru producție.

Seed obligatoriu: câte un utilizator pentru fiecare dintre cele 9 roluri, cu adrese `@example.com`, plus doi minori de 15 și 17 ani. Suplimentar: un utilizator cu roluri VOLUNTAR + COORDONATOR_FILIALA pentru autoaprobare, un coordonator din altă filială și deconturi/atașamente inventate. Seed-ul este repetabil și nu duplică datele la restart.

Regula comună din PDF pentru conturi sub 16 ani (acordul părintelui) se păstrează; `birthDate` rămâne opțional în model. Nu implementăm înregistrarea conturilor reale în acest modul. Pentru demo, minorul de 15 ani este un cont fixture presupus autorizat în prealabil de părinte; nu colectăm date ale unui părinte real. Confirmăm cu mentorii modul dorit de demonstrare a acestei reguli și eventualele condiții aplicabile deconturilor minorilor.

### 4.2 Politica de acces [O/P]

| Acțiune | VOLUNTAR | COORDONATOR_FILIALA | FINANCIAR |
|---|---|---|---|
| Creare/editare/submit | Propriul, stare permisă | Numai dacă are și VOLUNTAR | Numai dacă are și VOLUNTAR |
| Listare/detalii | Propriile | Filiala autorizată | Scope-ul rolului |
| Aprobare `SUBMITTED` | Nu | Da, în scope, nu propriul | Nu prin acest rol |
| Respingere `SUBMITTED` | Nu | Da, în scope, nu propriul | Nu prin acest rol (propunere) |
| Verificare `APPROVED` | Nu | Nu | Da, în scope, nu propriul |
| Respingere `APPROVED`/`VERIFIED` | Nu | Nu | Da, în scope, nu propriul |
| Marcare `PAID` | Nu | Nu | Da, în scope, nu propriul |
| IBAN complet în răspuns | Nu | Nu | Da, în scope |
| PDF / justificative | Propriile, mascate unde e necesar | Filiala autorizată | Scope-ul rolului |
| Export contabil | Nu | Nu | Da, în scope |

Rolurile neimplicate nu primesc acces la deconturi prin acele roluri. PDF-ul definește `ADMIN: tot; gestionează rolurile și șabloanele`, dar acceptarea modulului specifică IBAN complet numai FINANCIAR și nicio autoaprobare. Propunere conservatoare până la răspunsul mentorilor: ADMIN are vizibilitate/administrare generală fără IBAN complet în lipsa rolului FINANCIAR și nu ocolește rolurile explicite ale fluxului sau interdicția autoaprobării. Nu implementăm management real al rolurilor/șabloanelor; seed-ul le simulează. Toate aceste excepții trebuie confirmate.

Autorizarea se evaluează pe perechea **rol + scope + resursă + acțiune**; existența unui rol global diferit nu lărgește automat un rol local. Verificarea autorului are prioritate indiferent de combinația de roluri. Pentru resurse inaccesibile, răspunsurile nu divulgă existența sau conținutul (convenție `404` pentru resurse out-of-scope, `403` pentru acțiuni interzise pe resurse vizibile).

### 4.3 Confidențialitate [O]

- Exclusiv persoane și documente inventate, adrese `@example.com`, IBAN-uri evident fictive (nu se copiază IBAN-uri reale; validarea de demo nu trebuie să pretindă existența unui cont bancar). Fără CNP, serie de buletin sau adresă dacă nu sunt necesare.
- IBAN complet returnat numai pentru FINANCIAR autorizat. Masca se aplică pe server înainte de serializare: ex. `RO49 **** 1234`. Autorul poate introduce/reînlocui IBAN-ul, dar API-ul nu îl reafișează complet; editarea folosește placeholder mascat și câmp nou opțional. Testăm și payload-ul brut, PDF, CSV, erori, audit, loguri și HTML/hydration, nu doar UI.
- Dacă un justificativ ar conține IBAN complet, un utilizator nefinanciar nu trebuie să-l primească neprotejat: fixture-urile nu includ IBAN-uri în documente; pentru utilizare reală este necesară o politică de redactare/restricționare a accesului la fișiere. Nu pretindem că mascarea DTO-urilor redactează automat imaginile încărcate.
- Datele din `AuditLog.details` nu includ IBAN complet, text OCR brut, documente sau secrete. Fără telemetrie externă. `.env.example` nu conține credențiale reale.

## 5. Workflow — mașina de stări [O]

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> SUBMITTED: author submits
    SUBMITTED --> APPROVED: coordinator
    APPROVED --> VERIFIED: finance
    VERIFIED --> PAID: finance
    SUBMITTED --> REJECTED: reason required
    APPROVED --> REJECTED: reason required
    VERIFIED --> REJECTED: reason required
    REJECTED --> SUBMITTED: author corrects and resubmits
    PAID --> [*]
```

| Stare inițială | Acțiune | Stare finală | Condiții |
|---|---|---|---|
| `DRAFT` | submit | `SUBMITTED` | Autor autorizat, date complete, cel puțin o linie, justificative, IBAN, total recalculat |
| `SUBMITTED` | approve | `APPROVED` | COORDONATOR_FILIALA autorizat, nu autorul |
| `APPROVED` | verify | `VERIFIED` | FINANCIAR autorizat, nu autorul |
| `VERIFIED` | pay | `PAID` | FINANCIAR autorizat, nu autorul; înregistrare manuală, fără transfer bancar |
| `SUBMITTED` | reject | `REJECTED` | Coordonator autorizat, nu autorul, motiv nenul și netrivial |
| `APPROVED`/`VERIFIED` | reject | `REJECTED` | Financiar autorizat, nu autorul, motiv obligatoriu |
| `REJECTED` | resubmit | `SUBMITTED` | Autorul corectează, validează și retrimite; se reia întregul flux |

Distribuția exactă a dreptului de respingere pe roluri este propusă; PDF-ul stabilește stările din care se poate respinge și motivul obligatoriu, nu toate permisiunile din tabel.

- Editarea liniilor, proiectului, IBAN-ului și justificativelor este permisă autorului numai în `DRAFT` sau `REJECTED`; stările ulterioare sunt înghețate. `PAID` este terminală în V1. Nu există API generic pentru schimbarea `status`, `authorId`, `branch` sau `totalMinor`.
- La retrimitere se invalidează aprobarea/verificarea precedentă (timestamps/markeri curenți resetați); istoricul și motivul rămân în AuditLog. Se incrementează versiunea la modificări relevante. PDF-urile istorice rămân distincte de versiunea curentă.
- Interdicția autoaprobării este verificată pe `actorId !== authorId` la aprobare, verificare și plată (extindere conservatoare și la respingere). Niciun ADMIN/multi-role bypass.
- Fiecare tranziție și auditul aferent sunt atomice. Se citește resursa în tranzacție, se verifică starea/scope-ul/versiunea și se face update condiționat pe `id + version + status`, apoi insert AuditLog. Dacă update-ul nu modifică exact un rând sau auditul eșuează, rollback. Toate editările concurente folosesc același mecanism, inclusiv operațiunile pe linii și atașamente.

## 6. Documente justificative și storage [O/P]

- Imagini (JPEG/PNG; alte formate doar dacă sunt suportate) și PDF pentru fiecare linie de cheltuială. Upload multipart; PDF-ul original trebuie acceptat chiar dacă OCR nu îl procesează.
- Reminder lângă fiecare document, în RO/EN: bonul sau factura trebuie emise pe numele și CUI-ul ROSPIN (PDF, p. 7). Nu inventăm CUI-ul ROSPIN și nu transformăm reminder-ul într-un blocaj automat fără confirmarea beneficiarului.
- Validăm pe server schema metadatelor, permisiunile, dimensiunea (propunere 10 MB/fișier, configurabil), tipul declarat și semnătura fișierului. Nu folosim numele original ca path; generăm chei aleatorii; blocăm path traversal. Nu executăm fișiere și nu acceptăm HTML/SVG ca justificativ.
- Folder local privat pe volum Docker, în afara `public/`; MinIO este alternativă permisă de PDF, dar nu este necesară în MVP. Descărcarea trece printr-un endpoint care verifică sesiunea și dreptul asupra decontului/liniei. Header `Cache-Control: private, no-store`, tip corect, `X-Content-Type-Options: nosniff`; PDF preferabil ca download. Fără URL public permanent.
- Fișierele se scriu înainte de commit într-o cheie privată, apoi se asociază metadatele și auditul în tranzacție; dacă tranzacția eșuează, fișierul se curăță. La eliminare se retrage accesul prin DB și se curăță fișierul după commit. DB și filesystem nu formează o tranzacție unică; se documentează și se testează compensarea și curățarea orfanilor. Nu ștergem deconturi depuse în V1.

## 7. OCR local și duplicate [X] — fără LLM generativ

PDF-ul menționează explicit Tesseract.js ca exemplu opțional și impune verificarea de către un om (p. 7). Alegerea este locală pentru confidențialitate, cost API zero și mentenanță simplă. OCR-ul poate greși; reproductibilitatea nu înseamnă corectitudine financiară. Nu afirmăm o acuratețe nemăsurată.

```mermaid
flowchart LR
  A[Authorized photo upload] --> B[Optional image preprocessing]
  B --> C[Tesseract.js local OCR]
  C --> D[Deterministic parser]
  D --> E[Zod schema]
  E --> F[Prefill editable suggestions]
  F --> G[Human confirms or corrects]
  G --> H[Expense Service validates and saves]
  C -. failure .-> I[Manual entry]
  I --> H
```

Contract propus:

```ts
interface ReceiptExtractor {
  extract(file: Buffer, mimeType: string): Promise<ReceiptExtractionResult>;
}
interface ReceiptExtractionResult {
  supplier: string | null;
  documentDate: string | null;
  documentType: 'FISCAL_RECEIPT' | 'INVOICE' | 'RECEIPT' | null;
  documentNumber: string | null;
  amountMinor: number | null;
  beneficiaryCui: string | null;
  warnings: string[];
}
```

- Tesseract.js în runtime Node, modele `ron`/`eng` și resurse WASM împachetate local la build; fără download CDN în runtime. Fixăm versiunea și modelele. Sharp pentru contrast/orientare dacă testele arată beneficii.
- Parser TypeScript cu reguli explicite pentru total, dată, furnizor, număr; diferențiază totalul de subtotal/TVA/rest. Câmpurile incerte sau ambigue rămân `null` sau au avertisment. Nu inventează date. Validare Zod a rezultatului, apoi confirmare explicită în formular.
- OCR se pornește numai pe un fișier autorizat, cu timeout, limită de rezoluție/memorie și concurență; erorile nu blochează depunerea manuală. Utilizatorul poate corecta toate câmpurile.
- V1 OCR procesează fotografii; Tesseract.js nu citește PDF direct. Extragerea textului PDF digital/rasterizarea paginilor rămân backlog; upload și completare manuală PDF funcționează integral.
- `OCR_ENABLED=false` implicit pentru setup-ul minim; configurație explicită pentru demo OCR. Mock doar în teste, nu prezentat ca OCR funcțional.
- Duplicate: SHA-256 pentru fișiere identice; comparare normalizată furnizor + dată + tip + număr + sumă pentru posibile duplicate fotografiate diferit. Avertizare, nu respingere automată. Nu divulgăm detalii din alte deconturi/filiale către voluntar; verificarea extinsă se afișează doar responsabililor cu drepturi. Hash-ul identic nu demonstrează fraudă.
- Testăm pe un set fictiv etichetat manual, cu rotații, blur, zecimale, bonuri multiple și documente incomplete. Raportăm acuratețea exactă pe câmpuri, rata câmpurilor necompletate și timpul de procesare; nu facem afirmații despre performanță până nu avem rezultate.

## 8. PDF numerotat și export contabil [R/O]

### PDF

Document „Decont de cheltuieli” cu număr unic, autor, proiect, linii, total, status/versiune și câmpurile din modelul oficial. Semnarea este externă/manuală, nu promitem semnătură digitală. Modelul oficial separat este menționat în PDF, dar nu este disponibil în fișierul consultat. Până îl primim, folosim un layout provizoriu, marcat ca atare.

Propunere: generare explicită pentru deconturi `VERIFIED` sau `PAID`, efectuată de FINANCIAR autorizat; disponibilitatea în alte stări/roluri se confirmă cu mentorii. Număr unic din secvență DB (nu `count()+1`), format provizoriu `DEC-2026-000001`. Într-o tranzacție se verifică versiunea, se generează/persistă snapshot-ul documentului, numărul și auditul. Re-descărcarea nu regenerează și nu renumerotează. Dacă o versiune este respinsă, nu se prezintă PDF-ul vechi ca document curent. Numerotarea poate avea goluri în caz de rollback; dacă beneficiarul cere serie fără goluri, schimbăm mecanismul înainte de predare.

Pentru a respecta IBAN complet numai pentru FINANCIAR, PDF-ul accesibil și altor roluri este mascat; dacă șablonul oficial impune IBAN integral, versiunea completă este disponibilă exclusiv FINANCIAR. Nu se include IBAN complet în fișierul comun.

### Export

CSV cu filtre proiect și lună, aplicate server-side și intersectate cu scope-ul FINANCIAR. Propunere pentru V1: raportul de plăți include deconturile `PAID` după `paidAt`, în luna calendaristică `Europe/Bucharest`; limitele lunii sunt convertite coerent pentru DB. Câmpuri propuse: număr/ID decont, proiect, filială, autor, data plății, total RON, status; detaliile pe linii și IBAN se adaugă numai dacă financiarul le cere. Totalul se formatează din bani întregi; quoting/escaping CSV și protecție împotriva formulelor de spreadsheet. Exportul se auditează; filtrul ales și numărul de rânduri sunt în audit, nu valorile sensibile. Confirmăm cu mentorii data de referință și coloanele obligatorii.

## 9. Audit [O]

Acțiunile importante se scriu în `AuditLog` în aceeași tranzacție cu modificarea DB. Exemple propuse: `decont.created`, `decont.updated`, `decont.submitted`, `decont.approved`, `decont.rejected`, `decont.verified`, `decont.paid`, `decont.attachment_added`, `decont.attachment_removed`, `decont.pdf_generated`, `decont.exported`.

`actorId` din sesiune, `entity` și `entityId` identificate server-side, `details` cu starea veche/nouă, versiunea, motivul respingerii și metadate minime nesensibile, `createdAt` server/DB. Istoricul nu se editează/șterge prin UI. Pentru generare document/raport, înregistrăm generarea înainte de returnarea fișierului, cu snapshot/metadate în tranzacție; nu pretindem că transferul HTTP către client este tranzacțional. Test obligatoriu: eșecul inserării în AuditLog anulează tranziția.

## 10. API contract [P]

Toate inputurile (body, params, query, metadata upload, rezultate OCR) sunt validate server-side cu Zod. API-ul returnează DTO-uri specifice drepturilor; nu serializează obiecte Prisma brute. Erori stabile, traduse în UI: `400` invalid input, `401` sesiune absentă, `403` acțiune interzisă, `404` resursă inaccesibilă, `409` conflict de stare/versiune, `413` fișier prea mare, `415` tip nesuportat. Nu expunem stack traces.

| Method | Endpoint | Scop |
|---|---|---|
| POST / DELETE | `/api/session` | Intră ca utilizator seed / logout |
| GET / POST | `/api/expenses` | Listare autorizată / creare draft |
| GET / PATCH | `/api/expenses/:id` | Detalii / editare câmpuri permise |
| POST | `/api/expenses/:id/lines` | Adaugă linie |
| PATCH / DELETE | `/api/expenses/:id/lines/:lineId` | Editează / elimină linie în stări editabile |
| POST | `/api/expenses/:id/lines/:lineId/attachments` | Upload justificativ |
| GET / DELETE | `/api/attachments/:id` | Descărcare autorizată / eliminare permisă |
| POST | `/api/expenses/:id/submit` | Submit sau resubmit |
| POST | `/api/expenses/:id/approve` | Aprobare |
| POST | `/api/expenses/:id/reject` | Respingere (reason obligatoriu) |
| POST | `/api/expenses/:id/verify` | Verificare |
| POST | `/api/expenses/:id/pay` | Înregistrare plată |
| POST | `/api/expenses/:id/documents` | Generare PDF numerotat |
| GET | `/api/documents/:id` | Descărcare PDF existent |
| GET | `/api/reports/export?project=...&month=YYYY-MM` | Export CSV (audit) |
| POST | `/api/attachments/:id/extract` | OCR opțional, numai sugestii |

Exemplu de test direct (folosește ID-uri și cookie-uri obținute din seed/login, nu credențiale reale):

```bash
curl -i -b coordinator-volunteer.cookies \
  -H 'Content-Type: application/json' \
  -d '{"version":1}' \
  http://localhost:3000/api/expenses/EXPENSE_ID/approve
```

Când `EXPENSE_ID` aparține chiar coordonatorului autentificat și este `SUBMITTED`, răspunsul trebuie să fie `403`, fără schimbarea stării sau audit de aprobare reușită. Exemplul se înlocuiește în README cu pași executabili și ID-uri reale din fixture.

## 11. UX, localizare și accesibilitate [O/P]

| Ecran | Componente |
|---|---|
| Intră ca... | Utilizatori seed și roluri, limbă RO/EN |
| Voluntar — dashboard | Deconturile mele, status, total, motiv respingere, CTA creare |
| Voluntar — formular | Proiect, linii repetabile, atașamente (camera/upload), IBAN, total sticky, reminder CUI, salvare draft/submit |
| Detaliu decont | Timeline, linii, documente, versiune/status, acțiuni permise |
| Coordonator | Inbox de filială, filtre, aprobare/respingere și motiv |
| Financiar | Cozi de verificare/plată, IBAN autorizat, PDF, export proiect/lună |

- Româna implicită, engleza disponibilă; toate textele UI, erorile, stările afișate, label-urile și reminder-ele în `messages/ro.json`, `messages/en.json`, nu hardcodate în componente. Codul și numele DB în engleză.
- Design mobile-first la 360 px; tabelele devin carduri sau au scroll local accesibil. Upload de pe telefon, progres și erori clare; desktop fără pierdere de funcționalitate.
- Label asociat fiecărui câmp, focus vizibil, contrast, navigare completă din tastatură, dialoguri accesibile, status descris textual (nu numai culoare). Feedback pentru acțiuni în curs și erori, prevenirea submit-ului dublu în UI fără a înlocui validarea server-side.
- OCR sugerează valori editabile, semnalizează incertitudinea și cere confirmare; nu marchează documentul „verificat” financiar. Limba și moneda se formatează după locale; stările DB rămân aceleași.

## 12. Structura repository-ului [P]

```text
rospin-expenses/
├── src/
│   ├── app/
│   │   ├── api/
│   │   └── [locale]/
│   │       ├── login/
│   │       ├── volunteer/
│   │       ├── coordinator/
│   │       └── finance/
│   ├── modules/
│   │   ├── auth/          # session, policies, branch scope
│   │   ├── expenses/      # schemas, service, repository, DTOs
│   │   ├── workflow/      # state-machine, transition service
│   │   ├── attachments/   # validation, access, storage
│   │   ├── reporting/     # PDF, CSV
│   │   ├── audit/         # transactional audit
│   │   └── ocr/           # optional local extractor + parser
│   ├── infrastructure/    # Prisma client, private storage, config
│   └── components/
├── prisma/
│   ├── schema.prisma
│   ├── migrations/
│   └── seed.ts
├── messages/{ro,en}.json
├── tests/{unit,integration,e2e,fixtures}/
├── docs/                 # architecture, acceptance, known limitations
├── Dockerfile
├── docker-compose.yml
├── .env.example
├── package.json
├── lockfile
├── LICENSE
└── README.md
```

### Pornire locală [O]

Comanda țintă, de verificat pe un calculator curat:

```bash
docker compose up --build
```

Compose pornește PostgreSQL cu healthcheck și volume, rulează migrațiile Prisma și seed-ul idempotent după ce DB este gata, apoi pornește aplicația. README precizează prerechizitele (Docker + Compose), URL local, configurarea, testele și resetarea explicită a datelor demo. Configurația implicită trebuie să pornească fără copiere manuală de fișiere, cheie API sau altă comandă suplimentară; credențiale exclusiv de dezvoltare, generate sau clar marcate ca demo, fără secrete reale în repo. `.env.example` explică `DATABASE_URL`, configurația sesiunii, calea storage, limita upload și `OCR_ENABLED`.

## 13. Teste și acceptare

### 13.1 Testul oficial (PDF, p. 8) — release gate [O]

| ID | Pași | Rezultat așteptat |
|---|---|---|
| AC-1 | VOLUNTAR creează decont cu două bonuri de 45,50 și 104,50 lei și le depune | Total 150,00 lei (15000 bani) |
| AC-2 | Coordonatorul aprobă; financiarul verifică, apoi marchează plătit; filtrează exportul lunii și proiectului | Fluxul ajunge `PAID`, CSV conține decontul |
| AC-3 | Un coordonator care este și autor încearcă să își aprobe decontul din UI și prin request direct | Buton absent/dezactivat cu explicație; API refuză, status neschimbat |
| AC-4 | Verifică IBAN cu rolurile voluntar, coordonator, financiar | Integral numai FINANCIAR autorizat; mascat în rest |

### 13.2 Teste automate suplimentare [P]

| Suită | Cazuri |
|---|---|
| Unit — bani și validare | Conversie 45,50 + 104,50; 0,01; formate invalide; zero/negativ; overflow; sumă client ignorată |
| Unit — workflow | Toate tranzițiile permise și interzise; motiv obligatoriu; `PAID` terminal; retrimitere reia aprobările |
| Unit — acces | Matrice roluri, roluri multiple, branch global/local, autoaprobare, roluri fără acces, mascare |
| Integration — DB/API | Migrații/seed, submit/approve/verify/pay; request direct; cross-branch și acces la alt autor; date invalide; conflict versiune; rollback audit; două aprobări concurente |
| Integration — storage | Upload imagine/PDF, tip fals, fișier mare, path traversal, descărcare neautorizată, curățare după rollback |
| Integration — privacy | IBAN absent integral din JSON/HTML/log/audit/PDF nefinanciar; verificarea scope-ului financiar; export autorizat |
| Integration — reporting | Numere PDF unice, re-download fără regenerare, versiune corectă, export filtrat proiect/lună, CSV injection, date la granița lunii |
| E2E | Fluxul oficial complet, respingere/corectare/retrimitere, UI 360 px + desktop, RO/EN, tastatură |
| OCR opțional | Parser pe fixtures, ambiguități, erori/timeout, confirmare umană, formular manual disponibil cu OCR dezactivat |

Separăm baza de test de DB demo. Comenzile `npm test` și `npm run test:e2e` (sau echivalente) se documentează cu setup exact. CI propus: lint, typecheck, unit, integration și build; Playwright înainte de merge/release, dacă resursele permit. Niciun test nu trebuie să necesite date reale, internet pentru OCR sau servicii AI.

## 14. Planul de lucru și împărțirea responsabilităților [P]

Ordinea priorităților: acceptare și integritate > UI utilizabil > funcții opționale. Nu cunoaștem numărul membrilor; workstream-urile sunt independente logic și pot fi distribuite între 2–4+ persoane, nu presupun o echipă de dimensiune fixă.

| ID / Workstream | Livrabil | Depinde de | Prioritate |
|---|---|---|---|
| F1 Foundation | Repo, Docker, Prisma, model comun complet, seed, contract DTO/API | — | P0 |
| A1 Access | Login demo, sesiune, RBAC, scope și mascare | F1 contract | P0 |
| E1 Expenses | CRUD draft/linii, total integer, validare Zod | F1, A1 | P0 |
| W1 Workflow & Audit | Tranziții, autoaprobare, versiune, atomicitate, respingere | F1, A1, E1 | P0 |
| S1 Storage | Upload și download autorizate | F1, A1, E1 contract | P0 |
| U1 Volunteer UI | Login, formular, dashboard, traduceri, 360 px | F1 contract, E1/S1 API | P0 |
| U2 Staff UI | Coordonator, financiar, timeline, aprobări | F1 contract, W1 API | P0 |
| R1 Reporting | PDF numerotat, CSV pe proiect/lună | F1, A1, W1 | P0 |
| T1 Quality | Teste, CI, fixtures, privacy și verificare curată | Contracte + module | P0 |
| O1 OCR | Tesseract local + parser + review | S1, E1, U1 | P1 opțional |
| O2 Duplicates | SHA-256 + avertizare metadate | S1, E1 | P1 opțional |
| D1 Delivery | README, licențe, limitări, demo, handover | Toate P0 | P0 |

P0 desemnează scope-ul MVP ales de echipă, inclusiv funcții recomandate de PDF; P1 aici este prioritatea internă a extensiilor, nu prioritatea oficială ROSPIN a temei.

### Etape orientative pentru weekend

- **Vineri, 11 decembrie — Foundation:** confirmați deciziile cu mentorii, schema comună, contractele, scaffold Docker și seed. UI poate folosi fixtures contractuale temporare până se finalizează API-ul. Evitați schimbări divergente ale contractului.
- **Sâmbătă, 12 decembrie — Core:** implementare paralelă pentru backend/API, UI, storage/reporting și teste. Integrați continuu; prima trecere end-to-end AC-1–AC-4 înainte de OCR. Folosiți feedback-ul mentorilor din prima seară, conform PDF.
- **După ce P0 este verde:** OCR local și duplicate doar dacă echipa are timp și nu introduce regresii. Dacă OCR nu este stabil, dezactivați-l și documentați limitarea; nu sacrificați cerințele oficiale.
- **Duminică, 13 decembrie — Delivery:** freeze funcțional, bugfix, rerulare teste, calculator curat, README, verificarea licențelor, repetiție demo. Păstrați rezervă înainte de predare. Ora exactă a deadline-ului trebuie confirmată.

### Colaborare Git [P]

Repo-ul public creat de ROSPIN este sursa de livrare (nu repository personal separat ca predare finală). Un issue per workstream sau subtask cu dependențe, contract și acceptance criteria. Branch-uri scurte `feat/...`, PR-uri mici, review și CI. O singură persoană coordonează modificările `schema.prisma`/migrations și contractele comune. Nicio modificare breaking fără acord și actualizarea fixture-urilor. Codul AI-generated, dacă se folosește la dezvoltare, primește același review și aceleași teste; nu se confundă cu AI în produs.

## 15. Matrice de trasabilitate — PDF → implementare → verificare

| Ref. PDF | Cerință / recomandare | Dovadă planificată |
|---|---|---|
| pp. 1–2 | Modul independent, date de test, model/API/UI/teste | Compose local, seed, fără dependență de alte module |
| p. 2 | Stack recomandat, Zod, pornire o comandă, fără deploy personal | README + fresh-start + teste de validare |
| p. 2 | Login demo cookie, rol server-side la fiecare acțiune | A1 + teste HTTP directe |
| p. 3 | RO implicit/EN, fișiere traducere, 360 px/desktop, accesibilitate | U1/U2 + E2E + verificare manuală |
| p. 3 | Date inventate/minimizare, mascarea datelor, reguli minori | seed + DTO-uri + privacy tests + clarificarea demo minor |
| p. 3 | Audit atomic | W1 + rollback test + audit document |
| p. 3 | MIT, biblioteci compatibile listate, .env.example, teste | LICENSE, README, lockfile, CI |
| p. 3 | Livrare repo ROSPIN, README, limitări, demo, acceptare/handover | D1 + checklist predare |
| pp. 4–5 | Branch, User, UserRole, AuditLog, PointTransaction, toate rolurile și seed | F1 + verificare schema/seed; semantica awardPoints păstrată |
| p. 6 | Voluntar mobil, coordonator, financiar | U1/U2 + AC-1/AC-2 |
| p. 7 §6 | Formular complet, total, respingere, PDF, CSV/XLSX | E1/W1/R1 + teste |
| p. 7 §6 | OCR/duplicate/avans/buget opționale | O1/O2 după MVP; backlog avans/buget |
| p. 7 §7 | Stări, rol, no self-approval, sume integer | W1/E1 + teste |
| p. 7 §7 | Fișiere private, reminder nume/CUI | S1/U1 + teste acces și review UI |
| p. 8 §8 | 150 lei, aprobare/plată/export, self-approval UI/API, IBAN | AC-1–AC-4 |

## 16. Predare și demo [O]

### Checklist release

- [ ] Repository public oficial ROSPIN, cod și migrații finale, licență MIT.
- [ ] README: o singură comandă de pornire, prerechizite, configurare `.env.example`, utilizatori seed și roluri, test oficial pas cu pas, comenzi teste, reset demo.
- [ ] Lista bibliotecilor și licențelor compatibile; fără secrete sau date reale în repo/fixtures/istoric.
- [ ] Limitări și probleme cunoscute, inclusiv OCR/PDF dacă există, login simulat, reguli încă neconfirmate și pași pentru producție.
- [ ] Testele AC-1–AC-4 trec; PDF, export, audit și storage privat verificate; RO/EN și 360 px verificate.
- [ ] Pornire pe calculator curat folosind numai README, fără API key extern.
- [ ] Demo de 5 minute pe testul de acceptare; mentorul confirmă în scris ce a primit.
- [ ] Predare tehnică de 15 minute către echipa ROSPIN (arhitectură, migrații, teste, limitări, continuare).

### Scenariul propus al demo-ului (5 minute)

| Interval | Conținut |
|---|---|
| 0:00–0:25 | Problema reală, cele trei roluri și aplicația locală |
| 0:25–1:40 | Voluntar de pe layout mobil: două bonuri 45,50 și 104,50 lei, total 150,00, submit; OCR doar dacă funcționează și nu consumă timpul testului |
| 1:40–2:30 | Coordonator: aprobare și demonstrația refuzului de autoaprobare în UI + API direct |
| 2:30–3:35 | Financiar: IBAN complet, verificare și marcare plătit |
| 3:35–4:20 | PDF numerotat, export lunar cu decontul și IBAN mascat pe rol nefinanciar |
| 4:20–5:00 | Audit, testele esențiale, pornire simplă și concluzie; extensii doar dacă rămâne timp |

Demo-ul folosește date fictive pregătite; scriptul nu presupune un mock ascuns în locul funcționalității reale. PDF-ul cere un MVP/prototip funcțional, nu produs complet în 48 de ore.

## 17. Clarificări pentru mentori și riscuri

| Întrebare / risc | Acțiune propusă |
|---|---|
| Șablonul de decont oficial și CUI ROSPIN | Solicitați modelul fără date reale și textul exact pentru reminder; layout provizoriu până atunci |
| Numerotare, stare și rol la generarea PDF, IBAN în document | Confirmați înainte de finalizarea R1; nu încălcăm regula IBAN |
| ADMIN „tot” vs. no self-approval / IBAN numai FINANCIAR | Politică conservatoare din §4, cereți confirmare |
| Cine poate respinge din fiecare stare? | Confirmați matricea §5 |
| Filială absentă, roluri globale și voluntari multi-branch | Nu acordăm acces implicit; confirmați alegerea filialei |
| Minori și acord parental | Confirmați fixture-urile și scenariul de demonstrare; fără conturi reale |
| Raport lunar: data plății, data bonului sau depunerii? | Propunere `paidAt`; confirmați filtrele și coloanele |
| Catalog proiecte, validare IBAN fictiv, eligibilitate documente | Catalog local fictiv; reguli contabile numai cu confirmare |
| Documente cu date sensibile în conținutul fișierului | Politică de redactare/acces pentru producție înainte de date reale |
| OCR greșit, consum CPU, modele indisponibile | Confirmare umană, timeout, resurse locale, fallback manual |
| DB vs. filesystem, cereri concurente | Compensare, versioning, teste rollback și curățare |
| Timp insuficient | Eliminăm extensiile, nu testele de acceptare și securitatea |

**Contacte din PDF (p. 8):** Simonel David — responsabil principal ROSPIN Platform; Maria Podea și Larisa Vlasiu — mentori ROSPIN Cluj-Napoca; `cluj-napoca@rospin.org`, `rospin.org`.

## 18. Definition of Done

MVP-ul este gata numai când cerințele comune și testul de acceptare oficial sunt îndeplinite, funcționalitățile recomandate selectate pentru MVP sunt livrate ori limitările sunt explicit acceptate de mentor, repo-ul pornește local de la zero și echipa ROSPIN poate verifica și prelua codul fără asistență suplimentară. OCR-ul nu este condiție de acceptare oficială. Nu declarăm proiectul production-ready; login-ul real, protecția documentelor cu date reale, politicile contabile și operaționale trebuie abordate înainte de utilizarea efectivă.

**Principiu final:** un modul de deconturi fiabil, cu logică financiară deterministă și OCR local opțional, nu un produs AI care ia decizii financiare.
