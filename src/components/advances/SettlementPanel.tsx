'use client';

import { useId } from 'react';
import { formatMinorToRon, type SupportedLocale } from '@/lib/client';
import { advanceMessages } from '@/lib/client/advances-i18n';
import budgetStyles from '@/components/budgets/Budgets.module.css';
import {
  bucharestToday,
  settlementScenario,
  type FormError,
  type SettlementFigures,
  type SettlementInput,
} from './advance-domain';
import { Field, FormAlert, formErrorText } from './FormParts';

/** Gross expense, issued advance and who owes the difference (Scenarios 1–4). */
export function SettlementBreakdown({
  figures,
  locale,
}: {
  readonly figures: SettlementFigures;
  readonly locale: SupportedLocale;
}) {
  const t = advanceMessages(locale).settlement;
  return (
    <div className={budgetStyles.stack}>
      <p>{t[`scenario${settlementScenario(figures)}`]}</p>
      <table className={budgetStyles.table}>
        <tbody>
          {(
            [
              ['justified', figures.justifiedMinor],
              ['issued', figures.issuedMinor],
              ['dueToVolunteer', figures.dueToVolunteerMinor],
              ['dueToOrganization', figures.dueToOrganizationMinor],
            ] as const
          ).map(([key, minor]) => (
            <tr key={key}>
              <th scope="row">{t[key]}</th>
              <td className={budgetStyles.amount}>{formatMinorToRon(minor, locale)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Embeddable part of the expense payment confirmation (mounted by #98). The caller keeps `input`,
 * runs `settlementInputError` before paying and sends `toSettlementConfirmation`.
 */
export function SettlementPanel({
  figures,
  input,
  onInput,
  error,
  locale,
}: {
  readonly figures: SettlementFigures;
  readonly input: SettlementInput;
  readonly onInput: (input: SettlementInput) => void;
  readonly error: FormError | null;
  readonly locale: SupportedLocale;
}) {
  const t = advanceMessages(locale);
  const id = useId();
  return (
    <section className={`rospin-card ${budgetStyles.stack}`} aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} className="rospin-h3">
        {t.settlement.title}
      </h3>
      <SettlementBreakdown figures={figures} locale={locale} />
      {settlementScenario(figures) === 2 ? (
        <label className="rospin-checkbox-row">
          <input
            type="checkbox"
            checked={input.noTransferConfirmed}
            onChange={(event) => onInput({ ...input, noTransferConfirmed: event.target.checked })}
          />
          {t.settlement.confirmNoTransfer}
        </label>
      ) : (
        <>
          <Field
            id={`${id}-date`}
            type="date"
            required
            max={bucharestToday()}
            label={t.dialog.transactionDate}
            value={input.transactionDate}
            onChange={(transactionDate) => onInput({ ...input, transactionDate })}
          />
          <Field
            id={`${id}-reference`}
            required
            label={t.dialog.reference}
            help={t.freeTextHelp}
            value={input.reference}
            onChange={(reference) => onInput({ ...input, reference })}
          />
        </>
      )}
      <Field
        id={`${id}-note`}
        type="multiline"
        label={t.dialog.note}
        help={t.freeTextHelp}
        value={input.note}
        onChange={(note) => onInput({ ...input, note })}
      />
      <FormAlert message={error ? formErrorText(error, locale) : null} locale={locale} />
    </section>
  );
}
