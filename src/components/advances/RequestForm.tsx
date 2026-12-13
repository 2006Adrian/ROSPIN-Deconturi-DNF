'use client';

import { useId, useRef, useState } from 'react';
import {
  getVolunteerMessages,
  minorToInputString,
  type BranchCode,
  type SupportedLocale,
  type ViewerSessionDto,
} from '@/lib/client';
import { defaultAdvancesApiClient, type AdvancesApiClient } from '@/lib/client/advances-api';
import { advanceMessages, translateAdvanceError } from '@/lib/client/advances-i18n';
import { apiErrorCode } from '@/lib/client/budgets-api';
import { containsIban, parseAllocationToMinor } from '@/components/budgets/budget-domain';
import type { AdvanceDto } from '@/shared/dto/advance-dto';
import { getG0DemoProjects } from '@/shared/contracts/projects';
import { MIN_TEXT_LENGTH } from './advance-domain';
import { Field, FormAlert } from './FormParts';

export interface RequestFormProps {
  readonly locale: SupportedLocale;
  readonly viewer: ViewerSessionDto;
  /** Present when correcting a DRAFT or REJECTED request. */
  readonly advance?: AdvanceDto;
  readonly hasOverdue: boolean;
  readonly onDone: () => void;
  readonly onReload: () => void;
  readonly onClose: () => void;
  readonly onBusy?: (busy: boolean) => void;
  readonly apiClient?: AdvancesApiClient;
}

export function RequestForm({
  locale,
  viewer,
  advance,
  hasOverdue,
  onDone,
  onReload,
  onClose,
  onBusy,
  apiClient = defaultAdvancesApiClient,
}: RequestFormProps) {
  const t = advanceMessages(locale);
  const { branches: branchNames } = getVolunteerMessages(locale);
  const id = useId();
  const { allowedBranches, autoAssignedBranch } = viewer.volunteerBranches;
  const [project, setProject] = useState('');
  const [branch, setBranch] = useState<BranchCode | ''>(autoAssignedBranch ?? '');
  const [amount, setAmount] = useState(minorToInputString(advance?.requestedMinor));
  const [purpose, setPurpose] = useState(advance?.purpose ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ message: string; stale: boolean } | null>(null);
  // Once the draft exists, a retry after a failed submit updates it instead of creating another.
  const stored = useRef(advance);
  const [created, setCreated] = useState(false);

  function validate(): string | null {
    if (!stored.current && (!project || !branch)) return t.request.projectRequired;
    if (!parseAllocationToMinor(amount)) return t.request.invalidAmount;
    if (purpose.trim().length < MIN_TEXT_LENGTH) return t.request.purposeRequired;
    return containsIban(purpose) ? t.errors.SENSITIVE_DATA_FORBIDDEN_IN_TEXT : null;
  }

  async function save(thenSubmit: boolean) {
    if (saving) return;
    const problem = validate();
    const requestedMinor = parseAllocationToMinor(amount);
    setError(problem ? { message: problem, stale: false } : null);
    if (problem || !requestedMinor) return;
    setSaving(true);
    onBusy?.(true);
    const content = { requestedMinor, purpose: purpose.trim() };
    try {
      if (stored.current) {
        stored.current = await apiClient.update(stored.current, content);
      } else if (branch) {
        stored.current = await apiClient.create({ ...content, project, branch });
        setCreated(true);
      }
      if (thenSubmit && stored.current) await apiClient.submit(stored.current);
      onDone();
    } catch (caught) {
      const stale = (caught as { status?: unknown }).status === 409;
      setError({ message: translateAdvanceError(apiErrorCode(caught), locale), stale });
    } finally {
      setSaving(false);
      onBusy?.(false);
    }
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save(true);
      }}
      noValidate
    >
      {hasOverdue ? (
        <p className="rospin-alert rospin-alert-warn">{t.request.overdueWarning}</p>
      ) : null}
      {advance ? (
        <p>
          <strong>
            {advance.projectName ?? advance.project} · {branchNames[advance.branch]}
          </strong>
        </p>
      ) : (
        <>
          <div className="rospin-field">
            <label className="rospin-label" htmlFor={`${id}-project`}>
              {t.request.project}
            </label>
            {/* The static catalog, because GET /api/projects exists only when budgets are enabled. */}
            <select
              id={`${id}-project`}
              className="rospin-select"
              required
              disabled={created}
              value={project}
              onChange={(event) => setProject(event.target.value)}
            >
              <option value="">{t.request.choose}</option>
              {getG0DemoProjects()
                .filter(({ active }) => active)
                .map(({ code, nameRo, nameEn }) => (
                  <option key={code} value={code}>
                    {locale === 'ro' ? nameRo : nameEn}
                  </option>
                ))}
            </select>
          </div>
          <div className="rospin-field">
            <label className="rospin-label" htmlFor={`${id}-branch`}>
              {t.request.branch}
            </label>
            <select
              id={`${id}-branch`}
              className="rospin-select"
              required
              disabled={created || autoAssignedBranch !== null}
              value={branch}
              onChange={(event) => setBranch(event.target.value as BranchCode | '')}
            >
              <option value="">{t.request.choose}</option>
              {allowedBranches.map((code) => (
                <option key={code} value={code}>
                  {branchNames[code]}
                </option>
              ))}
            </select>
          </div>
        </>
      )}
      <Field
        id={`${id}-amount`}
        type="decimal"
        required
        label={t.request.amount}
        help={t.request.amountHelp}
        value={amount}
        onChange={setAmount}
      />
      <Field
        id={`${id}-purpose`}
        type="multiline"
        required
        label={t.request.purpose}
        help={t.freeTextHelp}
        value={purpose}
        onChange={setPurpose}
      />
      <FormAlert
        message={error?.message ?? null}
        onReload={error?.stale ? onReload : undefined}
        locale={locale}
      />
      <div className="rospin-row-actions">
        <button type="submit" className="rospin-btn rospin-btn-primary" disabled={saving}>
          {saving ? t.saving : t.request.submit}
        </button>
        <button
          type="button"
          className="rospin-btn rospin-btn-secondary"
          disabled={saving}
          onClick={() => void save(false)}
        >
          {t.request.saveDraft}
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
