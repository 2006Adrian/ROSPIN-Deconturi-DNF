# AGENTS.md — ROSPIN Deconturi

**Repository:** ROSPIN Platform — Modulul 3: Deconturi  
**Beneficiar:** ROSPIN, filiala Cluj-Napoca  
**Status:** reguli obligatorii pentru agenții de coding, reviewerii QA
și maintaineri.  
**Documente de referință:** `ROSPIN 3.docx.pdf`,
`ROSPIN_Deconturi_Plan_V1.md`, `ROSPIN_Deconturi_Plan_V2_Addendum.md`,
`ROSPIN_Deconturi_Technical_Errata.md`.

Acest fișier este contractul operațional pentru lucrul în repository. Nu
înlocuiește cerințele oficiale sau specificațiile. Dacă există conflict,
oprește-te și marchează `BLOCKED_POLICY`; nu inventa o regulă.

------------------------------------------------------------------------

## 1. Ordinea de autoritate

1.  **PDF oficial ROSPIN** — cerințe comune, model comun, roluri, tema 3
    și acceptare.
2.  **Clarificări scrise de la mentorii ROSPIN** — numai dacă nu
    contrazic PDF-ul.
3.  **V1** — fundația MVP.
4.  **V2 Addendum** — extensii aditive.
5.  **Technical Errata** — corecții punctuale care prevalează numai
    asupra pasajelor V1/V2 pe care le identifică.

Nu transforma:

- cerințe oficiale în opționale;
- funcționalități opționale în cerințe oficiale;
- decizii tehnice propuse în reguli contabile ROSPIN;
- teste neexecutate în rezultate pretins verificate.

În issue/PR, indică referința exactă: pagină PDF, secțiune V1/V2 sau ID
din Technical Errata.

## 2. Invariante obligatorii

### 2.1 Cerințe de produs

- Modulul implementat este numai Tema 3 — Deconturi. Nu integra alte
  module reale; simulează local ce este necesar.
- Folosește exclusiv date fictive și identificatori clar marcați ca
  demo. Nu folosi CNP, IBAN, adresă, nume de părinte, document sau date
  bancare reale.
- Nu accesa sistemele sau datele reale ROSPIN.
- Nu implementa login real. Folosește pagina „Intră ca…” și utilizatori
  seed, cu cookie de sesiune.
- Rolul și scope-ul se verifică server-side la fiecare acțiune, inclusiv
  requesturi directe.
- IBAN-ul complet este vizibil numai pentru `FINANCIAR` autorizat.
- Nimeni nu își poate aproba propriul decont, indiferent de rolurile
  multiple sau scope.
- Toate inputurile se validează server-side cu Zod.
- Sumele sunt numere întregi în bani; niciodată `float`.
- `AuditLog` pentru acțiunile importante se scrie în aceeași tranzacție
  DB cu acțiunea.
- Atașamentele se servesc numai prin rute care verifică drepturile.
- Interfața este RO/EN, română implicit, funcțională la 360 px și
  desktop, cu accesibilitate de bază.
- Aplicația pornește local cu o singură comandă și nu necesită deploy pe
  conturi personale.
- Repository-ul este MIT; dependențele și asset-urile au licențe
  compatibile și sunt documentate.
- Nu include secrete în repository; păstrează `.env.example`.
- README descrie pornirea, variabilele, utilizatorii seed, testul de
  acceptare, limitările și licențele.
- Livrabilul include demo de 5 minute și pregătire pentru handover
  tehnic de 15 minute.

### 2.2 Arhitectură

- Modular Monolith; stack-ul recomandat este TypeScript, Next.js App
  Router, PostgreSQL, Prisma și Docker Compose.
- Nu introduce microservicii, MCP, A2A, multi-agent runtime în aplicație
  sau LLM generativ fără o decizie aprobată în scris.
- Agenții AI sunt unelte de development; aplicația nu depinde de API
  extern AI.
- OCR-ul este local și asistiv. Utilizatorul confirmă/corijează orice
  câmp extras.
- Nu lăsa OCR-ul să modifice totalul confirmat, statusul, aprobările sau
  plățile.
