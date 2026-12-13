'use client';

import { Fragment, useEffect, useState, type ReactNode } from 'react';
import {
  defaultVolunteerApiClient,
  type SupportedLocale,
  type ViewerSessionDto,
} from '@/lib/client';
import { LoadState } from '@/components/operations/ExpenseReadPanels';
import { AppShell } from '@/components/shared/AppShell';
import { useRedirectIfUnauthenticated } from '@/components/shared/auth-redirect';

/** Page frame for the P2 screens: loads the session and remounts the content when the user changes. */
export function ViewerPage({
  locale,
  path,
  title,
  subtitle,
  noSession,
  clearCache,
  children,
}: {
  readonly locale: SupportedLocale;
  readonly path: string;
  readonly title: string;
  readonly subtitle: string;
  readonly noSession: string;
  /** Drops the in-memory CSRF token; must be a stable function. */
  readonly clearCache: () => void;
  readonly children: (viewer: ViewerSessionDto) => ReactNode;
}) {
  const [viewer, setViewer] = useState<ViewerSessionDto | null | undefined>();
  const [error, setError] = useState<true>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    clearCache();
    void defaultVolunteerApiClient.getSession().then(
      (value) => {
        if (!active) return;
        setViewer(value);
        setError(undefined);
      },
      () => {
        if (active) setError(true);
      }
    );
    return () => {
      active = false;
    };
  }, [attempt, clearCache]);

  useRedirectIfUnauthenticated(locale, viewer === null);
  return (
    <AppShell
      locale={locale}
      activePath="expense-detail"
      currentPathSuffix={path}
      viewer={viewer ?? null}
      onSignedOut={clearCache}
    >
      <div className="rospin-page-header">
        <div>
          <h1 className="rospin-h1">{title}</h1>
          <p className="rospin-subtitle">{subtitle}</p>
        </div>
      </div>
      {viewer ? (
        <Fragment key={viewer.id}>{children(viewer)}</Fragment>
      ) : viewer === null ? (
        <p>{noSession}</p>
      ) : (
        <LoadState
          locale={locale}
          error={error}
          retry={() => setAttempt((previous) => previous + 1)}
        />
      )}
    </AppShell>
  );
}
