# ROSPIN Platform — Modulul 3: Deconturi

**V2 — Addendum de maturizare a produsului și dezvoltare paralelă cu agenți AI**  
Code & Cookies 2026 | 11–13 decembrie 2026  
**Document de bază:** `ROSPIN_Deconturi_Plan_V1.md` (V1, 511 linii)  
**Sursa normativă:** `ROSPIN 3.docx.pdf`, pp. 1–8.  
**Status:** propunere tehnică, nu implementare, validare contabilă sau aprobare ROSPIN.

## 0. Contractul dintre V1 și V2

V2 **completează**, nu înlocuiește V1. Cele două documente se citesc împreună. V1 definește fundația, modelul comun, securitatea, fluxul de decont, API-ul și acceptarea oficială. V2 definește extensii compatibile, calitatea produsului și modul de lucru accelerat. Nu copiem întregul V1 și nu schimbăm semnificația câmpurilor sale.

Ordinea de autoritate este: PDF oficial → clarificări documentate ale mentorilor compatibile cu PDF → V1 → V2. Orice conflict se blochează și se clarifică, nu se rezolvă prin presupuneri ale agenților. Nicio cerință oficială nu devine opțională. Nicio extensie nu poate modifica testul oficial pentru a-l face mai ușor.

Terminologia [O], [R], [P], [X] rămâne cea din V1. Toate extensiile V2 sunt [P/X], cu excepția reafirmării cerințelor oficiale. Pentru a evita confuzia cu prioritățile ROSPIN și P0/P1 din V1, V2 folosește:

| Nivel | Semnificație |
|---|---|
| G0 | Toate cerințele și livrabilele V1/PDF; gate obligatoriu pentru predare |
| G1 | Cele patru extensii opționale cerute/sugerate de PDF: OCR, duplicate, bugete, avansuri |
| G2 | Maturizare suplimentară: UX, raportare, notificări, trasabilitate, reziliență |
| G3 | Pregătire pentru preluare ulterioară și extensii de producție neactivate în demo |

**Strategie:** nu reducem scope-ul preventiv pe baza unei estimări convenționale de ore. Contractele se stabilesc rapid, agenții implementează în paralel, iar integrarea și testele decid ce poate fi lansat. G1/G2 pot fi dezvoltate simultan cu V1 în branch-uri separate; nu se activează în release înainte de G0 și propriile teste. Nu promitem că toate extensiile vor fi terminate.

## 1. Viziune de produs

Un modul intern de gestiune a cheltuielilor, de la fotografierea documentului până la rambursare și reconciliere operațională, cu trasabilitate pentru fiecare rol. Voluntarii reduc timpul de completare; coordonatorii prioritizează și verifică; financiarul vede documente, bugete, avansuri, obligații și exporturi coerente. Beneficiarul poate continua proiectul fără furnizor AI extern și fără echipa de hackathon.

| Domeniu | Fundație V1 | Extensie V2 |
|---|---|---|
| Deconturi | CRUD, stări, audit, roluri | Istoric de versiuni depuse, checklist, filtre și cozi operaționale |
| OCR | Tesseract.js local pentru fotografii, opțional | OCR disponibil implicit în profilul complet validat, PDF, evidență pe câmp, benchmark |
| Duplicate | SHA-256 + metadate | Similaritate vizuală și semnale explicabile, rezoluție umană |
| Proiecte | Catalog local fictiv | Catalog persistent compatibil cu `Expense.project`, bugete, disponibil și angajamente |
| Avansuri | Backlog | Flux separat, justificare, diferență de plată/returnare, fără dublă contabilizare |
| Raportare | PDF numerotat + CSV | XLSX, registre, reconciliere, dashboard operațional |
| UX | RO/EN, 360 px, accesibilitate | Captură optimizată, progres, inbox, notificări interne, timeline |
| Calitate | Teste V1 | Concurență, fault injection, securitate, regresie, backup/restore demo |

Nu introducem LLM generativ, Gemini, A2A, MCP, microservicii, conturi reale, plăți bancare reale sau deploy personal. Agenții AI sunt unelte de dezvoltare, nu o dependență a aplicației. Nu folosim date reale nici în teste, prompturi, screenshots, issue-uri sau fișiere de benchmark.

## 2. Invariante arhitecturale și extensii

Continuăm Modular Monolith, Next.js App Router, TypeScript, PostgreSQL, Prisma, Zod, Docker Compose și modelul comun din V1 §3.1. Rămân neschimbate `Branch`, `User`, `UserRole`, `AuditLog`, `PointTransaction` și cele nouă roluri exacte. Fără puncte acordate de modulul de deconturi; celelalte module sunt simulate numai unde este nevoie. Seed-ul păstrează utilizatorii pentru toate rolurile și minorii de 15/17 ani, cu condiția privind acordul parental tratată conform V1 și clarificărilor mentorilor.

```mermaid
flowchart TD
  UI[RO/EN role-based UI] --> API[Existing route handlers and new extension routes]
  API --> AUTH[Session + Zod + scoped authorization]
  AUTH --> EXP[Expense + workflow V1]
  AUTH --> OCR[Local document intelligence]
  AUTH --> FIN[Projects + budgets + advances]
  AUTH --> READ[Read models + reports + inbox]
  OCR --> FS[(Private storage)]
  OCR --> HUMAN[Human review of suggestions]
  HUMAN --> UI
  FIN --> EXP
  EXP --> HOOK[Transactional domain operations]
  FIN --> HOOK
  HOOK --> DB[(PostgreSQL / Prisma)]
  HOOK --> AUD[AuditLog]
  HOOK --> NOTIF[In-app notifications]
  AUD --> DB
  NOTIF --> DB
  READ --> DB
```

- Workflow Service rămâne singurul proprietar al tranzițiilor `Expense.status`. Stările oficiale rămân exact `DRAFT`, `SUBMITTED`, `APPROVED`, `VERIFIED`, `PAID`, `REJECTED`. Nu introducem `PARTIALLY_PAID`, `AI_APPROVED` sau alte stări în `Expense`.
- Extensiile financiare sunt apeluri de domeniu explicite în aceeași tranzacție ca acțiunea principală, nu webhook-uri asincrone care pot pierde sincronizarea. AuditLog, rezervarea bugetară, actualizarea avansului și înregistrarea plății aferente fiecărei operațiuni se scriu atomic atunci când sunt aplicabile.
- OCR, duplicatele și checklist-urile propun informații; niciuna nu acordă drepturi, nu aprobă, nu modifică totalul confirmat și nu decide unilateral eligibilitatea. Un avertisment nu este dovadă de fraudă.
- Toate citirile, agregările, rapoartele și fișierele respectă drepturile rolului pe filială și resursă. Nu extindem politica ADMIN din V1 fără confirmare; IBAN complet numai FINANCIAR autorizat, inclusiv în export/PDF/log/atașamente.
- Nicio operațiune pe bani nu folosește float. Limitele tehnice se verifică inclusiv la agregare și conversie JSON. Dacă volumele cer BigInt, păstrăm semantica în bani întregi și definim serializarea explicită înainte de schimbare.
- Fiecare extensie are flag server-side, teste pentru on/off și migrații compatibile. Flag-ul nu dezactivează autorizarea sau auditul și nu permite ocolirea constrângerilor. Funcțiile ascunse în UI trebuie refuzate și prin API.