- G0 trebuie să funcționeze cu extensiile G1/G2 dezactivate.

------------------------------------------------------------------------

## 3. Documente obligatorii înainte de implementare

Fiecare agent trebuie să citească:

1.  `ROSPIN 3.docx.pdf`;
2.  `ROSPIN_Deconturi_Plan_V1.md`;
3.  `ROSPIN_Deconturi_Plan_V2_Addendum.md`;
4.  `ROSPIN_Deconturi_Technical_Errata.md`;
5.  acest `AGENTS.md`.

Nu implementa pe baza unui rezumat din chat dacă documentul complet este
disponibil în repository.

Dacă fișierul PDF nu este prezent în repository-ul de lucru, cere-l
maintainer-ului sau folosește copia oficială atașată proiectului; nu
recrea cerințele din memorie.

------------------------------------------------------------------------

## 4. Reguli pentru modelul comun ROSPIN

Păstrează exact numele, câmpurile și semantica modelului comun din PDF:

- `Branch`: `BUCURESTI`, `CLUJ_NAPOCA`, `TIMISOARA`, `PITESTI`, `BUZAU`.
- `User`: `id`, `email` unic, `name`, `birthDate` opțional, `branch`
  opțional, `roles`, `createdAt`.
- `UserRole`: `id`, `userId`, `role`, `branch`; `branch = null` înseamnă
  rol global pe toate filialele.
- `AuditLog`: `id`, `actorId`, `action`, `entity`, `entityId`, `details`
  JSON, `createdAt`.
- `PointTransaction`: `id`, `userId`, `points`, `reason`, `source`,
  `sourceId`, `idempotencyKey` unic, `createdAt`.
- Păstrează funcția comună `awardPoints(...)` conform PDF dacă este
  simulată/expusă; modulul de deconturi nu acordă puncte.
- Păstrează exact rolurile: `ADMIN`, `COORDONATOR_FILIALA`,
  `RESPONSABIL_VOLUNTARI`, `FINANCIAR`, `EDITOR_CURS`, `EDITOR_STIRI`,
  `STAFF_EVENIMENT`, `VOLUNTAR`, `PARTICIPANT`.

Nu redenumi câmpuri oficiale pentru a se potrivi unui model intern. Poți
adăuga tabele/câmpuri noi, dar explică de ce și marchează-le ca
extensii.

------------------------------------------------------------------------

## 5. Contracte înghețate și ownership

Înainte de development paralel, Foundation Owner publică și îngheață:

- `prisma/schema.prisma`;
- migrațiile SQL și convențiile de naming;
- schemele Zod și tipurile de request;
- DTO-urile și mapper-ele de serializare;
- matricea RBAC și algoritmul branch scope;
- state machine și codurile de eroare;
- interfețele `StorageProvider`, `ReceiptExtractor`, `WorkflowHook`;
- contractul PDF/registru/revizii;
- feature flags;
- contractul API în `docs/api-contract.md`;
- fixtures și convențiile de testare.

### 5.1 Ownership

| Zonă                                       | Owner                        | Poate modifica agentul de feature?    |
|--------------------------------------------|------------------------------|---------------------------------------|
| `prisma/schema.prisma`                     | Foundation Owner             | Nu, doar propunere prin issue/ADR     |
| `prisma/migrations/**`                     | Foundation Owner             | Nu, doar propunere prin issue/ADR     |
| `tests/acceptance/**`                      | QA/Security Owner            | Nu                                    |
| `tests/security/**`                        | QA/Security Owner            | Nu                                    |
| `docs/api-contract.md`                     | Contract Owner               | Nu, doar propunere prin ADR           |
| `docs/domain-contracts/**`                 | Contract Owner               | Nu, doar propunere prin ADR           |
| `AGENTS.md`                                | Project Maintainer           | Nu                                    |
| `tests/unit/**` din modulul propriu        | Agentul modulului            | Da                                    |
| `tests/integration/**` din modulul propriu | Agentul modulului, cu review | Da, fără a modifica suitele protejate |

O modificare a unei zone protejate cere:

