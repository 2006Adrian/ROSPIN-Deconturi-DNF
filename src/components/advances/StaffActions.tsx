'use client';

import { useId, useState, type FormEvent } from 'react';
import type { SupportedLocale, ViewerSessionDto } from '@/lib/client';
import {
  advanceUrl,
  defaultAdvancesApiClient,
  type AdvancesApiClient,
} from '@/lib/client/advances-api';
import { advanceMessages, translateAdvanceError } from '@/lib/client/advances-i18n';
import { apiErrorCode } from '@/lib/client/budgets-api';
import type { AdvanceDto } from '@/shared/dto/advance-dto';
import type { BudgetImpactDto } from '@/shared/dto/budget-dto';
import { LoadState } from '@/components/operations/ExpenseReadPanels';
import { useOperationsRead } from '@/components/operations/useOperationsRead';
import { BudgetImpactPanel } from '@/components/budgets/BudgetImpactPanel';
import { formatDay, overspendJustificationError } from '@/components/budgets/budget-domain';
import { Dialog } from '@/components/budgets/Dialog';
import { advanceName } from './AdvanceCard';
import {
  actionError,
  bucharestToday,
  EMPTY_ACTION_INPUT,
  fromAdvance,
  staffActions,
  type ActionInput,
  type AdvanceActionKind,
  type AdvanceView,
} from './advance-domain';
import { Field, FormAlert, formErrorText } from './FormParts';

const BUTTON: Record<AdvanceActionKind, string> = {
  approve: 'rospin-btn-primary',
  reject: 'rospin-btn-danger',
  issue: 'rospin-btn-primary',
  extend: 'rospin-btn-secondary',
  fullReturn: 'rospin-btn-secondary',
};

export interface ActionFormProps {
  readonly kind: AdvanceActionKind;
  readonly advance: AdvanceDto;
  readonly locale: SupportedLocale;
  readonly budgetsEnabled: boolean;
  readonly onDone: () => void;
  readonly onReload: () => void;
  readonly onClose: () => void;
  readonly onBusy?: (busy: boolean) => void;
  readonly apiClient?: AdvancesApiClient;
}

