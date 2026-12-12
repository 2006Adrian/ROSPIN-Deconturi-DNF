/**
 * Pure domain helpers for Coordinator, Finance & Expense Detail UI (#14 / G0-09).
 *
 * Security & privacy invariants:
 * - Zero `@prisma/client` runtime imports.
 * - Integer minor units (`totalMinor`, `amountMinor`) formatted without floating-point division.
 * - AC-3 anti-self-approval evaluated explicitly for UI disablement + explanation.
 * - AC-4 / E07: Full IBAN exposed ONLY in Finance views when server DTO authorizes scoped FINANCIAR.
 * - E01: Unverified `RESTRICTED_SENSITIVE` and `UNCLASSIFIED` attachments NEVER render original
 *   download links for Coordinators (safe placeholder only).
 */

import type { AttachmentDto, ExpenseDto, ViewerSessionDto } from '@/shared/dto/expense-dto';
import { isAttachmentDtoReadyForCoordinatorReview } from '@/shared/privacy/attachment-e01';
import { detectForbiddenIbanInText } from '@/shared/privacy/iban-detector';
import type { StaffLocale } from './staff-i18n';

export type StaffRoleName = ViewerSessionDto['roles'][number]['role'];
export type StaffBranchName = ExpenseDto['branch'];

export interface ExpenseDocumentRevisionDto {
  readonly id: string;
  readonly revision: number;
  readonly kind: 'PRE_PAYMENT' | 'FINAL';
  readonly statusAtGeneration: 'VERIFIED' | 'PAID';
  readonly generatedAt: string;
  readonly templateVersion?: string;
}

export interface ExpenseDocumentRegistryDto {
  readonly id: string;
  readonly expenseId: string;
  readonly documentNumber: string;
  readonly expenseContentVersion: number;
  readonly lifecycleStatus: 'ACTIVE' | 'VOIDED';
  readonly createdAt: string;
  readonly voidedAt: string | null;
  readonly voidReason: string | null;
  readonly revisions: readonly ExpenseDocumentRevisionDto[];
}

export interface StaffActionPermissions {
  readonly isSelfAuthor: boolean;
  readonly isScopedCoordinator: boolean;
  readonly isScopedFinance: boolean;
  readonly hasBlockingAttachmentForApproval: boolean;
  readonly canApprove: boolean;
  readonly canVerify: boolean;
  readonly canPay: boolean;
  readonly canReject: boolean;
}

export interface AttachmentUiAccess {
  readonly mode: 'ORIGINAL_STANDARD' | 'ORIGINAL_FINANCE' | 'VERIFIED_REDACTED' | 'PLACEHOLDER';
  readonly downloadUrl: string | null;
  readonly canFinanceMarkRestricted: boolean;
  readonly canFinanceUploadRedacted: boolean;
}

/**
 * Formats integer minor units (`bani`) into exact localized RON display without floating-point math.
 */
export function formatRonFromMinor(minor: number | null | undefined, locale: StaffLocale): string {
  if (minor === null || minor === undefined || !Number.isInteger(minor)) {
    return locale === 'en' ? '0.00 RON' : '0,00 RON';
  }
  const neg = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  const whole = Math.trunc(abs / 100);
  const cents = String(abs % 100).padStart(2, '0');
  const sep = locale === 'en' ? '.' : ',';
  const groupSep = locale === 'en' ? ',' : '.';
  const wholeGrouped = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, groupSep);
  return `${neg}${wholeGrouped}${sep}${cents} RON`;
}

export function formatDateTime(iso: string | null | undefined, locale: StaffLocale): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'ro-RO', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

export function hasRoleForBranch(
  viewer: ViewerSessionDto | null,
  role: StaffRoleName,
  branch: StaffBranchName
): boolean {
  if (!viewer) return false;
  return viewer.roles.some((r) => r.role === role && (r.branch === null || r.branch === branch));
}