1.  PR separat sau secțiune clar separată în PR;
2.  motiv și impact documentat;
3.  teste care demonstrează necesitatea;
4.  review QA independent;
5.  aprobare umană a maintainer-ului.

Nu bloca o corecție legitimă a unui test greșit, dar implementatorul nu
își poate aproba singur schimbarea.

------------------------------------------------------------------------

## 6. Migrații și integritatea PostgreSQL

### 6.1 Interdicție absolută

**Nu folosi `prisma db push` în niciun mediu al proiectului.**

Motiv: poate altera schema fără istoric de migrații și poate elimina
constrângeri PostgreSQL manuale care nu sunt reprezentate în
`schema.prisma`.

Folosește:

- `prisma migrate dev` pentru dezvoltare locală și generarea
  migrațiilor;
- migrații SQL revizuite pentru constrângeri avansate;
- `prisma migrate deploy` pentru clean start și CI;
- `prisma migrate reset` numai pe baze demo/test dispensabile, după
  confirmarea că nu există date care trebuie păstrate.

Nu folosi `db push` ca workaround pentru drift. Identifică migrația
lipsă și repară istoricul controlat.

### 6.2 Constrângeri SQL manuale

- `ProjectBudget` folosește `btree_gist` și `EXCLUDE USING gist` pentru
  perioade care nu se suprapun pe proiect/filială.
- `AdvanceSettlement` folosește partial unique indexes pentru relațiile
  active, cu `unlinkedAt IS NULL`.
- Aceste constrângeri sunt în migrații SQL versionate și trebuie testate
  pe PostgreSQL real.
- Nu le înlocui cu verificări doar în TypeScript.
- Nu șterge extensia sau indexurile pentru a face o migrare să treacă.
- Nu modifica numele tabelelor/coloanelor după contract freeze fără ADR
  și migrare compatibilă.

------------------------------------------------------------------------

## 7. Bani, audit și tranzacții

- Toate sumele se reprezintă ca bani întregi (`amountMinor`,
  `totalMinor`, `limitMinor` etc.).
- Nu folosi `float`, `parseFloat(value) * 100` sau calcule financiare în
  browser ca sursă de adevăr.
- Conversia din text decimal se face prin parser exact, cu maximum două
  zecimale și validare explicită.
- Totalul se recalculează server-side din liniile curente.
- Nu accepta totalul transmis de client ca adevăr financiar.
- `AuditLog` este append-only pentru utilizatorii aplicației; nu îl
  edita/șterge din UI.
- Acțiunea și AuditLog-ul aferent sunt în aceeași tranzacție DB.
- Dacă AuditLog eșuează, întreaga tranzacție se face rollback.
- Testele de atomicitate folosesc PostgreSQL real, nu Prisma mock.
- Nu efectua filesystem, HTTP, email, OCR, PDF rendering, plăți sau alte
  efecte externe ireversibile în interiorul unei tranzacții Prisma.
- Folosește outbox DB atomic pentru efecte care trebuie executate după
  commit.
- Folosește `version`/optimistic locking sau locking DB adecvat;
  requesturile concurente nu pot produce tranziții/audituri duplicate.

------------------------------------------------------------------------

## 8. Workflow și hook-uri V2

`WorkflowService` este singurul proprietar al tranzițiilor
`Expense.status`.

Stările permise sunt exact: `DRAFT`, `SUBMITTED`, `APPROVED`,
`VERIFIED`, `PAID`, `REJECTED`.

Nu adăuga stări noi în `Expense`, precum `AI_APPROVED`, `PARTIALLY_PAID`
sau `PENDING_OCR`.

### 8.1 Dependency injection

`WorkflowService` primește un registry de `WorkflowHook` injectat. Nu
importă direct modulele `Budget`, `Advance` sau `Notification`.

- G0 pornește cu registry gol.
- Hook-urile au `name` și `order`.
- Ordinea este deterministă: `order` crescător, apoi `name`.
- Duplicatele nepermise se detectează la bootstrap.
- Fiecare hook primește același `Prisma.TransactionClient`.
- Hook-urile nu deschid tranzacții separate.
- Orice eroare produce rollback complet.

