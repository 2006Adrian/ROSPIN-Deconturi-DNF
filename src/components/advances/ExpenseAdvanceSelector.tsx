'use client';

import { useId, useState } from 'react';
import {
  formatMinorToRon,
  type BranchCode,
  type ExpenseStatusCode,
  type SupportedLocale,
} from '@/lib/client';
import {
  advanceListUrl,
  defaultAdvancesApiClient,
  type AdvancePage,
} from '@/lib/client/advances-api';
import { advanceMessages, translateAdvanceError } from '@/lib/client/advances-i18n';
import { apiErrorCode } from '@/lib/client/budgets-api';
import type { AdvanceDto } from '@/shared/dto/advance-dto';
import budgetStyles from '@/components/budgets/Budgets.module.css';
import { LoadState } from '@/components/operations/ExpenseReadPanels';
import { useOperationsRead } from '@/components/operations/useOperationsRead';
import { FormAlert } from './FormParts';

export interface SelectorExpense {
  readonly id: string;
  readonly authorId: string;
  readonly version: number;
  readonly status: ExpenseStatusCode;
  readonly project: string | null;
  readonly branch: BranchCode;
}

const optionLabel = (advance: AdvanceDto, locale: SupportedLocale) =>
  `${formatMinorToRon(advance.issuedMinor ?? 0, locale)} · ${advance.purpose}`;

export function SelectorView({
  expense,
  advances,
  pending,
  locale,
  onLink,
  onUnlink,
}: {
  readonly expense: SelectorExpense;
  readonly advances: readonly AdvanceDto[];
  readonly pending: boolean;
  readonly locale: SupportedLocale;
  readonly onLink: (advanceId: string) => void;
  readonly onUnlink: () => void;
}) {
  const t = advanceMessages(locale).selector;
  const id = useId();
  const [selected, setSelected] = useState('');
  const linked = advances.find(
    ({ activeSettlement }) => activeSettlement?.expenseId === expense.id
  );
  if (linked) {
    return (
      <>
        <p>
          {t.linked}: <strong>{optionLabel(linked, locale)}</strong>
        </p>
        <div>
          <button
            type="button"
            className="rospin-btn rospin-btn-secondary"
            disabled={pending}
            onClick={onUnlink}
          >
            {t.unlink}
          </button>
        </div>
      </>
    );
  }
  const available = advances.filter(
    (advance) =>
      advance.status === 'ISSUED' &&
      !advance.activeSettlement &&
      // The list also holds other people's advances when the author has a staff role.
      advance.authorId === expense.authorId &&
      advance.project === expense.project &&
      advance.branch === expense.branch
  );
  if (!available.length) return <p>{t.none}</p>;
  return (
    <>
      <div className="rospin-field">
        <label className="rospin-label" htmlFor={id}>
          {t.choose}
        </label>
        <select
          id={id}
          className="rospin-select"
          value={selected}
          onChange={(event) => setSelected(event.target.value)}
        >
          <option value="">{t.choose}</option>
          {available.map((advance) => (
            <option key={advance.id} value={advance.id}>
              {optionLabel(advance, locale)}
            </option>
          ))}
        </select>
      </div>
      <div>
        <button
          type="button"
          className="rospin-btn rospin-btn-secondary"
          disabled={pending || !selected}
          onClick={() => onLink(selected)}
        >
          {t.link}
        </button>
      </div>
    </>
  );
}

/**
 * Embeddable in the author's editable expense (mounted by #98). Linking may change the expense
 * version, so `onChanged` must reload the expense.
 */
export function ExpenseAdvanceSelector({
  expense,
  locale,
  onChanged,
}: {
  readonly expense: SelectorExpense;
  readonly locale: SupportedLocale;
  readonly onChanged: () => void;
}) {
  const t = advanceMessages(locale);
  const titleId = useId();
  const [version, setVersion] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { id, project, branch, status } = expense;
  const usable = project !== null && (status === 'DRAFT' || status === 'REJECTED');
  const { result, retry } = useOperationsRead<AdvancePage>(
    usable ? advanceListUrl({ status: 'ISSUED', project, branch, pageSize: 100 }) : null,
    version
  );
  if (!usable) return null;

  const reload = () => {
    setError(null);
    setVersion((previous) => previous + 1);
    onChanged();
  };
  async function run(change: Promise<void>) {
    setPending(true);
    setError(null);
    try {
      await change;
      reload();
    } catch (caught) {
      setError(translateAdvanceError(apiErrorCode(caught), locale));
    } finally {
      setPending(false);
    }
  }
  return (
    <section className={`rospin-card ${budgetStyles.stack}`} aria-labelledby={titleId}>
      <h2 id={titleId} className="rospin-h2">
        {t.selector.title}
      </h2>
      <p className="rospin-help">{t.selector.help}</p>
      {result?.data ? (
        <SelectorView
          key={id}
          expense={expense}
          advances={result.data.items}
          pending={pending}
          locale={locale}
          onLink={(advanceId) => void run(defaultAdvancesApiClient.linkExpense(expense, advanceId))}
          onUnlink={() => void run(defaultAdvancesApiClient.unlinkExpense(expense))}
        />
      ) : (
        <LoadState error={result?.error} retry={retry} locale={locale} />
      )}
      <FormAlert message={error} onReload={reload} locale={locale} />
    </section>
  );
}
