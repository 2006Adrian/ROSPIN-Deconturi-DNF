'use client';

import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import {
  defaultVolunteerApiClient,
  getVolunteerMessages,
  type SupportedLocale,
  type ViewerSessionDto,
  type VolunteerApiClient,
} from '@/lib/client';
import './rospin-shell.css';

export interface AppShellProps {
  readonly locale: SupportedLocale;
  readonly activePath: 'login' | 'volunteer' | 'new-expense' | 'expense-detail';
  readonly currentPathSuffix: string;
  readonly viewer: ViewerSessionDto | null;
  readonly onSignedOut?: () => void;
  readonly onNavigate?: (href: string) => void;
  readonly apiClient?: VolunteerApiClient;
  readonly children: ReactNode;
}

export function AppShell({
  locale,
  activePath,
  currentPathSuffix,
  viewer,
  onSignedOut,
  onNavigate,
  apiClient = defaultVolunteerApiClient,
  children,
}: AppShellProps) {
  const t = getVolunteerMessages(locale);
  const [loggingOut, setLoggingOut] = useState(false);

  const otherLocale: SupportedLocale = locale === 'ro' ? 'en' : 'ro';
  const normalizedSuffix = currentPathSuffix.startsWith('/')
    ? currentPathSuffix
    : `/${currentPathSuffix}`;
  const switchLocaleHref = `/${otherLocale}${normalizedSuffix}`;

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await apiClient.logout();
    } catch {
      // Clear local client cache even if session already expired
      apiClient.clearClientCache();
    } finally {
      setLoggingOut(false);
      onSignedOut?.();
      const target = `/${locale}/login`;
      if (onNavigate) {
        onNavigate(target);
      } else if (typeof window !== 'undefined') {
        window.location.assign(target);
      }
    }
  }

  return (
    <div className="rospin-shell" data-locale={locale}>
      <a href="#main-content" className="rospin-skip-link">
        {t.common.skipToContent}
      </a>
      <div className="rospin-ribbon" aria-hidden="true" />
      <div className="rospin-demo-banner" role="note">
        {t.common.demoNotice}
      </div>

      <header className="rospin-header">
        <div className="rospin-header-inner">
          <div className="rospin-brand">
            <svg
              width="30"
              height="30"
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
            <div className="rospin-brand-text">
              <Link href={`/${locale}/volunteer`} className="rospin-brand-title">
                {t.common.appTitle}
              </Link>
              <span className="rospin-brand-tag">{t.common.moduleTag}</span>
            </div>
          </div>

          <nav className="rospin-nav" aria-label={t.common.navAriaLabel}>
            <Link
              href={`/${locale}/volunteer`}
              className="rospin-nav-link"
              aria-current={activePath === 'volunteer' ? 'page' : undefined}
            >
              {t.common.navVolunteer}
            </Link>
            <Link
              href={`/${locale}/volunteer/expenses/new`}
              className="rospin-nav-link"
              aria-current={activePath === 'new-expense' ? 'page' : undefined}
            >
              {t.common.navNewExpense}
            </Link>
            <Link href={`/${locale}/coordinator`} className="rospin-nav-link">
              {t.common.navCoordinator}
            </Link>
            <Link href={`/${locale}/finance`} className="rospin-nav-link">
              {t.common.navFinance}
            </Link>
            <Link
              href={`/${locale}/login`}
              className="rospin-nav-link"
              aria-current={activePath === 'login' ? 'page' : undefined}
            >
              {t.common.navLogin}
            </Link>
            <Link
              href={switchLocaleHref}
              className="rospin-nav-link"
              hrefLang={otherLocale}
              aria-label={t.common.switchLanguageAriaLabel}
            >
              {t.common.switchLanguage}
            </Link>

            {viewer ? (
              <>
                <span className="rospin-user-chip" data-testid="active-user-chip">
                  {viewer.name}
                </span>
                <button
                  type="button"
                  className="rospin-btn rospin-btn-secondary rospin-btn-sm"
                  onClick={handleLogout}
                  disabled={loggingOut}
                >
                  {loggingOut ? t.common.loggingOut : t.common.logout}
                </button>
              </>
            ) : null}
          </nav>
        </div>
      </header>

      <main id="main-content" className="rospin-main">
        {children}
      </main>
    </div>
  );
}
