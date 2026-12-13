'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { AppShell } from '@/components/shared/AppShell';
import { useRedirectIfUnauthenticated } from '@/components/shared/auth-redirect';
import { defaultStaffApiClient } from '@/components/expense-detail/staff-api';
import {
  defaultVolunteerApiClient,
  type SupportedLocale,
  type ViewerSessionDto,
} from '@/lib/client';
import {
  OPERATIONS_INBOX_UPDATED,
  operationsMessages,
  type NotificationItem,
  type Paginated,
} from '@/lib/client/operations';
import { LoadState, PageButtons } from './ExpenseReadPanels';
import { useOperationsRead } from './useOperationsRead';
import styles from './Operations.module.css';

type Inbox = Paginated & { notifications: NotificationItem[] };

function InboxList({ locale }: { readonly locale: SupportedLocale }) {
  const t = operationsMessages(locale);
  const [page, setPage] = useState(1);
  const [version, setVersion] = useState(0);
  const [pending, setPending] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const { result, retry } = useOperationsRead<Inbox>(`/api/notifications?page=${page}`, version);
  async function mark(id: string) {
    setPending(id);
    setFailed(false);
    try {
      await defaultStaffApiClient.markNotificationRead(id);
      setVersion((previous) => previous + 1);
      window.dispatchEvent(new Event(OPERATIONS_INBOX_UPDATED));
    } catch {
      setFailed(true);
    } finally {
      setPending(null);
    }
  }
  if (!result?.data) return <LoadState locale={locale} error={result?.error} retry={retry} />;
  return (
    <div className={styles.stack}>
      {failed ? (
        <p role="alert" className="rospin-alert rospin-alert-error">
          {t.loadError}
        </p>
      ) : null}
      {!result.data.notifications.length ? (
        <div className="rospin-card">
          <p className="rospin-subtitle">{t.empty}</p>
        </div>
      ) : null}
      <ul className={`${styles.stack} ${styles.cleanList}`}>
        {result.data.notifications.map((item) => (
          <li
            key={item.id}
            className={`rospin-card ${styles.stack} ${item.readAt ? '' : styles.unreadCard}`}
            style={{ marginBottom: 0 }}
          >
            <p
              style={{
                margin: 0,
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: '0.5rem',
              }}
            >
              <strong>{t[item.type]}</strong>
              {item.readAt ? null : (
                <span className="rospin-badge rospin-badge-approved">{t.unread}</span>
              )}
            </p>
            <time dateTime={item.createdAt} className={styles.timestamp}>
              {new Date(item.createdAt).toLocaleString(locale, { timeZone: 'Europe/Bucharest' })}
            </time>
            <div className={styles.row}>
              <Link
                href={`/${locale}/expenses/${encodeURIComponent(item.entityId)}`}
                className={styles.itemLink}
              >
                {t.openExpense}
              </Link>
              {item.readAt ? null : (
                <button
                  className="rospin-btn rospin-btn-secondary rospin-btn-sm"
                  type="button"
                  disabled={pending !== null}
                  onClick={() => void mark(item.id)}
                >
                  {t.markRead}
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
      <PageButtons {...result.data} onPage={setPage} locale={locale} />
    </div>
  );
}

export function NotificationInbox({ locale }: { readonly locale: SupportedLocale }) {
  const t = operationsMessages(locale);
  const [viewer, setViewer] = useState<ViewerSessionDto | null | undefined>();
  const [error, setError] = useState<true>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void defaultVolunteerApiClient
      .getSession()
      .then((value) => {
        if (active) {
          setViewer(value);
          setError(undefined);
        }
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [attempt]);

  useRedirectIfUnauthenticated(locale, viewer === null);
  return (
    <AppShell
      locale={locale}
      activePath="notifications"
      currentPathSuffix="/notifications"
      viewer={viewer ?? null}
    >
      <div className="rospin-page-header">
        <h1 className="rospin-h1">{t.inbox}</h1>
      </div>
      {viewer ? (
        <InboxList key={viewer.id} locale={locale} />
      ) : viewer === null ? (
        <div className="rospin-card">
          <p className="rospin-subtitle">{t.noSession}</p>
        </div>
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
