/**
 * Structured RO (default) & EN translation dictionaries for Volunteer UI (#13 / G0-08).
 *
 * Key hierarchy aligns 1-to-1 with future `messages/{ro,en}.json` (`#15 / G0-10`)
 * so migration to `next-intl` `NextIntlClientProvider` requires zero key renames.
 */

import { ERROR_CODES, type ErrorCode } from '@/shared/contracts/errors';
import type {
  AttachmentSensitivityCode,
  BranchCode,
  DocumentTypeCode,
  ExpenseStatusCode,
  RoleCode,
  SupportedLocale,
} from './types';

export const SUPPORTED_LOCALES: readonly SupportedLocale[] = ['ro', 'en'] as const;

export function isSupportedLocale(value: string): value is SupportedLocale {
  return value === 'ro' || value === 'en';
}

export function resolveLocale(value: string | undefined): SupportedLocale {
  return value === 'en' ? 'en' : 'ro';
}

export interface VolunteerMessages {
  readonly common: {
    readonly appTitle: string;
    readonly moduleTag: string;
    readonly demoNotice: string;
    readonly skipToContent: string;
    readonly navVolunteer: string;
    readonly navNewExpense: string;
    readonly navLogin: string;
    readonly logout: string;
    readonly loggingOut: string;
    readonly switchLanguage: string;
    readonly loading: string;
    readonly backToDashboard: string;
    readonly globalScope: string;
    readonly notSet: string;
    readonly serverUnavailable: string;
    readonly retry: string;
  };
  readonly branches: Record<BranchCode, string>;
  readonly roles: Record<RoleCode, string>;
  readonly statuses: Record<ExpenseStatusCode, string>;
  readonly documentTypes: Record<DocumentTypeCode, string>;
  readonly sensitivity: Record<AttachmentSensitivityCode, string>;
  readonly login: {
    readonly title: string;
    readonly subtitle: string;
    readonly disclaimer: string;
    readonly activeSessionBanner: string;
    readonly continueAsVolunteer: string;
    readonly signInAs: string;
    readonly signingIn: string;
    readonly activeNow: string;
    readonly filterAll: string;
    readonly groups: {
      readonly volunteer: string;
      readonly coordinator: string;
      readonly finance: string;
      readonly other: string;
    };
    readonly badges: {
      readonly minor15Consent: string;
      readonly minor17: string;
      readonly ac3DualRole: string;
      readonly multiBranchE15: string;
      readonly globalVolunteerE15: string;
      readonly secondBranchCoord: string;
      readonly globalFinance: string;
      readonly branchFinance: string;
      readonly adminConservative: string;
    };
  };
  readonly dashboard: {
    readonly title: string;
    readonly subtitle: string;
    readonly newExpenseCta: string;
    readonly filterAll: string;
    readonly emptyTitle: string;
    readonly emptyBody: string;
    readonly noVolunteerRoleTitle: string;
    readonly noVolunteerRoleBody: string;
    readonly unauthenticatedTitle: string;
    readonly unauthenticatedBody: string;
    readonly goToLogin: string;
    readonly openExpense: string;
    readonly editDraft: string;
    readonly editRejected: string;
    readonly projectUnset: string;
    readonly ibanSavedMasked: string;
    readonly ibanMissing: string;
    readonly serverTotalLabel: string;
    readonly rejectedReasonPrefix: string;
    readonly linesCountLabel: string;
    readonly versionLabel: string;
    readonly kpiTotal: string;
    readonly kpiActionNeeded: string;
    readonly kpiInProgress: string;
    readonly kpiPaidTotal: string;
  };
  readonly cuiReminder: {
    readonly title: string;
    readonly orgNameLabel: string;
    readonly orgNameValue: string;
    readonly cuiLabel: string;
    readonly cuiPlaceholder: string;
    readonly guidance: string;
  };
  readonly form: {
    readonly newTitle: string;
    readonly editTitle: string;
    readonly viewTitle: string;
    readonly subtitle: string;
    readonly partialDraftHint: string;
    readonly rejectedBannerTitle: string;
    readonly rejectedBannerHelp: string;
    readonly lockedBanner: string;
    readonly sectionDetails: string;
    readonly projectLabel: string;
    readonly projectPlaceholder: string;
    readonly branchLabel: string;
    readonly branchAutoAssignedHint: string;
    readonly branchSelectPlaceholder: string;
    readonly ibanLabel: string;
    readonly ibanHelp: string;
    readonly ibanPlaceholder: string;
    readonly ibanExistingLabel: string;
    readonly ibanKeepAction: string;
    readonly ibanReplaceAction: string;
    readonly ibanClearAction: string;
    readonly ibanWillKeep: string;
    readonly ibanWillClear: string;
    readonly ibanNewLabel: string;
    readonly saveDraft: string;
    readonly savingDraft: string;
    readonly saveChanges: string;
    readonly deleteDraft: string;
    readonly deletingDraft: string;
    readonly draftSavedSuccess: string;
    readonly sectionLines: string;
    readonly addLineCta: string;
    readonly emptyLinesHint: string;
    readonly lineDateLabel: string;
    readonly lineSupplierLabel: string;
    readonly lineSupplierPlaceholder: string;
    readonly lineDocTypeLabel: string;
    readonly lineDocNumberLabel: string;
    readonly lineDocNumberPlaceholder: string;
    readonly lineAmountLabel: string;
    readonly lineAmountPlaceholder: string;
    readonly saveLineCta: string;
    readonly removeLineCta: string;
    readonly saveDraftFirstForLines: string;
    readonly totalsTitle: string;
    readonly previewTotalLabel: string;
    readonly serverTotalLabel: string;
    readonly totalOverflowWarning: string;
    readonly submitChecklistTitle: string;
    readonly checkProject: string;
    readonly checkIban: string;
    readonly checkLines: string;
    readonly checkLineComplete: string;
    readonly checkAttachments: string;
    readonly checkAttachmentClassification: string;
    readonly submitCta: string;
    readonly resubmitCta: string;
    readonly submittingCta: string;
    readonly submitSuccess: string;
    readonly unsavedChangesBadge: string;
    readonly saveBeforeSubmitWarning: string;
    readonly reloadLatestCta: string;
    readonly confirmDeletePrompt: string;
    readonly confirmDeleteCta: string;
    readonly cancelCta: string;
    readonly fillDemoIbanCta: string;
    readonly maxLinesReached: string;
    readonly timelineTitle: string;
    readonly timelineSubmitted: string;
    readonly timelineApproved: string;
    readonly timelineVerified: string;
    readonly timelinePaid: string;
    readonly clientValidation: {
      readonly branchRequired: string;
      readonly invalidDate: string;
      readonly ibanMaskedRejected: string;
      readonly ibanRealRejected: string;
      readonly ibanEmpty: string;
      readonly moneyEmpty: string;
      readonly moneyInvalid: string;
      readonly moneyTooManyDecimals: string;
      readonly moneyNotPositive: string;
      readonly moneyOverflow: string;
    };
  };
  readonly attachment: {
    readonly sectionTitle: string;
    readonly fileInputLabel: string;
    readonly fileRequirements: string;
    readonly confirmNoSensitiveLabel: string;
    readonly markSensitiveLabel: string;
    readonly previewWillBeLabel: string;
    readonly uploadCta: string;
    readonly uploadingCta: string;
    readonly removeCta: string;
    readonly emptyList: string;
    readonly downloadLink: string;
    readonly invalidFileType: string;
    readonly fileTooLarge: string;
    readonly fileEmpty: string;
    readonly chooseFileFirst: string;
    readonly mutuallyExclusiveError: string;
    readonly selectedFileLabel: string;
  };
  readonly errors: Record<ErrorCode, string> & {
    readonly NETWORK_ERROR: string;
    readonly BACKEND_NOT_READY: string;
  };
}

