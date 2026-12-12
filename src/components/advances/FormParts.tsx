import type { SupportedLocale } from '@/lib/client';
import { advanceMessages } from '@/lib/client/advances-i18n';
import budgetStyles from '@/components/budgets/Budgets.module.css';
import type { FormError } from './advance-domain';

export function formErrorText(error: FormError, locale: SupportedLocale): string {
  const t = advanceMessages(locale);
  if (error === 'iban') return t.errors.SENSITIVE_DATA_FORBIDDEN_IN_TEXT;
  return error === 'confirmRequired' ? t.settlement.confirmRequired : t.dialog[error];
}

/** Labelled text, date, amount or multi-line field. */
export function Field({
  id,
  label,
  value,
  onChange,
  type = 'text',
  required = false,
  help,
  min,
  max,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly type?: 'text' | 'date' | 'decimal' | 'multiline';
  readonly required?: boolean;
  readonly help?: string;
  readonly min?: string;
  readonly max?: string;
}) {
  const shared = { id, value, required, 'aria-describedby': help ? `${id}-help` : undefined };
  return (
    <div className="rospin-field">
      <label className="rospin-label" htmlFor={id}>
        {label}
      </label>
      {type === 'multiline' ? (
        <textarea
          {...shared}
          className={budgetStyles.textarea}
          maxLength={1000}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <input
          {...shared}
          className="rospin-input"
          type={type === 'date' ? 'date' : 'text'}
          inputMode={type === 'decimal' ? 'decimal' : undefined}
          autoComplete="off"
          maxLength={type === 'text' ? 200 : undefined}
          min={min}
          max={max}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {help ? (
        <p id={`${id}-help`} className="rospin-help">
          {help}
        </p>
      ) : null}
    </div>
  );
}

/** Error box placed next to the submit button, with a reload action when the data is stale. */
export function FormAlert({
  message,
  onReload,
  locale,
}: {
  readonly message: string | null;
  readonly onReload?: (() => void) | undefined;
  readonly locale: SupportedLocale;
}) {
  if (!message) return null;
  return (
    <div role="alert" className="rospin-alert rospin-alert-error">
      <p style={{ margin: 0 }}>{message}</p>
      {onReload ? (
        <button type="button" className="rospin-btn rospin-btn-secondary" onClick={onReload}>
          {advanceMessages(locale).reload}
        </button>
      ) : null}
    </div>
  );
}