export function ActionForm({
  kind,
  advance,
  locale,
  budgetsEnabled,
  onDone,
  onReload,
  onClose,
  onBusy,
  apiClient = defaultAdvancesApiClient,
}: ActionFormProps) {
  const t = advanceMessages(locale);
  const id = useId();
  const [input, setInput] = useState(EMPTY_ACTION_INPUT);
  const [impact, setImpact] = useState<BudgetImpactDto | null>(null);
  const [justification, setJustification] = useState('');
  const [justificationCode, setJustificationCode] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ message: string; stale: boolean } | null>(null);
  const today = bucharestToday();
  const set = (key: keyof ActionInput) => (value: string) =>
    setInput((previous) => ({ ...previous, [key]: value }));

  function send(): Promise<AdvanceDto> {
    const reason = input.reason.trim();
    const note = input.note.trim();
    const transfer = { transactionDate: input.transactionDate, reference: input.reference.trim() };
    switch (kind) {
      case 'approve':
        return apiClient.approve(advance, justification.trim());
      case 'reject':
        return apiClient.reject(advance, reason);
      case 'issue':
        return apiClient.issue(advance, transfer);
      case 'extend':
        return apiClient.extendDeadline(advance, { newDueDate: input.newDueDate, reason });
      case 'fullReturn':
        return apiClient.fullReturn(advance, { ...transfer, ...(note ? { note } : {}) });
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const problem = actionError(kind, input, advance.settlementDueDate, today);
    const overspend =
      kind === 'approve' ? overspendJustificationError(impact, justification) : null;
    setJustificationCode(overspend);
    setError(problem ? { message: formErrorText(problem, locale), stale: false } : null);
    if (problem || overspend) return;
    setSaving(true);
    onBusy?.(true);
    try {
      await send();
      onDone();
    } catch (caught) {
      const code = apiErrorCode(caught);
      if (budgetsEnabled && code === 'OVERSPEND_JUSTIFICATION_REQUIRED') {
        setJustificationCode(code);
      } else {
        const stale = (caught as { status?: unknown }).status === 409;
        setError({ message: translateAdvanceError(code, locale), stale });
      }
    } finally {
      setSaving(false);
      onBusy?.(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} noValidate>
      <p>
        <strong>{advanceName(fromAdvance(advance), locale)}</strong>
        <br />
        {advance.authorName}
      </p>
      <p className="rospin-help">{t.dialog[`${kind}Help`]}</p>
      {kind === 'approve' && budgetsEnabled ? (
        <BudgetImpactPanel
          query={{
            projectCode: advance.project,
            branch: advance.branch,
            amountMinor: advance.requestedMinor,
          }}
          locale={locale}
          onImpact={setImpact}
          justification={justification}
          onJustificationChange={setJustification}
          errorCode={justificationCode}
        />
      ) : null}
      {kind === 'issue' || kind === 'fullReturn' ? (
        <>
          <Field
            id={`${id}-date`}
            type="date"
            required
            max={today}
            label={t.dialog.transactionDate}
            value={input.transactionDate}
            onChange={set('transactionDate')}
          />
          <Field
            id={`${id}-reference`}
            required
            label={t.dialog.reference}
            help={t.freeTextHelp}
            value={input.reference}
            onChange={set('reference')}
          />
        </>
      ) : null}
      {kind === 'extend' ? (
        <>
          {advance.settlementDueDate ? (
            <p>
              {t.dialog.currentDueDate}:{' '}
              <strong>{formatDay(advance.settlementDueDate, locale)}</strong>
            </p>
          ) : null}
          <Field
            id={`${id}-due`}
            type="date"
            required
            min={today}
            label={t.dialog.newDueDate}
            value={input.newDueDate}
            onChange={set('newDueDate')}
          />
        </>
      ) : null}
      {kind === 'reject' || kind === 'extend' ? (
        <Field
          id={`${id}-reason`}
          type="multiline"
          required
          label={t.dialog.reason}
          help={t.freeTextHelp}
          value={input.reason}
          onChange={set('reason')}
        />
      ) : null}
      {kind === 'fullReturn' ? (
        <Field
          id={`${id}-note`}
          type="multiline"
          label={t.dialog.note}
          value={input.note}
          onChange={set('note')}
        />
      ) : null}
      <FormAlert
        message={error?.message ?? null}
        onReload={error?.stale ? onReload : undefined}
        locale={locale}
      />
      <div className="rospin-row-actions">
        <button type="submit" className={`rospin-btn ${BUTTON[kind]}`} disabled={saving}>
          {saving ? t.saving : t.actions[kind]}
        </button>
        <button
          type="button"
          className="rospin-btn rospin-btn-secondary"
          disabled={saving}
          onClick={onClose}
        >
          {t.cancel}
        </button>
      </div>
    </form>
  );
}

/**
 * Reads the advance again when the dialog opens: register rows carry no version, and the decision
 * should be made on current data.
 */
function ActionLoader({
  advanceId,
  ...form
}: Omit<ActionFormProps, 'advance'> & { readonly advanceId: string }) {
  const { result, retry } = useOperationsRead<{ advance: AdvanceDto }>(advanceUrl(advanceId));
  return result?.data ? (
    <ActionForm {...form} advance={result.data.advance} />
  ) : (
    <LoadState error={result?.error} retry={retry} locale={form.locale} />
  );
}

/** Own advances keep the buttons visible but disabled, next to the reason (AC-3). */
export function StaffActions({
  advance,
  viewer,
  locale,
  budgetsEnabled,
  onDone,
  onReload,
}: {
  readonly advance: AdvanceView;
  readonly viewer: ViewerSessionDto;
} & Pick<ActionFormProps, 'locale' | 'budgetsEnabled' | 'onDone' | 'onReload'>) {
  const t = advanceMessages(locale);
  const helpId = useId();
  const [open, setOpen] = useState<AdvanceActionKind | null>(null);
  const [busy, setBusy] = useState(false);
  const actions = staffActions(advance, viewer);
  if (!actions.length) return null;
  const own = advance.authorId === viewer.id;
  const returnBlocked = actions.includes('fullReturn') && advance.linkedExpenseId !== null;
  return (
    <div>
      <div className="rospin-row-actions">
        {actions.map((kind) => {
          const blocked = own || (kind === 'fullReturn' && returnBlocked);
          return (
            <button
              key={kind}
              type="button"
              className={`rospin-btn ${BUTTON[kind]}`}
              disabled={blocked}
              aria-describedby={blocked ? helpId : undefined}
              aria-label={`${t.actions[kind]}: ${advanceName(advance, locale)}, ${advance.authorName ?? ''}`}
              onClick={() => setOpen(kind)}
            >
              {t.actions[kind]}
            </button>
          );
        })}
      </div>
      {own || returnBlocked ? (
        <p id={helpId} className="rospin-help" style={{ marginTop: '0.5rem' }}>
          {own ? t.actions.selfApproval : t.actions.linkedBlocksReturn}
        </p>
      ) : null}
      {open ? (
        <Dialog title={t.actions[open]} busy={busy} onClose={() => setOpen(null)}>
          <ActionLoader
            advanceId={advance.id}
            {...{ locale, budgetsEnabled, onDone, onReload }}
            kind={open}
            onBusy={setBusy}
            onClose={() => setOpen(null)}
          />
        </Dialog>
      ) : null}
    </div>
  );
}
