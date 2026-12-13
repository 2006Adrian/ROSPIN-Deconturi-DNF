'use client';

import Link from 'next/link';
import { useId, useState } from 'react';
import { formatMinorToRon, getVolunteerMessages, type SupportedLocale } from '@/lib/client';
import {
  operationsMessages,
  type OperationsSummary,
  type Paginated,
} from '@/lib/client/operations';
import type { ExpenseDto } from '@/shared/dto/expense-dto';
import { useOperationsRead } from './useOperationsRead';
import styles from './Operations.module.css';

export function LoadState({
  error,
  retry,
  locale,
}: {
  readonly error?: true;
  readonly retry: () => void;
  readonly locale: SupportedLocale;
}) {
  const t = operationsMessages(locale);
  return error ? (
    <div role="alert" className={`rospin-alert rospin-alert-error ${styles.row}`}>
      <p style={{ margin: 0 }}>{t.loadError}</p>
      <button
        type="button"
        className="rospin-btn rospin-btn-secondary rospin-btn-sm"
        onClick={retry}
      >
        {t.retry}
      </button>
    </div>
  ) : (
    <p role="status" className="rospin-help">
      {t.loading}
    </p>
  );
}

export function PageButtons({
  page,
  total,
  pageSize,
  onPage,
  locale,
}: Paginated & {
  readonly onPage: (page: number) => void;
  readonly locale: SupportedLocale;
}) {
  const t = operationsMessages(locale);
  return (
    <div className={styles.row}>
      <button
        className="rospin-btn rospin-btn-secondary rospin-btn-sm"
        type="button"
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
      >
        {t.previous}
      </button>
      <span className={styles.pageIndicator}>
        {t.page} {page}
      </span>
      <button
        className="rospin-btn rospin-btn-secondary rospin-btn-sm"
        type="button"
        disabled={page * pageSize >= total}
        onClick={() => onPage(page + 1)}
      >
        {t.next}
      </button>
    </div>
  );
}

