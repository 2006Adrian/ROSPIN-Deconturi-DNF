/**
 * Structured RO (default) & EN translation accessors for Volunteer UI (#13 / #15).
 *
 * Single source of truth: external translation catalogs in `messages/ro.json` and `messages/en.json`
 * ([PDF] p. 3, [V1] §11, #15 / G0-10). Zero inline UI strings duplicated in TypeScript.
 */

import enCatalog from '../../../messages/en.json';
import roCatalog from '../../../messages/ro.json';
import type { ErrorCode } from '@/shared/contracts/errors';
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
    readonly navCoordinator: string;
    readonly navFinance: string;
    readonly navBudgets: string;
    readonly navAdvances: string;
    readonly navAdmin: string;
    readonly navLogin: string;
    readonly quickRoleLabel: string;
    readonly quickRolePlaceholder: string;
    readonly switchingRole: string;
    readonly navAriaLabel: string;
    readonly switchLanguageAriaLabel: string;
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
    readonly continueAsCoordinator: string;
    readonly continueAsFinance: string;
    readonly continueAsAdmin: string;
    readonly signInAs: string;
    readonly signingIn: string;
    readonly activeNow: string;
    readonly filterAll: string;
    readonly roleGroupFilterAriaLabel: string;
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
    readonly lineCountSingular: string;
    readonly switchToVolunteerBtn: string;
    readonly switchToAdminBtn: string;
    readonly versionLabel: string;
    readonly kpiTotal: string;
    readonly kpiActionNeeded: string;
    readonly kpiInProgress: string;
    readonly kpiPaidTotal: string;
    readonly summaryAriaLabel: string;
    readonly statusFilterAriaLabel: string;
  };
  readonly cuiReminder: {
    readonly title: string;
    readonly orgNameLabel: string;
    readonly orgNameValue: string;
    readonly cuiLabel: string;
    readonly cuiValue: string;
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
    readonly lineSupplierCuiLabel: string;
    readonly lineSupplierCuiPlaceholder: string;
    readonly lineDescriptionLabel: string;
    readonly lineDescriptionPlaceholder: string;
    readonly lineDocTypeLabel: string;
    readonly lineDocNumberLabel: string;
    readonly lineDocNumberPlaceholder: string;
    readonly lineCurrencyLabel: string;
    readonly currencyOptionRon: string;
    readonly currencyOptionEur: string;
    readonly currencyOptionOther: string;
    readonly lineCustomCurrencyLabel: string;
    readonly lineCustomCurrencyPlaceholder: string;
    readonly lineOriginalAmountLabel: string;
    readonly lineOriginalAmountPlaceholder: string;
    readonly lineExchangeRateLabel: string;
    readonly lineExchangeRatePlaceholder: string;
    readonly lineExchangeRateDateLabel: string;
    readonly lineExchangeRateSourceLabel: string;
    readonly lineExchangeRateSourcePlaceholder: string;
    readonly lineRonPreviewLabel: string;
    readonly lineRonPreviewPending: string;
    readonly lineForeignRateHint: string;
    readonly lineRateVerifiedBadge: string;
    readonly lineRatePendingBadge: string;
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
      readonly supplierCuiTooLong: string;
      readonly descriptionTooLong: string;
      readonly currencyCodeInvalid: string;
      readonly exchangeRateEmpty: string;
      readonly exchangeRateInvalid: string;
      readonly exchangeRateTooManyDecimals: string;
      readonly exchangeRateNotPositive: string;
      readonly exchangeRateOverflow: string;
      readonly exchangeRateDateRequired: string;
      readonly exchangeRateSourceRequired: string;
      readonly exchangeRateSourceTooLong: string;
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
    readonly downloadRedactedLink: string;
    readonly restrictedPreviewBlocked: string;
    readonly autoRedactedBadge: string;
    readonly autoRedactedHint: string;
    readonly autoRedactionFailedBadge: string;
    readonly autoRedactionFailedHint: string;
    readonly financeRedactedBadge: string;
    readonly autoOcrUploadHint: string;
  };
  readonly errors: Record<ErrorCode, string> & {
    readonly NETWORK_ERROR: string;
    readonly BACKEND_NOT_READY: string;
  };
}

export const VOLUNTEER_MESSAGES: Record<SupportedLocale, VolunteerMessages> = {
  ro: roCatalog.volunteer as VolunteerMessages,
  en: enCatalog.volunteer as VolunteerMessages,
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