### 2.1 Contract de configurare (propunere)

| Flag | Profil minim V1 | Profil complet V2 |
|---|---|---|
| `OCR_ENABLED` | false (V1) | true dacă benchmark și smoke test trec |
| `PDF_EXTRACTION_ENABLED` | false | true dacă rasterizare/text extraction validate |
| `DUPLICATE_REVIEW_ENABLED` | conform V1 | true după teste |
| `PROJECT_BUDGETS_ENABLED` | false | true pentru proiecte demo cu politică explicită |
| `ADVANCES_ENABLED` | false | true numai pentru politica de avans validată |
| `XLSX_EXPORT_ENABLED` | false | true după testare |
| `NOTIFICATIONS_ENABLED` | false | true după testare |

Profilul de predare se fixează într-o configurație documentată și pornește cu comanda V1 `docker compose up --build`, fără cheie API, cont extern sau pas manual suplimentar. Dacă profilul complet nu trece, se predă profilul minim cu limitările documentate. Nu activăm flag-uri financiare cu date existente fără migrare/backfill verificat; nu dezactivăm bugete/avansuri cât timp există obligații active fără procedură de reconciliere. Flag-urile nu sunt controale de acces.

## 3. Model de date aditiv și contracte

Toate entitățile sunt propuneri V2. Câmpurile V1 și cele oficiale se păstrează. Schema exactă se agreează înainte de implementarea paralelă; agentul Foundation este singurul care aprobă migrații și modificări ale contractelor comune.

| Entitate nouă | Câmpuri propuse (pe lângă PK `id`) | Scop |
|---|---|---|
| `Project` | `code` unique, `name`, `active`, `createdAt` | Catalog local; `Expense.project` rămâne cod/string compatibil V1 |
| `ProjectBudget` | `projectId`, `branch`, `periodStart`, `periodEnd`, `limitMinor`, `version`, `createdAt`, `updatedAt` | Plafon proiect/filială/perioadă; fără suprapuneri ambigue |
| `BudgetEntry` | `budgetId`, `sourceType`, `sourceId`, `sourceVersion`, `kind`, `reservedDeltaMinor`, `spentDeltaMinor`, `advanceDeltaMinor`, `idempotencyKey` unique, `actorId`, `createdAt` | Registru append-only, corecții prin intrări compensatorii |
| `Advance` | `authorId`, `project`, `branch`, `budgetId?`, `requestedMinor`, `issuedMinor`, `purpose`, `status`, `version`, `issuedAt?`, timestamps | Avans separat de decont |
| `AdvanceSettlement` | `advanceId` unique, `expenseId` unique, `expenseVersion`, `issuedMinor`, `justifiedMinor`, `dueToVolunteerMinor`, `dueToOrganizationMinor`, `returnRecordedAt?`, `settledAt?` | Legătură 1:1 propusă, snapshot la finalizare |
| `ExpenseRevision` | `expenseId`, `expenseVersion`, `submittedAt`, `snapshot`, `actorId` | Versiuni depuse, inclusiv referințe la documente istorice |
| `ReceiptExtraction` | `attachmentId`, `contentHash`, `engineVersion`, `parserVersion`, `status`, `suggestions`, `createdAt`, `reviewedAt?` | Sugestii locale versionate, fără autoritate financiară |
| `DuplicateReview` | `attachmentId`, `candidateAttachmentId`, `signals`, `resolution`, `reason?`, `reviewedById?`, `reviewedAt?` | Analiză umană, acces la ambele resurse verificat |
| `Notification` | `recipientId`, `type`, `entity`, `entityId`, `eventKey`, `createdAt`, `readAt?` | Inbox intern, unique `(recipientId,eventKey)` |

`Expense.advanceId?` sau relația prin `AdvanceSettlement` se decide o singură dată (nu două surse de adevăr). Preferăm relația unică prin settlement; legătura este editabilă de autor numai în stările V1 editabile, iar rezervarea legăturii și validarea ei sunt atomice. `ExpenseRevision.snapshot` nu include IBAN complet sau text OCR brut. Dacă trebuie păstrată o valoare financiară sensibilă istorică, folosim stocare separată și acces financiar strict, după clarificare; nu copiem câmpurile sensibile în JSON-uri generice.

Indexuri: cozi pe `branch/status/createdAt`, proiect/lună, bugete pe proiect/filială/perioadă, entry pe `budgetId`, avans pe `authorId/status`, notificări pe `recipientId/readAt/createdAt`. FK și unique constraints pentru relații, chei de idempotență și versiuni; tranzacții/locking pentru invariante care depășesc un rând. Nicio ștergere în cascadă a istoricului financiar sau auditului; regulile de retenție reală nu se inventează.

## 4. G1-A — Document Intelligence local

### 4.1 Pipeline complet

```mermaid
flowchart LR
  A[Authorized attachment] --> B{Image or PDF}
  B -->|Image| C[Bounded image preprocessing]
  B -->|Digital PDF| D[Local text extraction]
  B -->|Scanned PDF| E[Bounded page rendering]
  E --> C
  C --> F[Tesseract.js ron + eng]
  F --> G[Deterministic parser]
  D --> G
  G --> H[Zod + evidence + warnings]
  H --> I[Editable form and explicit human confirmation]
  I --> J[V1 Expense Service]
```

Se păstrează contractul `ReceiptExtractor` din V1 §7. Extindem rezultatul aditiv cu metadate de proveniență și evidență pe câmp. Niciun provider cloud. Tesseract.js este OCR, nu parser de facturi; PDF digital necesită extractor local de text, PDF scanat necesită rasterizare locală separată. Alegerea bibliotecii PDF/rendering se face după spike Node/Docker și verificarea licenței, nu presupunem suport nativ Tesseract pentru PDF. Sharp rămâne opțional dacă benchmark-ul demonstrează beneficiu.

```ts
type Evidence = {
  page: number;
  snippet: string;
  ruleId: string;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
};
// Extinde ReceiptExtractionResult din V1, nu îl înlocuiește.
type ReceiptExtractionV2 = ReceiptExtractionResult & {
  evidence: Partial<Record<keyof ReceiptExtractionResult, Evidence[]>>;
  engineVersion: string;
  parserVersion: string;
};
```

Confidence reprezintă un semnal euristic al parserului, nu probabilitate calibrată de corectitudine. Dacă două valori de total sunt plauzibile, nu alegem arbitrar: afișăm variantele și cerem introducere/confirmare manuală. Nu completăm CUI-ul beneficiarului din CUI-ul furnizorului. Datele ambigue, moneda străină, lipsa numărului sau documente multiple se semnalizează, fără a inventa câmpuri. Nu pretindem că OCR validează autenticitatea fiscală.

### 4.2 UX și execuție

