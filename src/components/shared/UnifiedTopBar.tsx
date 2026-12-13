'use client';

import Link from 'next/link';
import { useState } from 'react';
import {
  DEMO_SEED_USERS,
  defaultVolunteerApiClient,
  getVolunteerMessages,
  type SupportedLocale,
  type ViewerSessionDto,
} from '@/lib/client';
import { advanceTabs } from '@/components/advances/advance-domain';
import { viewableBudgetBranches } from '@/components/budgets/budget-domain';
import { defaultStaffApiClient } from '@/components/expense-detail/staff-api';
import { InboxBadge } from '@/components/operations/InboxBadge';
import { useOperationsSettings } from '@/components/operations/OperationsSettings';
import './unified-topbar.css';

export type UnifiedNavKey =
  | 'login'
  | 'volunteer'
  | 'new-expense'
  | 'coordinator'
  | 'finance'
  | 'budgets'
  | 'advances'
  | 'admin'
  | 'expense-detail'
  | 'notifications';

export interface UnifiedTopBarProps {
  readonly locale: SupportedLocale;
  readonly activeNav: UnifiedNavKey;
  readonly currentPathSuffix: string;
  readonly skipTargetHref: '#main-content' | '#staff-main-content';
  readonly viewer: ViewerSessionDto | null;
  readonly onLogout: () => Promise<void>;
  readonly loggingOut: boolean;
}

export function resolveHomePathForViewer(
  viewer: ViewerSessionDto | null,
  locale: SupportedLocale
): string {
  if (!viewer) return `/${locale}/login`;
  const roles = new Set(viewer.roleNames);
  if (roles.has('FINANCIAR') && !roles.has('VOLUNTAR')) return `/${locale}/finance`;
  if (roles.has('COORDONATOR_FILIALA') && !roles.has('VOLUNTAR')) return `/${locale}/coordinator`;
  if (roles.has('ADMIN') && !roles.has('VOLUNTAR')) return `/${locale}/admin`;
  if (roles.has('VOLUNTAR')) return `/${locale}/volunteer`;
  return `/${locale}/admin`;
}

