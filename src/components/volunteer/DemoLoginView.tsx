'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { AppShell } from '@/components/shared/AppShell';
import { defaultStaffApiClient } from '@/components/expense-detail/staff-api';
import {
  ClientApiError,
  DEMO_SEED_USERS,
  defaultVolunteerApiClient,
  getVolunteerMessages,
  translateApiErrorCode,
  type DemoSeedUserCard,
  type DemoUserGroup,
  type SupportedLocale,
  type ViewerSessionDto,
  type VolunteerApiClient,
} from '@/lib/client';

export interface DemoLoginViewProps {
  readonly locale: SupportedLocale;
  readonly initialViewer?: ViewerSessionDto | null;
  readonly onNavigate?: (href: string) => void;
  readonly apiClient?: VolunteerApiClient;
}

const GROUP_ORDER: readonly DemoUserGroup[] = ['volunteer', 'coordinator', 'finance', 'other'];

export function DemoLoginView({
  locale,
  initialViewer = null,
  onNavigate,
  apiClient = defaultVolunteerApiClient,
}: DemoLoginViewProps) {
  const t = getVolunteerMessages(locale);
  const [viewer, setViewer] = useState<ViewerSessionDto | null>(initialViewer);
  const [groupFilter, setGroupFilter] = useState<'ALL' | DemoUserGroup>('ALL');
  const [pendingUserId, setPendingUserId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (initialViewer !== null) return;
    let active = true;
    apiClient
      .getSession()
      .then((sessionUser) => {
        if (active) setViewer(sessionUser);
      })
      .catch(() => {
        // Unauthenticated or transient error on login screen is non-fatal
      });
    return () => {
      active = false;
    };
  }, [apiClient, initialViewer]);

  async function handleSignIn(user: DemoSeedUserCard) {
    if (pendingUserId !== null) return;
    setPendingUserId(user.id);
    setErrorMessage(null);

    try {
      const signedIn = await apiClient.login(user.id);
      defaultStaffApiClient.clearClientCache();
      setViewer(signedIn);
      const roles = new Set(signedIn.roleNames);
      const target =
        roles.has('FINANCIAR') && !roles.has('VOLUNTAR')
          ? `/${locale}/finance`
          : roles.has('COORDONATOR_FILIALA') && !roles.has('VOLUNTAR')
            ? `/${locale}/coordinator`
            : roles.has('ADMIN') && !roles.has('VOLUNTAR')
              ? `/${locale}/admin`
              : roles.has('VOLUNTAR')
                ? `/${locale}/volunteer`
                : `/${locale}/admin`;
      if (onNavigate) {
        onNavigate(target);
      } else if (typeof window !== 'undefined') {
        window.location.assign(target);
      }
    } catch (err) {
      if (err instanceof ClientApiError) {
        setErrorMessage(translateApiErrorCode(err.code, locale, err.message));
      } else {
        setErrorMessage(translateApiErrorCode('NETWORK_ERROR', locale));
      }
    } finally {
      setPendingUserId(null);
    }
  }

  return (
    <AppShell
      locale={locale}
      activePath="login"
      currentPathSuffix="/login"
      viewer={viewer}
      onSignedOut={() => setViewer(null)}
      onNavigate={onNavigate}
      apiClient={apiClient}
    >
      <div className="rospin-page-header">
        <div>
          <h1 className="rospin-h1">{t.login.title}</h1>
          <p className="rospin-subtitle">{t.login.subtitle}</p>
        </div>
      </div>

      <div className="rospin-alert rospin-alert-info" role="note">
        {t.login.disclaimer}
      </div>

      {viewer ? (
        <div className="rospin-alert rospin-alert-success" data-testid="active-session-banner">
          <div>
            <strong>{t.login.activeSessionBanner}</strong> {viewer.name}{' '}
            <span className="rospin-mono">({viewer.email})</span>
          </div>
          <div className="rospin-row-actions">
            <Link
              href={`/${locale}/volunteer`}
              className="rospin-btn rospin-btn-primary rospin-btn-sm"
            >
              {t.login.continueAsVolunteer}
            </Link>
            {viewer.roleNames.includes('COORDONATOR_FILIALA') ||
            viewer.roleNames.includes('ADMIN') ? (
              <Link
                href={`/${locale}/coordinator`}
                className="rospin-btn rospin-btn-secondary rospin-btn-sm"
              >
                {t.login.continueAsCoordinator}
              </Link>
            ) : null}
            {viewer.roleNames.includes('FINANCIAR') || viewer.roleNames.includes('ADMIN') ? (
              <Link
                href={`/${locale}/finance`}
                className="rospin-btn rospin-btn-secondary rospin-btn-sm"
              >
                {t.login.continueAsFinance}
              </Link>
            ) : null}
            <Link
              href={`/${locale}/admin`}
              className="rospin-btn rospin-btn-secondary rospin-btn-sm"
            >
              {t.login.continueAsAdmin}
            </Link>
          </div>
        </div>
      ) : null}

      {errorMessage ? (
        <div className="rospin-alert rospin-alert-error" role="alert">
          {errorMessage}
        </div>
      ) : null}

      <div className="rospin-pill-group" role="group" aria-label={t.login.roleGroupFilterAriaLabel}>
        <button
          type="button"
          className="rospin-pill"
          aria-pressed={groupFilter === 'ALL'}
          onClick={() => setGroupFilter('ALL')}
        >
          {t.login.filterAll} ({DEMO_SEED_USERS.length})
        </button>
        {GROUP_ORDER.map((groupKey) => {
          const count = DEMO_SEED_USERS.filter((u) => u.group === groupKey).length;
          return (
            <button
              key={groupKey}
              type="button"
              className="rospin-pill"
              aria-pressed={groupFilter === groupKey}
              onClick={() => setGroupFilter(groupKey)}
            >
              {t.login.groups[groupKey].split(' (')[0]} ({count})
            </button>
          );
        })}
      </div>

      {GROUP_ORDER.filter((g) => groupFilter === 'ALL' || groupFilter === g).map((groupKey) => {
        const users = DEMO_SEED_USERS.filter((u) => u.group === groupKey);
        return (
          <section
            key={groupKey}
            aria-labelledby={`login-group-${groupKey}`}
            style={{ marginBottom: '1.5rem' }}
          >
            <h2 id={`login-group-${groupKey}`} className="rospin-h2">
              {t.login.groups[groupKey]}
            </h2>
            <div className="rospin-grid rospin-grid-2">
              {users.map((user) => {
                const isCurrent = viewer?.id === user.id;
                const isPending = pendingUserId === user.id;
                return (
                  <article
                    key={user.id}
                    className={`rospin-card${isCurrent ? ' rospin-card-active' : ''}`}
                    data-seed-user-id={user.id}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'flex-start',
                        gap: '0.5rem',
                        flexWrap: 'wrap',
                      }}
                    >
                      <div>
                        <h3 className="rospin-h3">{user.name}</h3>
                        <p className="rospin-help rospin-mono">{user.email}</p>
                      </div>
                      <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                        {isCurrent ? (
                          <span className="rospin-badge rospin-badge-paid">
                            ● {t.login.activeNow}
                          </span>
                        ) : null}
                        {user.branch ? (
                          <span className="rospin-badge">{t.branches[user.branch]}</span>
                        ) : (
                          <span className="rospin-badge">{t.common.globalScope}</span>
                        )}
                      </div>
                    </div>

                    <div className="rospin-row-actions" style={{ marginTop: '0.5rem' }}>
                      {user.roles.map((grant, idx) => (
                        <span key={`${user.id}-${grant.role}-${idx}`} className="rospin-badge">
                          {t.roles[grant.role]}
                          {grant.branch
                            ? ` · ${t.branches[grant.branch]}`
                            : ` · ${t.common.globalScope}`}
                        </span>
                      ))}
                    </div>

                    {user.badgeKey ? (
                      <div style={{ marginTop: '0.5rem' }}>
                        <span className="rospin-badge rospin-badge-verified">
                          {t.login.badges[user.badgeKey]}
                        </span>
                      </div>
                    ) : null}

                    <div className="rospin-row-actions">
                      <button
                        type="button"
                        className={`rospin-btn rospin-btn-sm ${isCurrent ? 'rospin-btn-secondary' : 'rospin-btn-primary'}`}
                        onClick={() => handleSignIn(user)}
                        disabled={pendingUserId !== null}
                      >
                        {isPending ? t.login.signingIn : t.login.signInAs}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        );
      })}
    </AppShell>
  );
}
