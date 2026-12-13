'use client';

import { useState, type ReactNode } from 'react';
import {
  defaultVolunteerApiClient,
  type SupportedLocale,
  type ViewerSessionDto,
  type VolunteerApiClient,
} from '@/lib/client';
import { defaultStaffApiClient } from '@/components/expense-detail/staff-api';
import { UnifiedTopBar, type UnifiedNavKey } from './UnifiedTopBar';
import { broadcastLogout } from './auth-redirect';
import './rospin-shell.css';

export interface AppShellProps {
  readonly locale: SupportedLocale;
  readonly activePath: UnifiedNavKey;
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
  const [loggingOut, setLoggingOut] = useState(false);

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await apiClient.logout();
    } catch {
      apiClient.clearClientCache();
    } finally {
      defaultVolunteerApiClient.clearClientCache();
      defaultStaffApiClient.clearClientCache();
      setLoggingOut(false);
      broadcastLogout();
      onSignedOut?.();
      const target = `/${locale}/login`;
      if (onNavigate) {
        onNavigate(target);
      } else if (typeof window !== 'undefined') {
        window.location.replace(target);
      }
    }
  }

  return (
    <div className="rospin-shell" data-locale={locale}>
      <UnifiedTopBar
        locale={locale}
        activeNav={activePath}
        currentPathSuffix={currentPathSuffix}
        skipTargetHref="#main-content"
        viewer={viewer}
        onLogout={handleLogout}
        loggingOut={loggingOut}
      />

      <main id="main-content" className="rospin-main">
        {children}
      </main>
    </div>
  );
}
