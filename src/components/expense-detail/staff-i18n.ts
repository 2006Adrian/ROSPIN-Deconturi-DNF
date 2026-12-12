/**
 * RO (default) & EN localization dictionaries for Staff UI (#14 / G0-09).
 * 100% key parity enforced by unit tests (`staff-domain-and-i18n.test.ts`).
 */

import { ERROR_CODES, type ErrorCode } from '@/shared/contracts/errors';

export type StaffLocale = 'ro' | 'en';

export function normalizeStaffLocale(raw: string | undefined): StaffLocale {
  return raw?.toLowerCase() === 'en' ? 'en' : 'ro';
}

export interface StaffMessages {
  readonly common: {
    readonly skipToContent: string;
    readonly appTitle: string;
    readonly moduleTag: string;
    readonly demoNotice: string;
    readonly navVolunteer: string;
    readonly navCoordinator: string;
    readonly navFinance: string;
    readonly navSwitchUser: string;
    readonly logout: string;
    readonly loggingOut: string;
    readonly switchLocaleLabel: string;
    readonly loading: string;
    readonly refresh: string;
    readonly reloadExpense: string;
    readonly viewDetails: string;
    readonly backToInbox: string;
    readonly unauthenticatedTitle: string;
    readonly unauthenticatedHint: string;
    readonly goToLogin: string;
    readonly unauthorizedTitle: string;
    readonly unauthorizedHint: string;
    readonly allStatuses: string;
    readonly allProjects: string;
    readonly projectLabel: string;
    readonly branchLabel: string;
    readonly authorLabel: string;
    readonly totalLabel: string;
    readonly versionLabel: string;
    readonly submittedAtLabel: string;
    readonly ibanLabel: string;
    readonly ibanMaskedHint: string;
    readonly ibanFullFinanceBadge: string;
    readonly noIban: string;
    readonly searchPlaceholder: string;
    readonly linesCount: string;
    readonly notSet: string;
    readonly pendingAction: string;
  };
  readonly statuses: {
    readonly DRAFT: string;
    readonly SUBMITTED: string;
    readonly APPROVED: string;
    readonly VERIFIED: string;
    readonly PAID: string;
    readonly REJECTED: string;
  };
  readonly sensitivity: {
    readonly STANDARD: string;
    readonly RESTRICTED_SENSITIVE: string;
    readonly UNCLASSIFIED: string;
    readonly verifiedRedacted: string;
  };
  readonly docTypes: {
    readonly FISCAL_RECEIPT: string;
    readonly INVOICE: string;
    readonly RECEIPT: string;
  };
  readonly coordinator: {
    readonly title: string;
    readonly subtitle: string;
    readonly tabSubmitted: string;
    readonly tabApproved: string;
    readonly tabRejected: string;
    readonly tabAll: string;
    readonly kpiPending: string;
    readonly kpiPendingTotal: string;
    readonly kpiApproved: string;
    readonly kpiSelfAuthored: string;
    readonly approveBtn: string;
    readonly rejectBtn: string;
    readonly selfApprovalNotice: string;
    readonly attachmentBlockedNotice: string;
    readonly emptyQueue: string;
    readonly approveSuccess: string;
    readonly rejectSuccess: string;
  };
  readonly finance: {
    readonly title: string;
    readonly subtitle: string;
    readonly tabToVerify: string;
    readonly tabToPay: string;
    readonly tabPaid: string;
    readonly tabAll: string;
    readonly kpiToVerify: string;
    readonly kpiToPay: string;
    readonly kpiPayableTotal: string;
    readonly kpiPaidCount: string;
    readonly verifyBtn: string;
    readonly payBtn: string;
    readonly payConfirmPrompt: string;
    readonly payConfirmBtn: string;
    readonly cancelBtn: string;
    readonly rejectBtn: string;
    readonly selfActionNotice: string;
    readonly emptyQueue: string;
    readonly verifySuccess: string;
    readonly paySuccess: string;
    readonly rejectSuccess: string;
    readonly csvTitle: string;
    readonly csvSubtitle: string;
    readonly csvMonthLabel: string;
    readonly csvDownloadBtn: string;
    readonly csvNote: string;
    readonly e01Title: string;
    readonly e01ViewOriginal: string;
    readonly e01MarkRestricted: string;
    readonly e01UploadRedacted: string;
    readonly e01SelectRedactedFile: string;
    readonly e01SuccessRestricted: string;
    readonly e01SuccessRedacted: string;
  };
  readonly pdf: {
    readonly title: string;
    readonly provisionalNotice: string;
    readonly generatePrePaymentBtn: string;
    readonly generateFinalBtn: string;
    readonly downloadFullBtn: string;
    readonly downloadRedactedBtn: string;
    readonly downloadVoidedBtn: string;
    readonly colNumber: string;
    readonly colRevision: string;
    readonly colKind: string;
    readonly colStatus: string;
    readonly colGeneratedAt: string;
    readonly colActions: string;
    readonly kindPrePayment: string;
    readonly kindFinal: string;
    readonly lifecycleActive: string;
    readonly lifecycleVoided: string;
    readonly emptyRegistry: string;
    readonly finalNotGeneratedHint: string;
    readonly generateSuccess: string;
    readonly unavailableBeforeVerified: string;
  };
  readonly rejectModal: {
    readonly title: string;
    readonly description: string;
    readonly reasonLabel: string;
    readonly reasonPlaceholder: string;
    readonly reasonTooShort: string;
    readonly ibanWarning: string;
    readonly confirmBtn: string;
    readonly cancelBtn: string;
  };
  readonly detail: {
    readonly titlePrefix: string;
    readonly timelineTitle: string;
    readonly linesTitle: string;
    readonly attachmentsTitle: string;
    readonly rejectionBannerTitle: string;
    readonly coordinatorPlaceholder: string;
    readonly downloadAttachment: string;
    readonly downloadRedactedCopy: string;
    readonly staleConflictBanner: string;
    readonly colDate: string;
    readonly colSupplier: string;
    readonly colDocType: string;
    readonly colDocNumber: string;
    readonly colAmount: string;
    readonly noLines: string;
    readonly noAttachments: string;
  };
  readonly errors: Record<ErrorCode, string> & { readonly NETWORK_ERROR: string };
}