const RO_MESSAGES: VolunteerMessages = {
  common: {
    appTitle: 'ROSPIN Platform — Deconturi',
    moduleTag: 'Modulul 3 · Mediu Demo',
    demoNotice:
      'Mediu demonstrativ cu date strict fictive (@example.com, IBAN-uri sintetice TEST). Nu introduceți date personale reale.',
    skipToContent: 'Sari la conținutul principal',
    navVolunteer: 'Deconturile mele',
    navNewExpense: 'Decont nou',
    navLogin: 'Schimbă utilizatorul',
    logout: 'Ieșire',
    loggingOut: 'Se închide sesiunea...',
    switchLanguage: 'EN',
    loading: 'Se încarcă...',
    backToDashboard: 'Înapoi la deconturi',
    globalScope: 'Toate filialele (Global)',
    notSet: 'Necompletat',
    serverUnavailable:
      'Endpoint-ul backend pentru deconturi nu este încă disponibil pe acest server (integrare paralelă #8/#9/#10).',
    retry: 'Reîncearcă',
  },
  branches: {
    BUCURESTI: 'București',
    CLUJ_NAPOCA: 'Cluj-Napoca',
    TIMISOARA: 'Timișoara',
    PITESTI: 'Pitești',
    BUZAU: 'Buzău',
  },
  roles: {
    ADMIN: 'Administrator',
    COORDONATOR_FILIALA: 'Coordonator Filială',
    RESPONSABIL_VOLUNTARI: 'Responsabil Voluntari',
    FINANCIAR: 'Financiar',
    EDITOR_CURS: 'Editor Curs',
    EDITOR_STIRI: 'Editor Știri',
    STAFF_EVENIMENT: 'Staff Eveniment',
    VOLUNTAR: 'Voluntar',
    PARTICIPANT: 'Participant',
  },
  statuses: {
    DRAFT: 'Ciornă (DRAFT)',
    SUBMITTED: 'Depus (SUBMITTED)',
    APPROVED: 'Aprobat (APPROVED)',
    VERIFIED: 'Verificat (VERIFIED)',
    PAID: 'Plătit (PAID)',
    REJECTED: 'Respins (REJECTED)',
  },
  documentTypes: {
    FISCAL_RECEIPT: 'Bon fiscal',
    INVOICE: 'Factură',
    RECEIPT: 'Chitanță',
  },
  sensitivity: {
    UNCLASSIFIED: 'Neclasificat (necesită verificare)',
    STANDARD: 'Standard (atestat fără date sensibile)',
    RESTRICTED_SENSITIVE: 'Restricționat (conține date sensibile)',
  },
  login: {
    title: 'Intră ca... (Autentificare Demo)',
    subtitle:
      'Alege unul dintre utilizatorii fictivi seed pentru a testa fluxul de deconturi cu roluri și scope-uri reale.',
    disclaimer:
      'Această selecție este autentificare de test conform specificației ROSPIN. Sesiunea este stocată exclusiv într-un cookie HttpOnly securizat cu CSRF.',
    activeSessionBanner: 'Ești conectat în prezent ca:',
    continueAsVolunteer: 'Mergi la panoul Voluntar',
    signInAs: 'Intră ca acest utilizator',
    signingIn: 'Se autentifică...',
    activeNow: 'Activ acum',
    filterAll: 'Toți utilizatorii',
    groups: {
      volunteer: 'Voluntari & Minori (inclusiv fixture-uri E04 și E15)',
      coordinator: 'Coordonatori de filială (inclusiv test autoaprobare AC-3)',
      finance: 'Echipa Financiar (acces IBAN complet AC-4)',
      other: 'Admin & Alte roluri oficiale ROSPIN',
    },
    badges: {
      minor15Consent: 'Minor 15 ani · Acord parental sintetic (E04)',
      minor17: 'Minor 17 ani (≥ 16 ani, E04)',
      ac3DualRole: 'Rol dublu VOLUNTAR + COORDONATOR (AC-3)',
      multiBranchE15: 'Multi-filială: Cluj + Timișoara (E15)',
      globalVolunteerE15: 'Voluntar Global: toate 5 filialele (E15)',
      secondBranchCoord: 'Altă filială (test izolare cross-branch)',
      globalFinance: 'Financiar Global (toate filialele)',
      branchFinance: 'Financiar Filială (Cluj-Napoca)',
      adminConservative: 'Admin (fără IBAN complet — implicit conservator)',
    },
  },
  dashboard: {
    title: 'Panou Voluntar — Deconturile mele',
    subtitle:
      'Creează ciorne parțiale, încarcă documente justificative și urmărește starea fiecărui decont.',
    newExpenseCta: '+ Decont nou',
    filterAll: 'Toate',
    emptyTitle: 'Nu ai încă deconturi în această categorie',
    emptyBody:
      'Poți începe o ciornă nouă chiar și fără toate bonurile și să o completezi treptat înainte de depunere.',
    noVolunteerRoleTitle: 'Contul activ nu deține rolul VOLUNTAR',
    noVolunteerRoleBody:
      'Pentru a crea sau depune deconturi, comută către un utilizator demo cu rolul VOLUNTAR din ecranul „Intră ca...”.',
    unauthenticatedTitle: 'Nu ești autentificat',
    unauthenticatedBody: 'Selectează un utilizator demo pentru a accesa panoul de deconturi.',
    goToLogin: 'Mergi la „Intră ca...”',
    openExpense: 'Vezi detalii',
    editDraft: 'Continuă ciorna',
    editRejected: 'Corectează și retrimite',
    projectUnset: 'Proiect neselectat',
    ibanSavedMasked: 'IBAN salvat:',
    ibanMissing: 'IBAN necompletat',
    serverTotalLabel: 'Total server',
    rejectedReasonPrefix: 'Motiv respingere:',
    linesCountLabel: 'linii',
    versionLabel: 'Versiune',
    kpiTotal: 'Total deconturi',
    kpiActionNeeded: 'Necesită acțiune',
    kpiInProgress: 'În curs de aprobare',
    kpiPaidTotal: 'Total plătit',
  },
  cuiReminder: {
    title: 'Memento obligatoriu pentru fiecare document justificativ',
    orgNameLabel: 'Denumire organizație:',
    orgNameValue: 'Asociația ROSPIN',
    cuiLabel: 'CUI / CIF:',
    cuiPlaceholder: '[CUI oficial ROSPIN — în așteptarea confirmării mentorilor, ref. #38]',
    guidance:
      'Asigură-te că pe factură sau bonul cu CUI apar denumirea corectă și CUI-ul oficial al organizației, iar imaginea este lizibilă.',
  },
  form: {
    newTitle: 'Decont nou de cheltuieli',
    editTitle: 'Editare decont',
    viewTitle: 'Detalii decont (numai citire)',
    subtitle:
      'Poți salva o ciornă parțială în orice moment. Validarea completă (proiect, IBAN sintetic, linii, justificative) rulează la depunere.',
    partialDraftHint:
      'Ciorna (DRAFT) permite salvarea parțială (inclusiv cu 0 linii sau fără IBAN). Nu sunt necesare toate câmpurile pentru a salva progresul.',
    rejectedBannerTitle: 'Decont respins — necesită corecții',
    rejectedBannerHelp:
      'Verifică motivul de mai jos, actualizează datele sau justificativele necesare și apasă „Retrimite spre aprobare”.',
    lockedBanner:
      'Acest decont nu mai poate fi editat în starea curentă. Modificările sunt permise numai în starea DRAFT sau REJECTED.',
    sectionDetails: '1. Date generale decont',
    projectLabel: 'Proiect ROSPIN (catalog demo G0)',
    projectPlaceholder: '— Selectează proiectul —',
    branchLabel: 'Filială',
    branchAutoAssignedHint: 'Filială atribuită automat din rolul tău VOLUNTAR (E15).',
    branchSelectPlaceholder: '— Selectează filiala autorizată —',
    ibanLabel: 'IBAN beneficiar (exclusiv IBAN sintetic demo cu TEST)',
    ibanHelp:
      'Folosește un IBAN evident fictiv cu markerul TEST (ex: RO00TEST0000000000001234). IBAN-urile reale sunt respinse.',
    ibanPlaceholder: 'RO00TEST0000000000001234',
    ibanExistingLabel: 'IBAN salvat (mascat pentru confidențialitate):',
    ibanKeepAction: 'Păstrează IBAN-ul existent',
    ibanReplaceAction: 'Înlocuiește IBAN',
    ibanClearAction: 'Șterge IBAN',
    ibanWillKeep:
      'IBAN-ul salvat va rămâne neschimbat la salvare (placeholder-ul mascat nu este trimis la server).',
    ibanWillClear: 'IBAN-ul va fi eliminat la salvare (va trebui completat înainte de depunere).',
    ibanNewLabel: 'IBAN nou sintetic demo (înlocuire)',
    saveDraft: 'Salvează ciorna',
    savingDraft: 'Se salvează...',
    saveChanges: 'Salvează modificările',
    deleteDraft: 'Șterge ciorna',
    deletingDraft: 'Se șterge...',
    draftSavedSuccess: 'Ciorna a fost salvată.',
    sectionLines: '2. Linii de cheltuieli și documente justificative',
    addLineCta: '+ Adaugă linie de cheltuială',
    emptyLinesHint: 'Nu există încă linii de cheltuială. Adaugă cel puțin un bon sau o factură.',
    lineDateLabel: 'Data documentului',
    lineSupplierLabel: 'Furnizor',
    lineSupplierPlaceholder: 'ex. Papetărie Demo SRL',
    lineDocTypeLabel: 'Tip document',
    lineDocNumberLabel: 'Număr document',
    lineDocNumberPlaceholder: 'ex. BF-0001',
    lineAmountLabel: 'Sumă (RON)',
    lineAmountPlaceholder: 'ex. 45.50',
    saveLineCta: 'Salvează linia',
    removeLineCta: 'Elimină linia',
    saveDraftFirstForLines:
      'Salvează mai întâi ciorna pentru a putea încărca documente justificative pe fiecare linie.',
    totalsTitle: 'Sumar financiar (bani întregi)',
    previewTotalLabel: 'Previzualizare live linii',
    serverTotalLabel: 'Total autoritar server',
    totalOverflowWarning:
      'Totalul cumulat depășește limita tehnică admisă (20.000.000,00 RON). Redu sumele înainte de salvare.',
    submitChecklistTitle: '3. Verificare înainte de depunere (E09)',
    checkProject: 'Proiect selectat din catalogul demo G0',
    checkIban: 'IBAN sintetic demo completat',
    checkLines: 'Cel puțin o linie de cheltuială',
    checkLineComplete: 'Toate liniile au dată, furnizor, tip, număr și sumă validă',
    checkAttachments: 'Fiecare linie are cel puțin un document justificativ încărcat',
    checkAttachmentClassification:
      'Toate documentele sunt atestate STANDARD sau au o copie redactată verificată (E01)',
    submitCta: 'Depune decontul spre aprobare',
    resubmitCta: 'Retrimite spre aprobare',
    submittingCta: 'Se depune...',
    submitSuccess: 'Decontul a fost depus spre aprobare.',
    unsavedChangesBadge: 'Modificări nesalvate',
    saveBeforeSubmitWarning:
      'Ai modificări nesalvate în detalii sau linii. Salvează-le înainte de a depune decontul.',
    reloadLatestCta: 'Reîncarcă ultima versiune',
    confirmDeletePrompt: 'Sigur dorești să ștergi definitiv această ciornă?',
    confirmDeleteCta: 'Confirmă ștergerea',
    cancelCta: 'Anulează',
    fillDemoIbanCta: 'Completează IBAN fictiv demo',
    maxLinesReached: 'Ai atins limita maximă de 100 de linii pentru un decont.',
    timelineTitle: 'Progres aprobare',
    timelineSubmitted: 'Depus',
    timelineApproved: 'Aprobat',
    timelineVerified: 'Verificat',
    timelinePaid: 'Plătit',
    clientValidation: {
      branchRequired: 'Selectează una dintre filialele autorizate pentru rolul tău VOLUNTAR.',
      invalidDate: 'Data documentului trebuie să fie o dată calendaristică validă (YYYY-MM-DD).',
      ibanMaskedRejected:
        'Placeholder-ul mascat (ex. RO00 **** 1234) nu poate fi trimis ca IBAN nou.',
      ibanRealRejected:
        'În mediul demo sunt acceptate exclusiv IBAN-uri fictive cu markerul TEST (ex. RO00TEST0000000000001234).',
      ibanEmpty: 'Introdu noul IBAN sintetic sau alege „Păstrează” / „Șterge”.',
      moneyEmpty: 'Introdu suma în RON (ex. 45.50).',
      moneyInvalid: 'Format sumă invalid. Folosește cifre și maximum două zecimale (ex. 45.50).',
      moneyTooManyDecimals: 'Sunt permise maximum 2 zecimale (bani întregi).',
      moneyNotPositive: 'Suma trebuie să fie strict mai mare decât 0,00 RON.',
      moneyOverflow: 'Suma depășește limita tehnică admisă pentru o linie.',
    },
  },
  attachment: {
    sectionTitle: 'Documente justificative linie',
    fileInputLabel: 'Încarcă bon / factură (JPG, PNG, PDF, max. 10 MB)',
    fileRequirements: 'Formate permise: JPEG, PNG sau PDF (maximum 10 MB). SVG/HTML sunt blocate.',
    confirmNoSensitiveLabel:
      'Confirm explicit că acest document NU conține date personale sensibile (CNP, serie CI, adresă completă, alte IBAN-uri) — atestă STANDARD',
    markSensitiveLabel:
      'Documentul conține date sensibile (restricționează accesul la Financiar până la redactare — RESTRICTED_SENSITIVE)',
    previewWillBeLabel: 'Clasificare determinată de server:',
    uploadCta: 'Încarcă documentul',
    uploadingCta: 'Se încarcă...',
    removeCta: 'Elimină',
    emptyList: 'Niciun document încărcat pe această linie.',
    downloadLink: 'Descarcă',
    invalidFileType: 'Tip de fișier neacceptat. Încarcă doar JPEG, PNG sau PDF.',
    fileTooLarge: 'Fișierul depășește limita de 10 MB.',
    fileEmpty: 'Fișierul selectat este gol.',
    chooseFileFirst: 'Selectează un fișier înainte de încărcare.',
    mutuallyExclusiveError:
      'Nu poți bifa simultan „fără date sensibile” și „conține date sensibile”.',
    selectedFileLabel: 'Fișier pregătit:',
  },
  errors: {
    [ERROR_CODES.VALIDATION_ERROR]: 'Datele introduse nu sunt valide. Verifică câmpurile marcate.',
    [ERROR_CODES.INVALID_QUERY]: 'Parametrii de filtrare sunt invalizi.',
    [ERROR_CODES.IBAN_EMPTY]:
      'IBAN-ul nu poate fi gol. Folosește opțiunea „Șterge IBAN” sau „Păstrează”.',
    [ERROR_CODES.IBAN_MASKED_PLACEHOLDER_NOT_ACCEPTED]:
      'Placeholder-ul mascat al IBAN-ului nu poate fi salvat ca valoare nouă.',
    [ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT]:
      'Nu introduce IBAN-uri în câmpurile de text liber.',
    [ERROR_CODES.UNAUTHENTICATED]: 'Sesiunea a expirat sau lipsește. Autentifică-te din nou.',
    [ERROR_CODES.CSRF_INVALID]: 'Tokenul de securitate CSRF este invalid. Reîncearcă acțiunea.',
    [ERROR_CODES.CSRF_ORIGIN_INVALID]: 'Originea cererii nu este autorizată.',
    [ERROR_CODES.SELF_APPROVAL_FORBIDDEN]:
      'Nu poți aproba, verifica, plăti sau respinge propriul tău decont.',
    [ERROR_CODES.FORBIDDEN]: 'Nu ai permisiunea necesară pentru această acțiune.',
    [ERROR_CODES.BRANCH_NOT_ALLOWED]:
      'Filiala selectată nu face parte din scope-ul rolului tău VOLUNTAR.',
    [ERROR_CODES.FEATURE_DISABLED]: 'Această funcționalitate opțională este dezactivată în G0.',
    [ERROR_CODES.RESOURCE_NOT_FOUND]: 'Resursa solicitată nu a fost găsită sau nu este accesibilă.',
    [ERROR_CODES.CONFLICT]:
      'Decontul a fost modificat între timp sau starea actuală nu permite acțiunea. Reîncarcă pagina.',
    [ERROR_CODES.ATTACHMENT_REVIEW_REQUIRED]:
      'Există documente neclasificate sau sensibile care necesită verificare.',
    [ERROR_CODES.FINAL_DOCUMENT_NOT_GENERATED]: 'Documentul PDF final nu a fost generat încă.',
    [ERROR_CODES.ADVANCE_ALREADY_LINKED]: 'Avansul este deja asociat.',
    [ERROR_CODES.BUDGET_PERIOD_OVERLAP]: 'Perioada bugetului se suprapune.',
    [ERROR_CODES.PAYLOAD_TOO_LARGE]: 'Fișierul depășește dimensiunea maximă permisă (10 MB).',
    [ERROR_CODES.UNSUPPORTED_MEDIA_TYPE]:
      'Tip de fișier neacceptat de server. Sunt permise doar JPEG, PNG și PDF valide.',
    [ERROR_CODES.EXPENSE_INCOMPLETE]:
      'Decontul este incomplet pentru depunere. Verifică proiectul, IBAN-ul, liniile și justificativele.',
    [ERROR_CODES.INTERNAL_ERROR]: 'A apărut o eroare neașteptată pe server.',
    NETWORK_ERROR: 'Eroare de rețea. Verifică conexiunea locală și reîncearcă.',
    BACKEND_NOT_READY:
      'Endpoint-ul backend pentru deconturi nu este încă disponibil pe acest server (integrare paralelă #8/#9/#10).',
  },
};