- Fotografiere/upload, preview, orientare, recaptură, posibilitate de a sări OCR. Preprocesarea lucrează pe copii, păstrând documentul original privat.
- Limită propusă: 10 MB per fișier conform V1, 12 megapixeli decodați, 5 pagini PDF pentru OCR, pool 1–2 workeri și timeout total 30 secunde per încercare. Aceste limite sunt configurabile și se calibrează prin benchmark; documentele PDF mai lungi rămân încărcabile în limita uploadului și pot fi completate manual.
- Pool/queue local bounded; fără job broker extern. Dacă răspunsul sincron nu este suficient, folosim job-uri persistente în PostgreSQL și un worker local din același codebase, cu lease/timeout și recovery. Nu introducem Redis sau proces separat fără nevoie măsurată. Starea jobului nu este starea decontului.
- Cache pe hash al conținutului + versiuni OCR/parser/config, numai pentru resurse autorizate; nu reutilizăm între utilizatori fără politică de izolare. Nicio sugestie nu apare ca dată confirmată. Un rezultat întârziat nu suprascrie câmpurile editate sau un atașament înlocuit.
- Audit pentru confirmări importante și corectări prin Expense Service; nu logăm textul complet al bonului. Evidența OCR poate conține date sensibile: acces restricționat, fără returnare brută a fragmentelor cu IBAN, fără telemetrie, fără date reale. Resurse OCR/WASM/models fixate la build, fără CDN în runtime.

### 4.3 Benchmark și acceptare

Set fictiv etichetat manual, separat de setul de dezvoltare (de exemplu 30–50 documente, țintă propusă, nu rezultat): bonuri clare, blur, rotații, iluminare slabă, TVA/subtotal/rest, numere similare, PDF digital și scanat, diacritice, câmpuri lipsă. Ground truth per câmp și document. Măsurăm exact match pentru sumă în bani, dată, număr, furnizor normalizat, tip și CUI; separat coverage, rata completărilor greșite și timpul p50/p95. Raportăm rata de corectare umană și hardware-ul de test. Fără afirmații de acuratețe înainte de măsurare. Țintă de investigat: minimum 90% exact match pentru total pe subsetul clar; nu este criteriu oficial și nu justifică autoacceptarea.

Gate O2: toate sugestiile editabile; nicio scriere neconfirmată, manual fallback complet, upload PDF independent de OCR, indisponibilitatea OCR nu afectează AC-1–AC-4, resurse bounded, test de acces la atașamentul altui autor și test de rezultate stale. Dacă OCR complet nu trece, se păstrează varianta V1 sau se dezactivează.

## 5. G1-B — Detectarea duplicatelor explicabilă

Trei semnale complementare: hash exact SHA-256 al originalului, metadate normalizate (furnizor/număr/dată/tip/sumă), hash perceptual pentru imagini vizual similare. Hash-ul perceptual este aproximativ și poate rata crop/rotații sau produce false positives; nu se etichetează drept fraudă. Pentru documente cu mai multe pagini, comparația se face per pagină și se explică; limitele se documentează.

| Semnal | Etichetă UI | Acțiune |
|---|---|---|
| Hash exact | Fișier identic | Avertizare, revizuire |
| Metadate complete identice | Posibil același document | Avertizare, revizuire |
| Similaritate perceptuală | Document vizual similar | Avertizare, revizuire |
| Metadate incomplete | Semnal insuficient | Nu declarăm documentul unic |

- Rule engine versionat, praguri măsurate pe perechi fictive pozitive și negative. Similaritatea nu este procent de probabilitate de fraudă. Nu folosim LLM sau embeddings cloud.
- Voluntarul vede semnale din propriile deconturi; nu expunem nici existența altui decont inaccesibil prin răspunsuri, timpi expliciți, contor sau detalii. Coordonatorul vede perechi numai din scope-ul autorizat, financiarul conform scope-ului său. Nu oferim căutare globală unui coordonator de filială.
- Revizuire umană `DISMISSED` / `CONFIRMED_DUPLICATE` / `NEEDS_REVIEW`, motiv pentru rezoluție, actor autorizat, audit atomic. Autorul nu își poate decide propria excepție ca responsabil. Confirmarea nu schimbă automat starea decontului; responsabilul folosește fluxul de respingere V1 dacă este justificat.
- Comparația se recalculează când versiunea relevantă se schimbă. Reîncărcarea propriei versiuni nu generează alerte false pentru același atașament. Limităm căutările și evităm scanare quadratică pe request.

Gate D2: hash identic detectat; fotografie recodată și document distinct cu sumă egală testate; niciun leak cross-branch; rezoluția auditată; niciun decont blocat automat pe baza similitudinii.

## 6. G1-C — Bugete pe proiecte

PDF p. 7 sugerează buget pe proiect cu suma rămasă, fără să definească momentul rezervării, perioada sau politica de depășire. Următoarele sunt **politică demo propusă**, supusă confirmării mentorilor. Nu este regulă contabilă ROSPIN.

### 6.1 Catalog și permisiuni

Catalog local `Project`, seed ROSDC/Masterclass, coduri stabile compatibile cu `Expense.project`. Nu redenumim câmpul V1. Proiectul inactiv nu apare la crearea unui draft nou, dar istoricul rămâne accesibil. Dacă se activează bugetele, orice decont legat de buget trebuie să aibă alocare unică, fără asocieri ambigue; proiectele fără buget sunt marcate explicit „buget neconfigurat”, nu afișăm 0 lei drept informație falsă.

Propunere: financiarul vede și configurează bugetul în scope, coordonatorul vede bugete agregate din propria filială, voluntarul vede doar eventualul avertisment autorizat privind propriul decont, fără cheltuielile altor persoane. Dreptul de configurare ADMIN/FINANCIAR și proiectele trans-filială se confirmă; implicit nu creăm roluri noi și nu acordăm drepturi neconfirmate.

### 6.2 Invariante financiare

Toate valorile sunt bani întregi. Registrul `BudgetEntry` este append-only și calculează trei bucket-uri disjuncte:

```text
B = plafon alocat
R = rezervări active pentru cheltuieli / avansuri aprobate și încă neplătite
S = cheltuieli justificate și înregistrate ca finale
A = avansuri acordate și încă nedecontate
available = B - R - S - A
```

Propunere pentru decont fără avans: `SUBMITTED` nu rezervă; `APPROVED` rezervă totalul, `VERIFIED` păstrează rezervarea, `PAID` mută rezervarea în cheltuială finală, `REJECTED` eliberează rezervarea dacă există. Înregistrarea plății nu execută transfer bancar. Draftul nu consumă buget. Alocarea la perioadă se fixează la prima rezervare după politica confirmată; nu mutăm automat operațiunile în altă lună la plată. Datele exportului lunar V1 rămân independente.

Exemplu fictiv: buget 1.000 lei, decont 150 lei. După aprobare: R=150, S=0, A=0, disponibil 850. După plată: R=0, S=150, A=0, disponibil rămâne 850. Dacă decontul este respins înainte de plată, R devine 0 și disponibilul revine la 1.000. Nicio sumă nu se scade de două ori.

### 6.3 Politică de depășire și concurență

