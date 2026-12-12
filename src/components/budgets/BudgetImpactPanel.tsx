'use client';

import { useEffect, useId, useRef } from 'react';
import { formatMinorToRon, type SupportedLocale } from '@/lib/client';
import {
  budgetImpactUrl,
  type BudgetImpact,
  type BudgetImpactSource,
} from '@/lib/client/budgets-api';
import { budgetMessages, translateBudgetError } from '@/lib/client/budgets-i18n';
import { useOperationsRead } from '@/components/operations/useOperationsRead';
import { Amount, LevelBadge, NotConfigured } from './BudgetFigures';
import styles from './Budgets.module.css';

interface JustificationProps {
  readonly locale: SupportedLocale;
  readonly justification: string;
  readonly onJustificationChange: (value: string) => void;
  /** Result of `overspendJustificationError`, or the code returned by the server on approval. */
  readonly errorCode?: string | null;
}

/**
 * Budget impact shown before an approval. It informs and asks for a justification when the budget
 * would go below zero; it never disables the approval itself (WARN_ONLY, ADR-0005).
 */
export function BudgetImpactView({
  impact,
  locale,
  justification,
  onJustificationChange,
  errorCode,
}: JustificationProps & { readonly impact: BudgetImpact | null }) {
  const t = budgetMessages(locale);
  const fieldId = useId();
  const configured = impact?.status === 'CONFIGURED' ? impact : null;
  // The server can still ask for a justification when the preview was missing or out of date.
  const needsJustification =
    configured?.requiresOverspendJustification || errorCode === 'OVERSPEND_JUSTIFICATION_REQUIRED';
  const invalid =
    errorCode === 'OVERSPEND_JUSTIFICATION_REQUIRED' ||
    errorCode === 'SENSITIVE_DATA_FORBIDDEN_IN_TEXT';
  return (
    <section className={`rospin-card ${styles.stack}`} aria-labelledby={`${fieldId}-title`}>
      <h3 id={`${fieldId}-title`} className="rospin-h3">
        {t.impact.title}
      </h3>
      {impact === null ? <p>{t.impact.unavailable}</p> : null}
      {impact?.status === 'NOT_CONFIGURED' ? (
        <>
          <p>
            <NotConfigured locale={locale} />
          </p>
          <p>{t.impact.notConfigured}</p>
        </>
      ) : null}
      {configured ? (
        <>
          <table className={styles.table}>
            <tbody>
              <tr>
                <th scope="row">{t.impact.before}</th>
                <td className={styles.amount}>
                  <Amount minor={configured.current.availableMinor} locale={locale} />
                </td>
              </tr>
              <tr>
                <th scope="row">{t.impact.amount}</th>
                <td className={styles.amount}>
                  {formatMinorToRon(configured.amountMinor, locale)}
                </td>
              </tr>
              <tr>
                <th scope="row">{t.impact.after}</th>
                <td className={styles.amount}>
                  <Amount minor={configured.projected.availableMinor} locale={locale} />
                </td>
              </tr>
            </tbody>
          </table>
          <p>
            <LevelBadge totals={configured.projected} locale={locale} />
          </p>
        </>
      ) : null}
      {needsJustification ? (
        <>
          <p className="rospin-alert rospin-alert-warn">{t.impact.overspend}</p>
          <div className="rospin-field">
            <label className="rospin-label" htmlFor={fieldId}>
              {t.impact.justification}
            </label>
            <textarea
              id={fieldId}
              className={styles.textarea}
              value={justification}
              maxLength={1000}
              aria-required="true"
              aria-invalid={invalid}
              aria-describedby={`${fieldId}-help${invalid ? ` ${fieldId}-error` : ''}`}
              onChange={(event) => onJustificationChange(event.target.value)}
            />
            <p id={`${fieldId}-help`} className="rospin-help">
              {t.form.freeTextHelp}
            </p>
            {invalid ? (
              <p id={`${fieldId}-error`} role="alert" className="rospin-field-error">
                {translateBudgetError(errorCode, locale)}
              </p>
            ) : null}
          </div>
        </>
      ) : null}
    </section>
  );
}

/**
 * Embeddable panel for approval screens. `onImpact` reports the loaded impact, or null when it is
 * unavailable, so the caller can run `overspendJustificationError` before sending the approval.
 */
export function BudgetImpactPanel({
  source,
  onImpact,
  ...view
}: JustificationProps & {
  readonly source: BudgetImpactSource;
  readonly onImpact: (impact: BudgetImpact | null) => void;
}) {
  const { result } = useOperationsRead<BudgetImpact>(budgetImpactUrl(source));
  const report = useRef(onImpact);
  useEffect(() => {
    report.current = onImpact;
  });
  const impact = result?.data ?? null;
  useEffect(() => report.current(impact), [impact]);
  if (!result) {
    return <p role="status">{budgetMessages(view.locale).impact.loading}</p>;
  }
  return <BudgetImpactView impact={impact} {...view} />;
}
