'use client';

import { RevisionTimeline } from '@/components/operations/ExpenseReadPanels';
import { useOperationsSettings } from '@/components/operations/OperationsSettings';
import { useOperationsRead } from '@/components/operations/useOperationsRead';
import {
  EMPTY_SETTLEMENT_INPUT,
  settlementFigures,
  settlementInputError,
  toSettlementConfirmation,
  type FormError,
  type SettlementInput,
} from '@/components/advances/advance-domain';
import { SettlementBreakdown, SettlementPanel } from '@/components/advances/SettlementPanel';
import { overspendJustificationError } from '@/components/budgets/budget-domain';
import { BudgetImpactPanel } from '@/components/budgets/BudgetImpactPanel';
import { advanceListUrl, type AdvancePage } from '@/lib/client/advances-api';
import type { BudgetImpactDto } from '@/shared/dto/budget-dto';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { formatExchangeRateMicros, formatMinorWithCurrency } from '@/lib/client/money';
import { getVolunteerMessages } from '@/lib/client';
import { useRedirectIfUnauthenticated } from '@/components/shared/auth-redirect';
import { G0_DEMO_PROJECTS } from '@/shared/contracts/projects';
import type { ExpenseDto, ViewerSessionDto } from '@/shared/dto/expense-dto';
import { AttachmentGovernancePanel } from '@/components/finance/AttachmentGovernancePanel';
import { PdfRegistryPanel } from '@/components/finance/PdfRegistryPanel';
import { DuplicateReviewPanel } from '@/components/receipt-review/DuplicateReviewPanel';
import { RejectModal } from './RejectModal';
import { StaffShell } from './StaffShell';
import { ExpenseStatusBadge } from './StatusBadge';
import { defaultStaffApiClient, StaffApiError, type StaffApiClient } from './staff-api';
import {
  canViewFullIbanInUi,
  evaluateStaffActions,
  formatDateTime,
  formatRonFromMinor,
  resolveStaffLoadErrorState,
  type ExpenseDocumentRegistryDto,
} from './staff-domain';
import { getStaffMessages, translateStaffError, type StaffLocale } from './staff-i18n';

export interface ExpenseDetailViewProps {
  readonly locale: StaffLocale;
  readonly expenseId: string;
  readonly initialViewer?: ViewerSessionDto | null;
  readonly initialExpense?: ExpenseDto | null;
  readonly initialDocuments?: readonly ExpenseDocumentRegistryDto[];
  readonly apiClient?: StaffApiClient;
  readonly duplicateReviewsEnabled?: boolean;
}

const ORDERED_LIFECYCLE_STEPS: readonly ExpenseDto['status'][] = [
  'DRAFT',
  'SUBMITTED',
  'APPROVED',
  'VERIFIED',
  'PAID',
];

function getProjectDisplayName(code: string | null, locale: StaffLocale): string | null {
  if (!code) return null;
  const found = G0_DEMO_PROJECTS.find((p) => p.code === code);
  if (!found) return code;
  return locale === 'en' ? found.nameEn : found.nameRo;
}