const RO_MESSAGES: StaffMessages = {
  common: {
    skipToContent: 'Sari la conținutul principal',
    appTitle: 'ROSPIN Deconturi',
    moduleTag: 'Modulul 3 · Platformă Internă (Demo)',
    demoNotice:
      'Mediu demo local cu date fictive. Fără transferuri bancare reale, fără IBAN-uri reale și fără integrare externă.',
    navVolunteer: 'Voluntar',
    navCoordinator: 'Coordonator',
    navFinance: 'Financiar',
    navSwitchUser: 'Schimbă utilizator',
    logout: 'Deconectare',
    loggingOut: 'Se deconectează...',
    switchLocaleLabel: 'EN',
    loading: 'Se încarcă datele...',
    refresh: 'Reîmprospătează',
    reloadExpense: 'Reîncarcă versiunea curentă',
    viewDetails: 'Vezi detalii',
    backToInbox: 'Înapoi la coadă',
    unauthenticatedTitle: 'Autentificare necesară',
    unauthenticatedHint:
      'Alege un utilizator demo din pagina „Intră ca...” pentru a accesa cozile de coordonare sau financiar.',
    goToLogin: 'Mergi la „Intră ca...”',
    unauthorizedTitle: 'Acces restricționat',
    unauthorizedHint:
      'Rolul curent nu are permisiunea de a accesa această secțiune. Schimbă utilizatorul demo pentru rolul necesar.',
    allStatuses: 'Toate stările',
    allProjects: 'Toate proiectele',
    projectLabel: 'Proiect',
    branchLabel: 'Filială',
    authorLabel: 'Autor',
    totalLabel: 'Total (server)',
    versionLabel: 'Versiune',
    submittedAtLabel: 'Depus la',
    ibanLabel: 'IBAN rambursare',
    ibanMaskedHint: 'Mascat (doar FINANCIAR autorizat vede IBAN-ul complet)',
    ibanFullFinanceBadge: 'IBAN complet (FINANCIAR în scope)',
    noIban: 'Necompletat',
    searchPlaceholder: 'Caută după ID, autor sau proiect...',
    linesCount: 'linii',
    notSet: '—',
    pendingAction: 'Se procesează...',
  },
  statuses: {
    DRAFT: 'Ciornă',
    SUBMITTED: 'Depus',
    APPROVED: 'Aprobat',
    VERIFIED: 'Verificat',
    PAID: 'Plătit',
    REJECTED: 'Respins',
  },
  sensitivity: {
    STANDARD: 'Standard',
    RESTRICTED_SENSITIVE: 'Restricționat (sensibil)',
    UNCLASSIFIED: 'Neclasificat',
    verifiedRedacted: 'Copie redactată verificată',
  },
  docTypes: {
    FISCAL_RECEIPT: 'Bon fiscal',
    INVOICE: 'Factură',
    RECEIPT: 'Chitanță',
  },
  coordinator: {
    title: 'Inbox Coordonator Filială',
    subtitle:
      'Revizuiește și aprobă deconturile depuse din filiala ta autorizată. IBAN-ul rămâne mascat conform AC-4.',
    tabSubmitted: 'De aprobat',
    tabApproved: 'Aprobate',
    tabRejected: 'Respinse',
    tabAll: 'Toate',
    kpiPending: 'În așteptare aprobare',
    kpiPendingTotal: 'Total în așteptare',
    kpiApproved: 'Aprobate în scope',
    kpiSelfAuthored: 'Deconturi proprii (blocate AC-3)',
    approveBtn: 'Aprobă decontul',
    rejectBtn: 'Respinge',
    selfApprovalNotice:
      'Autoaprobarea este interzisă (AC-3): ești autorul acestui decont, deci un alt coordonator trebuie să îl aprobe.',
    attachmentBlockedNotice:
      'Aprobarea necesită revizuire financiară (E01): cel puțin un atașament este neclasificat sau restricționat fără copie redactată verificată.',
    emptyQueue: 'Nu există deconturi în această coadă pentru filtrele selectate.',
    approveSuccess: 'Decontul a fost aprobat și trimis către Financiar.',
    rejectSuccess: 'Decontul a fost respins și returnat voluntarului.',
  },
  finance: {
    title: 'Consolă Financiar',
    subtitle:
      'Verifică documentele justificative, înregistrează plățile (demo manual), emite PDF-uri numerotate și exportă CSV lunar.',
    tabToVerify: 'De verificat',
    tabToPay: 'De plătit',
    tabPaid: 'Plătite',
    tabAll: 'Toate',
    kpiToVerify: 'De verificat (APPROVED)',
    kpiToPay: 'De plătit (VERIFIED)',
    kpiPayableTotal: 'Total de plătit',
    kpiPaidCount: 'Plătite (PAID)',
    verifyBtn: 'Marchează verificat',
    payBtn: 'Înregistrează plata',
    payConfirmPrompt:
      'Confirmă înregistrarea manuală a plății (fără transfer bancar real). Starea PAID este terminală.',
    payConfirmBtn: 'Confirmă PAID',
    cancelBtn: 'Anulează',
    rejectBtn: 'Respinge',
    selfActionNotice: 'Interdicție AC-3: nu îți poți verifica, plăti sau respinge propriul decont.',
    emptyQueue: 'Nu există deconturi în această coadă financiară.',
    verifySuccess: 'Decontul a fost verificat. Poți genera acum PDF-ul PRE_PAYMENT.',
    paySuccess: 'Decontul a fost marcat ca PAID. Poți genera PDF-ul FINAL.',
    rejectSuccess: 'Decontul a fost respins. Eventualele PDF-uri active au fost marcate VOIDED.',
    csvTitle: 'Export contabil lunar (CSV)',
    csvSubtitle:
      'Exportă deconturile PAID filtrate după proiect și lună (Europe/Bucharest, fără coloană IBAN, protecție formula-injection).',
    csvMonthLabel: 'Lună (YYYY-MM)',
    csvDownloadBtn: 'Descarcă export CSV',
    csvNote: 'Exportul este auditat server-side și restricționat strict rolului FINANCIAR.',
    e01Title: 'Guvernanță atașamente sensibile (E01)',
    e01ViewOriginal: 'Descarcă original (FINANCIAR)',
    e01MarkRestricted: 'Marchează RESTRICTED_SENSITIVE',
    e01UploadRedacted: 'Încarcă și verifică copie redactată',
    e01SelectRedactedFile: 'Selectează copie redactată (PNG/JPG/PDF)',
    e01SuccessRestricted: 'Atașamentul a fost clasificat ca RESTRICTED_SENSITIVE.',
    e01SuccessRedacted: 'Copia redactată a fost încărcată și verificată.',
  },
  pdf: {
    title: 'Registru PDF „Decont de cheltuieli” (E05)',
    provisionalNotice:
      'Layout provizoriu până la confirmarea modelului oficial ROSPIN (BP-01). Re-descărcarea returnează exact fișierul arhivat fără renumerotare.',
    generatePrePaymentBtn: 'Generează PDF PRE_PAYMENT',
    generateFinalBtn: 'Generează PDF FINAL',
    downloadFullBtn: 'Descarcă PDF complet (FINANCIAR)',
    downloadRedactedBtn: 'Descarcă PDF mascat',
    downloadVoidedBtn: 'Descarcă arhivă VOIDED',
    colNumber: 'Număr document',
    colRevision: 'Revizie',
    colKind: 'Tip',
    colStatus: 'Stare registru',
    colGeneratedAt: 'Generat la',
    colActions: 'Acțiuni',
    kindPrePayment: 'PRE_PAYMENT',
    kindFinal: 'FINAL',
    lifecycleActive: 'ACTIV',
    lifecycleVoided: 'VOIDED (Anulat)',
    emptyRegistry: 'Nu a fost generat încă niciun PDF numerotat pentru acest decont.',
    finalNotGeneratedHint:
      'Decontul este PAID, dar revizia FINAL nu a fost generată încă (409 FINAL_DOCUMENT_NOT_GENERATED).',
    generateSuccess: 'PDF-ul numerotat a fost generat și arhivat în PostgreSQL.',
    unavailableBeforeVerified: 'Generarea PDF este disponibilă în stările VERIFIED și PAID.',
  },
  rejectModal: {
    title: 'Respinge decontul',
    description:
      'Introdu motivul respingerii. Voluntarul va vedea acest mesaj și va putea corecta și retrimite decontul.',
    reasonLabel: 'Motiv respingere (obligatoriu, min. 5 caractere)',
    reasonPlaceholder: 'Ex: Lipsește numărul facturii pe linia 2 sau bonul nu este lizibil.',
    reasonTooShort: 'Motivul respingerii trebuie să conțină cel puțin 5 caractere.',
    ibanWarning:
      'Nu introduce IBAN-uri în câmpul de motiv; serverul blochează datele bancare în câmpuri text (E06).',
    confirmBtn: 'Confirmă respingerea',
    cancelBtn: 'Anulează',
  },
  detail: {
    titlePrefix: 'Decont',
    timelineTitle: 'Stadiu și traseu de aprobare',
    linesTitle: 'Linii de cheltuială',
    attachmentsTitle: 'Documente justificative',
    rejectionBannerTitle: 'Motivul ultimei respingeri',
    coordinatorPlaceholder:
      'Document restricționat sau neclasificat (E01) — previzualizarea este blocată până la verificarea copiei redactate de Financiar.',
    downloadAttachment: 'Descarcă justificativ',
    downloadRedactedCopy: 'Descarcă copie redactată verificată',
    staleConflictBanner:
      'Versiunea acestui decont s-a modificat între timp (409 Conflict). Reîncarcă datele înainte de a continua.',
    colDate: 'Dată',
    colSupplier: 'Furnizor',
    colDocType: 'Tip document',
    colDocNumber: 'Număr',
    colAmount: 'Sumă',
    noLines: 'Nu există linii de cheltuială înregistrate.',
    noAttachments: 'Niciun atașament pe această linie.',
  },
  errors: {
    [ERROR_CODES.VALIDATION_ERROR]: 'Datele trimise sunt invalide. Verifică câmpurile completate.',
    [ERROR_CODES.INVALID_QUERY]: 'Parametrii de filtrare sunt invalizi.',
    [ERROR_CODES.IBAN_EMPTY]: 'IBAN-ul nu poate fi gol.',
    [ERROR_CODES.IBAN_MASKED_PLACEHOLDER_NOT_ACCEPTED]:
      'Placeholder-ul mascat al IBAN-ului nu poate fi salvat ca valoare nouă.',
    [ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT]:
      'Textul conține un IBAN sau date bancare interzise în câmpuri libere (E06). Elimină datele bancare din motiv.',
    [ERROR_CODES.UNAUTHENTICATED]: 'Sesiunea a expirat. Autentifică-te din nou.',
    [ERROR_CODES.CSRF_INVALID]:
      'Tokenul CSRF este invalid sau expirat. Reîncearcă acțiunea sau reîncarcă pagina.',
    [ERROR_CODES.CSRF_ORIGIN_INVALID]: 'Originea cererii nu este permisă.',
    [ERROR_CODES.SELF_APPROVAL_FORBIDDEN]:
      'Autoaprobarea este strict interzisă (AC-3): nu poți aproba, verifica, plăti sau respinge propriul decont.',
    [ERROR_CODES.FORBIDDEN]: 'Nu ai permisiunile necesare pentru această acțiune.',
    [ERROR_CODES.BRANCH_NOT_ALLOWED]: 'Filiala nu se află în scope-ul autorizat.',
    [ERROR_CODES.FEATURE_DISABLED]: 'Această funcționalitate este dezactivată în profilul curent.',
    [ERROR_CODES.RESOURCE_NOT_FOUND]: 'Decontul sau resursa solicitată nu există în scope-ul tău.',
    [ERROR_CODES.CONFLICT]:
      'Conflict de versiune sau stare (409). Decontul a fost actualizat între timp — reîncarcă datele.',
    [ERROR_CODES.ATTACHMENT_REVIEW_REQUIRED]:
      'Aprobarea este blocată (E01): atașamentele neclasificate sau sensibile necesită verificare/copie redactată din partea Financiarului.',
    [ERROR_CODES.FINAL_DOCUMENT_NOT_GENERATED]:
      'Documentul FINAL pentru acest decont plătit nu a fost generat încă (E05).',
    [ERROR_CODES.ADVANCE_ALREADY_LINKED]: 'Avansul este deja asociat unui alt decont activ.',
    [ERROR_CODES.BUDGET_PERIOD_OVERLAP]: 'Perioada bugetară se suprapune cu una existentă.',
    [ERROR_CODES.PAYLOAD_TOO_LARGE]: 'Fișierul depășește dimensiunea maximă permisă.',
    [ERROR_CODES.UNSUPPORTED_MEDIA_TYPE]:
      'Tip de fișier neacceptat. Sunt permise doar JPG, PNG și PDF.',
    [ERROR_CODES.EXPENSE_INCOMPLETE]: 'Decontul este incomplet pentru această acțiune.',
    [ERROR_CODES.INTERNAL_ERROR]: 'A apărut o eroare neașteptată pe server.',
    NETWORK_ERROR: 'Nu s-a putut contacta serverul. Verifică conexiunea locală și reîncearcă.',
  },
};

