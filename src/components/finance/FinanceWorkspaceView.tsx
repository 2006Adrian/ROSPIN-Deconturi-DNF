'use client';

import { DashboardSummary, StaffQueueSearch } from '@/components/operations/ExpenseReadPanels';
import { useOperationsSettings } from '@/components/operations/OperationsSettings';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { getG0DemoProjects } from '@/shared/contracts/projects';
import type { ExpenseDto, ViewerSessionDto } from '@/shared/dto/expense-dto';
import { RejectModal } from '@/components/expense-detail/RejectModal';
import { StaffShell } from '@/components/expense-detail/StaffShell';
import { defaultVolunteerApiClient, getVolunteerMessages } from '@/lib/client';
import { ExpenseStatusBadge } from '@/components/expense-detail/StatusBadge';
import {
  defaultStaffApiClient,
  StaffApiError,
  type StaffApiClient,
} from '@/components/expense-detail/staff-api';
import {
  canViewFullIbanInUi,
  evaluateStaffActions,
  formatDateTime,
  formatRonFromMinor,
  hasAnyRole,
  resolveStaffLoadErrorState,
  sumExpenseTotalsMinor,
  type ExpenseDocumentRegistryDto,
} from '@/components/expense-detail/staff-domain';
import {
  getStaffMessages,
  translateStaffError,
  type StaffLocale,
} from '@/components/expense-detail/staff-i18n';
import { CsvExportCard } from './CsvExportCard';
import { PdfRegistryPanel } from './PdfRegistryPanel';

export interface FinanceWorkspaceViewProps {
  readonly locale: StaffLocale;
  readonly initialViewer?: ViewerSessionDto | null;
  readonly initialExpenses?: readonly ExpenseDto[];
  readonly initialDocumentsByExpense?: Readonly<
    Record<string, readonly ExpenseDocumentRegistryDto[]>
  >;
  readonly apiClient?: StaffApiClient;
}

type FinanceTab = 'APPROVED' | 'VERIFIED' | 'PAID' | 'ALL';

