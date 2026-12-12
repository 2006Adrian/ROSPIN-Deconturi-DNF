'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { SupportedLocale } from '@/lib/client';
import { OPERATIONS_INBOX_UPDATED, operationsMessages } from '@/lib/client/operations';
import { useOperationsRead } from './useOperationsRead';

export function InboxBadge({
  locale,
  active,
}: {
  readonly locale: SupportedLocale;
  readonly active: boolean;
}) {
  const t = operationsMessages(locale);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const refresh = () => setVersion((previous) => previous + 1);
    window.addEventListener(OPERATIONS_INBOX_UPDATED, refresh);
    return () => window.removeEventListener(OPERATIONS_INBOX_UPDATED, refresh);
  }, []);
  const { result } = useOperationsRead<{ total: number }>(
    '/api/notifications?unread=true&pageSize=1',
    version
  );
  return (
    <Link
      className="rospin-unified-nav-link"
      href={`/${locale}/notifications`}
      aria-current={active ? 'page' : undefined}
    >
      {t.inbox}
      {result?.data?.total ? ` (${result.data.total})` : ''}
    </Link>
  );
}
