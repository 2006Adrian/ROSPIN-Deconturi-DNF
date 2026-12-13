'use client';

import { DashboardSummary, StaffQueueSearch } from '@/components/operations/ExpenseReadPanels';
import { useOperationsSettings } from '@/components/operations/OperationsSettings';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { StaffShell } from '@/components/expense-detail/StaffShell';
import { ExpenseStatusBadge } from '@/components/expense-detail/StatusBadge';
import { useRedirectIfUnauthenticated } from '@/components/shared/auth-redirect';
import {
  defaultStaffApiClient,
  StaffApiError,
  type StaffApiClient,
} from '@/components/expense-detail/staff-api';
import {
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
import { getVolunteerMessages } from '@/lib/client';
import type { ExpenseDto, ViewerSessionDto } from '@/shared/dto/expense-dto';

export interface AdminOversightViewProps {
  readonly locale: StaffLocale;
  readonly initialViewer?: ViewerSessionDto | null;
  readonly initialExpenses?: readonly ExpenseDto[];
  readonly apiClient?: StaffApiClient;
}

export function AdminOversightView({
  locale,
  initialViewer,
  initialExpenses,
  apiClient = defaultStaffApiClient,
}: AdminOversightViewProps) {
  const t = getStaffMessages(locale);
  const vt = getVolunteerMessages(locale);

  const [viewer, setViewer] = useState<ViewerSessionDto | null>(initialViewer ?? null);
  const [expenses, setExpenses] = useState<ExpenseDto[]>(
    initialExpenses ? [...initialExpenses] : []
  );
  const [loading, setLoading] = useState<boolean>(initialViewer === undefined);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setErrorBanner(null);
    try {
      const currentViewer = await apiClient.getSession();
      setViewer(currentViewer);
      if (currentViewer) {
        const list = await apiClient.listExpenses();
        setExpenses(list);
      } else {
        setExpenses([]);
      }
    } catch (err) {
      if (err instanceof StaffApiError) {
        const recovery = resolveStaffLoadErrorState(err.status);
        if (recovery.clearViewer) setViewer(null);
        if (recovery.clearLoadedData) setExpenses([]);
        setErrorBanner(translateStaffError(locale, err.code, err.message));
      } else {
        setErrorBanner(t.errors.NETWORK_ERROR);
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

  useRedirectIfUnauthenticated(locale, initialViewer === undefined && !loading && !viewer);

  const isAdmin = hasAnyRole(viewer, 'ADMIN');
  const { enabled: operationsEnabled } = useOperationsSettings();

  const pendingWorkflowCount = useMemo(
    () =>
      expenses.filter(
        (e) => e.status === 'SUBMITTED' || e.status === 'APPROVED' || e.status === 'VERIFIED'
      ).length,
    [expenses]
  );
  const paidCount = useMemo(() => expenses.filter((e) => e.status === 'PAID').length, [expenses]);

  return (
    <StaffShell
      locale={locale}
      activeNav="admin"
      pathSuffix="/admin"
      viewer={viewer}
      apiClient={apiClient}
      onSignedOut={() => {
        setViewer(null);
        setExpenses([]);
      }}
    >
      <div className="staff-page-header">
        <div>
          <h1 className="staff-h1">{t.admin.title}</h1>
          <p className="staff-subtitle">{t.admin.subtitle}</p>
        </div>
        <div className="staff-actions">
          {viewer && isAdmin ? (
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
      </div>

      {errorBanner ? (
        <div className="staff-alert staff-alert--error" role="alert">
          <span>{errorBanner}</span>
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
      ) : !isAdmin ? (
        <div className="staff-card">
          <h2 className="staff-card-title">{t.common.unauthorizedTitle}</h2>
          <p className="staff-subtitle" style={{ marginBottom: '0.9rem' }}>
            {locale === 'ro'
              ? 'Intră în cont ca administrator pentru a accesa această secțiune.'
              : 'Sign in as Administrator to access this section.'}
          </p>
          <Link href={`/${locale}/login`} className="staff-btn staff-btn--primary">
            {t.common.goToLogin}
          </Link>
        </div>
      ) : (
        <section className="staff-card" aria-labelledby="admin-oversight-heading">
          <div style={{ marginBottom: '0.75rem' }}>
            <h2 id="admin-oversight-heading" className="staff-card-title">
              {t.admin.oversightTitle}
            </h2>
            <p className="staff-subtitle">{t.admin.oversightReadOnlyNote}</p>
          </div>

          {operationsEnabled ? (
            <div key={viewer.id} style={{ marginBottom: '1rem' }}>
              <DashboardSummary locale={locale} />
              <StaffQueueSearch locale={locale} />
            </div>
          ) : null}

          <div className="staff-kpi-grid" style={{ marginBottom: '1rem' }}>
            <div className="staff-kpi-card">
              <p className="staff-kpi-label">{t.admin.kpiTotalExpenses}</p>
              <p className="staff-kpi-value">{expenses.length}</p>
            </div>
            <div className="staff-kpi-card staff-kpi-card--yellow">
              <p className="staff-kpi-label">{t.admin.kpiPendingWorkflow}</p>
              <p className="staff-kpi-value">{pendingWorkflowCount}</p>
            </div>
            <div className="staff-kpi-card staff-kpi-card--green">
              <p className="staff-kpi-label">{t.admin.kpiPaidCount}</p>
              <p className="staff-kpi-value">{paidCount}</p>
            </div>
            <div className="staff-kpi-card staff-kpi-card--orange">
              <p className="staff-kpi-label">{t.admin.kpiTotalValue}</p>
              <p className="staff-kpi-value">
                {formatRonFromMinor(sumExpenseTotalsMinor(expenses), locale)}
              </p>
            </div>
          </div>

          {expenses.length === 0 ? (
            <p className="staff-subtitle">{t.admin.emptyExpenses}</p>
          ) : (
            <div className="staff-queue-list">
              {expenses.map((expense) => (
                <article key={expense.id} className="staff-expense-card">
                  <div className="staff-expense-head">
                    <div>
                      <div className="staff-expense-title">
                        <strong>{expense.project ?? t.common.notSet}</strong>
                        <ExpenseStatusBadge status={expense.status} locale={locale} />
                        <span className="staff-badge">{vt.branches[expense.branch]}</span>
                      </div>
                      <p className="staff-expense-meta">
                        {t.common.authorLabel}: {expense.authorName ?? expense.authorId} ·{' '}
                        {t.common.versionLabel} #{expense.version}
                        {expense.submittedAt
                          ? ` · ${t.common.submittedAtLabel}: ${formatDateTime(expense.submittedAt, locale)}`
                          : ''}
                      </p>
                      {/* AC-4 / E07: Admin oversight NEVER renders full IBAN — strictly masked only */}
                      <p className="staff-expense-meta">
                        {t.common.ibanLabel}:{' '}
                        <span className="staff-mono">{expense.ibanMasked ?? t.common.noIban}</span>{' '}
                        <span style={{ color: 'var(--staff-text-muted)' }}>
                          ({t.common.ibanMaskedHint})
                        </span>
                      </p>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <p className="staff-amount">
                        {formatRonFromMinor(expense.totalMinor, locale)}
                      </p>
                      <Link
                        href={`/${locale}/expenses/${encodeURIComponent(expense.id)}`}
                        className="staff-btn staff-btn--sm"
                      >
                        {t.common.viewDetails}
                      </Link>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      )}
    </StaffShell>
  );
}