export function hasAnyRole(viewer: ViewerSessionDto | null, role: StaffRoleName): boolean {
  if (!viewer) return false;
  return viewer.roles.some((r) => r.role === role);
}

/**
 * Checks whether an expense has any attachment that blocks Coordinator approval under E01,
 * using the single authoritative shared E01 DTO predicate (`src/shared/privacy/attachment-e01.ts`):
 * - `STANDARD`: allowed.
 * - `UNCLASSIFIED` / `RESTRICTED_SENSITIVE`: allowed ONLY when `hasVerifiedRedaction === true`.
 */
export function hasE01ApprovalBlocker(expense: ExpenseDto): boolean {
  const lines = expense.lines ?? [];
  return lines.some((line) =>
    (line.attachments ?? []).some((att) => !isAttachmentDtoReadyForCoordinatorReview(att))
  );
}

export interface StaffLoadErrorStateAction {
  readonly clearViewer: boolean;
  readonly clearLoadedData: boolean;
}

/**
 * State-hygiene policy for Staff loaders (`ExpenseDetailView`, `CoordinatorInboxView`, `FinanceWorkspaceView`):
 * - `401`: session missing/expired -> clear BOTH viewer and loaded expense/document state.
 * - `403` / `404`: authorization revoked or resource out-of-scope -> clear loaded expense/document state
 *   so previously loaded sensitive data never remains visible after refresh.
 * - Transient/other failures -> preserve existing state and show error banner.
 */
export function resolveStaffLoadErrorState(status: number | null): StaffLoadErrorStateAction {
  if (status === 401) {
    return { clearViewer: true, clearLoadedData: true };
  }
  if (status === 403 || status === 404) {
    return { clearViewer: false, clearLoadedData: true };
  }
  return { clearViewer: false, clearLoadedData: false };
}

/**
 * Evaluates UI permissions for Coordinator / Finance actions while strictly surfacing AC-3.
 * Server-side enforcement in `WorkflowService` (#9) remains the authoritative boundary.
 */
export function evaluateStaffActions(
  viewer: ViewerSessionDto | null,
  expense: ExpenseDto
): StaffActionPermissions {
  const isSelfAuthor = Boolean(viewer && viewer.id === expense.authorId);
  const isScopedCoordinator = hasRoleForBranch(viewer, 'COORDONATOR_FILIALA', expense.branch);
  const isScopedFinance = hasRoleForBranch(viewer, 'FINANCIAR', expense.branch);
  const hasBlockingAttachmentForApproval = hasE01ApprovalBlocker(expense);

  const canApprove =
    !isSelfAuthor &&
    isScopedCoordinator &&
    expense.status === 'SUBMITTED' &&
    !hasBlockingAttachmentForApproval;

  const canVerify = !isSelfAuthor && isScopedFinance && expense.status === 'APPROVED';

  const canPay = !isSelfAuthor && isScopedFinance && expense.status === 'VERIFIED';

  const canReject =
    !isSelfAuthor &&
    ((isScopedCoordinator && expense.status === 'SUBMITTED') ||
      (isScopedFinance && (expense.status === 'APPROVED' || expense.status === 'VERIFIED')));

  return {
    isSelfAuthor,
    isScopedCoordinator,
    isScopedFinance,
    hasBlockingAttachmentForApproval,
    canApprove,
    canVerify,
    canPay,
    canReject,
  };
}

/**
 * [PDF] AC-4 & [DECISION] E07:
 * Full IBAN is rendered ONLY in Finance-authorized contexts when the server DTO included `iban`.
 * Coordinator inbox MUST ALWAYS pass `allowFullIban = false` so Coordinator HTML never prints full IBAN.
 */
export function canViewFullIbanInUi(
  viewer: ViewerSessionDto | null,
  expense: ExpenseDto,
  allowFullIbanInThisView: boolean
): boolean {
  if (!allowFullIbanInThisView) return false;
  if (!hasRoleForBranch(viewer, 'FINANCIAR', expense.branch)) return false;
  return typeof expense.iban === 'string' && expense.iban.trim().length > 0;
}

