/**
 * RO (default) & EN localization accessors for Staff UI (#14 / #15).
 *
 * Single source of truth: external translation catalogs in `messages/ro.json` and `messages/en.json`
 * ([PDF] p. 3, [V1] §11, #15 / G0-10).
 */

import enCatalog from '../../../messages/en.json';
import roCatalog from '../../../messages/ro.json';
import type { ErrorCode } from '@/shared/contracts/errors';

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
    readonly navAriaLabel: string;
    readonly switchLocaleAriaLabel: string;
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
    readonly switchToVolunteerBtn: string;
    readonly switchToCoordinatorBtn: string;
    readonly switchToFinanceBtn: string;
    readonly switchToAdminBtn: string;
    readonly summaryCoordinatorAriaLabel: string;
    readonly queueStatusTabsAriaLabel: string;
    readonly summaryFinanceAriaLabel: string;
    readonly queueFinanceTabsAriaLabel: string;
  };
  readonly admin: {
    readonly title: string;
    readonly subtitle: string;
    readonly rolesTitle: string;
    readonly rolesSubtitle: string;
    readonly activeRoleBadge: string;
    readonly testAsRoleBtn: string;
    readonly oversightTitle: string;
    readonly oversightReadOnlyNote: string;
    readonly switchToAdminOversightBtn: string;
    readonly notAdminHint: string;
    readonly kpiTotalExpenses: string;
    readonly kpiPendingWorkflow: string;
    readonly kpiPaidCount: string;
    readonly kpiTotalValue: string;
    readonly emptyExpenses: string;
    readonly roleDescriptions: {
      readonly ADMIN: string;
      readonly FINANCIAR: string;
      readonly COORDONATOR_FILIALA: string;
      readonly VOLUNTAR: string;
      readonly RESPONSABIL_VOLUNTARI: string;
      readonly EDITOR_CURS: string;
      readonly EDITOR_STIRI: string;
      readonly STAFF_EVENIMENT: string;
      readonly PARTICIPANT: string;
    };
    readonly adminFinanceBannerTitle: string;
    readonly adminFinanceBannerBody: string;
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
    readonly verifyCurrencyBtn: string;
    readonly verifyCurrencySuccess: string;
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
    readonly colSupplierCui: string;
    readonly colDescription: string;
    readonly colOriginalAmount: string;
    readonly colExchangeRate: string;
    readonly colExchangeRateDate: string;
    readonly colExchangeRateSource: string;
    readonly currencyVerifiedBadge: string;
    readonly currencyPendingBadge: string;
    readonly noLines: string;
    readonly noAttachments: string;
  };
  readonly errors: Record<ErrorCode, string> & { readonly NETWORK_ERROR: string };
}

const STAFF_MESSAGES: Record<StaffLocale, StaffMessages> = {
  ro: roCatalog.staff as StaffMessages,
  en: enCatalog.staff as StaffMessages,
};

export function getStaffMessages(locale: StaffLocale): StaffMessages {
  return STAFF_MESSAGES[locale];
}

export function translateStaffError(
  locale: StaffLocale,
  code: string | undefined,
  fallback?: string
): string {
  const dict = STAFF_MESSAGES[locale].errors;
  if (code && code in dict) {
    return dict[code as keyof typeof dict];
  }
  return fallback || dict.INTERNAL_ERROR;
}