const EN_MESSAGES: VolunteerMessages = {
  common: {
    appTitle: 'ROSPIN Platform — Expenses',
    moduleTag: 'Module 3 · Demo Environment',
    demoNotice:
      'Demo environment with strictly fictional data (@example.com, synthetic TEST IBANs). Never enter real personal data.',
    skipToContent: 'Skip to main content',
    navVolunteer: 'My Expenses',
    navNewExpense: 'New Expense',
    navLogin: 'Switch User',
    logout: 'Sign out',
    loggingOut: 'Signing out...',
    switchLanguage: 'RO',
    loading: 'Loading...',
    backToDashboard: 'Back to expenses',
    globalScope: 'All branches (Global)',
    notSet: 'Not set',
    serverUnavailable:
      'Expense backend endpoints are not mounted on this server yet (parallel integration #8/#9/#10).',
    retry: 'Retry',
  },
  branches: {
    BUCURESTI: 'Bucharest',
    CLUJ_NAPOCA: 'Cluj-Napoca',
    TIMISOARA: 'Timișoara',
    PITESTI: 'Pitești',
    BUZAU: 'Buzău',
  },
  roles: {
    ADMIN: 'Administrator',
    COORDONATOR_FILIALA: 'Branch Coordinator',
    RESPONSABIL_VOLUNTARI: 'Volunteer Lead',
    FINANCIAR: 'Finance',
    EDITOR_CURS: 'Course Editor',
    EDITOR_STIRI: 'News Editor',
    STAFF_EVENIMENT: 'Event Staff',
    VOLUNTAR: 'Volunteer',
    PARTICIPANT: 'Participant',
  },
  statuses: {
    DRAFT: 'Draft (DRAFT)',
    SUBMITTED: 'Submitted (SUBMITTED)',
    APPROVED: 'Approved (APPROVED)',
    VERIFIED: 'Verified (VERIFIED)',
    PAID: 'Paid (PAID)',
    REJECTED: 'Rejected (REJECTED)',
  },
  documentTypes: {
    FISCAL_RECEIPT: 'Fiscal receipt',
    INVOICE: 'Invoice',
    RECEIPT: 'Receipt',
  },
  sensitivity: {
    UNCLASSIFIED: 'Unclassified (review required)',
    STANDARD: 'Standard (attested no sensitive PII)',
    RESTRICTED_SENSITIVE: 'Restricted (contains sensitive data)',
  },
  login: {
    title: 'Sign in as... (Demo Authentication)',
    subtitle:
      'Choose one of the seeded fictional users to test the expense workflow with real RBAC roles and branch scopes.',
    disclaimer:
      'This selector is simulated test authentication per the ROSPIN spec. The session lives strictly in a CSRF-protected HttpOnly cookie.',
    activeSessionBanner: 'Currently signed in as:',
    continueAsVolunteer: 'Go to Volunteer Dashboard',
    signInAs: 'Sign in as this user',
    signingIn: 'Signing in...',
    activeNow: 'Active now',
    filterAll: 'All users',
    groups: {
      volunteer: 'Volunteers & Minors (including E04 and E15 fixtures)',
      coordinator: 'Branch Coordinators (including AC-3 self-approval fixture)',
      finance: 'Finance Team (AC-4 full IBAN access)',
      other: 'Admin & Other Official ROSPIN Roles',
    },
    badges: {
      minor15Consent: '15yo Minor · Synthetic parental consent (E04)',
      minor17: '17yo Minor (≥ 16 threshold, E04)',
      ac3DualRole: 'Dual-role VOLUNTAR + COORDONATOR (AC-3)',
      multiBranchE15: 'Multi-branch: Cluj + Timișoara (E15)',
      globalVolunteerE15: 'Global Volunteer: all 5 branches (E15)',
      secondBranchCoord: 'Second branch (cross-branch isolation test)',
      globalFinance: 'Global Finance (all branches)',
      branchFinance: 'Branch Finance (Cluj-Napoca)',
      adminConservative: 'Admin (no full IBAN — conservative default)',
    },
  },
  dashboard: {
    title: 'Volunteer Dashboard — My Expenses',
    subtitle:
      'Create partial drafts, attach supporting receipts, and track every reimbursement request.',
    newExpenseCta: '+ New expense',
    filterAll: 'All',
    emptyTitle: 'No expenses in this category yet',
    emptyBody:
      'You can start a partial draft even before you have all receipts and finish it before submitting.',
    noVolunteerRoleTitle: 'Active account does not hold the VOLUNTAR role',
    noVolunteerRoleBody:
      'Switch to a demo user with the VOLUNTAR role on the "Sign in as..." page to create or submit expenses.',
    unauthenticatedTitle: 'Not signed in',
    unauthenticatedBody: 'Select a demo user to access the volunteer expense dashboard.',
    goToLogin: 'Go to "Sign in as..."',
    openExpense: 'View details',
    editDraft: 'Resume draft',
    editRejected: 'Fix & resubmit',
    projectUnset: 'No project selected',
    ibanSavedMasked: 'Saved IBAN:',
    ibanMissing: 'No IBAN set',
    serverTotalLabel: 'Server total',
    rejectedReasonPrefix: 'Rejection reason:',
    linesCountLabel: 'lines',
    versionLabel: 'Version',
    kpiTotal: 'Total expenses',
    kpiActionNeeded: 'Action needed',
    kpiInProgress: 'In review',
    kpiPaidTotal: 'Total paid',
  },
  cuiReminder: {
    title: 'Mandatory reminder for every supporting document',
    orgNameLabel: 'Organization name:',
    orgNameValue: 'Asociația ROSPIN',
    cuiLabel: 'Tax ID (CUI):',
    cuiPlaceholder: '[Official ROSPIN CUI — pending mentor confirmation, ref. #38]',
    guidance:
      'Make sure every invoice or CUI fiscal receipt lists the official organization name and CUI clearly, and that the photo/PDF is legible.',
  },
  form: {
    newTitle: 'New expense reimbursement',
    editTitle: 'Edit expense',
    viewTitle: 'Expense details (read-only)',
    subtitle:
      'You may save a partial draft at any time. Full validation (project, synthetic IBAN, lines, attachments) runs on submit.',
    partialDraftHint:
      'Drafts allow partial saves (even with 0 lines or no IBAN). You do not need every field filled to save your progress.',
    rejectedBannerTitle: 'Expense rejected — corrections required',
    rejectedBannerHelp:
      'Review the rejection reason below, update the fields or attachments as needed, and click "Resubmit for approval".',
    lockedBanner:
      'This expense cannot be edited in its current status. Editing is only permitted in DRAFT or REJECTED status.',
    sectionDetails: '1. General expense details',
    projectLabel: 'ROSPIN Project (G0 static demo catalog)',
    projectPlaceholder: '— Select a project —',
    branchLabel: 'Branch',
    branchAutoAssignedHint: 'Branch auto-assigned from your VOLUNTAR role scope (E15).',
    branchSelectPlaceholder: '— Select an authorized branch —',
    ibanLabel: 'Beneficiary IBAN (synthetic TEST demo IBAN only)',
    ibanHelp:
      'Use an obviously fictional IBAN with the TEST marker (e.g. RO00TEST0000000000001234). Real IBANs are rejected.',
    ibanPlaceholder: 'RO00TEST0000000000001234',
    ibanExistingLabel: 'Saved IBAN (masked for privacy):',
    ibanKeepAction: 'Keep existing IBAN',
    ibanReplaceAction: 'Replace IBAN',
    ibanClearAction: 'Clear IBAN',
    ibanWillKeep:
      'The saved IBAN will remain unchanged when saving (the masked placeholder is never sent back).',
    ibanWillClear: 'The IBAN will be cleared on save (you must set one before submitting).',
    ibanNewLabel: 'New synthetic demo IBAN (replacement)',
    saveDraft: 'Save draft',
    savingDraft: 'Saving...',
    saveChanges: 'Save changes',
    deleteDraft: 'Delete draft',
    deletingDraft: 'Deleting...',
    draftSavedSuccess: 'Draft saved.',
    sectionLines: '2. Expense lines & supporting documents',
    addLineCta: '+ Add expense line',
    emptyLinesHint: 'No expense lines yet. Add at least one receipt or invoice.',
    lineDateLabel: 'Document date',
    lineSupplierLabel: 'Supplier',
    lineSupplierPlaceholder: 'e.g. Demo Stationery SRL',
    lineDocTypeLabel: 'Document type',
    lineDocNumberLabel: 'Document number',
    lineDocNumberPlaceholder: 'e.g. BF-0001',
    lineAmountLabel: 'Amount (RON)',
    lineAmountPlaceholder: 'e.g. 45.50',
    saveLineCta: 'Save line',
    removeLineCta: 'Remove line',
    saveDraftFirstForLines:
      'Save the draft first so you can upload supporting receipts for each expense line.',
    totalsTitle: 'Financial summary (integer minor units)',
    previewTotalLabel: 'Live line preview',
    serverTotalLabel: 'Authoritative server total',
    totalOverflowWarning:
      'Cumulative total exceeds the technical maximum (20,000,000.00 RON). Reduce amounts before saving.',
    submitChecklistTitle: '3. Pre-submission checklist (E09)',
    checkProject: 'Project selected from G0 demo catalog',
    checkIban: 'Synthetic demo IBAN provided',
    checkLines: 'At least one expense line',
    checkLineComplete: 'All lines have date, supplier, type, number, and valid amount',
    checkAttachments: 'Every line has at least one uploaded supporting document',
    checkAttachmentClassification:
      'All attachments are attested STANDARD or have a verified redacted copy (E01)',
    submitCta: 'Submit expense for approval',
    resubmitCta: 'Resubmit for approval',
    submittingCta: 'Submitting...',
    submitSuccess: 'Expense submitted for approval.',
    unsavedChangesBadge: 'Unsaved changes',
    saveBeforeSubmitWarning:
      'You have unsaved changes in details or lines. Save them before submitting.',
    reloadLatestCta: 'Reload latest version',
    confirmDeletePrompt: 'Are you sure you want to permanently delete this draft?',
    confirmDeleteCta: 'Confirm delete',
    cancelCta: 'Cancel',
    fillDemoIbanCta: 'Fill fictional demo IBAN',
    maxLinesReached: 'Maximum limit of 100 lines per expense reached.',
    timelineTitle: 'Approval progress',
    timelineSubmitted: 'Submitted',
    timelineApproved: 'Approved',
    timelineVerified: 'Verified',
    timelinePaid: 'Paid',
    clientValidation: {
      branchRequired: 'Select one of the branches authorized for your VOLUNTAR role.',
      invalidDate: 'Document date must be a valid calendar date (YYYY-MM-DD).',
      ibanMaskedRejected:
        'A masked placeholder (e.g. RO00 **** 1234) cannot be submitted as a new IBAN.',
      ibanRealRejected:
        'Only clearly synthetic demo IBANs with the TEST marker (e.g. RO00TEST0000000000001234) are accepted.',
      ibanEmpty: 'Enter the new synthetic IBAN or choose Keep / Clear.',
      moneyEmpty: 'Enter an amount in RON (e.g. 45.50).',
      moneyInvalid: 'Invalid amount format. Use digits with at most 2 decimals (e.g. 45.50).',
      moneyTooManyDecimals: 'At most 2 decimal places (integer bani) are allowed.',
      moneyNotPositive: 'Amount must be strictly greater than 0.00 RON.',
      moneyOverflow: 'Amount exceeds the maximum technical limit per line.',
    },
  },
  attachment: {
    sectionTitle: 'Line supporting documents',
    fileInputLabel: 'Upload receipt / invoice (JPG, PNG, PDF, max 10 MB)',
    fileRequirements: 'Allowed formats: JPEG, PNG, or PDF (max 10 MB). SVG/HTML are blocked.',
    confirmNoSensitiveLabel:
      'I explicitly confirm this document does NOT contain sensitive personal data (national ID, full home address, third-party IBANs) — attests STANDARD',
    markSensitiveLabel:
      'This document contains sensitive personal data (restrict to Finance until redacted — RESTRICTED_SENSITIVE)',
    previewWillBeLabel: 'Server-derived classification:',
    uploadCta: 'Upload document',
    uploadingCta: 'Uploading...',
    removeCta: 'Remove',
    emptyList: 'No documents uploaded for this line yet.',
    downloadLink: 'Download',
    invalidFileType: 'Unsupported file type. Upload JPEG, PNG, or PDF only.',
    fileTooLarge: 'File exceeds the 10 MB upload limit.',
    fileEmpty: 'The selected file is empty.',
    chooseFileFirst: 'Select a file before uploading.',
    mutuallyExclusiveError:
      'You cannot check both "no sensitive data" and "contains sensitive data" at the same time.',
    selectedFileLabel: 'Selected file:',
  },
  errors: {
    [ERROR_CODES.VALIDATION_ERROR]:
      'The submitted input is invalid. Please check highlighted fields.',
    [ERROR_CODES.INVALID_QUERY]: 'Invalid filter parameters.',
    [ERROR_CODES.IBAN_EMPTY]: 'IBAN cannot be empty. Choose Clear IBAN or Keep existing.',
    [ERROR_CODES.IBAN_MASKED_PLACEHOLDER_NOT_ACCEPTED]:
      'A masked IBAN placeholder cannot be saved as a new IBAN.',
    [ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT]:
      'Do not enter IBAN values inside free-text fields.',
    [ERROR_CODES.UNAUTHENTICATED]: 'Your session is missing or expired. Please sign in again.',
    [ERROR_CODES.CSRF_INVALID]: 'CSRF security token is invalid. Please retry.',
    [ERROR_CODES.CSRF_ORIGIN_INVALID]: 'Request origin is not authorized.',
    [ERROR_CODES.SELF_APPROVAL_FORBIDDEN]:
      'You cannot approve, verify, pay, or reject your own expense.',
    [ERROR_CODES.FORBIDDEN]: 'You do not have permission to perform this action.',
    [ERROR_CODES.BRANCH_NOT_ALLOWED]:
      'The selected branch is outside your authorized VOLUNTAR scope.',
    [ERROR_CODES.FEATURE_DISABLED]: 'This optional extension feature is disabled in G0.',
    [ERROR_CODES.RESOURCE_NOT_FOUND]: 'The requested resource was not found or is not accessible.',
    [ERROR_CODES.CONFLICT]:
      'This expense changed concurrently or its current status blocks the action. Reload to refresh.',
    [ERROR_CODES.ATTACHMENT_REVIEW_REQUIRED]:
      'Unclassified or restricted attachments require review before approval.',
    [ERROR_CODES.FINAL_DOCUMENT_NOT_GENERATED]: 'Final PDF document has not been generated yet.',
    [ERROR_CODES.ADVANCE_ALREADY_LINKED]: 'Advance is already linked.',
    [ERROR_CODES.BUDGET_PERIOD_OVERLAP]: 'Budget period overlaps an existing budget.',
    [ERROR_CODES.PAYLOAD_TOO_LARGE]: 'File exceeds the maximum allowed upload size (10 MB).',
    [ERROR_CODES.UNSUPPORTED_MEDIA_TYPE]:
      'Unsupported file format rejected by server. Only valid JPEG, PNG, and PDF files are allowed.',
    [ERROR_CODES.EXPENSE_INCOMPLETE]:
      'Expense is incomplete for submission. Check project, IBAN, lines, and attachments.',
    [ERROR_CODES.INTERNAL_ERROR]: 'An unexpected server error occurred.',
    NETWORK_ERROR: 'Network error. Check your local connection and try again.',
    BACKEND_NOT_READY:
      'Expense backend endpoints are not mounted on this server yet (parallel integration #8/#9/#10).',
  },
};

export const VOLUNTEER_MESSAGES: Record<SupportedLocale, VolunteerMessages> = {
  ro: RO_MESSAGES,
  en: EN_MESSAGES,
};

export function getVolunteerMessages(locale: SupportedLocale): VolunteerMessages {
  return VOLUNTEER_MESSAGES[locale];
}

export function translateApiErrorCode(
  code: string | undefined,
  locale: SupportedLocale,
  fallbackMessage?: string
): string {
  const dict = VOLUNTEER_MESSAGES[locale].errors as Record<string, string>;
  if (code && dict[code]) {
    return dict[code];
  }
  return fallbackMessage || dict.INTERNAL_ERROR || 'Unexpected error';
}
