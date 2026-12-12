'use client';

import { useId, useState, type FormEvent } from 'react';
import {
  formatMinorToRon,
  getVolunteerMessages,
  type BranchCode,
  type SupportedLocale,
} from '@/lib/client';
import {
  apiErrorCode,
  defaultBudgetsApiClient,
  type BudgetProject,
  type BudgetsApiClient,
} from '@/lib/client/budgets-api';
import { budgetMessages, translateBudgetError } from '@/lib/client/budgets-i18n';
import type { BudgetDto } from '@/shared/dto/budget-dto';
import {
  allocationToInput,
  containsIban,
  MIN_REASON_LENGTH,
  parseAllocationToMinor,
} from './budget-domain';
import { Dialog } from './Dialog';
import styles from './Budgets.module.css';

export interface AllocationFormProps {
  readonly locale: SupportedLocale;
  /** Present when editing; absent when creating. */
  readonly budget?: BudgetDto;
  readonly projects: readonly BudgetProject[];
  readonly branches: readonly BranchCode[];
  readonly apiClient?: BudgetsApiClient;
  readonly onSaved: () => void;
  readonly onReload: () => void;
  readonly onClose: () => void;
  readonly onBusy?: (busy: boolean) => void;
}

export function AllocationForm({
  locale,
  budget,
  projects,
  branches,
  apiClient = defaultBudgetsApiClient,
  onSaved,
  onReload,
  onClose,
  onBusy,
}: AllocationFormProps) {
  const t = budgetMessages(locale);
  const { branches: branchNames } = getVolunteerMessages(locale);
  const id = useId();
  const [project, setProject] = useState('');
  const [branch, setBranch] = useState<BranchCode | ''>(
    branches.length === 1 ? (branches[0] ?? '') : ''
  );
  const [periodStart, setPeriodStart] = useState(budget?.periodStart ?? '');
  const [periodEnd, setPeriodEnd] = useState(budget?.periodEnd ?? '');
  const [limit, setLimit] = useState(budget ? allocationToInput(budget.limitMinor) : '');
  const [reason, setReason] = useState('');
  const [authorizationRef, setAuthorizationRef] = useState(budget?.authorizationRef ?? '');
  const [confirmed, setConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [serverCode, setServerCode] = useState<string | null>(null);

  const limitMinor = parseAllocationToMinor(limit);
  const commitments = budget?.balance.committedTotalMinor ?? 0;
  // Commitments can grow while the form is open, so the server may ask for this confirmation too.
  const belowCommitments =
    (budget !== undefined && limitMinor !== null && limitMinor < commitments) ||
    serverCode === 'ALLOCATION_REDUCTION_REASON_REQUIRED';

  function validate(): string | null {
    if ((!budget && (!project || !branch)) || !periodStart || !periodEnd) {
      return t.form.requiredField;
    }
    if (periodStart > periodEnd) return t.form.invalidPeriod;
    if (limitMinor === null) return t.form.invalidLimit;
    if (reason.trim().length < MIN_REASON_LENGTH) return t.form.reasonRequired;
    if (containsIban(reason) || containsIban(authorizationRef)) {
      return t.errors.SENSITIVE_DATA_FORBIDDEN_IN_TEXT;
    }
    return belowCommitments && !confirmed ? t.form.confirmRequired : null;
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const problem = validate();
    setError(problem);
    if (problem || limitMinor === null) return;
    setServerCode(null);
    setSaving(true);
    onBusy?.(true);
    const shared = {
      periodStart,
      periodEnd,
      limitMinor,
      reason: reason.trim(),
      authorizationRef: authorizationRef.trim() || null,
    };
    try {
      if (budget) {
        await apiClient.updateBudget(budget.id, {
          ...shared,
          version: budget.version,
          ...(belowCommitments ? { confirmBelowCommitments: true as const } : {}),
        });
      } else if (branch) {
        await apiClient.createBudget({ ...shared, projectCode: project, branch });
      }
      onSaved();
    } catch (caught) {
      const code = apiErrorCode(caught);
      setServerCode(code);
      setError(translateBudgetError(code, locale));
    } finally {
      setSaving(false);
      onBusy?.(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} noValidate>
      {budget ? (
        <p>
          <strong>{budget.projectName}</strong> · {branchNames[budget.branch]}
        </p>
      ) : (
        <div className={styles.filters}>
          <div className="rospin-field">
            <label className="rospin-label" htmlFor={`${id}-project`}>
              {t.filters.project}
            </label>
            <select
              id={`${id}-project`}
              className="rospin-select"
              required
              value={project}
              onChange={(event) => setProject(event.target.value)}
            >
              <option value="">{t.form.choose}</option>
              {projects
                .filter((item) => item.active)
                .map((item) => (
                  <option key={item.code} value={item.code}>
                    {item.name}
                  </option>
                ))}
            </select>
          </div>
          <div className="rospin-field">
            <label className="rospin-label" htmlFor={`${id}-branch`}>
              {t.filters.branch}
            </label>
            <select
              id={`${id}-branch`}
              className="rospin-select"
              required
              value={branch}
              onChange={(event) => setBranch(event.target.value as BranchCode | '')}
            >
              <option value="">{t.form.choose}</option>
              {branches.map((code) => (
                <option key={code} value={code}>
                  {branchNames[code]}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
      <div className={styles.filters}>
        <div className="rospin-field">
          <label className="rospin-label" htmlFor={`${id}-start`}>
            {t.form.periodStart}
          </label>
          <input
            id={`${id}-start`}
            type="date"
            className="rospin-input"
            required
            value={periodStart}
            onChange={(event) => setPeriodStart(event.target.value)}
          />
        </div>
        <div className="rospin-field">
          <label className="rospin-label" htmlFor={`${id}-end`}>
            {t.form.periodEnd}
          </label>
          <input
            id={`${id}-end`}
            type="date"
            className="rospin-input"
            required
            value={periodEnd}
            onChange={(event) => setPeriodEnd(event.target.value)}
          />
        </div>
      </div>
      <div className="rospin-field">
        <label className="rospin-label" htmlFor={`${id}-limit`}>
          {t.form.limit}
        </label>
        <input
          id={`${id}-limit`}
          className="rospin-input"
          inputMode="decimal"
          autoComplete="off"
          required
          aria-describedby={`${id}-limit-help`}
          value={limit}
          onChange={(event) => {
            setLimit(event.target.value);
            setConfirmed(false);
          }}
        />
        <p id={`${id}-limit-help`} className="rospin-help">
          {t.form.limitHelp}
        </p>
      </div>
      <div className="rospin-field">
        <label className="rospin-label" htmlFor={`${id}-reason`}>
          {t.form.reason}
        </label>
        <textarea
          id={`${id}-reason`}
          className={styles.textarea}
          required
          maxLength={500}
          aria-describedby={`${id}-text-help`}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      </div>
      <div className="rospin-field">
        <label className="rospin-label" htmlFor={`${id}-ref`}>
          {t.form.authorizationRef}
        </label>
        <input
          id={`${id}-ref`}
          className="rospin-input"
          autoComplete="off"
          maxLength={120}
          aria-describedby={`${id}-text-help`}
          value={authorizationRef}
          onChange={(event) => setAuthorizationRef(event.target.value)}
        />
        <p id={`${id}-text-help`} className="rospin-help">
          {t.form.freeTextHelp}
        </p>
      </div>
      {belowCommitments ? (
        <div className="rospin-alert rospin-alert-warn">
          <p style={{ marginTop: 0 }}>{t.form.belowCommitments}</p>
          <p>
            {t.form.currentCommitments}: <strong>{formatMinorToRon(commitments, locale)}</strong>
          </p>
          <label className="rospin-checkbox-row">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            {t.form.confirmBelow}
          </label>
        </div>
      ) : null}
      {/* Next to the save button, so it is on screen when it appears on a phone. */}
      {error ? (
        <div role="alert" className="rospin-alert rospin-alert-error">
          <p style={{ margin: 0 }}>{error}</p>
          {serverCode === 'CONFLICT' ? (
            <button type="button" className="rospin-btn rospin-btn-secondary" onClick={onReload}>
              {t.form.reload}
            </button>
          ) : null}
        </div>
      ) : null}
      <div className="rospin-row-actions">
        <button type="submit" className="rospin-btn rospin-btn-primary" disabled={saving}>
          {saving ? t.form.saving : t.form.save}
        </button>
        <button
          type="button"
          className="rospin-btn rospin-btn-secondary"
          disabled={saving}
          onClick={onClose}
        >
          {t.form.cancel}
        </button>
      </div>
    </form>
  );
}

export function AllocationDialog(props: Omit<AllocationFormProps, 'onBusy'>) {
  const t = budgetMessages(props.locale);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      title={props.budget ? t.form.editTitle : t.form.createTitle}
      busy={busy}
      onClose={props.onClose}
    >
      <AllocationForm {...props} onBusy={setBusy} />
    </Dialog>
  );
}
