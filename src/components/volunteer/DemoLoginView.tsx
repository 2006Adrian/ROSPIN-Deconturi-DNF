'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { AppShell } from '@/components/shared/AppShell';
import { broadcastLogout } from '@/components/shared/auth-redirect';
import { hasExpenseWorkspace, resolveHomePathForViewer } from '@/components/shared/UnifiedTopBar';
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
  const [switchingQuick, setSwitchingQuick] = useState(false);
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
        // Unauthenticated state on account selector is non-fatal
      });
    return () => {
      active = false;
    };
  }, [apiClient, initialViewer]);

  async function signInById(seedUserId: string) {
    if (!seedUserId || pendingUserId !== null || switchingQuick) return;
    setPendingUserId(seedUserId);
    setSwitchingQuick(true);
    setErrorMessage(null);

    try {
      const signedIn = await apiClient.login(seedUserId);
      defaultVolunteerApiClient.clearClientCache();
      defaultStaffApiClient.clearClientCache();
      setViewer(signedIn);
    } catch (err) {
      if (err instanceof ClientApiError) {
        setErrorMessage(translateApiErrorCode(err.code, locale, err.message));
      } else {
        setErrorMessage(translateApiErrorCode('NETWORK_ERROR', locale));
      }
    } finally {
      setPendingUserId(null);
      setSwitchingQuick(false);
    }
  }

  async function handleSignIn(user: DemoSeedUserCard) {
    await signInById(user.id);
  }

  async function handleClearSession() {
    if (switchingQuick || pendingUserId !== null) return;
    setSwitchingQuick(true);
    setErrorMessage(null);
    try {
      await apiClient.logout();
      defaultVolunteerApiClient.clearClientCache();
      defaultStaffApiClient.clearClientCache();
      broadcastLogout();
      setViewer(null);
    } catch {
      defaultVolunteerApiClient.clearClientCache();
      defaultStaffApiClient.clearClientCache();
      broadcastLogout();
      setViewer(null);
    } finally {
      setSwitchingQuick(false);
    }
  }

  const isRo = locale === 'ro';

  return (
    <AppShell
      locale={locale}
      activePath="demo_acc"
      currentPathSuffix="/demo_acc"
      viewer={viewer}
      onSignedOut={() => setViewer(null)}
      onNavigate={onNavigate}
      apiClient={apiClient}
    >
      <div className="rospin-page-header">
        <div>
          <h1 className="rospin-h1">{isRo ? 'Comutator de conturi' : 'Live Account Switcher'}</h1>
          <p className="rospin-subtitle">
            {isRo
              ? 'Selectează rapid rolul activ din lista de mai jos sau alege unul dintre conturile preconfigurate.'
              : 'Quickly switch the active role below or pick any preconfigured account.'}
          </p>
        </div>
      </div>

      <section className="rospin-card" aria-labelledby="demo-quick-switcher-heading">
        <h2 id="demo-quick-switcher-heading" className="rospin-h2">
          {isRo ? 'Schimbare rapidă rol' : 'Quick role switcher'}
        </h2>
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: '0.65rem',
          }}
        >
          <label htmlFor="demo-acc-role-select" className="rospin-label" style={{ margin: 0 }}>
            {t.common.quickRoleLabel}
          </label>
          <select
            id="demo-acc-role-select"
            className="rospin-select"
            style={{ maxWidth: '380px', flex: '1 1 240px' }}
            value={viewer?.id ?? ''}
            disabled={switchingQuick || pendingUserId !== null}
            onChange={(e) => {
              if (e.target.value) {
                void signInById(e.target.value);
              }
            }}
          >
            <option value="">
              {switchingQuick
                ? t.common.switchingRole
                : isRo
                  ? '— Niciun rol atribuit (neautentificat) —'
                  : '— No role assigned (signed out) —'}
            </option>
            {DEMO_SEED_USERS.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name} ({u.roles.map((r) => t.roles[r.role]).join(' + ')})
              </option>
            ))}
          </select>

          {viewer ? (
            <button
              type="button"
              className="rospin-btn rospin-btn-secondary rospin-btn-sm"
              onClick={() => void handleClearSession()}
              disabled={switchingQuick}
            >
              {isRo ? 'Resetează (fără rol)' : 'Clear role (sign out)'}
            </button>
          ) : null}
        </div>
      </section>

      {viewer ? (
        <div className="rospin-alert rospin-alert-success" data-testid="active-session-banner">
          <div>
            <strong>{t.login.activeSessionBanner}</strong> {viewer.name}{' '}
            <span className="rospin-mono">({viewer.email})</span>
          </div>
          {hasExpenseWorkspace(viewer) ? (
            <div className="rospin-row-actions">
              <Link
                href={resolveHomePathForViewer(viewer, locale)}
                className="rospin-btn rospin-btn-primary rospin-btn-sm"
              >
                {isRo ? 'Mergi la panoul rolului activ' : 'Go to active role workspace'}
              </Link>
            </div>
          ) : (
            <p className="rospin-help" style={{ marginTop: '0.45rem' }}>
              {isRo
                ? 'Acest rol nu are panou propriu în Modulul 3 (Deconturi) — poți testa accesul restricționat sau alege un alt rol de mai jos.'
                : 'This role has no dedicated workspace in Module 3 (Expenses) — you can verify access denials or select another role below.'}
            </p>
          )}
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
                        disabled={pendingUserId !== null || switchingQuick}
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