export function UnifiedTopBar({
  locale,
  activeNav,
  currentPathSuffix,
  skipTargetHref,
  viewer,
  onLogout,
  loggingOut,
}: UnifiedTopBarProps) {
  const t = getVolunteerMessages(locale);
  const {
    enabled: operationsEnabled,
    budgets: budgetsEnabled,
    advances: advancesEnabled,
  } = useOperationsSettings();
  const [switchingRole, setSwitchingRole] = useState(false);

  const otherLocale: SupportedLocale = locale === 'ro' ? 'en' : 'ro';
  const normalizedSuffix = currentPathSuffix.startsWith('/')
    ? currentPathSuffix
    : `/${currentPathSuffix}`;
  const switchLocaleHref = `/${otherLocale}${normalizedSuffix}`;
  const brandHref = resolveHomePathForViewer(viewer, locale);
  const resolvedActiveNav: UnifiedNavKey =
    activeNav === 'budgets' || normalizedSuffix === '/budgets'
      ? 'budgets'
      : activeNav === 'advances' || normalizedSuffix === '/advances'
        ? 'advances'
        : activeNav;
  const showBudgetsNav = Boolean(
    budgetsEnabled && viewer && viewableBudgetBranches(viewer).length > 0
  );
  const showAdvancesNav = Boolean(advancesEnabled && viewer && advanceTabs(viewer).length > 0);
  // Only the pages this account can use. The demo page with the role switcher stays for everyone.
  const roles = new Set(viewer?.roleNames ?? []);
  const isVolunteer = roles.has('VOLUNTAR');
  const canReview = roles.has('COORDONATOR_FILIALA') || roles.has('ADMIN');
  const canFinance = roles.has('FINANCIAR') || roles.has('ADMIN');

  async function handleQuickRoleChange(seedUserId: string) {
    if (!seedUserId || switchingRole || seedUserId === viewer?.id) return;
    setSwitchingRole(true);
    try {
      const signedIn = await defaultVolunteerApiClient.login(seedUserId);
      // [V2 §9] A same-route user switch must wipe every in-memory cache (drafts, IBAN previews,
      // cached CSRF tokens) before the new session becomes visible. `router.push()` does NOT
      // remount same-URL route components, so always force a full document navigation.
      defaultVolunteerApiClient.clearClientCache();
      defaultStaffApiClient.clearClientCache();
      const target =
        resolvedActiveNav === 'expense-detail' ||
        resolvedActiveNav === 'admin' ||
        resolvedActiveNav === 'budgets' ||
        resolvedActiveNav === 'advances'
          ? `/${locale}${normalizedSuffix}`
          : resolveHomePathForViewer(signedIn, locale);
      if (typeof window !== 'undefined') {
        window.location.assign(target);
      }
    } catch {
      if (typeof window !== 'undefined') {
        window.location.assign(`/${locale}/login`);
      }
    } finally {
      setSwitchingRole(false);
    }
  }

  return (
    <>
      <a href={skipTargetHref} className="rospin-unified-skip-link">
        {t.common.skipToContent}
      </a>
      <div className="rospin-unified-ribbon" aria-hidden="true" />
      <div className="rospin-unified-demo-bar" role="note">
        {t.common.demoNotice}
      </div>

      <header className="rospin-unified-header">
        <div className="rospin-unified-header-inner">
          <Link href={brandHref} className="rospin-unified-brand">
            <svg
              width="28"
              height="28"
              viewBox="0 0 32 32"
              fill="none"
              aria-hidden="true"
              style={{ flexShrink: 0 }}
            >
              <circle cx="16" cy="16" r="13" stroke="#14b4e4" strokeWidth="2" />
              <ellipse
                cx="16"
                cy="16"
                rx="13"
                ry="5.5"
                transform="rotate(-24 16 16)"
                stroke="#ffd12d"
                strokeWidth="2"
              />
              <circle cx="24" cy="10" r="2.6" fill="#f46c34" />
            </svg>
            <span>
              <span className="rospin-unified-brand-title">{t.common.appTitle}</span>
              <span className="rospin-unified-brand-sub">{t.common.moduleTag}</span>
            </span>
          </Link>

          <nav className="rospin-unified-nav" aria-label={t.common.navAriaLabel}>
            {isVolunteer ? (
              <Link
                href={`/${locale}/volunteer`}
                className="rospin-unified-nav-link"
                aria-current={activeNav === 'volunteer' ? 'page' : undefined}
              >
                {t.common.navVolunteer}
              </Link>
            ) : null}
            {isVolunteer ? (
              <Link
                href={`/${locale}/volunteer/expenses/new`}
                className="rospin-unified-nav-link"
                aria-current={activeNav === 'new-expense' ? 'page' : undefined}
              >
                {t.common.navNewExpense}
              </Link>
            ) : null}
            {canReview ? (
              <Link
                href={`/${locale}/coordinator`}
                className="rospin-unified-nav-link"
                aria-current={activeNav === 'coordinator' ? 'page' : undefined}
              >
                {t.common.navCoordinator}
              </Link>
            ) : null}
            {canFinance ? (
              <Link
                href={`/${locale}/finance`}
                className="rospin-unified-nav-link"
                aria-current={resolvedActiveNav === 'finance' ? 'page' : undefined}
              >
                {t.common.navFinance}
              </Link>
            ) : null}
            {showBudgetsNav ? (
              <Link
                href={`/${locale}/budgets`}
                className="rospin-unified-nav-link"
                aria-current={resolvedActiveNav === 'budgets' ? 'page' : undefined}
              >
                {t.common.navBudgets}
              </Link>
            ) : null}
            {showAdvancesNav ? (
              <Link
                href={`/${locale}/advances`}
                className="rospin-unified-nav-link"
                aria-current={resolvedActiveNav === 'advances' ? 'page' : undefined}
              >
                {t.common.navAdvances}
              </Link>
            ) : null}
            {viewer ? (
              <Link
                href={`/${locale}/admin`}
                className="rospin-unified-nav-link"
                aria-current={activeNav === 'admin' ? 'page' : undefined}
              >
                {t.common.navAdmin}
              </Link>
            ) : null}
            {!viewer ? (
              <Link
                href={`/${locale}/login`}
                className="rospin-unified-nav-link"
                aria-current={activeNav === 'login' ? 'page' : undefined}
              >
                {t.common.navLogin}
              </Link>
            ) : null}
            {operationsEnabled && viewer ? (
              <InboxBadge key={viewer.id} locale={locale} active={activeNav === 'notifications'} />
            ) : null}
          </nav>

          <div className="rospin-unified-utilities">
            <div className="rospin-quick-role-wrap">
              <label htmlFor="rospin-quick-role-select" className="rospin-quick-role-label">
                {t.common.quickRoleLabel}
              </label>
              <select
                id="rospin-quick-role-select"
                className="rospin-quick-role-select"
                value={viewer?.id ?? ''}
                disabled={switchingRole}
                onChange={(e) => void handleQuickRoleChange(e.target.value)}
              >
                <option value="">
                  {switchingRole ? t.common.switchingRole : t.common.quickRolePlaceholder}
                </option>
                {DEMO_SEED_USERS.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} ({u.roles.map((r) => t.roles[r.role]).join(' + ')})
                  </option>
                ))}
              </select>
            </div>

            {viewer ? (
              <span
                className="rospin-unified-user-chip"
                data-testid="active-user-chip"
                title={`${viewer.name} (${viewer.roleNames.join(', ')})`}
              >
                {viewer.name}
              </span>
            ) : null}

            <Link
              href={switchLocaleHref}
              className="rospin-unified-btn"
              hrefLang={otherLocale}
              aria-label={t.common.switchLanguageAriaLabel}
            >
              {t.common.switchLanguage}
            </Link>

            {viewer ? (
              <button
                type="button"
                className="rospin-unified-btn"
                onClick={() => void onLogout()}
                disabled={loggingOut}
              >
                {loggingOut ? t.common.loggingOut : t.common.logout}
              </button>
            ) : null}
          </div>
        </div>
      </header>
    </>
  );
}