Default propus: avertizare vizibilă în demo, nu blocare financiară pe o regulă inventată; dacă mentorii aprobă plafon strict, operațiunea care ar depăși bugetul este refuzată atomic, cu explicație și audit al refuzului separat de acțiunea reușită. Politica se stabilește înainte de activare și este explicită în UI/README. În mod avertizare, disponibilul poate deveni negativ și se afișează ca depășire, nu se trunchiază la zero.

La modificare se serializează operațiunile relevante pe buget (row lock sau update condiționat versionat, cu retry limitat), se recalculează soldul și se scriu starea decontului, intrările și AuditLog în aceeași tranzacție. O cheie unică derivată din operațiune + entitate + versiune împiedică dublarea la retry. Ordinea lock-urilor este consecventă. Nu se bazează pe soldul din browser. Scăderea plafonului sub consumul curent are politică explicită, nu rescrie istoricul.

Gate B2: aprobare/respinge/retrimite/plată, două aprobări concurente pe ultimii bani (în mod strict una eșuează), retry după timeout, rollback dacă auditul eșuează, proiect fără buget, perioade și acces cross-branch, reconciliere după restart. Toate AC-1–AC-4 trec și cu flag on/off.

## 7. G1-D — Avansuri spre decontare

PDF p. 7 menționează avansuri (bani dați înainte, justificați după) fără flux, roluri exacte, termen, documente sau reguli de diferență. Definim o extensie demo, nu un sistem contabil oficial. Activarea este condiționată de aprobarea mentorilor pentru scenariile de mai jos. Nu implementăm transfer bancar, încasare reală, rambursare parțială obișnuită sau integrare bancară.

### 7.1 Flux separat

```mermaid
stateDiagram-v2
  [*] --> DRAFT
  DRAFT --> SUBMITTED: author
  SUBMITTED --> APPROVED: coordinator
  SUBMITTED --> REJECTED: reason
  APPROVED --> REJECTED: finance reason before issue
  REJECTED --> SUBMITTED: author corrects
  APPROVED --> ISSUED: finance records actual issue (demo)
  ISSUED --> SETTLED: linked expense finalized and difference reconciled
  SETTLED --> [*]
```

Aceste stări aparțin `Advance`, nu `Expense`. Autorul poate edita doar draft/respins înainte de emitere; suma emisă nu se rescrie retroactiv. Coordonatorul din scope aprobă; financiarul înregistrează emiterea și reconcilierea; nimeni nu își aprobă/verifică/plătește propriul avans. Motivul este obligatoriu la respingere. Propunere inițială: un avans emis se leagă de un singur decont al aceluiași autor, proiect și filială; un decont poate justifica cel mult un avans. Nu suportăm avansuri multiple, tranșe, anulare după emitere sau justificare în mai multe deconturi fără clarificare. Link-ul se păstrează pe respingerea decontului, iar autorul îl corectează/retrimite.

### 7.2 Reconciliere fără dublă plată

```text
A = issuedMinor (avans efectiv acordat)
E = expense.totalMinor (cheltuieli justificate, total brut V1)
dueToVolunteer = max(E - A, 0)
dueToOrganization = max(A - E, 0)
```

| Avans | Cheltuieli | Diferență de rambursat voluntarului | Diferență de returnat ROSPIN |
|---:|---:|---:|---:|
| 100 lei | 150 lei | 50 lei | 0 lei |
| 150 lei | 150 lei | 0 lei | 0 lei |
| 200 lei | 150 lei | 0 lei | 50 lei |

`Expense.totalMinor` rămâne valoarea integrală a documentelor, nu suma netă de rambursat. Nu marcăm decontul `PAID` când există o diferență datorată și neconfirmată. Propunere: la acțiunea `pay` financiarul confirmă înregistrarea diferenței de plată sau returnare; dacă diferența este zero, confirmă reconcilierea fără transfer. `Advance.SETTLED`, `Expense.PAID`, snapshot-ul de settlement, mișcările bugetare și auditul se scriu atomic. Semantica `PAID` în context de avans (mai ales zero plată sau returnare) și documentele necesare trebuie confirmate de mentori înainte de activare. Deconturile obișnuite păstrează integral V1.

### 7.3 Integrare bugetară (dacă ambele extensii active)

- La aprobarea avansului, rezervăm suma aprobată. La emitere mutăm rezervarea în bucket-ul `A` (avans acordat, încă nejustificat). Dacă suma emisă diferă, propunerea inițială o respinge; nu modelăm tranșe fără confirmare. Respingerea înainte de emitere eliberează R.
- La aprobarea decontului legat de un avans emis, rezervăm **doar** `max(E - A, 0)`. Avansul emis rămâne în bucket-ul A, nu se rezervă din nou. Dacă decontul e respins, eliberăm doar rezervarea diferenței, nu avansul deja acordat.
- La settlement final: eliminăm A pentru acel avans, eliminăm rezervarea diferenței și adăugăm E în S, în aceeași tranzacție. Pentru E < A, diferența revine la disponibil numai după confirmarea returnării. Pentru avansuri emise, fără decont finalizat, suma rămâne în A. Dacă bugetele sunt dezactivate și avansurile permise, settlement păstrează aceleași invariante fără registru bugetar; activarea ulterioară a bugetelor necesită backfill validat.
- Exemplu: B=1.000 lei, avans 100 emis, decont 150 aprobat: A=100, R=50, S=0, disponibil 850. La finalizare A=0, R=0, S=150, disponibil 850. Nu cheltuim 250 lei în registru.

### 7.4 Gate A2

Teste pentru toate cele trei cazuri numerice, două încercări concurente de settlement, două deconturi care revendică același avans, nepotrivire autor/proiect/filială, avans ne-emis, respingere/retrimitere, revenirea după eșec audit, returnare neconfirmată, self-approval UI și API, roluri multiple, integrarea cu bugetele și raportul fără dublă numărare. Confirmarea explicită a politicii de avans este gate de activare, nu condiție pentru acceptarea oficială G0.

## 8. G2 — Raportare și instrumente financiare

### 8.1 Raportare avansată

V1 păstrează PDF-ul numerotat și exportul CSV; V2 adaugă XLSX local, cu bibliotecă a cărei licență și versiune se verifică înainte de includere. Păstrăm endpoint-ul V1 și parametrii proiect/lună; adăugăm opțional `format=xlsx`, fără a schimba default-ul CSV. Exporturile sunt generate server-side în același scope și cu aceleași filtre ca dashboard-ul.

Foi propuse: `Expenses` (deconturi plătite și total brut), `ExpenseLines` (documente), `Advances` (emis/justificat/diferențe), `Budgets` (plafon, R/S/A, disponibil). O foaie de definiții explică data de referință, timezone `Europe/Bucharest`, moneda, formula agregatelor și data snapshot-ului. Nu sumăm brutul deconturilor cu avansurile plătite ca și cum ar fi două cheltuieli. Raport de cheltuieli vs. raport de fluxuri de numerar sunt distincte; în al doilea avansul emis, diferența rambursată și returnarea sunt operațiuni separate. Dacă o funcție nu e activă, raportul o omite explicit.

