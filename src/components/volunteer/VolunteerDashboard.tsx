'use client';

import { DashboardSummary } from '@/components/operations/ExpenseReadPanels';
import { useOperationsSettings } from '@/components/operations/OperationsSettings';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { AppShell } from '@/components/shared/AppShell';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { defaultStaffApiClient } from '@/components/expense-detail/staff-api';
import {
  ClientApiError,
  defaultVolunteerApiClient,
  formatMinorToRon,
  getVolunteerMessages,
  translateApiErrorCode,
  type ExpenseStatusCode,
  type SupportedLocale,
  type ViewerSessionDto,
  type VolunteerApiClient,
  type VolunteerExpenseDto,
} from '@/lib/client';
import { G0_DEMO_PROJECTS } from '@/shared/contracts/projects';

export interface VolunteerDashboardProps {
  readonly locale: SupportedLocale;
  readonly initialViewer?: ViewerSessionDto | null;
  readonly initialExpenses?: readonly VolunteerExpenseDto[];
  readonly skipInitialFetch?: boolean;
  readonly onNavigate?: (href: string) => void;
  readonly apiClient?: VolunteerApiClient;
}

const FILTER_STATUSES: readonly ('ALL' | ExpenseStatusCode)[] = [
  'ALL',
  'DRAFT',
  'REJECTED',
  'SUBMITTED',
  'APPROVED',
  'VERIFIED',
  'PAID',
];

function getProjectDisplayName(code: string | null, locale: SupportedLocale): string | null {
  if (!code) return null;
  const found = G0_DEMO_PROJECTS.find((p) => p.code === code);
  if (!found) return code;
  return locale === 'en' ? found.nameEn : found.nameRo;
}

