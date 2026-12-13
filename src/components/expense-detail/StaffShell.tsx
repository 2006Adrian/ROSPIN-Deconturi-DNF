'use client';

import { useState, type ReactNode } from 'react';
import { UnifiedTopBar, type UnifiedNavKey } from '@/components/shared/UnifiedTopBar';
import { broadcastLogout } from '@/components/shared/auth-redirect';
import { defaultVolunteerApiClient } from '@/lib/client';
import type { ViewerSessionDto } from '@/shared/dto/expense-dto';
import { defaultStaffApiClient, type StaffApiClient } from './staff-api';
import type { StaffLocale } from './staff-i18n';
// The duplicate, revision and dashboard panels use the shared `rospin-*` classes.
import '@/components/shared/rospin-shell.css';
import './staff-shell.css';

export interface StaffShellProps {
  readonly locale: StaffLocale;
  readonly activeNav: Extract<
    UnifiedNavKey,
    'coordinator' | 'finance' | 'admin' | 'expense-detail'
  >;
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
  const [loggingOut, setLoggingOut] = useState(false);

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await apiClient.logout();
    } catch {
      apiClient.clearClientCache();
    } finally {
      defaultStaffApiClient.clearClientCache();
      defaultVolunteerApiClient.clearClientCache();
      setLoggingOut(false);
      broadcastLogout();
      onSignedOut?.();
      if (typeof window !== 'undefined') {
        window.location.replace(`/${locale}/login`);
      }
    }
  }

  return (
    <div className="staff-shell" data-locale={locale}>
      <UnifiedTopBar
        locale={locale}
        activeNav={activeNav}
        currentPathSuffix={pathSuffix}
        skipTargetHref="#staff-main-content"
        viewer={viewer}
        onLogout={handleLogout}
        loggingOut={loggingOut}
      />

      <main id="staff-main-content" className="staff-main">
        {children}
      </main>
    </div>
  );
}