### 8.2 Ordinea unei tranziții

1.  Rezolvă sesiunea, actorul și CSRF.
2.  Verifică rolul și branch scope.
3.  Citește/lock-uiește Expense și verifică versiunea/statusul.
4.  Validează tranziția permisă.
5.  Rulează `beforeTransition` hooks în ordine deterministă.
6.  Face update condiționat al Expense.
7.  Rulează `afterTransition` hooks în ordine deterministă.
8.  Inserează `AuditLog` și înregistrările DB necesare.
9.  Commit.

Dacă orice pas DB eșuează, rollback. Ordinea finală a inserărilor poate
fi optimizată numai dacă invariantele și atomicitatea rămân identice și
sunt testate.

### 8.3 Efecte externe

Interzise în tranzacție:

- request HTTP;
- email;
- scriere/citire fișiere;
- OCR;
- generare PDF;
- transfer bancar;
- publicare directă într-o coadă externă.

Scrie un mesaj outbox în DB în aceeași tranzacție și procesează-l după
commit, dacă funcția chiar este necesară.

------------------------------------------------------------------------

## 9. Atașamente și documente

### 9.1 Atașamente

- Folosește `StorageProvider`.
- Default: `LocalDiskStorageProvider` pe volum Docker privat.
- MinIO este opțional; nu adăuga serviciul dacă nu este testat și
  documentat.
- Nu salva fișiere în `public/`.
- Nu expune path-ul fizic sau URL public permanent.
- Validează magic bytes, MIME, dimensiune și permisiuni pe server.
- Generează storage key aleatoriu; nu folosi numele original ca path.
- Descărcarea trece prin ruta autorizată și verifică
  `sensitivityStatus`.
- Stările `STANDARD`, `RESTRICTED_SENSITIVE`, `UNCLASSIFIED` se aplică
  exact conform Technical Errata E01.
- Nu presupune că lipsa unui IBAN detectat de OCR dovedește că
  documentul este nesensibil.
- Nu expune originalul restricționat coordonatorului sau voluntarului;
  folosește numai copia redactată verificată sau placeholder.

### 9.2 PDF-uri generate

- PDF-urile generate se păstrează în PostgreSQL ca `Bytes`/`bytea`, nu
  în `StorageProvider`.
- Full și redacted sunt artefacte distincte.
- Varianta full, dacă include IBAN complet, este accesibilă numai
  FINANCIAR autorizat.
- Păstrează `documentNumber`, `expenseVersion`, `revision`,
  `templateVersion`, hash-urile și statusul documentului.
- Re-download returnează bytes arhivați; nu regenerează/renumerotează.
- `VOIDED` rămâne în registru și nu este prezentat ca document curent.
- Respectă ciclul exact din Technical Errata E05.
- Include font local licențiat și test pentru `ă â î ș ț Ș Ț`.
- Nu include date sensibile în `AuditLog.details`.

------------------------------------------------------------------------

## 10. IBAN, DTO și date sensibile

- Toate citirile client-facing trec prin `toExpenseDto(expense, viewer)`
  sau DTO dedicat cu aceeași politică.
- Nu pasa obiecte Prisma brute în Client Components.
- Nu serializa IBAN complet în props RSC/hydration pentru roluri
  nefinanciare.
- IBAN complet numai FINANCIAR autorizat, inclusiv în PDF, export,
  preview și endpoint de download.
- `PATCH`:
  - proprietate `iban` absentă = păstrează valoarea;
  - string non-empty = înlocuiește după validare;
  - `null` = clear numai în `DRAFT`/`REJECTED`, dacă formularul permite;
  - string gol = `400 IBAN_EMPTY`;
  - placeholder mascat = `400 IBAN_MASKED_PLACEHOLDER_NOT_ACCEPTED`.
- Nu trimite placeholder-ul mascat ca valoare nouă.
- Aplică `Cache-Control: private, no-store` pentru date/fișiere
  sensibile.
- Nu include IBAN, text OCR brut, documente sau secrete în loguri și
  audit.