- CSV/XLSX: datele furnizor/autor/etc. se tratează ca text, fără formule injectabile. Datele financiare se agregă în bani întregi; conversia de prezentare în celule numerice cu două zecimale nu este folosită la calculul de domeniu. Testăm round-trip bani și limitele de reprezentare; dacă nu sunt sigure, exportăm text decimal exact.
- IBAN omis implicit din exportul general, inclus numai dacă financiarul autorizat îl solicită și regula de date este confirmată. Export, generare PDF și descărcări sensibile auditate conform V1, fără IBAN/text OCR în audit. PDF-ul final rămâne dependent de șablonul oficial și de numerotarea confirmată; nu adăugăm coloane contabile în documentul oficial fără acord.
- Registry UI pentru PDF-uri numerotate, versiune, autor, dată generare; link autorizat, fără renumerotare la download. Pentru avansuri, prezentăm decontul brut și diferența doar în layout-ul aprobat sau într-un raport separat explicit provizoriu.

### 8.2 Dashboard-uri (read models, nu business logic duplicată)

| Rol | KPI și funcții propuse |
|---|---|
| VOLUNTAR | Suma depusă, plătită, în așteptare; status și motiv de respingere; avans personal nejustificat |
| COORDONATOR_FILIALA | Inbox, număr și total deconturi în așteptare, vechime, filtre proiect/autor; bugete din scope dacă autorizat |
| FINANCIAR | Cozi de verificare/plată, obligații nete, avansuri nedecontate, bugete și depășiri, raport lunar |

Definim KPI-urile înainte de implementare. De exemplu „plătit” pe dashboard-ul voluntarului trebuie să distingă cheltuiala brută de suma efectiv rambursată dacă are avans. Nu afișăm estimări ca bani efectiv plătiți. Calculul pe backend, filtre scoped, paginare și sortare stabile, loading/empty/error states. Nu cache-uim răspunsuri sensibile între sesiuni. Statusul și data rămân lizibile fără grafice; graficele au alternativă tabelară.

## 9. G2 — Experiență completă pentru voluntari și staff

- Formular mobil: pași Proiect → Documente și cheltuieli → IBAN → Revizuire. Salvare draft explicită și, dacă se adaugă autosave, debounce, optimistic locking și indicator de salvare; niciodată autosave în stări înghețate. Nu persistăm IBAN, justificative sau sesiunea în localStorage ori cache offline. La logout se curăță starea sensibilă din client.
- Upload repetabil, progres, retry, preview privat, confirmare înainte de eliminarea unei linii și păstrarea câmpurilor la erori. Nu promitem upload offline; erorile de rețea lasă utilizatorul să reîncerce fără dublarea liniilor.
- Timeline bazat pe AuditLog și snapshot-uri `ExpenseRevision`: depunere, aprobare, verificare, plată, respingere, retrimitere. Autorul vede motivul și acțiunile relevante propriei cereri; nu primește date administrative sensibile. Snapshot-ul versiunii depuse și auditul se scriu atomic. Documentele referite de versiuni istorice nu se șterg fizic la editare; păstrăm reguli de acces și lifecycle distincte, fără a expune documente vechi automat. Nu schimbăm conținutul versiunilor istorice.
- Cozi staff: paginare, căutare după identificator/proiect/furnizor în scope, sortare după vechime și sumă, detaliu cu preview și checklist de verificare. Acțiunile arată motivul refuzului, confirmare explicită la plată, refresh după conflict 409. Nu implementăm aprobare/plată în masă în V2: deciziile individuale sunt mai potrivite pentru audit și evită erori de scope.
- Checklist determinist: completitudine, atașamente, total, format, duplicate, CUI dacă regula oficială e configurată. Rezultatele au severitate `INFO`, `WARNING`, `BLOCKING` numai pentru reguli oficiale/validate; niciun warning OCR nu devine automat blocaj. Separăm verificarea tehnică de verificarea financiară.
- Design system mic: componente reutilizabile, spacing, focus, contrast și tipografie consistentă; teste RO/EN la 360 px, desktop, zoom 200%, tastatură, dialoguri, mesaje de eroare, focus management și status textual. Nu adăugăm marketing landing page în locul fluxului funcțional. Folosirea logo/culori se aliniază materialelor ROSPIN permise; toate asset-urile au sursă/licență documentată.

## 10. G2 — Notificări interne, fără servicii externe

Notificări pentru depunere către coordonatorii autorizați, aprobare către autor și financiarul autorizat, respingere către autor, verificare/plată către actorii relevanți, avans acordat/justificat către autor. Nu trimitem email, SMS sau push extern în hackathon. Nu necesită job scheduler pentru evenimentele sincrone.

`Notification` păstrează chei de traducere și referință la entitate, nu conținut financiar sensibil. Se scrie atomic cu evenimentul, deduplicată prin recipient + eventKey, fără a înlocui AuditLog. La listare și click se reevaluează dreptul curent pe entitate; revocarea accesului elimină vizibilitatea notificării fără leak de ID sau titlu. Marcare citit permisă exclusiv destinatarului și idempotentă. Pentru acțiuni importante de domeniu, o eroare în scrierea notificărilor tranzacționale provoacă rollback; testăm explicit sau folosim outbox DB atomic dacă alegem livrare locală asincronă ulterioară.

Gate N2: o singură notificare per eveniment/destinatar chiar la retry, zero notificări cross-branch, pierderea rolului elimină accesul, marcarea citit nu afectează decontul, traduceri RO/EN.

## 11. API aditiv și ownership

Endpoint-urile V1 §10 se păstrează, inclusiv requesturile pentru workflow. Extensiile folosesc aceleași convenții de validare, DTO, status HTTP și acces. Numele de mai jos sunt propuneri; contractul exact request/response, pagination și coduri de eroare se îngheață în `docs/api-contract.md` înainte de agenții paraleli.

| Method | Endpoint | Reguli |
|---|---|---|
| GET | `/api/projects` | Catalog vizibil autorizat |
| GET / POST | `/api/budgets` | Scope și rol; POST numai politica aprobată |
| GET / PATCH | `/api/budgets/:id` | Detalii/limită versionată, audit |
| GET | `/api/budgets/:id/entries` | Registru, paginare, DTO scoped |
| GET / POST | `/api/advances` | Listare autorizată/creare de autor |
| GET / PATCH | `/api/advances/:id` | Detalii/editare permisă, versionată |
| POST | `/api/advances/:id/submit` | Autor; include resubmit |
| POST | `/api/advances/:id/approve` | Coordonator autorizat, nu autorul |
| POST | `/api/advances/:id/reject` | Motiv obligatoriu, rol/stare |
| POST | `/api/advances/:id/issue` | Financiar, nu autorul, înregistrare demo |
| POST / DELETE | `/api/expenses/:id/advance` | Link/unlink numai în stări editabile, relație unică |
| POST | `/api/expenses/:id/pay` | Endpoint V1; extensie compatibilă pentru settlement, fără endpoint de bypass |
| GET | `/api/expenses/:id/revisions` | Istoric filtrat prin DTO |
| GET | `/api/expenses/:id/duplicate-reviews` | Semnale autorizate |
| POST | `/api/duplicate-reviews/:id/resolve` | Staff în scope, motiv și audit |
| POST | `/api/attachments/:id/extract` | Endpoint V1, rezultat aditiv; polling separat dacă job persistent |
| GET | `/api/reports/export?...&format=xlsx` | Export V1 extins, CSV default |
| GET | `/api/reports/summary` | KPI autorizate, filtre validate |
| GET | `/api/notifications` | Doar ale destinatarului, acces curent |
| POST | `/api/notifications/:id/read` | Idempotent, destinatari autorizați |