export function VolunteerDashboard({
  locale,
  initialViewer = null,
  initialExpenses = [],
  skipInitialFetch = false,
  onNavigate,
  apiClient = defaultVolunteerApiClient,
}: VolunteerDashboardProps) {
  const t = getVolunteerMessages(locale);
  const [viewer, setViewer] = useState<ViewerSessionDto | null>(initialViewer);
  const [expenses, setExpenses] = useState<readonly VolunteerExpenseDto[]>(initialExpenses);
  const [statusFilter, setStatusFilter] = useState<'ALL' | ExpenseStatusCode>('ALL');
  const [loading, setLoading] = useState(!skipInitialFetch);
  const [switchingVolunteer, setSwitchingVolunteer] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [backendNotice, setBackendNotice] = useState<string | null>(null);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    setBackendNotice(null);

    try {
      const sessionUser = await apiClient.getSession();
      setViewer(sessionUser);
      if (!sessionUser) {
        setExpenses([]);
        return;
      }

      try {
        const list = await apiClient.listExpenses();
        setExpenses(list);
      } catch (err) {
        if (err instanceof ClientApiError && err.backendUnavailable) {
          setBackendNotice(t.common.serverUnavailable);
          setExpenses([]);
        } else if (err instanceof ClientApiError) {
          if (err.status === 401) {
            setViewer(null);
            setExpenses([]);
          } else if (err.status === 403 || err.status === 404) {
            setExpenses([]);
          }
          setErrorMessage(translateApiErrorCode(err.code, locale, err.message));
        } else {
          setErrorMessage(translateApiErrorCode('NETWORK_ERROR', locale));
        }
      }
    } catch (err) {
      if (err instanceof ClientApiError) {
        if (err.status === 401) {
          setViewer(null);
          setExpenses([]);
        } else if (err.status === 403 || err.status === 404) {
          setExpenses([]);
        }
        setErrorMessage(translateApiErrorCode(err.code, locale, err.message));
      } else {
        setErrorMessage(translateApiErrorCode('NETWORK_ERROR', locale));
      }
    } finally {
      setLoading(false);
    }
  }, [apiClient, locale, t.common.serverUnavailable]);

  useEffect(() => {
    if (skipInitialFetch) return;
    void loadDashboard();
  }, [loadDashboard, skipInitialFetch]);

  // Guarded demo quick-login: no unhandled rejection, no double-click race, and both CSRF
  // caches are dropped before the new session's data is loaded.
  async function handleQuickVolunteerLogin() {
    if (switchingVolunteer) return;
    setSwitchingVolunteer(true);
    setErrorMessage(null);
    try {
      await apiClient.login('seed-user-voluntar-cluj');
      apiClient.clearClientCache();
      defaultVolunteerApiClient.clearClientCache();
      defaultStaffApiClient.clearClientCache();
      await loadDashboard();
    } catch {
      setErrorMessage(translateApiErrorCode('NETWORK_ERROR', locale));
    } finally {
      setSwitchingVolunteer(false);
    }
  }

  const hasVolunteerRole = (viewer?.volunteerBranches.allowedBranches.length ?? 0) > 0;
  const filteredExpenses =
    statusFilter === 'ALL' ? expenses : expenses.filter((e) => e.status === statusFilter);

  const actionNeededCount = expenses.filter(
    (e) => e.status === 'DRAFT' || e.status === 'REJECTED'
  ).length;
  const inProgressCount = expenses.filter(
    (e) => e.status === 'SUBMITTED' || e.status === 'APPROVED' || e.status === 'VERIFIED'
  ).length;
  const { enabled: operationsEnabled } = useOperationsSettings();
  const paidTotalMinor = expenses
    .filter((e) => e.status === 'PAID')
    .reduce((acc, e) => acc + (Number.isInteger(e.totalMinor) ? e.totalMinor : 0), 0);

  return (
    <AppShell
      locale={locale}
      activePath="volunteer"
      currentPathSuffix="/volunteer"
      viewer={viewer}
      onSignedOut={() => {
        setViewer(null);
        setExpenses([]);
      }}
      onNavigate={onNavigate}
      apiClient={apiClient}
    >
      <div className="rospin-page-header">
        <div>
          <h1 className="rospin-h1">{t.dashboard.title}</h1>
          <p className="rospin-subtitle">{t.dashboard.subtitle}</p>
        </div>

        {viewer && hasVolunteerRole ? (
          <Link
            href={`/${locale}/volunteer/expenses/new`}
            className="rospin-btn rospin-btn-primary"
          >
            {t.dashboard.newExpenseCta}
          </Link>
        ) : null}
      </div>

      {operationsEnabled && viewer && hasVolunteerRole ? (
        <DashboardSummary key={viewer.id} locale={locale} />
      ) : null}
      {loading ? (
        <div className="rospin-card" role="status" aria-live="polite">
          {t.common.loading}
        </div>
      ) : null}

      {!loading && !viewer ? (
        <section className="rospin-card">
          <h2 className="rospin-h2">{t.dashboard.unauthenticatedTitle}</h2>
          <p className="rospin-subtitle">{t.dashboard.unauthenticatedBody}</p>
          <div className="rospin-row-actions">
            <Link href={`/${locale}/login`} className="rospin-btn rospin-btn-primary">
              {t.dashboard.goToLogin}
            </Link>
          </div>
        </section>
      ) : null}

      {!loading && viewer && !hasVolunteerRole ? (
        <div className="rospin-alert rospin-alert-warn" role="alert">
          <strong>{t.dashboard.noVolunteerRoleTitle}</strong>
          <p style={{ margin: '0.35rem 0 0' }}>{t.dashboard.noVolunteerRoleBody}</p>
          <div className="rospin-row-actions">
            <button
              type="button"
              className="rospin-btn rospin-btn-primary rospin-btn-sm"
              disabled={switchingVolunteer}
              onClick={() => void handleQuickVolunteerLogin()}
            >
              {switchingVolunteer ? t.common.loading : t.dashboard.switchToVolunteerBtn}
            </button>
            <Link
              href={`/${locale}/admin`}
              className="rospin-btn rospin-btn-secondary rospin-btn-sm"
            >
              {t.dashboard.switchToAdminBtn}
            </Link>
            <Link
              href={`/${locale}/login`}
              className="rospin-btn rospin-btn-secondary rospin-btn-sm"
            >
              {t.dashboard.goToLogin}
            </Link>
          </div>
        </div>
      ) : null}

      {backendNotice ? (
        <div className="rospin-alert rospin-alert-info" role="status">
          {backendNotice}
        </div>
      ) : null}

      {errorMessage ? (
        <div className="rospin-alert rospin-alert-error" role="alert">
          <div>{errorMessage}</div>
          <div className="rospin-row-actions">
            <button
              type="button"
              className="rospin-btn rospin-btn-secondary rospin-btn-sm"
              onClick={() => void loadDashboard()}
            >
              {t.common.retry}
            </button>
          </div>
        </div>
      ) : null}

      {!loading && viewer && hasVolunteerRole ? (
        <>
          <section
            className="rospin-kpi-grid"
            aria-label={t.dashboard.summaryAriaLabel}
            data-testid="dashboard-kpis"
          >
            <div className="rospin-kpi-card">
              <div className="rospin-kpi-label">{t.dashboard.kpiTotal}</div>
              <div className="rospin-kpi-value">{expenses.length}</div>
            </div>
            <div className="rospin-kpi-card rospin-kpi-card-warn">
              <div className="rospin-kpi-label">{t.dashboard.kpiActionNeeded}</div>
              <div className="rospin-kpi-value">{actionNeededCount}</div>
            </div>
            <div className="rospin-kpi-card rospin-kpi-card-yellow">
              <div className="rospin-kpi-label">{t.dashboard.kpiInProgress}</div>
              <div className="rospin-kpi-value">{inProgressCount}</div>
            </div>
            <div className="rospin-kpi-card rospin-kpi-card-ok">
              <div className="rospin-kpi-label">{t.dashboard.kpiPaidTotal}</div>
              <div className="rospin-kpi-value rospin-mono">
                {formatMinorToRon(paidTotalMinor, locale)}
              </div>
            </div>
          </section>

          <div
            className="rospin-pill-group"
            role="group"
            aria-label={t.dashboard.statusFilterAriaLabel}
          >
            {FILTER_STATUSES.map((status) => {
              const count =
                status === 'ALL'
                  ? expenses.length
                  : expenses.filter((e) => e.status === status).length;
              return (
                <button
                  key={status}
                  type="button"
                  className="rospin-pill"
                  aria-pressed={statusFilter === status}
                  onClick={() => setStatusFilter(status)}
                >
                  {status === 'ALL' ? t.dashboard.filterAll : t.statuses[status]} ({count})
                </button>
              );
            })}
          </div>

          {filteredExpenses.length === 0 ? (
            <section className="rospin-card">
              <h2 className="rospin-h2">{t.dashboard.emptyTitle}</h2>
              <p className="rospin-subtitle">{t.dashboard.emptyBody}</p>
              <div className="rospin-row-actions">
                <Link
                  href={`/${locale}/volunteer/expenses/new`}
                  className="rospin-btn rospin-btn-primary"
                >
                  {t.dashboard.newExpenseCta}
                </Link>
              </div>
            </section>
          ) : (
            <div className="rospin-grid">
              {filteredExpenses.map((expense) => {
                const projectName = getProjectDisplayName(expense.project, locale);
                const actionLabel =
                  expense.status === 'DRAFT'
                    ? t.dashboard.editDraft
                    : expense.status === 'REJECTED'
                      ? t.dashboard.editRejected
                      : t.dashboard.openExpense;

                return (
                  <article key={expense.id} className="rospin-card" data-expense-id={expense.id}>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'flex-start',
                        gap: '0.75rem',
                        flexWrap: 'wrap',
                      }}
                    >
                      <div>
                        <h2 className="rospin-h2" style={{ marginBottom: '0.25rem' }}>
                          {projectName ?? t.dashboard.projectUnset}
                        </h2>
                        <div className="rospin-row-actions" style={{ marginTop: '0.25rem' }}>
                          <StatusBadge status={expense.status} locale={locale} />
                          <span className="rospin-badge">{t.branches[expense.branch]}</span>
                          <span className="rospin-badge">
                            {t.dashboard.versionLabel} #{expense.version}
                          </span>
                          {expense.lines ? (
                            <span className="rospin-badge">
                              {expense.lines.length}{' '}
                              {expense.lines.length === 1
                                ? t.dashboard.lineCountSingular
                                : t.dashboard.linesCountLabel}
                            </span>
                          ) : null}
                        </div>
                      </div>

                      <div style={{ textAlign: 'right' }}>
                        <div className="rospin-help">{t.dashboard.serverTotalLabel}</div>
                        <div
                          className="rospin-mono"
                          style={{ fontSize: '1.15rem', fontWeight: 800 }}
                        >
                          {formatMinorToRon(expense.totalMinor, locale)}
                        </div>
                      </div>
                    </div>

                    <p className="rospin-help" style={{ marginTop: '0.65rem' }}>
                      {expense.hasIban && expense.ibanMasked ? (
                        <>
                          {t.dashboard.ibanSavedMasked}{' '}
                          <span className="rospin-mono">{expense.ibanMasked}</span>
                        </>
                      ) : (
                        t.dashboard.ibanMissing
                      )}
                    </p>

                    {expense.status === 'REJECTED' && expense.rejectionReason ? (
                      <div
                        className="rospin-alert rospin-alert-error"
                        style={{ marginTop: '0.75rem', marginBottom: 0 }}
                      >
                        <strong>{t.dashboard.rejectedReasonPrefix}</strong>{' '}
                        {expense.rejectionReason}
                      </div>
                    ) : null}

                    <div className="rospin-row-actions">
                      <Link
                        href={`/${locale}/volunteer/expenses/${encodeURIComponent(expense.id)}`}
                        className="rospin-btn rospin-btn-secondary rospin-btn-sm"
                      >
                        {actionLabel}
                      </Link>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </>
      ) : null}
    </AppShell>
  );
}
