import { useId } from 'react';
import { formatMinorToRon, type SupportedLocale } from '@/lib/client';
import type { BudgetTotals } from '@/lib/client/budgets-api';
import { budgetMessages } from '@/lib/client/budgets-i18n';
import { budgetLevel, formatPermille, utilizationPermille } from './budget-domain';
import styles from './Budgets.module.css';

export function NotConfigured({ locale }: { readonly locale: SupportedLocale }) {
  return <span className="rospin-badge">{budgetMessages(locale).notConfigured}</span>;
}

export function LevelBadge({
  totals,
  locale,
}: {
  readonly totals: BudgetTotals;
  readonly locale: SupportedLocale;
}) {
  const level = budgetLevel(totals);
  const tone =
    level === 'EXCEEDED' || level === 'WARN_100'
      ? styles.badgeDanger
      : level === 'NORMAL'
        ? 'rospin-badge-paid'
        : styles.badgeWarn;
  return (
    <span className={`rospin-badge ${tone}`}>{budgetMessages(locale).utilization[level]}</span>
  );
}

export function Amount({
  minor,
  locale,
}: {
  readonly minor: number;
  readonly locale: SupportedLocale;
}) {
  return (
    <span className={minor < 0 ? styles.negative : undefined}>
      {formatMinorToRon(minor, locale)}
    </span>
  );
}

/** Utilization bar plus the same numbers as a table, so the bar is never the only source. */
export function BudgetFigures({
  totals,
  locale,
}: {
  readonly totals: BudgetTotals;
  readonly locale: SupportedLocale;
}) {
  const t = budgetMessages(locale);
  const labelId = useId();
  const permille = utilizationPermille(totals);
  const level = budgetLevel(totals);
  const percent = permille === null ? t.utilization.noAllocation : formatPermille(permille, locale);
  const width = Math.min(100, (permille ?? (level === 'EXCEEDED' ? 1000 : 0)) / 10);
  return (
    <div className={styles.stack}>
      <div className={styles.head}>
        <span id={labelId}>
          {t.utilization.label}: <strong>{percent}</strong>
        </span>
        <LevelBadge totals={totals} locale={locale} />
      </div>
      <div
        className={styles.track}
        role="meter"
        aria-labelledby={labelId}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={width}
        aria-valuetext={`${percent}, ${t.utilization[level]}`}
      >
        <div className={styles.fill} data-level={level} style={{ width: `${width}%` }} />
      </div>
      <table className={styles.table}>
        <caption>{t.totals.caption}</caption>
        <thead>
          <tr>
            <th scope="col">{t.totals.bucket}</th>
            <th scope="col" className={styles.amount}>
              {t.totals.amount}
            </th>
          </tr>
        </thead>
        <tbody>
          {(
            [
              ['limit', totals.limitMinor],
              ['reserved', totals.reservedMinor],
              ['spent', totals.spentMinor],
              ['advance', totals.advanceMinor],
              ['available', totals.availableMinor],
            ] as const
          ).map(([key, minor]) => (
            <tr key={key}>
              <th scope="row">{t.totals[key]}</th>
              <td className={styles.amount}>
                <Amount minor={minor} locale={locale} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
