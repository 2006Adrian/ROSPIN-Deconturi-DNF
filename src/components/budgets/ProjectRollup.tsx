import { getVolunteerMessages, type SupportedLocale } from '@/lib/client';
import type { BudgetProjectRollup } from '@/lib/client/budgets-api';
import { budgetMessages } from '@/lib/client/budgets-i18n';
import { Amount, BudgetFigures, NotConfigured } from './BudgetFigures';
import styles from './Budgets.module.css';

export function ProjectRollup({
  project,
  locale,
}: {
  readonly project: BudgetProjectRollup;
  readonly locale: SupportedLocale;
}) {
  const t = budgetMessages(locale);
  const { branches: branchNames } = getVolunteerMessages(locale);
  return (
    <article className={`rospin-card ${styles.stack}`}>
      <h3 className="rospin-h3">{project.projectName}</h3>
      {project.totals ? (
        <BudgetFigures totals={project.totals} locale={locale} />
      ) : (
        <div className={styles.stack}>
          <p>
            <NotConfigured locale={locale} />
          </p>
          <p className="rospin-help">{t.notConfiguredHelp}</p>
        </div>
      )}
      <table className={`${styles.table} ${styles.cards}`}>
        <caption>{t.rollup.branches}</caption>
        <thead>
          <tr>
            <th scope="col">{t.filters.branch}</th>
            {(['limit', 'reserved', 'spent', 'advance', 'available'] as const).map((key) => (
              <th key={key} scope="col" className={styles.amount}>
                {t.totals[key]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {project.branches.map((row) => (
            <tr key={row.branch}>
              <th scope="row">{branchNames[row.branch]}</th>
              {row.status === 'CONFIGURED' ? (
                (['limit', 'reserved', 'spent', 'advance', 'available'] as const).map((key) => (
                  <td key={key} className={styles.amount} data-label={t.totals[key]}>
                    <Amount minor={row[`${key}Minor`]} locale={locale} />
                  </td>
                ))
              ) : (
                <td colSpan={5}>
                  <NotConfigured locale={locale} />
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </article>
  );
}