export function FinanceWorkspaceView({
  locale,
  initialViewer,
  initialExpenses,
  initialDocumentsByExpense,
  apiClient = defaultStaffApiClient,
}: FinanceWorkspaceViewProps) {
  const t = getStaffMessages(locale);
  const vt = getVolunteerMessages(locale);
  const projects = getG0DemoProjects();

  const [viewer, setViewer] = useState<ViewerSessionDto | null>(initialViewer ?? null);
  const [expenses, setExpenses] = useState<ExpenseDto[]>(
    initialExpenses ? [...initialExpenses] : []
  );
  const [docsByExpense, setDocsByExpense] = useState<
    Record<string, readonly ExpenseDocumentRegistryDto[]>
  >(initialDocumentsByExpense ? { ...initialDocumentsByExpense } : {});
  const [expandedPdfExpenseId, setExpandedPdfExpenseId] = useState<string | null>(
    initialDocumentsByExpense ? (Object.keys(initialDocumentsByExpense)[0] ?? null) : null
  );

  const [loading, setLoading] = useState<boolean>(initialViewer === undefined);
  const [tab, setTab] = useState<FinanceTab>('APPROVED');
  const [projectFilter, setProjectFilter] = useState<string>('');
  const [search, setSearch] = useState<string>('');

  const [pendingId, setPendingId] = useState<string | null>(null);
  const [switchingSeedId, setSwitchingSeedId] = useState<string | null>(null);
  const [payConfirmId, setPayConfirmId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{
    kind: 'ok' | 'error' | 'warn';
    text: string;
    isStaleConflict?: boolean;
  } | null>(null);

  const [rejectTarget, setRejectTarget] = useState<ExpenseDto | null>(null);
  const [rejectError, setRejectError] = useState<string | null>(null);
  const [rejectStale, setRejectStale] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setBanner(null);
    try {
      const currentViewer = await apiClient.getSession();
      setViewer(currentViewer);
      if (currentViewer) {
        const list = await apiClient.listExpenses();
        setExpenses(list);
      } else {
        setExpenses([]);
        setDocsByExpense({});
        setExpandedPdfExpenseId(null);
        setPayConfirmId(null);
        setRejectTarget(null);
      }
    } catch (err) {
      if (err instanceof StaffApiError) {
        const recovery = resolveStaffLoadErrorState(err.status);
        if (recovery.clearViewer) {
          setViewer(null);
        }
        if (recovery.clearLoadedData) {
          setExpenses([]);
          setDocsByExpense({});
          setExpandedPdfExpenseId(null);
          setPayConfirmId(null);
          setRejectTarget(null);
        }
        setBanner({ kind: 'error', text: translateStaffError(locale, err.code, err.message) });
      } else {
        setBanner({ kind: 'error', text: t.errors.NETWORK_ERROR });
      }
    } finally {
      setLoading(false);
    }
  }, [apiClient, locale, t.errors.NETWORK_ERROR]);

  useEffect(() => {
    if (initialViewer === undefined) {
      void loadData();
    }
  }, [initialViewer, loadData]);

  // Guarded demo quick-login: no unhandled rejection, no double-click race, and both CSRF
  // caches are dropped before the new session's data is loaded.
  async function handleQuickLogin(seedUserId: string) {
    if (switchingSeedId !== null) return;
    setSwitchingSeedId(seedUserId);
    setBanner(null);
    try {
      await defaultVolunteerApiClient.login(seedUserId);
      defaultVolunteerApiClient.clearClientCache();
      defaultStaffApiClient.clearClientCache();
      await loadData();
    } catch {
      setBanner({ kind: 'error', text: t.errors.NETWORK_ERROR });
    } finally {
      setSwitchingSeedId(null);
    }
  }

  const loadDocumentsFor = useCallback(
    async (expenseId: string) => {
      try {
        const docs = await apiClient.listDocuments(expenseId);
        setDocsByExpense((prev) => ({ ...prev, [expenseId]: docs }));
      } catch (err) {
        if (err instanceof StaffApiError) {
          const recovery = resolveStaffLoadErrorState(err.status);
          if (recovery.clearViewer) {
            setViewer(null);
            setExpenses([]);
            setDocsByExpense({});
            setExpandedPdfExpenseId(null);
            setPayConfirmId(null);
            setRejectTarget(null);
          } else if (recovery.clearLoadedData) {
            setDocsByExpense((prev) => {
              const next = { ...prev };
              delete next[expenseId];
              return next;
            });
          }
          setBanner({ kind: 'error', text: translateStaffError(locale, err.code, err.message) });
        }
      }
    },
    [apiClient, locale]
  );

  const isFinance = hasAnyRole(viewer, 'FINANCIAR');
  const isAdminOversight = !isFinance && hasAnyRole(viewer, 'ADMIN');
  const canViewWorkspace = isFinance || isAdminOversight;

  const toVerifyList = useMemo(() => expenses.filter((e) => e.status === 'APPROVED'), [expenses]);
  const toPayList = useMemo(() => expenses.filter((e) => e.status === 'VERIFIED'), [expenses]);
  const paidList = useMemo(() => expenses.filter((e) => e.status === 'PAID'), [expenses]);

  const visibleExpenses = useMemo(() => {
    const q = search.trim().toLowerCase();
    return expenses.filter((exp) => {
      if (tab !== 'ALL' && exp.status !== tab) return false;
      if (projectFilter && exp.project !== projectFilter) return false;
      if (q) {
        const haystack =
          `${exp.id} ${exp.project ?? ''} ${exp.authorName ?? ''} ${exp.branch}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [expenses, tab, projectFilter, search]);

  async function handleVerify(expense: ExpenseDto) {
    if (pendingId) return;
    setPendingId(expense.id);
    setBanner(null);
    try {
      const updated = await apiClient.verifyExpense(expense.id, expense.version);
      setExpenses((prev) => prev.map((e) => (e.id === updated.id ? updated : e)));
      setBanner({ kind: 'ok', text: t.finance.verifySuccess });
    } catch (err) {
      if (err instanceof StaffApiError) {
        setBanner({
          kind: 'error',
          text: translateStaffError(locale, err.code, err.message),
          isStaleConflict: err.status === 409 && err.code === 'CONFLICT',
        });
      } else {
        setBanner({ kind: 'error', text: t.errors.NETWORK_ERROR });
      }
    } finally {
      setPendingId(null);
    }
  }

  async function handleConfirmPay(expense: ExpenseDto) {
    if (pendingId) return;
    setPendingId(expense.id);
    setBanner(null);
    try {
      const updated = await apiClient.payExpense(expense.id, expense.version);
      setExpenses((prev) => prev.map((e) => (e.id === updated.id ? updated : e)));
      setPayConfirmId(null);
      setBanner({ kind: 'ok', text: t.finance.paySuccess });
    } catch (err) {
      if (err instanceof StaffApiError) {
        setBanner({
          kind: 'error',
          text: translateStaffError(locale, err.code, err.message),
          isStaleConflict: err.status === 409 && err.code === 'CONFLICT',
        });
      } else {
        setBanner({ kind: 'error', text: t.errors.NETWORK_ERROR });
      }
    } finally {
      setPendingId(null);
    }
  }

  async function handleConfirmReject(reason: string) {
    if (!rejectTarget || pendingId) return;
    setPendingId(rejectTarget.id);
    setRejectError(null);
    setRejectStale(false);
    try {
      const updated = await apiClient.rejectExpense(rejectTarget.id, rejectTarget.version, reason);
      setExpenses((prev) => prev.map((e) => (e.id === updated.id ? updated : e)));
      if (expandedPdfExpenseId === updated.id) {
        void loadDocumentsFor(updated.id);
      }
      setRejectTarget(null);
      setBanner({ kind: 'ok', text: t.finance.rejectSuccess });
    } catch (err) {
      if (err instanceof StaffApiError) {
        setRejectError(translateStaffError(locale, err.code, err.message));
        setRejectStale(err.status === 409 && err.code === 'CONFLICT');
      } else {
        setRejectError(t.errors.NETWORK_ERROR);
      }
    } finally {
      setPendingId(null);
    }
  }

  const { enabled: operationsEnabled } = useOperationsSettings();
  return (
    <StaffShell
      locale={locale}
      activeNav="finance"
      pathSuffix="/finance"
      viewer={viewer}
      apiClient={apiClient}
      onSignedOut={() => {
        setViewer(null);
        setExpenses([]);
        setDocsByExpense({});
        setExpandedPdfExpenseId(null);
        setPayConfirmId(null);
        setRejectTarget(null);
      }}
    >
      <div className="staff-page-header">
        <div>
          <h1 className="staff-h1">{t.finance.title}</h1>
          <p className="staff-subtitle">{t.finance.subtitle}</p>
        </div>
        {viewer ? (
          <button
            type="button"
            className="staff-btn staff-btn--sm"
            onClick={() => void loadData()}
            disabled={loading}
          >
            {t.common.refresh}
          </button>
        ) : null}
      </div>

      {operationsEnabled && viewer && canViewWorkspace ? (
        <div key={viewer.id}>
          <DashboardSummary locale={locale} />
          <StaffQueueSearch locale={locale} />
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
      ) : !canViewWorkspace ? (
        <div className="staff-card">
          <h2 className="staff-card-title">{t.common.unauthorizedTitle}</h2>
          <p className="staff-subtitle" style={{ marginBottom: '0.9rem' }}>
            {t.common.unauthorizedHint}
          </p>
          <div className="staff-actions">
            <button
              type="button"
              className="staff-btn staff-btn--primary"
              disabled={switchingSeedId !== null}
              onClick={() => void handleQuickLogin('seed-user-financiar-global')}
            >
              {switchingSeedId === 'seed-user-financiar-global'
                ? t.common.pendingAction
                : t.common.switchToFinanceBtn}
            </button>
            <button
              type="button"
              className="staff-btn"
              disabled={switchingSeedId !== null}
              onClick={() => void handleQuickLogin('seed-user-admin')}
            >
              {switchingSeedId === 'seed-user-admin'
                ? t.common.pendingAction
                : t.common.switchToAdminBtn}
            </button>
            <Link href={`/${locale}/login`} className="staff-btn">
              {t.common.navSwitchUser}
            </Link>
          </div>
        </div>
      ) : (
        <>
          {isAdminOversight ? (
            <div className="staff-alert staff-alert--warn" role="note">
              <span>
                <strong>{t.admin.adminFinanceBannerTitle}:</strong> {t.admin.adminFinanceBannerBody}
              </span>
              <button
                type="button"
                className="staff-btn staff-btn--primary staff-btn--sm"
                disabled={switchingSeedId !== null}
                onClick={() => void handleQuickLogin('seed-user-financiar-global')}
              >
                {switchingSeedId === 'seed-user-financiar-global'
                  ? t.common.pendingAction
                  : t.common.switchToFinanceBtn}
              </button>
            </div>
          ) : null}
          <section className="staff-kpi-grid" aria-label={t.common.summaryFinanceAriaLabel}>
            <div className="staff-kpi-card">
              <p className="staff-kpi-label">{t.finance.kpiToVerify}</p>
              <p className="staff-kpi-value">{toVerifyList.length}</p>
            </div>
            <div className="staff-kpi-card staff-kpi-card--yellow">
              <p className="staff-kpi-label">{t.finance.kpiToPay}</p>
              <p className="staff-kpi-value">{toPayList.length}</p>
            </div>
            <div className="staff-kpi-card staff-kpi-card--orange">
              <p className="staff-kpi-label">{t.finance.kpiPayableTotal}</p>
              <p className="staff-kpi-value">
                {formatRonFromMinor(sumExpenseTotalsMinor(toPayList), locale)}
              </p>
            </div>
            <div className="staff-kpi-card staff-kpi-card--green">
              <p className="staff-kpi-label">{t.finance.kpiPaidCount}</p>
              <p className="staff-kpi-value">{paidList.length}</p>
            </div>
          </section>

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
                  onClick={() => void loadData()}
                >
                  {t.common.reloadExpense}
                </button>
              ) : null}
            </div>
          ) : null}

          <div className={`staff-two-col${isFinance ? '' : ' staff-two-col--single'}`}>
            <div>
              <div className="staff-toolbar">
                <div
                  className="staff-tabs"
                  role="group"
                  aria-label={t.common.queueFinanceTabsAriaLabel}
                >
                  {(
                    [
                      ['APPROVED', t.finance.tabToVerify],
                      ['VERIFIED', t.finance.tabToPay],
                      ['PAID', t.finance.tabPaid],
                      ['ALL', t.finance.tabAll],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      className="staff-tab"
                      aria-pressed={tab === key}
                      onClick={() => setTab(key)}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="staff-filters">
                  <select
                    aria-label={t.common.projectLabel}
                    className="staff-select"
                    value={projectFilter}
                    onChange={(e) => setProjectFilter(e.target.value)}
                  >
                    <option value="">{t.common.allProjects}</option>
                    {projects.map((p) => (
                      <option key={p.code} value={p.code}>
                        {p.code}
                      </option>
                    ))}
                  </select>

                  <input
                    type="search"
                    className="staff-input"
                    aria-label={t.common.searchPlaceholder}
                    placeholder={t.common.searchPlaceholder}
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </div>
              </div>

              {visibleExpenses.length === 0 ? (
                <div className="staff-empty">{t.finance.emptyQueue}</div>
              ) : (
                <div className="staff-queue-list">
                  {visibleExpenses.map((expense) => {
                    const perms = evaluateStaffActions(viewer, expense);
                    const showFullIban = canViewFullIbanInUi(viewer, expense, true);
                    const isBusy = pendingId === expense.id;
                    const isPdfOpen = expandedPdfExpenseId === expense.id;
                    const showPdfButton =
                      expense.status === 'VERIFIED' ||
                      expense.status === 'PAID' ||
                      expense.status === 'REJECTED';

                    return (
                      <article key={expense.id} className="staff-expense-row">
                        <div className="staff-expense-row-top">
                          <div
                            style={{
                              display: 'flex',
                              flexWrap: 'wrap',
                              alignItems: 'center',
                              gap: '0.5rem',
                            }}
                          >
                            <Link
                              href={`/${locale}/expenses/${encodeURIComponent(expense.id)}`}
                              className="staff-link staff-mono"
                            >
                              {expense.id}
                            </Link>
                            <ExpenseStatusBadge status={expense.status} locale={locale} />
                            <span className="staff-badge staff-badge--draft">
                              {vt.branches[expense.branch]}
                            </span>
                          </div>
                          <span className="staff-amount">
                            {formatRonFromMinor(expense.totalMinor, locale)}
                          </span>
                        </div>

                        <div className="staff-meta-grid">
                          <div>
                            <span className="staff-meta-key">{t.common.projectLabel}</span>
                            <span className="staff-meta-val">
                              {expense.project ?? t.common.notSet}
                            </span>
                          </div>
                          <div>
                            <span className="staff-meta-key">{t.common.authorLabel}</span>
                            <span className="staff-meta-val">
                              {expense.authorName ?? expense.authorId}
                            </span>
                          </div>
                          <div>
                            <span className="staff-meta-key">
                              {t.common.ibanLabel}{' '}
                              {showFullIban ? `(${t.common.ibanFullFinanceBadge})` : ''}
                            </span>
                            <span className="staff-meta-val staff-mono">
                              {showFullIban
                                ? expense.iban
                                : (expense.ibanMasked ?? t.common.noIban)}
                            </span>
                          </div>
                          <div>
                            <span className="staff-meta-key">{t.common.submittedAtLabel}</span>
                            <span className="staff-meta-val">
                              {formatDateTime(expense.submittedAt, locale)}
                            </span>
                          </div>
                        </div>

                        {perms.isSelfAuthor &&
                        (expense.status === 'APPROVED' || expense.status === 'VERIFIED') ? (
                          <div className="staff-self-notice" role="note">
                            {t.finance.selfActionNotice}
                          </div>
                        ) : null}

                        {payConfirmId === expense.id ? (
                          <div className="staff-alert staff-alert--warn" role="status">
                            <span>{t.finance.payConfirmPrompt}</span>
                            <div style={{ display: 'flex', gap: '0.45rem' }}>
                              <button
                                type="button"
                                className="staff-btn staff-btn--primary staff-btn--sm"
                                onClick={() => void handleConfirmPay(expense)}
                                disabled={isBusy}
                              >
                                {isBusy ? t.common.pendingAction : t.finance.payConfirmBtn}
                              </button>
                              <button
                                type="button"
                                className="staff-btn staff-btn--sm"
                                onClick={() => setPayConfirmId(null)}
                                disabled={isBusy}
                              >
                                {t.finance.cancelBtn}
                              </button>
                            </div>
                          </div>
                        ) : null}

                        <div className="staff-actions-row">
                          <Link
                            href={`/${locale}/expenses/${encodeURIComponent(expense.id)}`}
                            className="staff-btn staff-btn--sm"
                          >
                            {t.common.viewDetails}
                          </Link>

                          {expense.status === 'APPROVED' ? (
                            <button
                              type="button"
                              className="staff-btn staff-btn--primary staff-btn--sm"
                              onClick={() => void handleVerify(expense)}
                              disabled={!perms.canVerify || isBusy}
                            >
                              {isBusy ? t.common.pendingAction : t.finance.verifyBtn}
                            </button>
                          ) : null}

                          {expense.status === 'VERIFIED' ? (
                            <button
                              type="button"
                              className="staff-btn staff-btn--primary staff-btn--sm"
                              onClick={() => setPayConfirmId(expense.id)}
                              disabled={!perms.canPay || isBusy}
                            >
                              {t.finance.payBtn}
                            </button>
                          ) : null}

                          {expense.status === 'APPROVED' || expense.status === 'VERIFIED' ? (
                            <button
                              type="button"
                              className="staff-btn staff-btn--danger staff-btn--sm"
                              onClick={() => {
                                setRejectError(null);
                                setRejectStale(false);
                                setRejectTarget(expense);
                              }}
                              disabled={!perms.canReject || isBusy}
                            >
                              {t.finance.rejectBtn}
                            </button>
                          ) : null}

                          {showPdfButton ? (
                            <button
                              type="button"
                              className="staff-btn staff-btn--info staff-btn--sm"
                              onClick={() => {
                                if (isPdfOpen) {
                                  setExpandedPdfExpenseId(null);
                                } else {
                                  setExpandedPdfExpenseId(expense.id);
                                  if (!docsByExpense[expense.id]) {
                                    void loadDocumentsFor(expense.id);
                                  }
                                }
                              }}
                            >
                              {t.pdf.title}
                            </button>
                          ) : null}
                        </div>

                        {isPdfOpen ? (
                          <PdfRegistryPanel
                            locale={locale}
                            expense={expense}
                            documents={docsByExpense[expense.id] ?? []}
                            isScopedFinance={perms.isScopedFinance}
                            apiClient={apiClient}
                            onDocumentsChanged={() => loadDocumentsFor(expense.id)}
                            onStaleConflict={() => void loadData()}
                          />
                        ) : null}
                      </article>
                    );
                  })}
                </div>
              )}
            </div>

            {isFinance ? <CsvExportCard locale={locale} /> : null}
          </div>
        </>
      )}

      <RejectModal
        locale={locale}
        expenseId={rejectTarget?.id ?? ''}
        open={rejectTarget !== null}
        submitting={pendingId !== null}
        serverError={rejectError}
        isStaleConflict={rejectStale}
        onCancel={() => setRejectTarget(null)}
        onReload={() => {
          setRejectTarget(null);
          void loadData();
        }}
        onConfirm={handleConfirmReject}
      />
    </StaffShell>
  );
}
