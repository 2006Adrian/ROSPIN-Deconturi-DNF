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
  evaluateStaffActions,
  formatDateTime,
  formatRonFromMinor,
  hasAnyRole,
  resolveStaffLoadErrorState,
  sumExpenseTotalsMinor,
} from '@/components/expense-detail/staff-domain';
import {
  getStaffMessages,
  translateStaffError,
  type StaffLocale,
} from '@/components/expense-detail/staff-i18n';

export interface CoordinatorInboxViewProps {
  readonly locale: StaffLocale;
  readonly initialViewer?: ViewerSessionDto | null;
  readonly initialExpenses?: readonly ExpenseDto[];
  readonly apiClient?: StaffApiClient;
}

type CoordinatorTab = 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'ALL';

export function CoordinatorInboxView({
  locale,
  initialViewer,
  initialExpenses,
  apiClient = defaultStaffApiClient,
}: CoordinatorInboxViewProps) {
  const t = getStaffMessages(locale);
  const vt = getVolunteerMessages(locale);
  const projects = getG0DemoProjects();

  const [viewer, setViewer] = useState<ViewerSessionDto | null>(initialViewer ?? null);
  const [expenses, setExpenses] = useState<ExpenseDto[]>(
    initialExpenses ? [...initialExpenses] : []
  );
  const [loading, setLoading] = useState<boolean>(initialViewer === undefined);
  const [tab, setTab] = useState<CoordinatorTab>('SUBMITTED');
  const [projectFilter, setProjectFilter] = useState<string>('');
  const [search, setSearch] = useState<string>('');

  const [pendingId, setPendingId] = useState<string | null>(null);
  const [switchingSeedId, setSwitchingSeedId] = useState<string | null>(null);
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

  const isCoordinatorOrAdmin =
    hasAnyRole(viewer, 'COORDONATOR_FILIALA') || hasAnyRole(viewer, 'ADMIN');

  const submittedList = useMemo(() => expenses.filter((e) => e.status === 'SUBMITTED'), [expenses]);
  const approvedList = useMemo(() => expenses.filter((e) => e.status === 'APPROVED'), [expenses]);
  const selfSubmittedCount = useMemo(
    () => submittedList.filter((e) => viewer && e.authorId === viewer.id).length,
    [submittedList, viewer]
  );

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

  async function handleApprove(expense: ExpenseDto) {
    if (pendingId) return;
    setPendingId(expense.id);
    setBanner(null);
    try {
      const updated = await apiClient.approveExpense(expense.id, expense.version);
      setExpenses((prev) => prev.map((e) => (e.id === updated.id ? updated : e)));
      setBanner({ kind: 'ok', text: t.coordinator.approveSuccess });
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
      setRejectTarget(null);
      setBanner({ kind: 'ok', text: t.coordinator.rejectSuccess });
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
      activeNav="coordinator"
      pathSuffix="/coordinator"
      viewer={viewer}
      apiClient={apiClient}
      onSignedOut={() => {
        setViewer(null);
        setExpenses([]);
        setRejectTarget(null);
      }}
    >
      <div className="staff-page-header">
        <div>
          <h1 className="staff-h1">{t.coordinator.title}</h1>
          <p className="staff-subtitle">{t.coordinator.subtitle}</p>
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

      {operationsEnabled && viewer && isCoordinatorOrAdmin ? (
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
      ) : !isCoordinatorOrAdmin ? (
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
              onClick={() => void handleQuickLogin('seed-user-coord-cluj')}
            >
              {switchingSeedId === 'seed-user-coord-cluj'
                ? t.common.pendingAction
                : t.common.switchToCoordinatorBtn}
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
          <section className="staff-kpi-grid" aria-label={t.common.summaryCoordinatorAriaLabel}>
            <div className="staff-kpi-card">
              <p className="staff-kpi-label">{t.coordinator.kpiPending}</p>
              <p className="staff-kpi-value">{submittedList.length}</p>
            </div>
            <div className="staff-kpi-card staff-kpi-card--yellow">
              <p className="staff-kpi-label">{t.coordinator.kpiPendingTotal}</p>
              <p className="staff-kpi-value">
                {formatRonFromMinor(sumExpenseTotalsMinor(submittedList), locale)}
              </p>
            </div>
            <div className="staff-kpi-card staff-kpi-card--green">
              <p className="staff-kpi-label">{t.coordinator.kpiApproved}</p>
              <p className="staff-kpi-value">{approvedList.length}</p>
            </div>
            <div className="staff-kpi-card staff-kpi-card--orange">
              <p className="staff-kpi-label">{t.coordinator.kpiSelfAuthored}</p>
              <p className="staff-kpi-value">{selfSubmittedCount}</p>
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

          <div className="staff-toolbar">
            <div className="staff-tabs" role="group" aria-label={t.common.queueStatusTabsAriaLabel}>
              {(
                [
                  ['SUBMITTED', t.coordinator.tabSubmitted],
                  ['APPROVED', t.coordinator.tabApproved],
                  ['REJECTED', t.coordinator.tabRejected],
                  ['ALL', t.coordinator.tabAll],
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
            <div className="staff-empty">{t.coordinator.emptyQueue}</div>
          ) : (
            <div className="staff-queue-list">
              {visibleExpenses.map((expense) => {
                const perms = evaluateStaffActions(viewer, expense);
                const isBusy = pendingId === expense.id;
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
                        <span className="staff-meta-val">{expense.project ?? t.common.notSet}</span>
                      </div>
                      <div>
                        <span className="staff-meta-key">{t.common.authorLabel}</span>
                        <span className="staff-meta-val">
                          {expense.authorName ?? expense.authorId}
                        </span>
                      </div>
                      <div>
                        <span className="staff-meta-key">{t.common.ibanLabel}</span>
                        {/* AC-4 / E07: Coordinator view NEVER prints raw expense.iban — masked ONLY */}
                        <span className="staff-meta-val staff-mono" title={t.common.ibanMaskedHint}>
                          {expense.ibanMasked ?? t.common.noIban}
                        </span>
                      </div>
                      <div>
                        <span className="staff-meta-key">{t.common.submittedAtLabel}</span>
                        <span className="staff-meta-val">
                          {formatDateTime(expense.submittedAt, locale)}
                        </span>
                      </div>
                    </div>

                    {expense.status === 'SUBMITTED' && perms.isSelfAuthor ? (
                      <div className="staff-self-notice" role="note">
                        {t.coordinator.selfApprovalNotice}
                      </div>
                    ) : null}

                    {expense.status === 'SUBMITTED' &&
                    !perms.isSelfAuthor &&
                    perms.hasBlockingAttachmentForApproval ? (
                      <div className="staff-self-notice" role="note">
                        {t.coordinator.attachmentBlockedNotice}
                      </div>
                    ) : null}

                    <div className="staff-actions-row">
                      <Link
                        href={`/${locale}/expenses/${encodeURIComponent(expense.id)}`}
                        className="staff-btn staff-btn--sm"
                      >
                        {t.common.viewDetails}
                      </Link>

                      {expense.status === 'SUBMITTED' ? (
                        <>
                          <button
                            type="button"
                            className="staff-btn staff-btn--primary staff-btn--sm"
                            onClick={() => void handleApprove(expense)}
                            disabled={!perms.canApprove || isBusy}
                            title={
                              perms.isSelfAuthor
                                ? t.coordinator.selfApprovalNotice
                                : perms.hasBlockingAttachmentForApproval
                                  ? t.coordinator.attachmentBlockedNotice
                                  : undefined
                            }
                          >
                            {isBusy ? t.common.pendingAction : t.coordinator.approveBtn}
                          </button>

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
                            {t.coordinator.rejectBtn}
                          </button>
                        </>
                      ) : null}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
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