- Detectorul pentru IBAN în câmpuri text respectă E06; la detectare
  returnează `400 SENSITIVE_DATA_FORBIDDEN_IN_TEXT` fără să modifice
  silențios textul.
- Nu aplica regex generic câmpurilor de furnizor/număr document fără
  justificare și nu include candidatul detectat în loguri, audit sau
  răspuns.

------------------------------------------------------------------------

## 11. Sesiuni și CSRF

- Login-ul rămâne simulare cu utilizatori seed, nu autentificare reală.
- Cookie-ul de sesiune este `HttpOnly`, `SameSite=Lax`, `Secure` când se
  folosește HTTPS și are expirare.
- Fiecare request mutabil cere token CSRF legat de sesiune.
- Dacă `Origin` este prezent, trebuie să corespundă originii
  configurate; lipsa `Origin` nu dezactivează tokenul.
- Codul `403 CSRF_INVALID` este distinct de
  `403 SELF_APPROVAL_FORBIDDEN`.
- README trebuie să includă un exemplu curl executabil pentru preluarea
  cookie-ului, tokenului CSRF și testarea autoaprobării.
- AC-3 trebuie să ajungă la verificarea domeniului cu token valid și să
  returneze `SELF_APPROVAL_FORBIDDEN`.
- Nu considera ascunderea butonului în UI drept autorizare.

------------------------------------------------------------------------

## 12. DRAFT și validarea formularului

- `DRAFT` poate fi parțial: zero linii, câmpuri necompletate, fără
  atașamente și fără IBAN.
- Salvarea draft-ului folosește schema Zod de draft, nu schema de
  submit.
- `submit`/`resubmit` folosește schema completă:
  - proiect;
  - filială autorizată;
  - minimum o linie completă;
  - dată, furnizor, tip document, număr, sumă pozitivă pentru fiecare
    linie;
  - minimum un atașament pentru fiecare linie;
  - IBAN;
  - total recalculat server-side;
  - permisiuni și clasificare atașamente.
- O validare eșuată nu schimbă statusul și nu scrie audit de submit
  reușit.
- Nu permite `PATCH` generic pentru status, autor, branch sau total.
- Doar autorul poate edita `DRAFT`/`REJECTED`; `PAID` este terminal
  conform V1.

------------------------------------------------------------------------

## 13. Branch scope

La creare Expense:

- `User.branch` nu acordă permisiuni.
- Se calculează scope-ul rolurilor `VOLUNTAR`.
- `UserRole.branch = null` înseamnă toate filialele.
- O singură filială autorizată → auto-assign server-side.
- Mai multe filiale autorizate → utilizatorul alege dintre opțiunile
  autorizate returnate de server.
- Nicio filială autorizată sau lipsă rol VOLUNTAR → refuz.
- `Expense.branch` este întotdeauna nenul.
- `branch` primit de client este validat față de scope-ul server-side.
- Scope-ul pentru coordonator/financiar se calculează separat pentru
  acțiunea respectivă.
- Interdicția self-approval se verifică indiferent de roluri și branch.

Nu implementa propria interpretare; folosește algoritmul din Technical
Errata E15.

------------------------------------------------------------------------

## 14. OCR și document intelligence

- Tesseract.js rulează local; fără Gemini, LLM cloud sau API extern în
  runtime.
- `ReceiptExtractor` întoarce sugestii, nu date confirmate.
- Parserul determinist și Zod validează rezultatul.
- Voluntarul confirmă/corijează câmpurile.
- Ambiguitatea produce `null`/warning, nu valori inventate.
- Upload-ul PDF trebuie să funcționeze și fără OCR.
- PDF digital text extraction și PDF scanat/rasterizare sunt căi
  distincte.
- Modelele `ron`/`eng`, worker-ul, WASM și fonturile sunt incluse în
  build; fără download CDN în runtime.
- Testează OCR în imaginea Docker finală.
- Dacă OCR nu trece testele containerului, dezactivează flag-ul; nu
  bloca G0.
- Rezultatul OCR stale nu poate suprascrie formularul editat sau un
  atașament înlocuit.
- Nu afirma acuratețe fără benchmark pe fixtures fictive etichetate.