Niciun PATCH generic pentru status/author/branch/total. Requesturile mutante au versiune și, unde retry trebuie să poată returna rezultatul inițial, cheie de idempotență scoped la actor + acțiune + resursă, cu fingerprint al payload-ului; reutilizarea cu payload diferit este conflict. Idempotența nu înlocuiește reautorizarea. Dacă resursa nu mai e vizibilă, nu returnăm rezultatul anterior cu date sensibile. Pentru CSRF păstrăm politica V1 inclusiv requesturi multipart. API nu acceptă calcule de buget, settlement, OCR confirmed sau rol din client ca adevăr financiar.

## 12. G2/G3 — Hardening, operare și preluare

| Domeniu | Măsură și dovadă |
|---|---|
| Autorizare | Matrice generate de teste rol × scope × acțiune × stare; IDOR pe toate resursele, inclusiv exports, revisions, jobs, notificări, candidates și fișiere |
| Confidențialitate | Teste pe răspuns brut, hydration, PDF, CSV/XLSX, log, audit și erori; fixture sintetic cu IBAN într-un justificativ pentru a demonstra că ruta nefinanciară nu divulgă originalul |
| Fișiere | Magic bytes + decodare bounded, limite de pagini/pixeli, respingere SVG/HTML, storage privat, cleanup, fără path traversal |
| Sesiuni | Cookie server-side, expirare, CSRF/origin, validare rol curent, logout, fără cache sensibil; login rămâne intenționat simulat |
| Concurență | Versiuni și update-uri condiționate, lock-uri ordonate, teste cu PostgreSQL real și requesturi simultane; rollback audit obligatoriu |
| Dependințe | Lockfile, inventar/SBOM simplu dacă disponibil, licențe verificate inclusiv modele OCR/fonts/assets, scan vulnerabilități și secret scanning; nu declarăm zero vulnerabilități fără rezultate |
| Observabilitate | Loguri structurate locale cu requestId și cod eroare, fără IBAN/text OCR/documente, health/readiness fără detalii interne, timpi operațiuni agregat |
| Reziliență | Timeout OCR, retry limitat, teste restart, upload orfan, DB indisponibilă, disk full, storage inaccesibil, recuperarea joburilor dacă sunt folosite |
| Backup/restore | Script documentat pentru snapshot DB + storage în stare quiescentă sau procedură consistentă; test restore într-un volum separat și verificare hash/link/audit; fără reset automat la restart |
| Performanță | Dataset sintetic mai mare, EXPLAIN/indexuri, paginare, test concurență, fără afirmații de performanță nevalidate |

**Atenție la documentele justificative care conțin date sensibile:** V1 a semnalat că mascarea DTO-ului nu redactează fișierul. V2 propune un mecanism de clasificare/restricționare înainte de expunerea documentelor: originalul suspect sau neverificat este disponibil doar FINANCIAR autorizat, iar rolurile nefinanciare primesc numai o copie autorizată fără informații protejate, dacă există. În demo folosim documente fictive controlate și fixture-uri marcate; OCR nu poate garanta redactarea unui IBAN, mai ales în imagini. Politica exactă de preview pentru autor/coordonator, clasificarea și verificarea copiei redactate trebuie confirmate; fără mecanism validat nu pretindem că fișierele arbitrare sunt sigure pentru producție. Nu expunem originalul potențial sensibil doar pentru că OCR nu a găsit IBAN. Această completare tratează riscul identificat în V1 §4.3, nu schimbă regula oficială de acces.

### 12.1 Pregătire pentru producție, nu producție reală

Documentăm pașii necesari înainte de date reale: autentificare și administrare de roluri integrate cu ROSPIN, acord parental dacă e cazul, politică de protecție a datelor și retenție, scanare/redactare justificative, HTTPS, secret management, backup operațional, audit acces, politici contabile aprobate, monitorizare și responsabilități de mentenanță. Nu implementăm conturi reale, acces la sistemele reale ROSPIN, deploy pe conturi personale sau transferuri de bani. Nu promitem certificare GDPR, securitate absolută sau production-ready.

## 13. Plan de testare V2 și release gates

Toate testele V1 §13 rămân obligatorii. Fiecare PR adaugă unit și integration tests corespunzătoare, nu doar screenshot. Matricea finală include configurația minimă și configurația completă, inclusiv combinații buget/avans on/off permise. Teste cu DB de test separată, fixture fictiv, fără servicii externe.

| ID | Scenariu | Rezultat obligatoriu pentru extensia activă |
|---|---|---|
| REG-01 | AC-1–AC-4 cu toate extensiile oprite și cu profilul final | Rezultate identice V1 |
| REG-02 | Seed repetat, migrare din schema V1 cu date, restart | Model comun și date păstrate, fără duplicare |
| OCR-01 | Imagine/PDF, ambiguitate, timeout, fișier schimbat în timpul OCR | Sugestii validate, fără overwrite neconfirmat, manual fallback |
| DUP-01 | Hash identic, re-fotografiere, bon distinct cu metadate similare | Semnale explicabile; fără blocare automată sau leak |
| BUD-01 | Approve → reject → resubmit → approve → verify → pay | Solduri conforme, fără rezervări dublate |
| BUD-02 | Concurență, retry, rollback audit și schimbare plafon | Invariante respectate; politică explicită de depășire |
| ADV-01 | Avans 100/150/200 lei pentru decont 150 lei | Net 50/0/0 și returnare 0/0/50 lei, respectiv |
| ADV-02 | Avans deja legat, scope diferit, decont respins, returnare neconfirmată | Link unic, nu pierde avansul și nu marchează plata prematur |
| ADV-03 | Settlement concurent, rollback audit, buget activ | O singură finalizare; registru fără dublă scădere |
| REP-01 | PDF re-download, CSV/XLSX pe proiect/lună, formule malițioase | Număr stabil, date corecte, fără formula injection |
| REP-02 | Cheltuieli vs fluxuri numerar cu avans | Agregate distincte și reconciliabile |
| SEC-01 | IDOR pe toate resursele noi, multi-role, cross-branch, direct HTTP | Refuz corect, fără date/metadata sensibile |
| SEC-02 | IBAN în DTO/PDF/export/audit/fișier, rol nefinanciar | Nu se divulgă IBAN integral; originale sensibile restricționate |
| SEC-03 | Upload mare, tip fals, path traversal, CSRF, acces după logout | Refuz sigur; fără efecte laterale neautorizate |
| NOT-01 | Retry eveniment, revocare rol, read alt destinatar | Deduplicare și izolare |
| UX-01 | Flux voluntar 360 px, keyboard, RO/EN, retry și conflict | Funcționalitate completă, traduceri, fără overflow de pagină |
| OPS-01 | Clean start o comandă, restart, backup + restore | Date/fișiere persistente, verificare consistentă, fără cheie API |
| OPS-02 | OCR indisponibil, storage failure, audit failure | Eroare gestionată, fără tranzacții parțiale |