export function DashboardSummary({ locale }: { readonly locale: SupportedLocale }) {
  const t = operationsMessages(locale);
  const { statuses } = getVolunteerMessages(locale);
  const heading = useId();
  const { result, retry } = useOperationsRead<OperationsSummary>('/api/reports/summary');
  const largest = Math.max(1, ...(result?.data?.statuses ?? []).map(({ count }) => count));
  return (
    <section className={`rospin-card ${styles.stack}`} aria-labelledby={heading}>
      <h2 id={heading} className="rospin-h2" style={{ marginBottom: 0 }}>
        {t.overview}
      </h2>
      {result?.data ? (
        <>
          <div className={styles.metrics}>
            <p className={styles.metricPill}>
              {t.gross} <strong>{formatMinorToRon(result.data.grossPaidMinor, locale)}</strong>
            </p>
            <p className={styles.metricPill}>
              {t.net} <strong>{formatMinorToRon(result.data.netReimbursedMinor, locale)}</strong>
            </p>
          </div>
          {result.data.statuses.length ? (
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">{t.status}</th>
                  <th scope="col">{t.count}</th>
                  <th scope="col">{t.total}</th>
                </tr>
              </thead>
              <tbody>
                {result.data.statuses.map(({ status, count, totalMinor }) => (
                  <tr key={status}>
                    <th scope="row">{statuses[status]}</th>
                    <td>
                      {count}
                      <span
                        aria-hidden="true"
                        className={styles.bar}
                        style={{ width: `${(100 * count) / largest}%` }}
                      />
                    </td>
                    <td>{formatMinorToRon(totalMinor, locale)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p>{t.empty}</p>
          )}
        </>
      ) : (
        <LoadState error={result?.error} retry={retry} locale={locale} />
      )}
    </section>
  );
}

type QueueResult = Paginated & {
  expenses: ReadonlyArray<Pick<ExpenseDto, 'id' | 'project' | 'status' | 'totalMinor'>>;
};

export function StaffQueueSearch({ locale }: { readonly locale: SupportedLocale }) {
  const t = operationsMessages(locale);
  const { statuses } = getVolunteerMessages(locale);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('createdAt');
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({
    page: String(page),
    pageSize: '10',
    sort,
    direction: 'desc',
  });
  if (search) params.set('q', search);
  const { result, retry } = useOperationsRead<QueueResult>(open ? `/api/expenses?${params}` : null);

  return (
    <details
      className="rospin-card"
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
      }}
    >
      <summary className={styles.disclosureSummary}>{t.queue}</summary>
      <div className={`${styles.stack} ${styles.disclosureBody}`}>
        <form
          className={styles.row}
          style={{ alignItems: 'flex-end' }}
          onSubmit={(event) => {
            event.preventDefault();
            setSearch(query.trim());
            setPage(1);
          }}
        >
          <label>
            {t.search}{' '}
            <input
              value={query}
              maxLength={100}
              onChange={(event) => setQuery(event.target.value)}
              className="rospin-input"
            />
          </label>
          <label>
            {t.sort}{' '}
            <select
              className="rospin-select"
              value={sort}
              onChange={(event) => {
                setSort(event.target.value);
                setPage(1);
              }}
            >
              <option value="createdAt">{t.date}</option>
              <option value="totalMinor">{t.amount}</option>
            </select>
          </label>
          <button type="submit" className="rospin-btn rospin-btn-primary rospin-btn-sm">
            {t.submit}
          </button>
        </form>
        {result?.data ? (
          <>
            <ul className={`${styles.stack} ${styles.cleanList}`}>
              {result.data.expenses.map(({ id, project, status, totalMinor }) => (
                <li key={id} className={styles.listRow}>
                  <Link
                    href={`/${locale}/expenses/${encodeURIComponent(id)}`}
                    className={styles.itemLink}
                  >
                    {project ?? id}
                  </Link>{' '}
                  · {statuses[status]} ·{' '}
                  <span className="rospin-mono">{formatMinorToRon(totalMinor, locale)}</span>
                </li>
              ))}
            </ul>
            {!result.data.expenses.length ? <p className="rospin-help">{t.empty}</p> : null}
            <PageButtons {...result.data} onPage={setPage} locale={locale} />
          </>
        ) : (
          <LoadState error={result?.error} retry={retry} locale={locale} />
        )}
      </div>
    </details>
  );
}

type RevisionResult = Paginated & {
  revisions: Array<{
    id: string;
    expenseVersion: number;
    submittedAt: string;
    snapshot: { totalMinor: number };
  }>;
  checklist: Array<{
    code: 'COMPLETE_LINES' | 'ATTACHMENTS' | 'TOTAL' | 'REPEATED_FILES' | 'BENEFICIARY_CUI';
    level: 'INFO' | 'WARNING' | 'BLOCKING';
    passed: boolean;
  }>;
};

export function RevisionTimeline({
  expenseId,
  locale,
}: {
  readonly expenseId: string;
  readonly locale: SupportedLocale;
}) {
  const t = operationsMessages(locale);
  const [page, setPage] = useState(1);
  const { result, retry } = useOperationsRead<RevisionResult>(
    `/api/expenses/${encodeURIComponent(expenseId)}/revisions?page=${page}&pageSize=10`
  );
  return (
    <section className={`rospin-card ${styles.stack}`}>
      <h2 className="rospin-h2" style={{ marginBottom: 0 }}>
        {t.history}
      </h2>
      {result?.data ? (
        <>
          {result.data.revisions.length ? (
            <ol className={`${styles.stack} ${styles.cleanList}`}>
              {result.data.revisions.map(({ id, expenseVersion, submittedAt, snapshot }) => (
                <li key={id} className={styles.listRow}>
                  <strong>
                    {t.version} {expenseVersion}
                  </strong>{' '}
                  ·{' '}
                  <time dateTime={submittedAt} className={styles.timestamp}>
                    {new Date(submittedAt).toLocaleString(locale, { timeZone: 'Europe/Bucharest' })}
                  </time>{' '}
                  ·{' '}
                  <span className="rospin-mono">
                    {formatMinorToRon(snapshot.totalMinor, locale)}
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="rospin-help">{t.empty}</p>
          )}
          <PageButtons {...result.data} locale={locale} onPage={setPage} />
          <h3 className="rospin-h3" style={{ marginBottom: 0 }}>
            {t.checklist}
          </h3>
          <ul className={styles.checklistList}>
            {result.data.checklist.map((item) => {
              const itemTone = item.passed
                ? styles.checklistPassed
                : item.level === 'BLOCKING'
                  ? styles.checklistBlocking
                  : item.level === 'WARNING'
                    ? styles.checklistWarn
                    : '';
              const badgeTone = item.passed
                ? 'rospin-badge-paid'
                : item.level === 'BLOCKING'
                  ? 'rospin-badge-rejected'
                  : item.level === 'WARNING'
                    ? 'rospin-badge-approved'
                    : 'rospin-badge-submitted';
              return (
                <li key={item.code} className={`${styles.checklistItem} ${itemTone}`}>
                  <span>{t[item.code] ?? item.code}</span>
                  <span className={`rospin-badge ${badgeTone}`}>
                    {item.passed ? t.passed : t[item.level]}
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      ) : (
        <LoadState error={result?.error} retry={retry} locale={locale} />
      )}
    </section>
  );
}