------------------------------------------------------------------------

## 15. Testare și protecția dovezilor

### 15.1 Ce poate testa fiecare agent

- Feature agent: teste unitare și integration pentru codul propriu.
- QA/Security agent: `tests/acceptance/**`, `tests/security/**`, teste
  adversariale și raport independent.
- Foundation Owner: teste pentru migrații, schema, seed și constrângeri
  DB.
- Reviewer-ul trebuie să fie diferit de implementator.

### 15.2 Interdicții

- Nu șterge, dezactiva, skip-ui sau relaxa un test pentru a face CI
  verde.
- Nu modifica testele acceptance/security fără PR separat, review QA și
  aprobare umană.
- Nu înlocui testele PostgreSQL cu mock-uri și nu pretinde că au
  verificat atomicitatea.
- Nu inventa output de test, coverage, benchmark sau screenshot.
- Nu declara „testat” dacă ai rulat doar lint/typecheck.
- Nu modifica fixtures pentru a evita un caz negativ fără explicație și
  aprobare.

### 15.3 Teste DB reale obligatorii

- rollback efectiv când `AuditLog` eșuează;
- două aprobări concurente pentru aceeași versiune;
- constrângeri exclusion și partial unique indexes;
- unlink/relink/settlement concurente;
- migrare de la DB goală;
- migrare V1 → V2 cu date sintetice;
- test de restart și persistarea storage-ului.

### 15.4 Privacy checks obligatorii

Verifică valoarea IBAN sintetică integrală în JSON, HTML, RSC/hydration,
PDF, CSV/XLSX, loguri, audit, erori, previews și fișiere. Testează toate
rolurile și scope-urile relevante. Un test de UI singur nu este
suficient.

------------------------------------------------------------------------

## 16. Licențe, secrete și supply chain

- Verifică licențele dependențelor directe și tranzitive.
- Verifică separat modelele OCR, WASM, fonturile, iconurile și
  asset-urile.
- Folosește allowlist documentată și blochează licențele
  necunoscute/incompatibile pentru review.
- Verifică licența tool-ului de audit înainte de includerea sa.
- Include lista bibliotecilor și licențelor în README.
- Include `LICENSE` MIT.
- Rulează secret scanning înainte de merge.
- `.env.example` conține numai placeholders; `.env` real nu intră în
  Git.
- Nu trimite documente sau date reale către servicii externe.

------------------------------------------------------------------------

## 17. Git, worktrees, PR-uri și agenți paraleli

### 17.1 Izolare

- Fiecare agent lucrează pe branch/worktree separat.
- Nu doi agenți modifică simultan același fișier protejat.
- Issue-ul precizează ownership, fișiere permise, contract, dependențe,
  teste și criterii de acceptare.
- Agentul nu face merge în `main` dacă nu are permisiune explicită.
- Nu rescrie istoricul branch-ului altui agent.
- Nu forța push și nu modifica remote/repository settings fără aprobare.

### 17.2 Model de issue obligatoriu

``` text
Context:
  PDF page/section:
  V1 section:
  V2 issue/gate:
  Technical Errata ID:

Goal:
  One reviewable deliverable.

Owner:
  Agent/workstream:
  Allowed files:
  Protected files touched? (must be no unless approved)

Contract:
  Inputs:
  Outputs:
  Validation:
  Authorization:
  Error codes:
  Transaction/side effects:

Invariants:
  Integer money only.
  No self-approval.
  Audit atomic.
  Branch-scoped DTOs.
  No sensitive-data leaks.

Dependencies:
  Frozen contract IDs and merged prerequisites.

Acceptance:
  Positive tests:
  Negative tests:
  Concurrent/rollback tests where relevant:

Evidence:
  Commands actually run:
  Test output:
  Build output:
  Limitations:
  Migration impact:
```

### 17.3 PR obligatoriu

Fiecare PR conține:

- issue-ul legat;
- rezumatul modificării;
- PDF/V1/V2/Errata referințele relevante;
- fișierele modificate;
- migrații și impact;
- teste efectiv rulate și output;
- limitări și riscuri;
- confirmarea că nu a schimbat testele protejate sau contractele fără
  aprobare.

