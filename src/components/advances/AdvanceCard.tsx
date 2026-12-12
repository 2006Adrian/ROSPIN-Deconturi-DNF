import Link from 'next/link';
import { Fragment, type ReactNode } from 'react';
import { formatMinorToRon, getVolunteerMessages, type SupportedLocale } from '@/lib/client';
import { advanceDocumentUrl, type Advance, type AdvanceStatus } from '@/lib/client/advances-api';
import { advanceMessages } from '@/lib/client/advances-i18n';
import { formatDay } from '@/components/budgets/budget-domain';
import budgetStyles from '@/components/budgets/Budgets.module.css';
import styles from './Advances.module.css';
import { SettlementBreakdown } from './SettlementPanel';

const BADGE: Record<AdvanceStatus, string> = {
  DRAFT: 'rospin-badge-draft',
  SUBMITTED: 'rospin-badge-submitted',
  APPROVED: 'rospin-badge-approved',
  REJECTED: 'rospin-badge-rejected',
  ISSUED: 'rospin-badge-verified',
  SETTLED: 'rospin-badge-paid',
};

export function advanceName(advance: Advance, locale: SupportedLocale): string {
  const branch = getVolunteerMessages(locale).branches[advance.branch];
  return `${advance.projectName} · ${branch} · ${formatMinorToRon(advance.requestedMinor, locale)}`;
}

export function AdvanceCard({
  advance,
  locale,
  children,
}: {
  readonly advance: Advance;
  readonly locale: SupportedLocale;
  readonly children?: ReactNode;
}) {
  const t = advanceMessages(locale);
  const { issuedMinor, issuedTransactionDate, settlementDueDate, linkedExpense } = advance;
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
      linkedExpense && (
        <>
          {getVolunteerMessages(locale).statuses[linkedExpense.status]} ·{' '}
          <Link href={`/${locale}/expenses/${encodeURIComponent(linkedExpense.id)}`}>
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
          value === null || value === '' ? null : (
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
      {advance.documents.length ? (
        <div>
          <p className="rospin-label">{t.card.documents}</p>
          <ul className={styles.documents}>
            {advance.documents.map(({ id, kind, documentNumber }) => (
              <li key={id}>
                <a href={advanceDocumentUrl(id)} download>
                  {t.documents[kind]} ({documentNumber})
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {children}
    </article>
  );
}