/**
 * [DECISION] E01 attachment presentation boundary:
 * - `STANDARD` -> authorized download for Coordinator, Author, and Finance.
 * - `RESTRICTED_SENSITIVE` / `UNCLASSIFIED`:
 *   - Scoped Finance -> original download + E01 governance actions.
 *   - Non-Finance (Coordinator/Author) -> verified redacted copy if `hasVerifiedRedaction`,
 *     otherwise `PLACEHOLDER` with `downloadUrl: null` (NEVER exposes restricted original link).
 */
export function getAttachmentUiAccess(
  attachment: AttachmentDto,
  isScopedFinance: boolean
): AttachmentUiAccess {
  if (isScopedFinance) {
    return {
      mode: attachment.sensitivityStatus === 'STANDARD' ? 'ORIGINAL_STANDARD' : 'ORIGINAL_FINANCE',
      downloadUrl: attachment.downloadUrl,
      canFinanceMarkRestricted: attachment.sensitivityStatus !== 'RESTRICTED_SENSITIVE',
      canFinanceUploadRedacted: attachment.sensitivityStatus === 'RESTRICTED_SENSITIVE',
    };
  }

  if (attachment.autoRedactionStatus === 'FAILED' && !attachment.hasVerifiedRedaction) {
    return {
      mode: 'PLACEHOLDER',
      downloadUrl: null,
      canFinanceMarkRestricted: false,
      canFinanceUploadRedacted: false,
    };
  }

  if (attachment.sensitivityStatus === 'STANDARD') {
    return {
      mode: 'ORIGINAL_STANDARD',
      downloadUrl: attachment.downloadUrl,
      canFinanceMarkRestricted: false,
      canFinanceUploadRedacted: false,
    };
  }

  if (attachment.hasVerifiedRedaction) {
    return {
      mode: 'VERIFIED_REDACTED',
      downloadUrl: `${attachment.downloadUrl}?variant=redacted`,
      canFinanceMarkRestricted: false,
      canFinanceUploadRedacted: false,
    };
  }

  return {
    mode: 'PLACEHOLDER',
    downloadUrl: null,
    canFinanceMarkRestricted: false,
    canFinanceUploadRedacted: false,
  };
}

export interface RejectReasonValidation {
  readonly valid: boolean;
  readonly errorKey: 'TOO_SHORT' | 'IBAN_FORBIDDEN' | null;
}

export function validateRejectReasonClient(reason: string): RejectReasonValidation {
  const trimmed = reason.trim();
  if (trimmed.length < 5) {
    return { valid: false, errorKey: 'TOO_SHORT' };
  }
  if (detectForbiddenIbanInText(trimmed, 'reason').detected) {
    return { valid: false, errorKey: 'IBAN_FORBIDDEN' };
  }
  return { valid: true, errorKey: null };
}

export function buildCsvExportUrl(params: {
  readonly project: string;
  readonly month: string;
}): string {
  const search = new URLSearchParams();
  if (params.project.trim()) {
    search.set('project', params.project.trim());
  }
  if (params.month.trim()) {
    search.set('month', params.month.trim());
  }
  return `/api/reports/export?${search.toString()}`;
}

export function getDefaultExportMonth(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Bucharest',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(now);
  const year = parts.find((p) => p.type === 'year')?.value ?? String(now.getUTCFullYear());
  const month =
    parts.find((p) => p.type === 'month')?.value ?? String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

export function sumExpenseTotalsMinor(expenses: readonly ExpenseDto[]): number {
  let sum = 0;
  for (const exp of expenses) {
    if (Number.isInteger(exp.totalMinor) && exp.totalMinor > 0) {
      sum += exp.totalMinor;
    }
  }
  return sum;
}
