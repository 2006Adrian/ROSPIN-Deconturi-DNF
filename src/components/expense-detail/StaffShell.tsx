'use client';

import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import type { ViewerSessionDto } from '@/shared/dto/expense-dto';
import { defaultStaffApiClient, type StaffApiClient } from './staff-api';
import { getStaffMessages, type StaffLocale } from './staff-i18n';
import './staff-shell.css';

export interface StaffShellProps {
  readonly locale: StaffLocale;
  readonly activeNav: 'coordinator' | 'finance' | 'expense-detail';
  readonly pathSuffix: string;
  readonly viewer: ViewerSessionDto | null;
  readonly apiClient?: StaffApiClient;
  readonly onSignedOut?: () => void;
  readonly children: ReactNode;
}

export function StaffShell({
  locale,
  activeNav,
  pathSuffix,
  viewer,
  apiClient = defaultStaffApiClient,
  onSignedOut,
  children,
}: StaffShellProps) {
  const t = getStaffMessages(locale);
  const [loggingOut, setLoggingOut] = useState(false);

  const otherLocale: StaffLocale = locale === 'ro' ? 'en' : 'ro';
  const normalizedSuffix = pathSuffix.startsWith('/') ? pathSuffix : `/${pathSuffix}`;
  const localeSwitchHref = `/${otherLocale}${normalizedSuffix}`;

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await apiClient.logout();
    } catch {
      apiClient.clearClientCache();
    } finally {
      setLoggingOut(false);
      onSignedOut?.();
      if (typeof window !== 'undefined') {
        window.location.assign(`/${locale}/login`);
      }
    }
  }

  return (
    <div className="staff-shell" data-locale={locale}>
      <a href="#staff-main-content" className="staff-skip-link">
        {t.common.skipToContent}
      </a>
      <div className="staff-ribbon" aria-hidden="true" />
      <div className="staff-demo-bar" role="note">
        {t.common.demoNotice}
      </div>

      <header className="staff-header">
        <div className="staff-header-inner">
          <Link href={`/${locale}/coordinator`} className="staff-brand">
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
            <span>
              <span className="staff-brand-title">{t.common.appTitle}</span>
              <span className="staff-brand-sub">{t.common.moduleTag}</span>
            </span>
          </Link>

          <nav className="staff-nav" aria-label={t.common.navAriaLabel}>
            <Link href={`/${locale}/volunteer`} className="staff-nav-link">
              {t.common.navVolunteer}
            </Link>
            <Link
              href={`/${locale}/coordinator`}
              className="staff-nav-link"
              aria-current={activeNav === 'coordinator' ? 'page' : undefined}
            >
              {t.common.navCoordinator}
            </Link>
            <Link
              href={`/${locale}/finance`}
              className="staff-nav-link"
              aria-current={activeNav === 'finance' ? 'page' : undefined}
            >
              {t.common.navFinance}
            </Link>
            <Link href={`/${locale}/login`} className="staff-nav-link">
              {t.common.navSwitchUser}
            </Link>
          </nav>

          <div className="staff-utilities">
            {viewer ? (
              <span
                className="staff-viewer-pill"
                title={`${viewer.name} (${viewer.roleNames.join(', ')})`}
              >
                {viewer.name}
              </span>
            ) : null}
            <Link
              href={localeSwitchHref}
              hrefLang={otherLocale}
              className="staff-btn staff-btn--sm"
              aria-label={t.common.switchLocaleAriaLabel}
            >
              {t.common.switchLocaleLabel}
            </Link>
            {viewer ? (
              <button
                type="button"
                className="staff-btn staff-btn--sm"
                onClick={handleLogout}
                disabled={loggingOut}
              >
                {loggingOut ? t.common.loggingOut : t.common.logout}
              </button>
            ) : null}
          </div>
        </div>
      </header>

      <main id="staff-main-content" className="staff-main">
        {children}
      </main>
    </div>
  );
}
