'use client';

import Link from 'next/link';
import { useEffect } from 'react';
import {
  defaultVolunteerApiClient,
  getVolunteerMessages,
  type SupportedLocale,
  type ViewerSessionDto,
} from '@/lib/client';
import { advanceTabs } from '@/components/advances/advance-domain';
import { viewableBudgetBranches } from '@/components/budgets/budget-domain';
import { InboxBadge } from '@/components/operations/InboxBadge';
import { useOperationsSettings } from '@/components/operations/OperationsSettings';
import { AUTH_BROADCAST_CHANNEL, redirectToLogin } from './auth-redirect';
import { ScrollProgressBar } from './ScrollProgressBar';
import './unified-topbar.css';

export type UnifiedNavKey =
  | 'login'
  | 'demo_acc'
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

export function hasExpenseWorkspace(viewer: ViewerSessionDto | null): boolean {
  if (!viewer) return false;
  const roles = new Set(viewer.roleNames);
  return (
    roles.has('VOLUNTAR') ||
    roles.has('COORDONATOR_FILIALA') ||
    roles.has('FINANCIAR') ||
    roles.has('ADMIN')
  );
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
  return `/${locale}/login`;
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

  const roles = new Set(viewer?.roleNames ?? []);
  const showVolunteerNav = Boolean(viewer && roles.has('VOLUNTAR'));
  const showCoordinatorNav = Boolean(viewer && roles.has('COORDONATOR_FILIALA'));
  const showFinanceNav = Boolean(viewer && roles.has('FINANCIAR'));
  const showAdminNav = Boolean(viewer && roles.has('ADMIN'));
  const showBudgetsNav = Boolean(
    budgetsEnabled && viewer && viewableBudgetBranches(viewer).length > 0
  );
  const showAdvancesNav = Boolean(advancesEnabled && viewer && advanceTabs(viewer).length > 0);
  const isProtectedPage = activeNav !== 'login' && activeNav !== 'demo_acc';

  useEffect(() => {
    if (!isProtectedPage || typeof window === 'undefined') return;
    let cancelled = false;

    const verifySession = () => {
      void defaultVolunteerApiClient
        .getSession()
        .then((current) => {
          if (!cancelled && !current) {
            redirectToLogin(locale);
          }
        })
        .catch(() => {
          // Ignore transient network errors during focus check
        });
    };

    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel(AUTH_BROADCAST_CHANNEL);
        channel.onmessage = (event: MessageEvent<{ readonly type?: string }>) => {
          if (event.data?.type === 'logout') {
            redirectToLogin(locale);
          }
        };
      } catch {
        channel = null;
      }
    }

    const handleVisibility = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        verifySession();
      }
    };

    window.addEventListener('focus', verifySession);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      cancelled = true;
      channel?.close();
      window.removeEventListener('focus', verifySession);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [isProtectedPage, locale]);

  return (
    <>
      <a href={skipTargetHref} className="rospin-unified-skip-link">
        {t.common.skipToContent}
      </a>
      <ScrollProgressBar locale={locale} />
      <div className="rospin-unified-demo-bar" role="note">
        {t.common.demoNotice}
      </div>

      <header className="rospin-unified-header">
        <div className="rospin-unified-header-inner">
          <Link href={brandHref} className="rospin-unified-brand">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/favicon.png"
              alt=""
              width={28}
              height={28}
              aria-hidden="true"
              style={{ flexShrink: 0, width: 28, height: 28, objectFit: 'contain' }}
            />
            <span>
              <span className="rospin-unified-brand-title">{t.common.appTitle}</span>
              <span className="rospin-unified-brand-sub">{t.common.moduleTag}</span>
            </span>
          </Link>

          <nav className="rospin-unified-nav" aria-label={t.common.navAriaLabel}>
            <Link
              href={switchLocaleHref}
              className="rospin-unified-btn"
              hrefLang={otherLocale}
              aria-label={t.common.switchLanguageAriaLabel}
            >
              {t.common.switchLanguage}
            </Link>

            {showVolunteerNav ? (
              <>
                <Link
                  href={`/${locale}/volunteer`}
                  className="rospin-unified-nav-link"
                  aria-current={activeNav === 'volunteer' ? 'page' : undefined}
                >
                  {t.common.navVolunteer}
                </Link>
                <Link
                  href={`/${locale}/volunteer/expenses/new`}
                  className="rospin-unified-nav-link"
                  aria-current={activeNav === 'new-expense' ? 'page' : undefined}
                >
                  {t.common.navNewExpense}
                </Link>
              </>
            ) : null}

            {showCoordinatorNav ? (
              <Link
                href={`/${locale}/coordinator`}
                className="rospin-unified-nav-link"
                aria-current={activeNav === 'coordinator' ? 'page' : undefined}
              >
                {t.common.navCoordinator}
              </Link>
            ) : null}

            {showFinanceNav ? (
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

            {showAdminNav ? (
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

          {viewer ? (
            <div className="rospin-unified-utilities">
              <span
                className="rospin-unified-user-chip"
                data-testid="active-user-chip"
                title={`${viewer.name} (${viewer.roleNames.join(', ')})`}
              >
                {viewer.name}
              </span>

              <button
                type="button"
                className="rospin-unified-btn"
                onClick={() => void onLogout()}
                disabled={loggingOut}
              >
                {loggingOut ? t.common.loggingOut : t.common.logout}
              </button>
            </div>
          ) : null}
        </div>
      </header>
    </>
  );
}