------------------------------------------------------------------------

## 18. QA independent și merge policy

### 18.1 QA approval

- QA approval înseamnă review de către un agent reviewer separat de
  implementator.
- Pentru modificări protejate (schema, migrații, API/domain contracts,
  acceptance/security tests) este obligatorie și aprobarea umană a
  maintainer-ului.
- Pentru feature PR-uri obișnuite, QA reviewer separat este obligatoriu;
  maintainer-ul aprobă merge-ul.
- Un agent nu își poate face self-review și nu poate declara singur că
  testele sale sunt independente.

### 18.2 Release gates

- **G0:** toate cerințele oficiale PDF + V1; gate obligatoriu.
- **G1:** OCR, duplicate, bugete și avansuri; fiecare extensie are gate
  propriu (Track 1 finalizat; extensiile financiare P2 mutate în G4).
- **G2:** maturizare UX, raportare, notificări, analytics, hardening.
- **G3:** pregătire de preluare ulterioară; nu înseamnă producție reală.
- **G4:** Operațiuni Financiare P2 (BP-04 Bugete & BP-05 Avansuri) pentru
  MVP-ul cu date sintetice, guvernat de `ADR-0005` (`TEAM_DEFAULT`).

Regulă de merge:

1.  G1/G2 pot fi dezvoltate în paralel în branch-uri.
2.  Niciun PR G1/G2 nu intră în `main` înainte ca G0 să treacă integral:
    - `docker compose up --build` pe un mediu curat;
    - AC-1–AC-4;
    - privacy/IBAN checks;
    - migrații și seed;
    - CI de bază.
3.  După G0, fiecare extensie intră incremental numai după propriul gate
    și regresia G0.
4.  `main` trebuie să rămână pornibil și demonstrabil. Dacă un merge
    strică G0, se revert-ează sau se dezactivează extensia.
5.  Nu se marchează un gate ca verde fără output real salvat în raportul
    QA.

### 18.3 CI minim

- format;
- lint;
- typecheck;
- unit tests;
- integration tests cu PostgreSQL real;
- migration check;
- build Next.js;
- license/dependency check;
- secret scanning;
- Playwright acceptance/security înainte de merge/release, conform
  gate-ului.

------------------------------------------------------------------------

## 19. README și predare

README trebuie să permită unui mentor să pornească aplicația pe un
calculator curat numai urmând documentația.

Trebuie să includă:

- prerechizite și versiuni;
- o singură comandă de pornire: `docker compose up --build`;
- URL local;
- variabile `.env.example`;
- utilizatorii seed și rolurile lor;
- pașii curl pentru cookie + CSRF + AC-3;
- AC-1–AC-4 pas cu pas;
- comenzi de testare și output verificabil;
- inventar de biblioteci/licențe;
- funcționalități implementate și flags;
- limitări/probleme cunoscute;
- instrucțiuni explicite de reset pentru date demo (fără reset automat
  la restart);
- diferența dintre MVP, extensii activate și extensii dezactivate.

Nu promite aplicație production-ready, integrare cu sistemele reale,
transferuri bancare, certificare GDPR sau acuratețe OCR nemăsurată.

------------------------------------------------------------------------

## 20. Comportament când apare o ambiguitate

Dacă PDF-ul, V1, V2, Errata, contractul sau implementarea se contrazic:

1.  Oprește implementarea punctului afectat.
2.  Deschide issue cu label `BLOCKED_POLICY` sau `CONTRACT_CONFLICT`.
3.  Citează pagina/sectiona exactă.
4.  Descrie conflictul și efectul tehnic.
5.  Propune maximum două opțiuni cu trade-off-uri.
6.  Nu schimba schema, API-ul sau datele existente până la decizie.
7.  Reia implementarea după aprobarea owner-ului/mentorului relevant.

Nu completa lipsurile cu „best practice” dacă alegerea poate schimba
drepturi, bani, documente, retenție sau obligații contabile.

------------------------------------------------------------------------

## 21. Definition of Done pentru orice task