const EN_MESSAGES: StaffMessages = {
  common: {
    skipToContent: 'Skip to main content',
    appTitle: 'ROSPIN Expenses',
    moduleTag: 'Module 3 · Internal Platform (Demo)',
    demoNotice:
      'Local demo environment with fictional data only. No real bank transfers, real IBANs, or external integrations.',
    navVolunteer: 'Volunteer',
    navCoordinator: 'Coordinator',
    navFinance: 'Finance',
    navSwitchUser: 'Switch user',
    logout: 'Sign out',
    loggingOut: 'Signing out...',
    switchLocaleLabel: 'RO',
    loading: 'Loading data...',
    refresh: 'Refresh',
    reloadExpense: 'Reload current version',
    viewDetails: 'View details',
    backToInbox: 'Back to queue',
    unauthenticatedTitle: 'Sign in required',
    unauthenticatedHint:
      'Choose a demo user on the "Sign in as..." page to open the Coordinator or Finance queues.',
    goToLogin: 'Go to "Sign in as..."',
    unauthorizedTitle: 'Access restricted',
    unauthorizedHint:
      'Your current role cannot access this workspace. Switch demo user to the required role.',
    allStatuses: 'All statuses',
    allProjects: 'All projects',
    projectLabel: 'Project',
    branchLabel: 'Branch',
    authorLabel: 'Author',
    totalLabel: 'Total (server)',
    versionLabel: 'Version',
    submittedAtLabel: 'Submitted at',
    ibanLabel: 'Reimbursement IBAN',
    ibanMaskedHint: 'Masked (only authorized FINANCE sees full IBAN)',
    ibanFullFinanceBadge: 'Full IBAN (scoped FINANCE)',
    noIban: 'Not set',
    searchPlaceholder: 'Search by ID, author, or project...',
    linesCount: 'lines',
    notSet: '—',
    pendingAction: 'Working...',
  },
  statuses: {
    DRAFT: 'Draft',
    SUBMITTED: 'Submitted',
    APPROVED: 'Approved',
    VERIFIED: 'Verified',
    PAID: 'Paid',
    REJECTED: 'Rejected',
  },
  sensitivity: {
    STANDARD: 'Standard',
    RESTRICTED_SENSITIVE: 'Restricted (sensitive)',
    UNCLASSIFIED: 'Unclassified',
    verifiedRedacted: 'Verified redacted copy',
  },
  docTypes: {
    FISCAL_RECEIPT: 'Fiscal receipt',
    INVOICE: 'Invoice',
    RECEIPT: 'Receipt',
  },
  coordinator: {
    title: 'Branch Coordinator Inbox',
    subtitle:
      'Review and approve submitted expenses in your authorized branch scope. IBAN stays masked per AC-4.',
    tabSubmitted: 'To approve',
    tabApproved: 'Approved',
    tabRejected: 'Rejected',
    tabAll: 'All',
    kpiPending: 'Pending approval',
    kpiPendingTotal: 'Pending total',
    kpiApproved: 'Approved in scope',
    kpiSelfAuthored: 'Own expenses (AC-3 locked)',
    approveBtn: 'Approve expense',
    rejectBtn: 'Reject',
    selfApprovalNotice:
      'Self-approval is forbidden (AC-3): you authored this expense, so another coordinator must approve it.',
    attachmentBlockedNotice:
      'Approval requires Finance review (E01): at least one attachment is unclassified or restricted without a verified redacted copy.',
    emptyQueue: 'No expenses in this queue match the current filters.',
    approveSuccess: 'Expense approved and forwarded to Finance.',
    rejectSuccess: 'Expense rejected and returned to the volunteer.',
  },
  finance: {
    title: 'Finance Console',
    subtitle:
      'Verify supporting documents, record manual demo payments, generate numbered PDFs, and export monthly CSV.',
    tabToVerify: 'To verify',
    tabToPay: 'To pay',
    tabPaid: 'Paid',
    tabAll: 'All',
    kpiToVerify: 'To verify (APPROVED)',
    kpiToPay: 'To pay (VERIFIED)',
    kpiPayableTotal: 'Payable total',
    kpiPaidCount: 'Paid (PAID)',
    verifyBtn: 'Mark verified',
    payBtn: 'Record payment',
    payConfirmPrompt:
      'Confirm manual demo payment recording (no real bank transfer). PAID is a terminal state.',
    payConfirmBtn: 'Confirm PAID',
    cancelBtn: 'Cancel',
    rejectBtn: 'Reject',
    selfActionNotice: 'AC-3 restriction: you cannot verify, pay, or reject your own expense.',
    emptyQueue: 'No expenses in this finance queue.',
    verifySuccess: 'Expense verified. You can now generate the PRE_PAYMENT PDF.',
    paySuccess: 'Expense marked as PAID. You can now generate the FINAL PDF.',
    rejectSuccess: 'Expense rejected. Any active PDFs have been marked VOIDED.',
    csvTitle: 'Monthly accounting export (CSV)',
    csvSubtitle:
      'Exports PAID expenses filtered by project and month (Europe/Bucharest, IBAN omitted, formula-injection protected).',
    csvMonthLabel: 'Month (YYYY-MM)',
    csvDownloadBtn: 'Download CSV export',
    csvNote: 'Exports are audited server-side and strictly restricted to scoped FINANCE.',
    e01Title: 'Sensitive attachment governance (E01)',
    e01ViewOriginal: 'Download original (FINANCE)',
    e01MarkRestricted: 'Mark RESTRICTED_SENSITIVE',
    e01UploadRedacted: 'Upload & verify redacted copy',
    e01SelectRedactedFile: 'Select redacted copy (PNG/JPG/PDF)',
    e01SuccessRestricted: 'Attachment marked as RESTRICTED_SENSITIVE.',
    e01SuccessRedacted: 'Redacted copy uploaded and verified.',
  },
  pdf: {
    title: 'Numbered PDF Registry (E05)',
    provisionalNotice:
      'Provisional layout pending official ROSPIN template confirmation (BP-01). Re-downloading returns archived bytes without renumbering.',
    generatePrePaymentBtn: 'Generate PRE_PAYMENT PDF',
    generateFinalBtn: 'Generate FINAL PDF',
    downloadFullBtn: 'Download full PDF (FINANCE)',
    downloadRedactedBtn: 'Download redacted PDF',
    downloadVoidedBtn: 'Download VOIDED archive',
    colNumber: 'Document #',
    colRevision: 'Rev.',
    colKind: 'Kind',
    colStatus: 'Lifecycle',
    colGeneratedAt: 'Generated at',
    colActions: 'Actions',
    kindPrePayment: 'PRE_PAYMENT',
    kindFinal: 'FINAL',
    lifecycleActive: 'ACTIVE',
    lifecycleVoided: 'VOIDED',
    emptyRegistry: 'No numbered PDF has been generated for this expense yet.',
    finalNotGeneratedHint:
      'This expense is PAID, but the FINAL revision has not been generated yet (409 FINAL_DOCUMENT_NOT_GENERATED).',
    generateSuccess: 'Numbered PDF generated and archived in PostgreSQL.',
    unavailableBeforeVerified: 'PDF generation is available in VERIFIED and PAID states.',
  },
  rejectModal: {
    title: 'Reject expense',
    description:
      'Provide a clear rejection reason. The volunteer will see this message and can correct and resubmit.',
    reasonLabel: 'Rejection reason (required, min 5 characters)',
    reasonPlaceholder: 'e.g. Missing invoice number on line 2 or unreadable receipt photo.',
    reasonTooShort: 'Rejection reason must be at least 5 characters.',
    ibanWarning:
      'Do not enter IBANs in the reason field; the server blocks bank data in free-text fields (E06).',
    confirmBtn: 'Confirm rejection',
    cancelBtn: 'Cancel',
  },
  detail: {
    titlePrefix: 'Expense',
    timelineTitle: 'Approval status & timeline',
    linesTitle: 'Expense lines',
    attachmentsTitle: 'Supporting documents',
    rejectionBannerTitle: 'Latest rejection reason',
    coordinatorPlaceholder:
      'Restricted or unclassified document (E01) — preview blocked until Finance verifies a redacted copy.',
    downloadAttachment: 'Download attachment',
    downloadRedactedCopy: 'Download verified redacted copy',
    staleConflictBanner:
      'This expense version changed elsewhere (409 Conflict). Reload the latest version before retrying.',
    colDate: 'Date',
    colSupplier: 'Supplier',
    colDocType: 'Document type',
    colDocNumber: 'Number',
    colAmount: 'Amount',
    noLines: 'No expense lines recorded.',
    noAttachments: 'No attachments on this line.',
  },
  errors: {
    [ERROR_CODES.VALIDATION_ERROR]: 'The submitted data is invalid. Check your inputs.',
    [ERROR_CODES.INVALID_QUERY]: 'Invalid filter parameters.',
    [ERROR_CODES.IBAN_EMPTY]: 'IBAN cannot be empty.',
    [ERROR_CODES.IBAN_MASKED_PLACEHOLDER_NOT_ACCEPTED]:
      'A masked IBAN placeholder cannot be saved as a new value.',
    [ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT]:
      'Bank account / IBAN data is forbidden in free-text fields (E06). Remove it from the reason.',
    [ERROR_CODES.UNAUTHENTICATED]: 'Session expired. Please sign in again.',
    [ERROR_CODES.CSRF_INVALID]:
      'Missing or expired CSRF token. Retry the action or refresh the page.',
    [ERROR_CODES.CSRF_ORIGIN_INVALID]: 'Request origin is not permitted.',
    [ERROR_CODES.SELF_APPROVAL_FORBIDDEN]:
      'Self-approval is strictly forbidden (AC-3): you cannot approve, verify, pay, or reject your own expense.',
    [ERROR_CODES.FORBIDDEN]: 'You do not have permission to perform this action.',
    [ERROR_CODES.BRANCH_NOT_ALLOWED]: 'Branch is outside your authorized scope.',
    [ERROR_CODES.FEATURE_DISABLED]: 'This feature is disabled in the current profile.',
    [ERROR_CODES.RESOURCE_NOT_FOUND]:
      'The requested expense or resource was not found in your scope.',
    [ERROR_CODES.CONFLICT]:
      'Version or status conflict (409). The expense changed elsewhere — please reload.',
    [ERROR_CODES.ATTACHMENT_REVIEW_REQUIRED]:
      'Approval blocked (E01): unclassified or restricted attachments require Finance review/redacted copy first.',
    [ERROR_CODES.FINAL_DOCUMENT_NOT_GENERATED]:
      'The FINAL PDF revision has not been generated yet for this PAID expense (E05).',
    [ERROR_CODES.ADVANCE_ALREADY_LINKED]: 'Advance is already linked to another active expense.',
    [ERROR_CODES.BUDGET_PERIOD_OVERLAP]: 'Budget period overlaps with an existing budget.',
    [ERROR_CODES.PAYLOAD_TOO_LARGE]: 'Uploaded file exceeds the maximum allowed size.',
    [ERROR_CODES.UNSUPPORTED_MEDIA_TYPE]:
      'Unsupported file type. Only JPG, PNG, and PDF are allowed.',
    [ERROR_CODES.EXPENSE_INCOMPLETE]: 'Expense is incomplete for this action.',
    [ERROR_CODES.INTERNAL_ERROR]: 'An unexpected server error occurred.',
    NETWORK_ERROR: 'Could not reach the server. Check your local server and retry.',
  },
};

export function getStaffMessages(locale: StaffLocale): StaffMessages {
  return locale === 'en' ? EN_MESSAGES : RO_MESSAGES;
}

export function translateStaffError(
  locale: StaffLocale,
  code: string | undefined,
  fallback?: string
): string {
  const dict = getStaffMessages(locale).errors;
  if (code && code in dict) {
    return dict[code as keyof typeof dict];
  }
  return fallback || dict.INTERNAL_ERROR;
}
