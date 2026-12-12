import { useId } from 'react';
import { formatMinorToRon, type SupportedLocale } from '@/lib/client';
import { budgetMessages } from '@/lib/client/budgets-i18n';
import type { BudgetBalanceDto } from '@/shared/dto/budget-dto';
import { highestThreshold } from './budget-domain';
import styles from './Budgets.module.css';

export function NotConfigured({ locale }: { readonly locale: SupportedLocale }) {
  return <span className="rospin-badge">{budgetMessages(locale).notConfigured}</span>;
}

function levelText(balance: BudgetBalanceDto, locale: SupportedLocale): string {
  const t = budgetMessages(locale).utilization;
  if (balance.healthStatus === 'EXCEEDED') return t.EXCEEDED;
  const threshold = highestThreshold(balance);
  if (threshold === null) return t.OK;
  return threshold >= 100 ? t.FULL : t.WARNING.replace('{threshold}', String(threshold));
}

export function LevelBadge({
  balance,
  locale,
}: {
  readonly balance: BudgetBalanceDto;
  readonly locale: SupportedLocale;
}) {
  const tone = { OK: 'rospin-badge-paid', WARNING: styles.badgeWarn, EXCEEDED: styles.badgeDanger };
  return (
    <span className={`rospin-badge ${tone[balance.healthStatus]}`}>
      {levelText(balance, locale)}
    </span>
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
  balance,
  locale,
}: {
  readonly balance: BudgetBalanceDto;
  readonly locale: SupportedLocale;
}) {
  const t = budgetMessages(locale);
  const labelId = useId();
  const { utilizationPercent, healthStatus } = balance;
  const percent =
    utilizationPercent === null ? t.utilization.noAllocation : `${utilizationPercent}%`;
  const width = Math.min(100, utilizationPercent ?? (healthStatus === 'EXCEEDED' ? 100 : 0));
  return (
    <div className={styles.stack}>
      <div className={styles.head}>
        <span id={labelId}>
          {t.utilization.label}: <strong>{percent}</strong>
        </span>
        <LevelBadge balance={balance} locale={locale} />
      </div>
      <div
        className={styles.track}
        role="meter"
        aria-labelledby={labelId}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={width}
        aria-valuetext={`${percent}, ${levelText(balance, locale)}`}
      >
        <div className={styles.fill} data-level={healthStatus} style={{ width: `${width}%` }} />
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
              ['limit', balance.limitMinor],
              ['reserved', balance.reservedMinor],
              ['spent', balance.spentMinor],
              ['advance', balance.advanceMinor],
              ['available', balance.availableMinor],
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
