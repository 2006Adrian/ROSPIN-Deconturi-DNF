'use client';

import { DashboardSummary, StaffQueueSearch } from '@/components/operations/ExpenseReadPanels';
import { useOperationsSettings } from '@/components/operations/OperationsSettings';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { StaffShell } from '@/components/expense-detail/StaffShell';
import { ExpenseStatusBadge } from '@/components/expense-detail/StatusBadge';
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
import { resolveHomePathForViewer } from '@/components/shared/UnifiedTopBar';
import {
  ALL_OFFICIAL_ROSPIN_ROLES,
  DEMO_SEED_USERS,
  defaultVolunteerApiClient,
  getVolunteerMessages,
  type RoleCode,
} from '@/lib/client';
import type { ExpenseDto, ViewerSessionDto } from '@/shared/dto/expense-dto';

export interface AdminOversightViewProps {
  readonly locale: StaffLocale;
  readonly initialViewer?: ViewerSessionDto | null;
  readonly initialExpenses?: readonly ExpenseDto[];
  readonly apiClient?: StaffApiClient;
}

const ROLE_REPRESENTATIVE_SEED_ID: Record<RoleCode, string> = {
  ADMIN: 'seed-user-admin',
  FINANCIAR: 'seed-user-financiar-global',
  COORDONATOR_FILIALA: 'seed-user-coord-cluj',
  VOLUNTAR: 'seed-user-voluntar-cluj',
  RESPONSABIL_VOLUNTARI: 'seed-user-resp-voluntari',
  EDITOR_CURS: 'seed-user-editor-curs',
  EDITOR_STIRI: 'seed-user-editor-stiri',
  STAFF_EVENIMENT: 'seed-user-staff-eveniment',
  PARTICIPANT: 'seed-user-participant',
};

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
  const [switchingSeedId, setSwitchingSeedId] = useState<string | null>(null);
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

  async function handleQuickSwitch(seedUserId: string, stayOnAdmin: boolean) {
    if (switchingSeedId) return;
    setSwitchingSeedId(seedUserId);
    setErrorBanner(null);
    try {
      const signedIn = await defaultVolunteerApiClient.login(seedUserId);
      defaultVolunteerApiClient.clearClientCache();
      defaultStaffApiClient.clearClientCache();
      setViewer(signedIn);
      if (stayOnAdmin) {
        await loadData();
      } else if (typeof window !== 'undefined') {
        window.location.assign(resolveHomePathForViewer(signedIn, locale));
      }
    } catch {
      setErrorBanner(t.errors.NETWORK_ERROR);
    } finally {
      setSwitchingSeedId(null);
    }
  }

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
          {viewer && !isAdmin ? (
            <button
              type="button"
              className="staff-btn staff-btn--primary staff-btn--sm"
              disabled={switchingSeedId !== null}
              onClick={() => void handleQuickSwitch('seed-user-admin', true)}
            >
              {t.admin.switchToAdminOversightBtn}
            </button>
          ) : null}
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
      </div>

      {errorBanner ? (
        <div className="staff-alert staff-alert--error" role="alert">
          <span>{errorBanner}</span>
        </div>
      ) : null}

      {!viewer ? (
        <div className="staff-card">
          <h2 className="staff-card-title">{t.common.unauthenticatedTitle}</h2>
          <p className="staff-subtitle" style={{ marginBottom: '0.9rem' }}>
            {t.common.unauthenticatedHint}
          </p>
          <Link href={`/${locale}/login`} className="staff-btn staff-btn--primary">
            {t.common.goToLogin}
          </Link>
        </div>
      ) : (
        <>
          <section className="staff-card" aria-labelledby="admin-roles-heading">
            <h2 id="admin-roles-heading" className="staff-card-title">
              {t.admin.rolesTitle}
            </h2>
            <p className="staff-subtitle" style={{ marginBottom: '0.9rem' }}>
              {t.admin.rolesSubtitle}
            </p>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(min(260px, 100%), 1fr))',
                gap: '0.75rem',
              }}
            >
              {ALL_OFFICIAL_ROSPIN_ROLES.map((roleCode) => {
                const seedId = ROLE_REPRESENTATIVE_SEED_ID[roleCode];
                const demoUser = DEMO_SEED_USERS.find((u) => u.id === seedId);
                const isCurrentRole = viewer?.roleNames.includes(roleCode) ?? false;
                const stayHere =
                  roleCode === 'ADMIN' ||
                  (roleCode !== 'VOLUNTAR' &&
                    roleCode !== 'COORDONATOR_FILIALA' &&
                    roleCode !== 'FINANCIAR');

                return (
                  <article
                    key={roleCode}
                    style={{
                      background: isCurrentRole
                        ? 'rgba(255, 209, 45, 0.08)'
                        : 'rgba(255,255,255,0.02)',
                      border: isCurrentRole
                        ? '1px solid rgba(255, 209, 45, 0.45)'
                        : '1px solid rgba(255, 255, 255, 0.1)',
                      borderRadius: '12px',
                      padding: '0.85rem',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                      gap: '0.55rem',
                    }}
                  >
                    <div>
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: '0.4rem',
                          flexWrap: 'wrap',
                        }}
                      >
                        <strong style={{ fontSize: '0.92rem' }}>{vt.roles[roleCode]}</strong>
                        {isCurrentRole ? (
                          <span className="staff-badge staff-badge--verified">
                            {t.admin.activeRoleBadge}
                          </span>
                        ) : null}
                      </div>
                      <p
                        style={{
                          margin: '0.35rem 0 0',
                          fontSize: '0.8rem',
                          color: 'var(--staff-text-secondary)',
                        }}
                      >
                        {t.admin.roleDescriptions[roleCode]}
                      </p>
                      {demoUser ? (
                        <p
                          className="staff-mono"
                          style={{
                            margin: '0.35rem 0 0',
                            fontSize: '0.74rem',
                            color: 'var(--staff-text-muted)',
                          }}
                        >
                          {demoUser.name}
                        </p>
                      ) : null}
                    </div>

                    <div>
                      <button
                        type="button"
                        className={`staff-btn staff-btn--sm ${isCurrentRole ? '' : 'staff-btn--primary'}`}
                        disabled={switchingSeedId !== null}
                        onClick={() => void handleQuickSwitch(seedId, stayHere)}
                      >
                        {switchingSeedId === seedId
                          ? t.common.pendingAction
                          : t.admin.testAsRoleBtn}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>

          <section
            className="staff-card"
            aria-labelledby="admin-oversight-heading"
            style={{ marginTop: '1rem' }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'flex-start',
                gap: '0.75rem',
                flexWrap: 'wrap',
                marginBottom: '0.75rem',
              }}
            >
              <div>
                <h2 id="admin-oversight-heading" className="staff-card-title">
                  {t.admin.oversightTitle}
                </h2>
                <p className="staff-subtitle">{t.admin.oversightReadOnlyNote}</p>
              </div>
              {!isAdmin ? (
                <button
                  type="button"
                  className="staff-btn staff-btn--primary staff-btn--sm"
                  disabled={switchingSeedId !== null}
                  onClick={() => void handleQuickSwitch('seed-user-admin', true)}
                >
                  {t.admin.switchToAdminOversightBtn}
                </button>
              ) : null}
            </div>

            {!isAdmin ? (
              <div className="staff-alert staff-alert--warn" role="note">
                <span>{t.admin.notAdminHint}</span>
              </div>
            ) : null}

            {operationsEnabled && viewer && isAdmin ? (
              <div key={viewer.id} style={{ marginBottom: '1rem' }}>
                <DashboardSummary locale={locale} />
                <StaffQueueSearch locale={locale} />
              </div>
            ) : null}

            {loading ? (
              <p className="staff-subtitle" role="status">
                {t.common.loading}
              </p>
            ) : (
              <>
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
                              <span className="staff-mono">
                                {expense.ibanMasked ?? t.common.noIban}
                              </span>{' '}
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
              </>
            )}
          </section>
        </>
      )}
    </StaffShell>
  );
}