export function ExpenseDetailView({
  locale,
  expenseId,
  initialViewer,
  initialExpense,
  initialDocuments,
  apiClient = defaultStaffApiClient,
  duplicateReviewsEnabled = false,
}: ExpenseDetailViewProps) {
  const t = getStaffMessages(locale);
  const vt = getVolunteerMessages(locale);
  const [viewer, setViewer] = useState<ViewerSessionDto | null>(initialViewer ?? null);
  const [expense, setExpense] = useState<ExpenseDto | null>(initialExpense ?? null);
  const [documents, setDocuments] = useState<readonly ExpenseDocumentRegistryDto[]>(
    initialDocuments ?? []
  );
  const [loading, setLoading] = useState<boolean>(initialExpense === undefined);
  const [busy, setBusy] = useState(false);
  const [confirmPay, setConfirmPay] = useState(false);
  const [banner, setBanner] = useState<{
    kind: 'ok' | 'error' | 'warn';
    text: string;
    isStaleConflict?: boolean;
  } | null>(null);

  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectError, setRejectError] = useState<string | null>(null);
  const [rejectStale, setRejectStale] = useState(false);

  const [budgetImpact, setBudgetImpact] = useState<BudgetImpactDto | null>(null);
  const [overspendJustification, setOverspendJustification] = useState('');
  const [overspendErrorCode, setOverspendErrorCode] = useState<string | null>(null);
  const [settlementInput, setSettlementInput] = useState<SettlementInput>(EMPTY_SETTLEMENT_INPUT);
  const [settlementError, setSettlementError] = useState<FormError | null>(null);

  useRedirectIfUnauthenticated(locale, initialViewer === undefined && !loading && !viewer);

  const loadExpense = useCallback(async () => {
    setLoading(true);
    setBanner(null);
    try {
      const currentViewer = await apiClient.getSession();
      setViewer(currentViewer);
      if (!currentViewer) {
        setExpense(null);
        setDocuments([]);
        setConfirmPay(false);
        setRejectOpen(false);
        return;
      }
      const fetched = await apiClient.getExpense(expenseId);
      setExpense(fetched);
      if (
        fetched.status === 'VERIFIED' ||
        fetched.status === 'PAID' ||
        fetched.status === 'REJECTED'
      ) {
        const docs = await apiClient.listDocuments(fetched.id);
        setDocuments(docs);
      } else {
        setDocuments([]);
      }
    } catch (err) {
      if (err instanceof StaffApiError) {
        const recovery = resolveStaffLoadErrorState(err.status);
        if (recovery.clearViewer) {
          setViewer(null);
        }
        if (recovery.clearLoadedData) {
          setExpense(null);
          setDocuments([]);
          setConfirmPay(false);
          setRejectOpen(false);
        }
        setBanner({ kind: 'error', text: translateStaffError(locale, err.code, err.message) });
      } else {
        setBanner({ kind: 'error', text: t.errors.NETWORK_ERROR });
      }
    } finally {
      setLoading(false);
    }
  }, [apiClient, expenseId, locale, t.errors.NETWORK_ERROR]);

  useEffect(() => {
    if (initialExpense === undefined) {
      void loadExpense();
    }
  }, [initialExpense, loadExpense]);

  async function runAction(fn: () => Promise<ExpenseDto>, successMsg: string): Promise<void> {
    if (busy) return;
    setBusy(true);
    setBanner(null);
    try {
      const updated = await fn();
      setExpense(updated);
      setConfirmPay(false);
      setOverspendJustification('');
      setOverspendErrorCode(null);
      setSettlementInput(EMPTY_SETTLEMENT_INPUT);
      setSettlementError(null);
      setBanner({ kind: 'ok', text: successMsg });
      if (
        updated.status === 'VERIFIED' ||
        updated.status === 'PAID' ||
        updated.status === 'REJECTED'
      ) {
        const docs = await apiClient.listDocuments(updated.id);
        setDocuments(docs);
      }
    } catch (err) {
      if (err instanceof StaffApiError) {
        if (err.status === 401) {
          setViewer(null);
          setExpense(null);
          setDocuments([]);
          setConfirmPay(false);
          setRejectOpen(false);
        } else if (err.status === 404) {
          setExpense(null);
          setDocuments([]);
          setConfirmPay(false);
          setRejectOpen(false);
        }
        if (
          err.code === 'OVERSPEND_JUSTIFICATION_REQUIRED' ||
          err.code === 'SENSITIVE_DATA_FORBIDDEN_IN_TEXT'
        ) {
          setOverspendErrorCode(err.code);
        }
        setBanner({
          kind: 'error',
          text: translateStaffError(locale, err.code, err.message),
          isStaleConflict: err.status === 409 && err.code === 'CONFLICT',
        });
      } else {
        setBanner({ kind: 'error', text: t.errors.NETWORK_ERROR });
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmReject(reason: string) {
    if (!expense || busy) return;
    setBusy(true);
    setRejectError(null);
    setRejectStale(false);
    try {
      const updated = await apiClient.rejectExpense(expense.id, expense.version, reason);
      setExpense(updated);
      setRejectOpen(false);
      setBanner({ kind: 'ok', text: t.coordinator.rejectSuccess });
      const docs = await apiClient.listDocuments(updated.id);
      setDocuments(docs);
    } catch (err) {
      if (err instanceof StaffApiError) {
        setRejectError(translateStaffError(locale, err.code, err.message));
        setRejectStale(err.status === 409 && err.code === 'CONFLICT');
      } else {
        setRejectError(t.errors.NETWORK_ERROR);
      }
    } finally {
      setBusy(false);
    }
  }

  const {
    enabled: operationsEnabled,
    budgets: budgetsEnabled,
    advances: advancesEnabled,
  } = useOperationsSettings();
  const perms = expense ? evaluateStaffActions(viewer, expense) : null;
  const showFullIban = expense ? canViewFullIbanInUi(viewer, expense, true) : false;
  const currentStepIdx = expense ? ORDERED_LIFECYCLE_STEPS.indexOf(expense.status) : -1;

  const shouldLoadLinkedAdvance = Boolean(
    advancesEnabled &&
      viewer &&
      expense &&
      expense.project &&
      (expense.status === 'SUBMITTED' ||
        expense.status === 'APPROVED' ||
        expense.status === 'VERIFIED' ||
        expense.status === 'PAID')
  );
  const { result: linkedAdvancesResult } = useOperationsRead<AdvancePage>(
    shouldLoadLinkedAdvance && expense?.project
      ? advanceListUrl({ project: expense.project, branch: expense.branch, pageSize: 100 })
      : null,
    expense?.version ?? 0
  );
  const linkedAdvance =
    linkedAdvancesResult?.data?.items.find(
      (adv) => adv.activeSettlement?.expenseId === expense?.id
    ) ?? null;
  const activeIssuedAdvance =
    advancesEnabled && linkedAdvance?.status === 'ISSUED' && linkedAdvance.issuedMinor != null
      ? linkedAdvance
      : null;
  const activeSettlementFigures =
    activeIssuedAdvance && expense
      ? settlementFigures(expense.totalMinor, activeIssuedAdvance.issuedMinor!)
      : null;
  const settledSnapshotFigures =
    advancesEnabled &&
    linkedAdvance?.activeSettlement?.settledAt &&
    linkedAdvance.activeSettlement.issuedMinor != null &&
    linkedAdvance.activeSettlement.justifiedMinor != null &&
    linkedAdvance.activeSettlement.dueToVolunteerMinor != null &&
    linkedAdvance.activeSettlement.dueToOrganizationMinor != null
      ? {
          issuedMinor: linkedAdvance.activeSettlement.issuedMinor,
          justifiedMinor: linkedAdvance.activeSettlement.justifiedMinor,
          dueToVolunteerMinor: linkedAdvance.activeSettlement.dueToVolunteerMinor,
          dueToOrganizationMinor: linkedAdvance.activeSettlement.dueToOrganizationMinor,
        }
      : null;

  function handleApproveClick() {
    if (!expense || busy) return;
    if (budgetsEnabled) {
      const errCode = overspendJustificationError(budgetImpact, overspendJustification);
      if (errCode) {
        setOverspendErrorCode(errCode);
        return;
      }
    }
    const trimmed = overspendJustification.trim();
    void runAction(
      () =>
        apiClient.approveExpense(
          expense.id,
          expense.version,
          trimmed ? { overspendJustification: trimmed } : undefined
        ),
      t.coordinator.approveSuccess
    );
  }

  function handleConfirmPayClick() {
    if (!expense || busy) return;
    if (activeSettlementFigures) {
      const err = settlementInputError(activeSettlementFigures, settlementInput);
      if (err) {
        setSettlementError(err);
        return;
      }
      const confirmation = toSettlementConfirmation(activeSettlementFigures, settlementInput);
      void runAction(
        () =>
          apiClient.payExpense(expense.id, expense.version, {
            settlementConfirmation: confirmation,
          }),
        t.finance.paySuccess
      );
      return;
    }
    void runAction(() => apiClient.payExpense(expense.id, expense.version), t.finance.paySuccess);
  }

  return (
    <StaffShell
      locale={locale}
      activeNav="expense-detail"
      pathSuffix={`/expenses/${encodeURIComponent(expenseId)}`}
      viewer={viewer}
      apiClient={apiClient}
      onSignedOut={() => {
        setViewer(null);
        setExpense(null);
        setDocuments([]);
      }}
    >
      <div className="staff-page-header">
        <div>
          <h1 className="staff-h1">
            {t.detail.titlePrefix}{' '}
            <span className="staff-mono" style={{ color: 'var(--staff-blue)' }}>
              {expenseId}
            </span>
          </h1>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <Link
            href={`/${locale}/${perms?.isScopedFinance ? 'finance' : 'coordinator'}`}
            className="staff-btn staff-btn--sm"
          >
            {t.common.backToInbox}
          </Link>
          <button
            type="button"
            className="staff-btn staff-btn--sm"
            onClick={() => void loadExpense()}
            disabled={loading}
          >
            {t.common.refresh}
          </button>
        </div>
      </div>

      {banner ? (
        <div
          className={`staff-alert ${
            banner.kind === 'ok'
              ? 'staff-alert--ok'
              : banner.kind === 'warn'
                ? 'staff-alert--warn'
                : 'staff-alert--error'
          }`}
          role={banner.kind === 'error' ? 'alert' : 'status'}
        >
          <span>{banner.text}</span>
          {banner.isStaleConflict ? (
            <button
              type="button"
              className="staff-btn staff-btn--sm"
              onClick={() => void loadExpense()}
            >
              {t.common.reloadExpense}
            </button>
          ) : null}
        </div>
      ) : null}

      {loading ? (
        <div className="staff-card" role="status">
          {t.common.loading}
        </div>
      ) : !viewer ? (
        <div className="staff-card">
          <h2 className="staff-card-title">{t.common.unauthenticatedTitle}</h2>
          <p className="staff-subtitle" style={{ marginBottom: '0.9rem' }}>
            {t.common.unauthenticatedHint}
          </p>
          <Link href={`/${locale}/login`} className="staff-btn staff-btn--primary">
            {t.common.goToLogin}
          </Link>
        </div>
      ) : !expense || !perms ? (
        <div className="staff-empty">{t.errors.RESOURCE_NOT_FOUND}</div>
      ) : (
        <>
          {/* Header summary */}
          <section className="staff-card" aria-label={t.detail.titlePrefix}>
            <div className="staff-expense-row-top" style={{ marginBottom: '0.85rem' }}>
              <div
                style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem' }}
              >
                <ExpenseStatusBadge status={expense.status} locale={locale} />
                <span className="staff-badge staff-badge--draft">
                  {vt.branches[expense.branch]}
                </span>
                <span className="staff-badge staff-badge--draft staff-mono">
                  {t.common.versionLabel} {expense.version}
                </span>
              </div>
              <span className="staff-amount">{formatRonFromMinor(expense.totalMinor, locale)}</span>
            </div>

            <div className="staff-meta-grid">
              <div>
                <span className="staff-meta-key">{t.common.projectLabel}</span>
                <span className="staff-meta-val">
                  {getProjectDisplayName(expense.project, locale) ?? t.common.notSet}
                </span>
              </div>
              <div>
                <span className="staff-meta-key">{t.common.authorLabel}</span>
                <span className="staff-meta-val">{expense.authorName ?? expense.authorId}</span>
              </div>
              <div>
                <span className="staff-meta-key">
                  {t.common.ibanLabel} {showFullIban ? `(${t.common.ibanFullFinanceBadge})` : ''}
                </span>
                <span className="staff-meta-val staff-mono">
                  {showFullIban ? expense.iban : (expense.ibanMasked ?? t.common.noIban)}
                </span>
              </div>
              <div>
                <span className="staff-meta-key">{t.common.submittedAtLabel}</span>
                <span className="staff-meta-val">
                  {formatDateTime(expense.submittedAt, locale)}
                </span>
              </div>
            </div>

            {expense.rejectionReason ? (
              <div
                className="staff-alert staff-alert--error"
                style={{ marginTop: '0.9rem', marginBottom: 0 }}
              >
                <div>
                  <strong>{t.detail.rejectionBannerTitle}: </strong>
                  <span>{expense.rejectionReason}</span>
                </div>
              </div>
            ) : null}

            {/* Role-gated transition actions */}
            {perms.isSelfAuthor &&
            (expense.status === 'SUBMITTED' ||
              expense.status === 'APPROVED' ||
              expense.status === 'VERIFIED') ? (
              <div className="staff-self-notice" style={{ marginTop: '0.85rem' }} role="note">
                {t.coordinator.selfApprovalNotice}
              </div>
            ) : null}

            {expense.status === 'SUBMITTED' &&
            !perms.isSelfAuthor &&
            perms.isScopedCoordinator &&
            perms.hasBlockingAttachmentForApproval ? (
              <div className="staff-self-notice" style={{ marginTop: '0.85rem' }} role="note">
                {t.coordinator.attachmentBlockedNotice}
              </div>
            ) : null}

            {budgetsEnabled &&
            expense.status === 'SUBMITTED' &&
            perms.isScopedCoordinator &&
            !perms.isSelfAuthor &&
            expense.project ? (
              <div style={{ marginTop: '0.85rem' }}>
                <BudgetImpactPanel
                  key={`impact:${expense.id}:${expense.version}:${activeIssuedAdvance?.id ?? ''}`}
                  query={{
                    projectCode: expense.project,
                    branch: expense.branch,
                    amountMinor: expense.totalMinor,
                    ...(activeIssuedAdvance ? { linkedAdvanceId: activeIssuedAdvance.id } : {}),
                  }}
                  locale={locale}
                  justification={overspendJustification}
                  onJustificationChange={(value) => {
                    setOverspendJustification(value);
                    setOverspendErrorCode(null);
                  }}
                  errorCode={overspendErrorCode}
                  onImpact={setBudgetImpact}
                />
              </div>
            ) : null}

            {confirmPay ? (
              <div
                className="staff-alert staff-alert--warn"
                style={{
                  marginTop: '0.85rem',
                  marginBottom: 0,
                  flexDirection: 'column',
                  alignItems: 'stretch',
                  gap: '0.75rem',
                }}
              >
                <span>{t.finance.payConfirmPrompt}</span>
                {activeSettlementFigures ? (
                  <SettlementPanel
                    figures={activeSettlementFigures}
                    input={settlementInput}
                    onInput={(next) => {
                      setSettlementInput(next);
                      setSettlementError(null);
                    }}
                    error={settlementError}
                    locale={locale}
                  />
                ) : null}
                <div style={{ display: 'flex', gap: '0.45rem' }}>
                  <button
                    type="button"
                    className="staff-btn staff-btn--primary staff-btn--sm"
                    onClick={handleConfirmPayClick}
                    disabled={busy}
                  >
                    {busy ? t.common.pendingAction : t.finance.payConfirmBtn}
                  </button>
                  <button
                    type="button"
                    className="staff-btn staff-btn--sm"
                    onClick={() => {
                      setConfirmPay(false);
                      setSettlementError(null);
                    }}
                    disabled={busy}
                  >
                    {t.finance.cancelBtn}
                  </button>
                </div>
              </div>
            ) : null}

            <div className="staff-actions-row" style={{ marginTop: '0.85rem' }}>
              {expense.status === 'SUBMITTED' && perms.isScopedCoordinator ? (
                <button
                  type="button"
                  className="staff-btn staff-btn--primary staff-btn--sm"
                  onClick={handleApproveClick}
                  disabled={!perms.canApprove || busy}
                >
                  {busy ? t.common.pendingAction : t.coordinator.approveBtn}
                </button>
              ) : null}

              {expense.status === 'APPROVED' && perms.isScopedFinance ? (
                <button
                  type="button"
                  className="staff-btn staff-btn--primary staff-btn--sm"
                  onClick={() =>
                    void runAction(
                      () => apiClient.verifyExpense(expense.id, expense.version),
                      t.finance.verifySuccess
                    )
                  }
                  disabled={!perms.canVerify || busy}
                >
                  {busy ? t.common.pendingAction : t.finance.verifyBtn}
                </button>
              ) : null}

              {expense.status === 'VERIFIED' && perms.isScopedFinance ? (
                <button
                  type="button"
                  className="staff-btn staff-btn--primary staff-btn--sm"
                  onClick={() => setConfirmPay(true)}
                  disabled={!perms.canPay || busy}
                >
                  {t.finance.payBtn}
                </button>
              ) : null}

              {perms.canReject ? (
                <button
                  type="button"
                  className="staff-btn staff-btn--danger staff-btn--sm"
                  onClick={() => {
                    setRejectError(null);
                    setRejectStale(false);
                    setRejectOpen(true);
                  }}
                  disabled={busy}
                >
                  {t.coordinator.rejectBtn}
                </button>
              ) : null}
            </div>
          </section>

          {settledSnapshotFigures ? (
            <section className="staff-card">
              <SettlementBreakdown figures={settledSnapshotFigures} locale={locale} />
            </section>
          ) : null}

          {duplicateReviewsEnabled &&
          viewer.roles.some(
            ({ role, branch }) =>
              (role === 'COORDONATOR_FILIALA' || role === 'FINANCIAR') &&
              (branch === null || branch === expense.branch)
          ) ? (
            <DuplicateReviewPanel
              key={`duplicates:${viewer.id}:${expense.id}:${expense.version}`}
              expenseId={expense.id}
              locale={locale}
              staff
            />
          ) : null}

          {/* Lifecycle timeline */}
          <section className="staff-card" aria-labelledby="timeline-heading">
            <h2 id="timeline-heading" className="staff-card-title">
              {t.detail.timelineTitle}
            </h2>
            <ol className="staff-timeline">
              {ORDERED_LIFECYCLE_STEPS.map((step, idx) => {
                const isDone = currentStepIdx >= 0 && idx < currentStepIdx;
                const isActive = expense.status === step;
                const stepTs =
                  step === 'DRAFT'
                    ? expense.createdAt
                    : step === 'SUBMITTED'
                      ? expense.submittedAt
                      : step === 'APPROVED'
                        ? expense.approvedAt
                        : step === 'VERIFIED'
                          ? expense.verifiedAt
                          : expense.paidAt;

                return (
                  <li
                    key={step}
                    className={`staff-timeline-step ${
                      isDone
                        ? 'staff-timeline-step--done'
                        : isActive
                          ? 'staff-timeline-step--active'
                          : ''
                    }`}
                  >
                    <div style={{ fontWeight: 700 }}>{t.statuses[step]}</div>
                    <div style={{ fontSize: '0.74rem', color: 'var(--staff-text-muted)' }}>
                      {formatDateTime(stepTs, locale)}
                    </div>
                  </li>
                );
              })}
              {expense.status === 'REJECTED' ? (
                <li className="staff-timeline-step staff-timeline-step--rejected">
                  <div style={{ fontWeight: 700 }}>{t.statuses.REJECTED}</div>
                  <div style={{ fontSize: '0.74rem', color: 'var(--staff-red-text)' }}>
                    {formatDateTime(expense.updatedAt, locale)}
                  </div>
                </li>
              ) : null}
            </ol>
          </section>

          {/* Lines & E01 attachments */}
          <section className="staff-card" aria-labelledby="lines-heading">
            <h2 id="lines-heading" className="staff-card-title">
              {t.detail.linesTitle} ({expense.lines?.length ?? 0})
            </h2>

            {!expense.lines || expense.lines.length === 0 ? (
              <p style={{ color: 'var(--staff-text-secondary)', margin: 0 }}>{t.detail.noLines}</p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                {expense.lines.map((line, index) => (
                  <div
                    key={line.id}
                    style={{
                      padding: '0.8rem',
                      borderRadius: 'var(--staff-radius-sm)',
                      background: 'var(--staff-glass-bg)',
                      border: '1px solid var(--staff-border)',
                    }}
                  >
                    <div className="staff-meta-grid">
                      <div>
                        <span className="staff-meta-key">
                          #{index + 1} · {t.detail.colSupplier}
                        </span>
                        <span className="staff-meta-val">{line.supplier ?? t.common.notSet}</span>
                      </div>
                      <div>
                        <span className="staff-meta-key">{t.detail.colDate}</span>
                        <span className="staff-meta-val staff-mono">
                          {line.date ?? t.common.notSet}
                        </span>
                      </div>
                      <div>
                        <span className="staff-meta-key">{t.detail.colDocType}</span>
                        <span className="staff-meta-val">
                          {line.documentType ? t.docTypes[line.documentType] : t.common.notSet}
                        </span>
                      </div>
                      <div>
                        <span className="staff-meta-key">{t.detail.colDocNumber}</span>
                        <span className="staff-meta-val staff-mono">
                          {line.documentNumber ?? t.common.notSet}
                        </span>
                      </div>
                      <div>
                        <span className="staff-meta-key">{t.detail.colAmount}</span>
                        <span className="staff-meta-val staff-mono">
                          {formatRonFromMinor(line.amountMinor, locale)}
                        </span>
                      </div>
                      {line.supplierCui ? (
                        <div>
                          <span className="staff-meta-key">{t.detail.colSupplierCui}</span>
                          <span className="staff-meta-val staff-mono">{line.supplierCui}</span>
                        </div>
                      ) : null}
                    </div>

                    {line.description ? (
                      <div style={{ marginTop: '0.55rem' }}>
                        <span className="staff-meta-key">{t.detail.colDescription}</span>
                        <span className="staff-meta-val">{line.description}</span>
                      </div>
                    ) : null}

                    {line.originalCurrency && line.originalCurrency !== 'RON' ? (
                      <div
                        style={{
                          marginTop: '0.65rem',
                          padding: '0.65rem 0.75rem',
                          borderRadius: 'var(--staff-radius-sm)',
                          background: 'var(--staff-surface)',
                          border: '1px solid var(--staff-border)',
                        }}
                        data-testid={`detail-foreign-currency-${line.id}`}
                      >
                        <div className="staff-meta-grid">
                          <div>
                            <span className="staff-meta-key">{t.detail.colOriginalAmount}</span>
                            <span className="staff-meta-val staff-mono">
                              {formatMinorWithCurrency(
                                line.originalAmountMinor,
                                line.originalCurrency,
                                locale
                              )}
                            </span>
                          </div>
                          <div>
                            <span className="staff-meta-key">{t.detail.colExchangeRate}</span>
                            <span className="staff-meta-val staff-mono">
                              {line.exchangeRateMicros
                                ? `1 ${line.originalCurrency} = ${formatExchangeRateMicros(line.exchangeRateMicros, locale)} RON`
                                : t.common.notSet}
                            </span>
                          </div>
                          <div>
                            <span className="staff-meta-key">{t.detail.colExchangeRateDate}</span>
                            <span className="staff-meta-val staff-mono">
                              {line.exchangeRateDate ?? t.common.notSet}
                            </span>
                          </div>
                          <div>
                            <span className="staff-meta-key">{t.detail.colExchangeRateSource}</span>
                            <span className="staff-meta-val staff-mono">
                              {line.exchangeRateSource ?? t.common.notSet}
                            </span>
                          </div>
                        </div>

                        <div
                          style={{
                            display: 'flex',
                            flexWrap: 'wrap',
                            alignItems: 'center',
                            gap: '0.5rem',
                            marginTop: '0.55rem',
                          }}
                        >
                          {line.exchangeRateVerifiedAt ? (
                            <span
                              className="staff-badge staff-badge--ok"
                              data-testid={`currency-verified-badge-${line.id}`}
                            >
                              {t.detail.currencyVerifiedBadge} ·{' '}
                              {formatDateTime(line.exchangeRateVerifiedAt, locale)}
                            </span>
                          ) : (
                            <span
                              className="staff-badge staff-badge--warn"
                              data-testid={`currency-pending-badge-${line.id}`}
                            >
                              {t.detail.currencyPendingBadge}
                            </span>
                          )}

                          {perms.isScopedFinance &&
                          !line.exchangeRateVerifiedAt &&
                          (expense.status === 'SUBMITTED' ||
                            expense.status === 'APPROVED' ||
                            expense.status === 'VERIFIED') ? (
                            <button
                              type="button"
                              className="staff-btn staff-btn--primary staff-btn--sm"
                              disabled={perms.isSelfAuthor || busy}
                              onClick={() =>
                                void runAction(
                                  () =>
                                    apiClient.verifyLineCurrency(
                                      expense.id,
                                      line.id,
                                      expense.version
                                    ),
                                  t.finance.verifyCurrencySuccess
                                )
                              }
                            >
                              {busy ? t.common.pendingAction : t.finance.verifyCurrencyBtn}
                            </button>
                          ) : null}
                        </div>
                      </div>
                    ) : null}

                    <div style={{ marginTop: '0.65rem' }}>
                      <span className="staff-meta-key">{t.detail.attachmentsTitle}</span>
                      {!line.attachments || line.attachments.length === 0 ? (
                        <p
                          style={{
                            fontSize: '0.8rem',
                            color: 'var(--staff-text-muted)',
                            margin: '0.25rem 0 0',
                          }}
                        >
                          {t.detail.noAttachments}
                        </p>
                      ) : (
                        line.attachments.map((att) => (
                          <AttachmentGovernancePanel
                            key={att.id}
                            locale={locale}
                            attachment={att}
                            isScopedFinance={perms.isScopedFinance}
                            apiClient={apiClient}
                            onUpdated={loadExpense}
                          />
                        ))
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {operationsEnabled ? (
            <RevisionTimeline
              key={`revisions:${viewer.id}:${expense.id}:${expense.version}`}
              expenseId={expense.id}
              locale={locale}
            />
          ) : null}
          {/* E05 PDF Registry */}
          <PdfRegistryPanel
            locale={locale}
            expense={expense}
            documents={documents}
            isScopedFinance={perms.isScopedFinance}
            apiClient={apiClient}
            onDocumentsChanged={loadExpense}
            onStaleConflict={() => void loadExpense()}
          />
        </>
      )}

      <RejectModal
        locale={locale}
        expenseId={expense?.id ?? expenseId}
        open={rejectOpen}
        submitting={busy}
        serverError={rejectError}
        isStaleConflict={rejectStale}
        onCancel={() => setRejectOpen(false)}
        onReload={() => {
          setRejectOpen(false);
          void loadExpense();
        }}
        onConfirm={handleConfirmReject}
      />
    </StaffShell>
  );
}
