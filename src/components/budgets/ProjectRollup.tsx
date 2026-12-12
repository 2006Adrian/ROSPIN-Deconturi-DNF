import { getVolunteerMessages, type BranchCode, type SupportedLocale } from '@/lib/client';
import { budgetMessages } from '@/lib/client/budgets-i18n';
import type { BudgetSummaryDto } from '@/shared/dto/budget-dto';
import { formatPeriod } from './budget-domain';
import { Amount, BudgetFigures, NotConfigured } from './BudgetFigures';
import styles from './Budgets.module.css';

const COLUMNS = ['limit', 'reserved', 'spent', 'advance', 'available'] as const;

/** One project added up over the viewer's branches, with every branch listed, configured or not. */
export function ProjectRollup({
  summary,
  branches,
  locale,
}: {
  readonly summary: BudgetSummaryDto;
  /** Branches the viewer asked for: the filtered one, or all the branches in their scope. */
  readonly branches: readonly BranchCode[];
  readonly locale: SupportedLocale;
}) {
  const t = budgetMessages(locale);
  const { branches: branchNames } = getVolunteerMessages(locale);
  const budgets = summary.budgets ?? [];
  const missing = branches.filter((branch) => !summary.includedBranches.includes(branch));
  return (
    <article className={`rospin-card ${styles.stack}`}>
      <h3 className="rospin-h3">{summary.projectName ?? summary.projectCode}</h3>
      {summary.balance ? (
        <BudgetFigures balance={summary.balance} locale={locale} />
      ) : (
        <div className={styles.stack}>
          <p>
            <NotConfigured locale={locale} />
          </p>
          <p className="rospin-help">{t.notConfiguredHelp}</p>
        </div>
      )}
      {budgets.length ? (
        <table className={`${styles.table} ${styles.cards}`}>
          <caption>{t.rollup.branches}</caption>
          <thead>
            <tr>
              <th scope="col">{t.filters.branch}</th>
              <th scope="col">{t.allocations.period}</th>
              {COLUMNS.map((key) => (
                <th key={key} scope="col" className={styles.amount}>
                  {t.totals[key]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {budgets.map((budget) => (
              <tr key={budget.id}>
                <th scope="row">{branchNames[budget.branch]}</th>
                <td data-label={t.allocations.period}>{formatPeriod(budget, locale)}</td>
                {COLUMNS.map((key) => (
                  <td key={key} className={styles.amount} data-label={t.totals[key]}>
                    <Amount minor={budget.balance[`${key}Minor`]} locale={locale} />
                  </td>
                ))}
              </tr>
            ))}
            {missing.map((branch) => (
              <tr key={branch}>
                <th scope="row">{branchNames[branch]}</th>
                <td colSpan={COLUMNS.length + 1}>
                  <NotConfigured locale={locale} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </article>
  );
}