- [ ] Respectă PDF-ul și contractele înghețate.
- [ ] Nu redenumește modelul comun sau rolurile.
- [ ] Inputurile sunt validate server-side cu Zod.
- [ ] Autorizarea este verificată pe server și pe branch scope.
- [ ] Nu există self-approval sau bypass de rol.
- [ ] Banii sunt integer minor units.
- [ ] Auditul este atomic pentru acțiunile importante.
- [ ] Nu există leak de IBAN/date sensibile.
- [ ] Erorile au coduri stabile.
- [ ] Testele relevante au fost executate; output-ul este real.
- [ ] Nu s-au modificat teste protejate sau contracte fără aprobare.
- [ ] Migrațiile sunt versionate și testate pe PostgreSQL.
- [ ] Nu s-a folosit `prisma db push`.
- [ ] Licențele și secretele sunt verificate.
- [ ] README/limitele sunt actualizate dacă e necesar.
- [ ] QA reviewer separat a verificat PR-ul.
- [ ] Maintainer-ul a aprobat merge-ul.

------------------------------------------------------------------------

## 22. Guvernanță G4 — Operațiuni Financiare P2 (`ADR-0005`)

Pentru milestone-ul **`G4 — Financial Operations (P2)`** (Epic `#106`),
odată ce `ADR-0005`
(`docs/decisions/ADR-0005-p2-financial-operations-mvp-policy-and-architecture.md`)
este adoptat prin merge în `main`:

1.  **Rezolvarea ambiguităților P2 pentru MVP-ul cu date sintetice:**
    Agenții de implementare **nu** mai tratează deciziile BP-04 (`#36`)
    și BP-05 (`#37`) adoptate în `ADR-0005` drept `BLOCKED_POLICY` pentru
    dezvoltarea MVP pe date sintetice (`#19`, `#20`, `#24`, `#95`–`#105`).
    Până la aprobarea și merge-ul PR-ului `ADR-0005`, eticheta
    `BLOCKED_POLICY` rămâne activă pe porțile de guvernanță.
2.  **Clasificare strictă a sursei de adevăr:** Orice document, ADR,
    issue, cod sau comentariu trebuie să distingă explicit între:
    - `[OFFICIAL_PDF]` (`docs/ROSPIN 3.docx.pdf`, imuabil);
    - `[CONFIRMED_MENTOR]` (`docs/decisions/2026-12-12-mentor-feedback-product-direction.md`);
    - `[TEAM_DEFAULT]` (decizii tehnice/de produs reversibile din
      `ADR-0005`, NU politici oficiale ROSPIN);
    - `[PRODUCTION_VALIDATION_REQUIRED]` (cerințe deschise pentru date
      reale: `#35`, `#39`, `#93`).
3.  **Blocaje de producție neocolite:** `#35` (retenție și taxonomie PII
    în producție), `#39` (confirmare contabilă externă) și `#93`
    (validare ROSPIN P2 înainte de date reale) rămân deschise și **nu**
    pot fi ocolite. Nu se declară certificare contabilă, conformitate
    GDPR sau adopție oficială ROSPIN.
4.  **Izolare flag-uri și profil demo:** `PROJECT_BUDGETS_ENABLED` și
    `ADVANCES_ENABLED` rămân `false` implicit în `.env.example`,
    `docker-compose.yml` și `docker-compose.demo.yml` (inclusiv pe durata
    dezvoltării G4), și sunt activate exclusiv în profilul documentat cu
    date sintetice după trecerea tuturor porților QA (`#103`, `#104`) în
    toate cele patru combinații de flag-uri.
5.  **Contract Freeze & Ownership paralel:** Contractele comune (`#95` /
    `P2-02`) sunt înghețate de Foundation Owner înainte de Wave 2; doi
    agenți nu modifică simultan același fișier partajat; review-ul
    independent respectă regula de cross-review între dezvoltatori
    (niciun autor nu aprobă singur propriul modul).

**Principiul de lucru:** agenții pot genera cod repede, dar nu pot
inventa cerințe, nu pot ocoli constrângeri și nu pot declara singuri
succesul. Contractele sunt fixe; codul și testele executate sunt dovada.