Testele financiare includ verificări property-based dacă biblioteca aleasă este compatibilă: suma bucket-urilor, invariante pe secvențe de tranziții, conservarea sumelor la settlement, zero efect la retry și valori la limite. Nu verificăm doar happy path. Agentul QA menține raportul cu comenzi efectiv rulate, commit, mediu, număr de teste, rezultate și erori. Nu inventăm rezultate sau coverage.

## 14. Plan pentru agenți AI — dezvoltare paralelă

### 14.1 Organizare

Un orchestrator coordonează specificația, contractele, dependențele și PR-urile. Agenții lucrează pe branch-uri/worktree-uri separate, pe taskuri limitate și verificabile. Nu presupunem număr fix de oameni sau agenți; următoarele sunt lane-uri logice care pot rula simultan când dependențele de contract sunt rezolvate. V1 §14 rămâne planul G0, nu se abandonează.

| Lane | Ownership principal | Interfețe înghețate |
|---|---|---|
| Foundation / Orchestrator | Prisma, migrations, seed, DTO/API contract, config, CI, merge order | Model comun + contracte V1/V2 |
| Core backend | auth, expenses, workflow, tranzacții, audit | Workflow hooks pentru budget/settlement/notif |
| Frontend | componente, dashboard-uri, formulare, localizare | DTO și erori, fixtures contractuale |
| Document intelligence | storage integration, OCR, parser, duplicate review | ReceiptExtractor, Attachment access |
| Finance extensions | project/budget/advance services, ledger și tests | Hook-uri tranzacționale, contract de bani |
| Reporting & UX support | PDF, CSV/XLSX, read models, notification inbox | Read DTO, snapshot și RBAC |
| QA/Security reviewer | teste independente, adversarial, concurență, review | Acceptare PDF/V1 și V2 gates |
| Integration/Delivery | release profile, clean start, README, demo, handover | Lockfile, Compose, evidence |

Agenții nu modifică independent schema, contractele partajate, configurația CI sau workflow-ul de bază. Orice nevoie de schimbare generează propunere/ADR și aprobarea owner-ului. Agenții de frontend folosesc fixtures care corespund contractului, apoi trec pe API real; mock-ul nu este prezentat drept produs funcțional. Branch protection și review se folosesc conform permisiunilor repo ROSPIN; dacă nu le putem configura, aplicăm manual aceleași gates.

### 14.2 Backlog V2, gata de transformat în GitHub Issues

| Issue | Livrabil | Dependențe | Gate |
|---|---|---|---|
| V2-01 | ADR-uri, feature flags, additive schema și contracts | F1 V1 | G0 compatibility |
| V2-02 | OCR image + fixtures + evidență pe câmp | V2-01, O1/S1 V1 | OCR-01 |
| V2-03 | PDF local extraction/rendering spike și integrare | V2-02, S1 | OCR-01 |
| V2-04 | Benchmark OCR, worker bounds, failure path | V2-02/03 | O2 |
| V2-05 | Duplicate candidates, exact/metadata/perceptual | V2-01, O2 V1, S1 | DUP-01 |
| V2-06 | Duplicate review UI și audit/resolution | V2-05, A1/W1 | D2 |
| V2-07 | Catalog proiecte și bugete, policy ADR | V2-01, clarificări | B2 partial |
| V2-08 | Budget ledger + concurrency + workflow hooks | V2-07, W1 | BUD-01/02 |
| V2-09 | UI bugete și agregări scoped | Contract V2-07/08 | B2 |
| V2-10 | Advance schema/service/authorization și state machine | V2-01, A1, policy ADR | ADV-01/02 |
| V2-11 | Settlement service și budget integration | V2-08, V2-10, W1 | ADV-01/02/03 |
| V2-12 | Advance UI și reconciliere financiară | Contract V2-10/11 | A2 |
| V2-13 | Reporting XLSX și reconciliere | R1, contracts V2-08/11 | REP-01/02 |
| V2-14 | Dashboard read models + UI, filtre/paginare | Contracts V1/V2 | SEC-01, UX-01 |
| V2-15 | ExpenseRevision + timeline + checklist | W1/S1, V2-01 | REG-02, SEC-01 |
| V2-16 | Notification event hooks + inbox RO/EN | W1, V2-01 | NOT-01 |
| V2-17 | Hardening documente, privacy, session, CSRF | A1/S1, contracts V2 | SEC-01/02/03 |
| V2-18 | Mobile UX, accessibility, feedback states | U1/U2, contractele V2 | UX-01 |
| V2-19 | Migration/backup/restore, observability, load | F1 + module integrate | OPS-01/02 |
| V2-20 | QA independent, release matrix, regression | Toate modulele activate | REG-01/02 + gates |
| V2-21 | Docs, licențe, demo, handover și limitations | V2-20, D1 V1 | Predare |

Numerotarea O2 din gate OCR V2 și issue-ul O2 V1 pentru duplicate sunt contexte diferite; în GitHub folosiți ID-urile explicite `OCR-01` și `DUP-01` pentru a evita confuzia. Integrarea issue-urilor cu policy neconfirmată rămâne blocată; se pot construi contracte și teste pure cu fixture-uri, fără activare în aplicație.

### 14.3 Model de issue și instrucțiuni pentru fiecare agent

```text
Context: PDF pages/section + V1 section + V2 issue.
Goal: one reviewable deliverable.
Allowed files/owner: explicit; shared files require coordination.
Contract: input/output, validation, authorization, errors, side effects.
Invariants: money integer, audit atomic, no self-approval, scoped DTOs.
Dependencies: contract IDs, not imaginary implementation.
Acceptance: automated positive/negative/concurrent cases where relevant.
Deliverable: PR, tests run with real output, limitations, migration impact.
Do not: use real data, real secrets, external AI runtime, change official rules,
        bypass checks, fake tests, or merge without review.
```

Agenții primesc PDF + V1 + V2, nu doar prompt rezumat. Dacă o cerință e ambiguă, marchează `BLOCKED_POLICY` și prezintă opțiuni; nu inventează comportament. Reviewer-ul verifică sursa oficială și contractul, nu doar dacă CI e verde. Toate modificările trebuie explicabile echipei ROSPIN.

### 14.4 Execuție pe gates, nu estimări rigide

```mermaid
flowchart TD
  A[PDF + V1 + V2 contract freeze] --> B[Parallel V1 core lanes]
  A --> C[Parallel V2 extension branches]
  A --> D[Independent acceptance and security tests]
  B --> E{G0 passing?}
  D --> E
  C --> F{Own extension gate + policy confirmed?}
  E -->|Yes| G[Integrate accepted extensions incrementally]
  F -->|Yes| G
  F -->|No| H[Keep disabled and document limits]
  E -->|No| I[Fix core, no release claim]
  G --> J[Full-profile regression and clean start]
  H --> J
  J --> K[Freeze, mentor feedback, demo, handover]
```

