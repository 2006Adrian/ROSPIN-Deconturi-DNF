'use client';

import { useState } from 'react';
import type { SupportedLocale } from '@/lib/client';
import { budgetEntriesUrl, type BudgetEntryPage } from '@/lib/client/budgets-api';
import { budgetMessages } from '@/lib/client/budgets-i18n';
import type { BudgetEntryDto } from '@/shared/dto/budget-dto';
import { LoadState, PageButtons } from '@/components/operations/ExpenseReadPanels';
import { useOperationsRead } from '@/components/operations/useOperationsRead';
import { formatDeltaMinor } from './budget-domain';
import styles from './Budgets.module.css';

export function LedgerTable({
  entries,
  locale,
}: {
  readonly entries: readonly BudgetEntryDto[];
  readonly locale: SupportedLocale;
}) {
  const t = budgetMessages(locale).ledger;
  if (!entries.length) return <p>{t.empty}</p>;
  return (
    <table className={`${styles.table} ${styles.cards}`}>
      <caption>{t.caption}</caption>
      <thead>
        <tr>
          <th scope="col">{t.kind}</th>
          <th scope="col">{t.date}</th>
          <th scope="col">{t.actor}</th>
          <th scope="col" className={styles.amount}>
            {t.reserved}
          </th>
          <th scope="col" className={styles.amount}>
            {t.spent}
          </th>
          <th scope="col" className={styles.amount}>
            {t.advance}
          </th>
        </tr>
      </thead>
      <tbody>
        {entries.map((entry) => (
          <tr key={entry.id}>
            <th scope="row">{t[entry.kind]}</th>
            <td data-label={t.date}>
              <time dateTime={entry.createdAt}>
                {new Date(entry.createdAt).toLocaleString(locale === 'ro' ? 'ro-RO' : 'en-GB', {
                  timeZone: 'Europe/Bucharest',
                })}
              </time>
            </td>
            <td data-label={t.actor}>{entry.actorName ?? entry.actorId}</td>
            <td className={styles.amount} data-label={t.reserved}>
              {formatDeltaMinor(entry.reservedDeltaMinor, locale)}
            </td>
            <td className={styles.amount} data-label={t.spent}>
              {formatDeltaMinor(entry.spentDeltaMinor, locale)}
            </td>
            <td className={styles.amount} data-label={t.advance}>
              {formatDeltaMinor(entry.advanceDeltaMinor, locale)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function BudgetLedger({
  budgetId,
  locale,
}: {
  readonly budgetId: string;
  readonly locale: SupportedLocale;
}) {
  const [page, setPage] = useState(1);
  const { result, retry } = useOperationsRead<BudgetEntryPage>(budgetEntriesUrl(budgetId, page));
  return (
    <section className={styles.stack} aria-label={budgetMessages(locale).ledger.title}>
      {result?.data ? (
        <>
          <LedgerTable entries={result.data.entries} locale={locale} />
          <PageButtons {...result.data} onPage={setPage} locale={locale} />
        </>
      ) : (
        <LoadState error={result?.error} retry={retry} locale={locale} />
      )}
    </section>
  );
}
