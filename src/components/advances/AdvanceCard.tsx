'use client';

import Link from 'next/link';
import { Fragment, useId, useState, type ReactNode } from 'react';
import { formatMinorToRon, getVolunteerMessages, type SupportedLocale } from '@/lib/client';
import { advanceDocumentsUrl, type AdvanceDocumentRegistryDto } from '@/lib/client/advances-api';
import { advanceMessages } from '@/lib/client/advances-i18n';
import { formatDay } from '@/components/budgets/budget-domain';
import budgetStyles from '@/components/budgets/Budgets.module.css';
import { LoadState } from '@/components/operations/ExpenseReadPanels';
import { useOperationsRead } from '@/components/operations/useOperationsRead';
import type { AdvanceView } from './advance-domain';
import styles from './Advances.module.css';
import { SettlementBreakdown } from './SettlementPanel';

const BADGE: Record<AdvanceView['status'], string> = {
  DRAFT: 'rospin-badge-draft',
  SUBMITTED: 'rospin-badge-submitted',
  APPROVED: 'rospin-badge-approved',
  REJECTED: 'rospin-badge-rejected',
  ISSUED: 'rospin-badge-verified',
  SETTLED: 'rospin-badge-paid',
};

export function advanceName(advance: AdvanceView, locale: SupportedLocale): string {
  const branch = getVolunteerMessages(locale).branches[advance.branch];
  return `${advance.projectName ?? advance.project} · ${branch} · ${formatMinorToRon(advance.requestedMinor, locale)}`;
}

function AdvanceDocuments({
  advance,
  locale,
}: {
  readonly advance: AdvanceView;
  readonly locale: SupportedLocale;
}) {
  const t = advanceMessages(locale);
  const id = useId();
  const [open, setOpen] = useState(false);
  const { result, retry } = useOperationsRead<{ documents: readonly AdvanceDocumentRegistryDto[] }>(
    open && advance.documents === undefined ? advanceDocumentsUrl(advance.id) : null
  );
  const documents = (advance.documents ?? result?.data?.documents)?.filter(
    ({ latestRevision }) => latestRevision
  );
  return (
    <div>
      <button
        type="button"
        className="rospin-btn rospin-btn-secondary"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        {t.card.documents}
      </button>
      <div id={id} hidden={!open}>
        {documents ? (
          documents.length ? (
            <ul className={styles.documents}>
              {documents.map(({ id, kind, documentNumber, latestRevision }) => (
                <li key={id}>
                  <a href={latestRevision?.downloadUrl} download>
                    {t.documents[kind]} ({documentNumber})
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <p>{t.card.noDocuments}</p>
          )
        ) : open ? (
          <LoadState error={result?.error} retry={retry} locale={locale} />
        ) : null}
      </div>
    </div>
  );
}

export function AdvanceCard({
  advance,
  locale,
  children,
}: {
  readonly advance: AdvanceView;
  readonly locale: SupportedLocale;
  readonly children?: ReactNode;
}) {
  const t = advanceMessages(locale);
  const { issuedMinor, issuedTransactionDate, settlementDueDate } = advance;
  const { linkedExpenseId, linkedExpenseStatus } = advance;
  const issued = advance.status === 'ISSUED';
  const details: readonly (readonly [string, ReactNode])[] = [
    [t.card.author, advance.authorName],
    [t.card.requested, formatMinorToRon(advance.requestedMinor, locale)],
    [t.card.issued, issuedMinor === null ? null : formatMinorToRon(issuedMinor, locale)],
    [t.card.purpose, advance.purpose],
    [t.card.rejectionReason, advance.status === 'REJECTED' ? advance.rejectionReason : null],
    [t.card.issuedOn, issuedTransactionDate && formatDay(issuedTransactionDate, locale)],
    [t.card.reference, advance.issuedReference],
    [t.card.dueDate, settlementDueDate && formatDay(settlementDueDate, locale)],
    [t.card.daysOverdue, issued && advance.isOverdue ? advance.daysOverdue : null],
    [t.card.daysLeft, issued && !advance.isOverdue ? advance.daysUntilDue : null],
    [
      t.card.linkedExpense,
      linkedExpenseId && (
        <>
          {linkedExpenseStatus
            ? `${getVolunteerMessages(locale).statuses[linkedExpenseStatus]} · `
            : null}
          <Link href={`/${locale}/expenses/${encodeURIComponent(linkedExpenseId)}`}>
            {t.card.openExpense}
          </Link>
        </>
      ),
    ],
  ];
  return (
    <article className={`rospin-card ${budgetStyles.stack}`}>
      <div className={budgetStyles.head}>
        <h3 className="rospin-h3">{advanceName(advance, locale)}</h3>
        <span className={styles.badges}>
          <span className={`rospin-badge ${BADGE[advance.status]}`}>
            {t.status[advance.status]}
          </span>
          {advance.isOverdue ? (
            <span className="rospin-badge rospin-badge-rejected">{t.status.OVERDUE}</span>
          ) : null}
        </span>
      </div>
      <dl className={styles.details}>
        {details.map(([label, value]) =>
          value === null || value === undefined || value === '' ? null : (
            <Fragment key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </Fragment>
          )
        )}
      </dl>
      {advance.settlement ? (
        <SettlementBreakdown figures={advance.settlement} locale={locale} />
      ) : null}
      <AdvanceDocuments advance={advance} locale={locale} />
      {children}
    </article>
  );
}