Ordinea de integrare propusă: F1/contracte → auth + expenses + workflow + storage → AC oficial și reporting V1 → OCR/duplicate independente → bugete → avans/settlement → reporting extins și dashboard → hardening final. UI, QA și documentația încep imediat pe contracte, nu după backend. Se pot inversa extensii independente; dependențele contabile rămân obligatorii. Nu estimăm ore de coding pe baza echipelor tradiționale; măsurăm throughput real, review, integrare, defecte și gate-uri. Freeze înainte de deadline-ul de duminică 13 decembrie, ora exactă confirmată cu organizatorii. Feedback-ul mentorilor din prima seară se încorporează în ADR-uri.

## 15. Clarificări de obținut înainte de activare

| Decizie | Întrebarea pentru ROSPIN | Default sigur până la răspuns |
|---|---|---|
| PDF/registru | Modelul oficial, număr, semnare, roluri, IBAN | Layout provizoriu conform V1; nu pretindem model final |
| CUI/documente | Text reminder, excepții, CUI oficial, documente eligibile | Reminder obligatoriu; fără CUI inventat sau blocaj OCR |
| ADMIN | Drepturi exacte vs. restricția IBAN/no self-approval | Politica conservatoare V1, fără bypass |
| Minori | Cum demonstrăm regula sub 16 și eventuale restricții de decont | Fixture fictiv, fără înregistrare reală |
| Proiecte/bugete | Cine configurează, scope, perioadă, rezervare, plafon strict? | Catalog local; bugete demo numai cu politica clar etichetată/confirmată |
| Avansuri | Cine aprobă/emite, tranșe, documente, termen, diferențe/returnări? | Flux separat în branch; dezactivat fără confirmare |
| Settlement | Semantica PAID pentru diferență zero/returnare și raportare | Nu marcăm plată fictivă; nu activăm până la acord |
| Export | Coloane, lună după plată vs. document, net/brut, avansuri | Raport V1 paidAt propus, extensii distincte și transparente |
| Privacy fișiere | Cine poate vedea originalul, redactare și arhivă? | Nicio divulgare a originalului sensibil nefinanciar |
| Notificări | Destinatari, scope și evenimente relevante | Numai interne, fără divulgare extra |

Răspunsurile se notează în `docs/decisions/` cu dată, întrebare, decizie, sursă și impact. Nu tratăm acest addendum ca răspunsul mentorilor. Contactele și livrabilele oficiale sunt deja în V1 §16–17.

## 16. Trasabilitate și predare

| Referință oficială | V1 | V2 completează | Dovadă |
|---|---|---|---|
| PDF pp. 1–3, reguli comune | §§0–4, 9–16 | §§0, 2, 9, 12–16 | REG-01/02, SEC, UX, OPS |
| PDF pp. 4–5, model comun/roluri/seed | §§3–4 | §§2–3 | Migration + seed + RBAC tests |
| PDF p. 6, obiectiv mobil și roluri | §§1, 11 | §§8–10 | E2E oficial + UX-01 |
| PDF p. 7 §6, formular/PDF/export | §§5–8 | §§4–9 | AC, REP, OCR |
| PDF p. 7 §6, OCR/duplicate/buget/avans opționale | §7 și backlog | §§4–7 | Gate-uri individuale G1 |
| PDF p. 7 §7, stări/sume/fișiere/reminder | §§3–6 | §§2, 6–7, 9, 12 | REG, SEC, BUD, ADV |
| PDF p. 8 §8, acceptare | §13 | §13 | AC-1–AC-4 nemodificate |

### Demo oficial de 5 minute — fără sacrificarea acceptării

| Interval | Conținut |
|---|---|
| 0:00–0:25 | Problema, soluția, pornire locală |
| 0:25–1:40 | Voluntar mobil, două bonuri 45,50 și 104,50 lei, total 150,00, submit; OCR numai dacă este stabil și rapid |
| 1:40–2:30 | Coordonator aprobă; refuz self-approval din UI și API direct |
| 2:30–3:35 | Financiar vede IBAN complet, verifică, marchează plătit; dovadă mascării la celelalte roluri |
| 3:35–4:20 | Export lunar cu decontul, PDF numerotat, audit |
| 4:20–5:00 | O extensie demonstrabilă (buget/avans/duplicate) dacă toate verificările oficiale sunt deja făcute; altfel finalizarea testului oficial |

Celelalte extensii se explică în README și sesiunea tehnică de 15 minute, nu comprimăm artificial testul oficial. Demo-ul nu depinde de API extern, mock ascuns, date reale sau conexiune la platforma ROSPIN. Pregătim seed-uri distincte pentru fluxul oficial și scenariile extinse.

### Checklist de release suplimentar (se adaugă checklist-ului V1)

- [ ] V1 este nemodificat ca document, cerințele și testele oficiale sunt satisfăcute.
- [ ] Toate extensiile activate au contracte, teste pozitive/negative, gate verde și politici confirmate unde este necesar.
- [ ] Modelul comun, seed-ul, RO/EN, 360 px, audit atomic, IBAN, storage privat și interdicția autoaprobării trec în profilul final.
- [ ] Raportul de teste conține rezultate reale, commit și comenzi; benchmark-ul OCR include datele și limitele măsurate.
- [ ] Migrarea V1 → V2, restart și restore verificate; datele demo nu se șterg automat.
- [ ] `.env.example`, README și profilul implicit explică flags, dependințe, licențe, pornirea o comandă și resetul demo.
- [ ] Repo public oficial ROSPIN, MIT, fără secrete sau date reale; modele OCR și asset-uri cu licențe verificate.
- [ ] Limitările și ADR-urile sunt documentate; nicio funcție nevalidată nu apare ca finalizată.
- [ ] Mentorul parcurge testul oficial pe calculator curat și confirmă în scris primirea; handover 15 minute.

## 17. Definition of Done V2

V2 este un increment lansabil al V1 numai dacă G0 este verde și fiecare extensie activă a trecut gate-ul propriu și regresia finală. O extensie incompletă rămâne dezactivată, cu limitarea declarată; nu este numită implementată. Nu există obligația oficială de a livra toate extensiile. Obiectivul intern este să le implementăm pe toate cele patru din PDF și să maturizăm produsul cât permite calitatea verificabilă, nu să ne plafonăm la estimarea inițială.

Livrăm un modul local, apropiat de un produs utilizabil și ușor de preluat, nu o aplicație financiară autorizată pentru date sau plăți reale. Politicile de buget/avans, modelul oficial de PDF, autorizarea ADMIN și privacy-ul documentelor sunt puncte de confirmare, nu decizii finale ale ROSPIN. Toate benchmark-urile, pragurile, limitele de resurse și lane-urile sunt propuneri, până când echipa le testează sau le aprobă.

**Principiu final:** dezvoltare accelerată prin agenți AI, produs fără LLM extern, logică financiară deterministă, control uman, conformitate cu PDF-ul și V1 fără compromisuri.
