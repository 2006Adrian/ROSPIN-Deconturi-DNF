'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { AppShell } from '@/components/shared/AppShell';
import { RospinCuiReminder } from '@/components/shared/RospinCuiReminder';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { AttachmentUploader } from '@/components/volunteer/AttachmentUploader';
import {
  ClientApiError,
  buildSafeExpensePatchPayload,
  defaultVolunteerApiClient,
  evaluateSubmitReadiness,
  formatMinorToRon,
  getVolunteerMessages,
  minorToInputString,
  parseRonToMinor,
  sumLineAmountsMinor,
  translateApiErrorCode,
  type BranchCode,
  type ClientExpenseLineDto,
  type DocumentTypeCode,
  type IbanEditMode,
  type SupportedLocale,
  type ViewerSessionDto,
  type VolunteerApiClient,
  type VolunteerExpenseDto,
} from '@/lib/client';
import { G0_DEMO_PROJECTS } from '@/shared/contracts/projects';
import {
  isMaskedIbanPlaceholder,
  isValidDemoIbanFormat,
  normalizeIban,
} from '@/shared/privacy/iban-mask';

export interface ExpenseFormViewProps {
  readonly locale: SupportedLocale;
  readonly expenseId?: string;
  readonly initialViewer?: ViewerSessionDto | null;
  readonly initialExpense?: VolunteerExpenseDto | null;
  readonly skipInitialFetch?: boolean;
  readonly onNavigate?: (href: string) => void;
  readonly apiClient?: VolunteerApiClient;
}

interface EditableLineDraft {
  readonly localKey: string;
  readonly persistedId?: string;
  readonly date: string;
  readonly supplier: string;
  readonly documentType: DocumentTypeCode;
  readonly documentNumber: string;
  readonly amountInput: string;
}

const DOCUMENT_TYPES: readonly DocumentTypeCode[] = ['FISCAL_RECEIPT', 'INVOICE', 'RECEIPT'];

function toEditableLines(lines: readonly ClientExpenseLineDto[] | undefined): EditableLineDraft[] {
  if (!lines) return [];
  return lines.map((line) => ({
    localKey: line.id,
    persistedId: line.id,
    date: line.date ?? '',
    supplier: line.supplier ?? '',
    documentType: line.documentType ?? 'FISCAL_RECEIPT',
    documentNumber: line.documentNumber ?? '',
    amountInput: minorToInputString(line.amountMinor),
  }));
}

export function ExpenseFormView({
  locale,
  expenseId,
  initialViewer = null,
  initialExpense = null,
  skipInitialFetch = false,
  onNavigate,
  apiClient = defaultVolunteerApiClient,
}: ExpenseFormViewProps) {
  const t = getVolunteerMessages(locale);
  const isNewMode = !expenseId && !initialExpense;

  const [viewer, setViewer] = useState<ViewerSessionDto | null>(initialViewer);
  const [expense, setExpense] = useState<VolunteerExpenseDto | null>(initialExpense);
  const [project, setProject] = useState<string>(initialExpense?.project ?? '');
  const [selectedBranch, setSelectedBranch] = useState<BranchCode | ''>(
    initialExpense?.branch ?? initialViewer?.volunteerBranches.autoAssignedBranch ?? ''
  );

  // E07 IBAN state: when editing existing expense with saved IBAN, default mode is `keep`
  const [ibanMode, setIbanMode] = useState<IbanEditMode>(
    initialExpense?.hasIban ? 'keep' : 'replace'
  );
  const [newIban, setNewIban] = useState<string>('');
  const [lineDrafts, setLineDrafts] = useState<EditableLineDraft[]>(() =>
    toEditableLines(initialExpense?.lines)
  );

  const [loading, setLoading] = useState(!skipInitialFetch);
  const [saving, setSaving] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [lineBusyKey, setLineBusyKey] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const syncFromExpense = useCallback((loaded: VolunteerExpenseDto) => {
    setExpense(loaded);
    setProject(loaded.project ?? '');
    setSelectedBranch(loaded.branch);
    setIbanMode(loaded.hasIban ? 'keep' : 'replace');
    setNewIban('');
    setLineDrafts(toEditableLines(loaded.lines));
  }, []);

  const refreshExpense = useCallback(
    async (targetId: string) => {
      const loaded = await apiClient.getExpense(targetId);
      syncFromExpense(loaded);
    },
    [apiClient, syncFromExpense]
  );

  useEffect(() => {
    if (skipInitialFetch) return;
    let active = true;

    async function bootstrap() {
      setLoading(true);
      setErrorMessage(null);
      try {
        const sessionUser = await apiClient.getSession();
        if (!active) return;
        setViewer(sessionUser);

        if (!sessionUser) return;

        if (!expenseId) {
          if (sessionUser.volunteerBranches.autoAssignedBranch) {
            setSelectedBranch(sessionUser.volunteerBranches.autoAssignedBranch);
          }
          return;
        }

        const loaded = await apiClient.getExpense(expenseId);
        if (!active) return;
        syncFromExpense(loaded);
      } catch (err) {
        if (!active) return;
        if (err instanceof ClientApiError) {
          setErrorMessage(translateApiErrorCode(err.code, locale, err.message));
        } else {
          setErrorMessage(translateApiErrorCode('NETWORK_ERROR', locale));
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    void bootstrap();
    return () => {
      active = false;
    };
  }, [apiClient, expenseId, locale, skipInitialFetch, syncFromExpense]);

  const hasVolunteerRole = (viewer?.volunteerBranches.allowedBranches.length ?? 0) > 0;
  const isEditable = !expense || expense.status === 'DRAFT' || expense.status === 'REJECTED';
  const requiresBranchSelection = Boolean(viewer?.volunteerBranches.requiresSelection && !expense);

  // Live integer preview total from line inputs
  const parsedLineAmounts = lineDrafts.map((draft) => {
    const parsed = parseRonToMinor(draft.amountInput);
    return parsed.ok ? parsed.amountMinor : null;
  });
  const liveTotal = sumLineAmountsMinor(parsedLineAmounts);

  const persistedLines = expense?.lines ?? [];
  const readiness = expense
    ? evaluateSubmitReadiness(expense, persistedLines)
    : evaluateSubmitReadiness({ project: project || null, hasIban: Boolean(newIban.trim()) }, []);

  function translateMoneyError(
    reason: 'EMPTY' | 'INVALID_FORMAT' | 'TOO_MANY_DECIMALS' | 'NOT_POSITIVE' | 'OVERFLOW'
  ): string {
    switch (reason) {
      case 'EMPTY':
        return t.form.clientValidation.moneyEmpty;
      case 'TOO_MANY_DECIMALS':
        return t.form.clientValidation.moneyTooManyDecimals;
      case 'NOT_POSITIVE':
        return t.form.clientValidation.moneyNotPositive;
      case 'OVERFLOW':
        return t.form.clientValidation.moneyOverflow;
      default:
        return t.form.clientValidation.moneyInvalid;
    }
  }

  async function handleSaveDetails() {
    if (!viewer || !isEditable || saving) return;
    setErrorMessage(null);
    setSuccessMessage(null);

    if (liveTotal.overflow) {
      setErrorMessage(t.form.totalOverflowWarning);
      return;
    }

    // Creating a new DRAFT (E09 allows partial draft: 0 lines, no project, no IBAN!)
    if (!expense) {
      if (requiresBranchSelection && !selectedBranch) {
        setErrorMessage(t.form.clientValidation.branchRequired);
        return;
      }

      let normalizedIban: string | null | undefined = undefined;
      const trimmedIban = newIban.trim();
      if (trimmedIban.length > 0) {
        if (isMaskedIbanPlaceholder(trimmedIban)) {
          setErrorMessage(t.form.clientValidation.ibanMaskedRejected);
          return;
        }
        if (!isValidDemoIbanFormat(trimmedIban)) {
          setErrorMessage(t.form.clientValidation.ibanRealRejected);
          return;
        }
        normalizedIban = normalizeIban(trimmedIban);
      }

      // Optional draft lines added before first save
      const draftLinesPayload = [];
      for (const draft of lineDrafts) {
        let amountMinor: number | null = null;
        if (draft.amountInput.trim().length > 0) {
          const parsed = parseRonToMinor(draft.amountInput);
          if (!parsed.ok) {
            setErrorMessage(translateMoneyError(parsed.reason));
            return;
          }
          amountMinor = parsed.amountMinor;
        }
        draftLinesPayload.push({
          date: draft.date || null,
          supplier: draft.supplier.trim() || null,
          documentType: draft.documentType,
          documentNumber: draft.documentNumber.trim() || null,
          amountMinor,
        });
      }

      setSaving(true);
      try {
        const created = await apiClient.createDraftExpense({
          ...(project ? { project } : {}),
          ...(requiresBranchSelection && selectedBranch ? { branch: selectedBranch } : {}),
          ...(normalizedIban ? { iban: normalizedIban } : {}),
          ...(draftLinesPayload.length > 0 ? { lines: draftLinesPayload } : {}),
        });
        syncFromExpense(created);
        setSuccessMessage(t.form.draftSavedSuccess);
        const target = `/${locale}/volunteer/expenses/${encodeURIComponent(created.id)}`;
        if (onNavigate) {
          onNavigate(target);
        }
      } catch (err) {
        if (err instanceof ClientApiError) {
          setErrorMessage(translateApiErrorCode(err.code, locale, err.message));
        } else {
          setErrorMessage(translateApiErrorCode('NETWORK_ERROR', locale));
        }
      } finally {
        setSaving(false);
      }
      return;
    }

    // Editing an existing DRAFT or REJECTED expense (E07 5-case PATCH IBAN contract)
    const effectiveIbanMode: IbanEditMode =
      !expense.hasIban && ibanMode === 'replace' && newIban.trim().length === 0 ? 'keep' : ibanMode;

    const patchResult = buildSafeExpensePatchPayload({
      version: expense.version,
      project: project || null,
      includeProject: true,
      ibanState: {
        mode: effectiveIbanMode,
        newIban,
      },
    });

    if (!patchResult.ok) {
      setErrorMessage(t.form.clientValidation[patchResult.errorKey]);
      return;
    }

    setSaving(true);
    try {
      const updated = await apiClient.patchExpense(expense.id, patchResult.payload);
      syncFromExpense(updated);
      setSuccessMessage(t.form.draftSavedSuccess);
    } catch (err) {
      if (err instanceof ClientApiError) {
        setErrorMessage(translateApiErrorCode(err.code, locale, err.message));
      } else {
        setErrorMessage(translateApiErrorCode('NETWORK_ERROR', locale));
      }
    } finally {
      setSaving(false);
    }
  }

  function handleAddEmptyLine() {
    if (!isEditable) return;
    setLineDrafts((prev) => [
      ...prev,
      {
        localKey: `draft-line-${Date.now()}-${prev.length + 1}`,
        date: '',
        supplier: '',
        documentType: 'FISCAL_RECEIPT',
        documentNumber: '',
        amountInput: '',
      },
    ]);
  }

  function updateLocalLine(localKey: string, patch: Partial<EditableLineDraft>) {
    setLineDrafts((prev) =>
      prev.map((item) => (item.localKey === localKey ? { ...item, ...patch } : item))
    );
  }

  async function handleSaveLine(draft: EditableLineDraft) {
    if (!expense || !isEditable || lineBusyKey !== null) return;
    setErrorMessage(null);
    setSuccessMessage(null);

    let amountMinor: number | null = null;
    if (draft.amountInput.trim().length > 0) {
      const parsed = parseRonToMinor(draft.amountInput);
      if (!parsed.ok) {
        setErrorMessage(translateMoneyError(parsed.reason));
        return;
      }
      amountMinor = parsed.amountMinor;
    }

    setLineBusyKey(draft.localKey);
    try {
      const payload = {
        version: expense.version,
        date: draft.date || null,
        supplier: draft.supplier.trim() || null,
        documentType: draft.documentType,
        documentNumber: draft.documentNumber.trim() || null,
        amountMinor,
      };
      if (draft.persistedId) {
        await apiClient.updateExpenseLine(expense.id, draft.persistedId, payload);
      } else {
        await apiClient.addExpenseLine(expense.id, payload);
      }
      await refreshExpense(expense.id);
    } catch (err) {
      if (err instanceof ClientApiError) {
        setErrorMessage(translateApiErrorCode(err.code, locale, err.message));
      } else {
        setErrorMessage(translateApiErrorCode('NETWORK_ERROR', locale));
      }
    } finally {
      setLineBusyKey(null);
    }
  }

  async function handleRemoveLine(draft: EditableLineDraft) {
    if (!isEditable || lineBusyKey !== null) return;
    if (!draft.persistedId || !expense) {
      setLineDrafts((prev) => prev.filter((item) => item.localKey !== draft.localKey));
      return;
    }

    setLineBusyKey(draft.localKey);
    setErrorMessage(null);
    try {
      await apiClient.deleteExpenseLine(expense.id, draft.persistedId, expense.version);
      await refreshExpense(expense.id);
    } catch (err) {
      if (err instanceof ClientApiError) {
        setErrorMessage(translateApiErrorCode(err.code, locale, err.message));
      } else {
        setErrorMessage(translateApiErrorCode('NETWORK_ERROR', locale));
      }
    } finally {
      setLineBusyKey(null);
    }
  }

  async function handleDeleteDraft() {
    if (!expense || expense.status !== 'DRAFT' || deleting) return;
    setDeleting(true);
    setErrorMessage(null);
    try {
      await apiClient.deleteDraftExpense(expense.id, expense.version);
      const target = `/${locale}/volunteer`;
      if (onNavigate) {
        onNavigate(target);
      } else if (typeof window !== 'undefined') {
        window.location.assign(target);
      }
    } catch (err) {
      if (err instanceof ClientApiError) {
        setErrorMessage(translateApiErrorCode(err.code, locale, err.message));
      } else {
        setErrorMessage(translateApiErrorCode('NETWORK_ERROR', locale));
      }
    } finally {
      setDeleting(false);
    }
  }

  async function handleSubmitExpense() {
    if (!expense || !isEditable || submitting) return;
    setSubmitting(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      // Server validates PostgreSQL snapshot authoritatively; client sends ONLY `{ version }`
      const submitted = await apiClient.submitExpense(expense.id, expense.version);
      syncFromExpense(submitted);
      setSuccessMessage(t.form.submitSuccess);
    } catch (err) {
      if (err instanceof ClientApiError) {
        setErrorMessage(translateApiErrorCode(err.code, locale, err.message));
      } else {
        setErrorMessage(translateApiErrorCode('NETWORK_ERROR', locale));
      }
    } finally {
      setSubmitting(false);
    }
  }

  const pageTitle = isNewMode ? t.form.newTitle : isEditable ? t.form.editTitle : t.form.viewTitle;

  const pathSuffix = expenseId ? `/volunteer/expenses/${expenseId}` : '/volunteer/expenses/new';

  return (
    <AppShell
      locale={locale}
      activePath={expenseId ? 'expense-detail' : 'new-expense'}
      currentPathSuffix={pathSuffix}
      viewer={viewer}
      onSignedOut={() => {
        setViewer(null);
        setExpense(null);
      }}
      onNavigate={onNavigate}
      apiClient={apiClient}
    >
      <div className="rospin-page-header">
        <div>
          <Link
            href={`/${locale}/volunteer`}
            className="rospin-help"
            style={{ display: 'inline-block', marginBottom: '0.35rem' }}
          >
            ← {t.common.backToDashboard}
          </Link>
          <h1 className="rospin-h1">{pageTitle}</h1>
          <p className="rospin-subtitle">{t.form.subtitle}</p>
        </div>

        {expense ? (
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <StatusBadge status={expense.status} locale={locale} />
            <span className="rospin-badge">
              {t.dashboard.versionLabel} #{expense.version}
            </span>
          </div>
        ) : null}
      </div>

      {loading ? (
        <div className="rospin-card" role="status">
          {t.common.loading}
        </div>
      ) : null}

      {!loading && !viewer ? (
        <section className="rospin-card">
          <h2 className="rospin-h2">{t.dashboard.unauthenticatedTitle}</h2>
          <p className="rospin-subtitle">{t.dashboard.unauthenticatedBody}</p>
          <div className="rospin-row-actions">
            <Link href={`/${locale}/login`} className="rospin-btn rospin-btn-primary">
              {t.dashboard.goToLogin}
            </Link>
          </div>
        </section>
      ) : null}

      {!loading && viewer && !hasVolunteerRole && !expense ? (
        <div className="rospin-alert rospin-alert-warn" role="alert">
          <strong>{t.dashboard.noVolunteerRoleTitle}</strong>
          <p style={{ margin: '0.35rem 0 0' }}>{t.dashboard.noVolunteerRoleBody}</p>
        </div>
      ) : null}

      {!loading && viewer && (hasVolunteerRole || expense) ? (
        <>
          {expense?.status === 'REJECTED' ? (
            <div
              className="rospin-alert rospin-alert-error"
              role="alert"
              data-testid="rejected-banner"
            >
              <div style={{ fontWeight: 800 }}>{t.form.rejectedBannerTitle}</div>
              {expense.rejectionReason ? (
                <p style={{ margin: '0.4rem 0' }}>
                  <strong>{t.dashboard.rejectedReasonPrefix}</strong> {expense.rejectionReason}
                </p>
              ) : null}
              <p className="rospin-help" style={{ color: '#fecaca' }}>
                {t.form.rejectedBannerHelp}
              </p>
            </div>
          ) : null}

          {!isEditable ? (
            <div className="rospin-alert rospin-alert-info" role="status">
              {t.form.lockedBanner}
            </div>
          ) : (
            <div className="rospin-alert rospin-alert-info" role="note">
              {t.form.partialDraftHint}
            </div>
          )}

          {errorMessage ? (
            <div className="rospin-alert rospin-alert-error" role="alert">
              {errorMessage}
            </div>
          ) : null}

          {successMessage ? (
            <div className="rospin-alert rospin-alert-success" role="status">
              {successMessage}
            </div>
          ) : null}

          {/* Section 1: Expense metadata (Project, E15 Branch, E07 IBAN) */}
          <section className="rospin-card" aria-labelledby="section-details-heading">
            <h2 id="section-details-heading" className="rospin-h2">
              {t.form.sectionDetails}
            </h2>

            <div className="rospin-grid rospin-grid-2">
              <div className="rospin-field">
                <label htmlFor="expense-project" className="rospin-label">
                  {t.form.projectLabel}
                </label>
                <select
                  id="expense-project"
                  className="rospin-select"
                  value={project}
                  onChange={(e) => setProject(e.target.value)}
                  disabled={!isEditable}
                >
                  <option value="">{t.form.projectPlaceholder}</option>
                  {G0_DEMO_PROJECTS.map((item) => (
                    <option key={item.code} value={item.code}>
                      {locale === 'en' ? item.nameEn : item.nameRo}
                    </option>
                  ))}
                </select>
              </div>

              <div className="rospin-field">
                {requiresBranchSelection ? (
                  <>
                    <label htmlFor="expense-branch" className="rospin-label">
                      {t.form.branchLabel}
                    </label>
                    <select
                      id="expense-branch"
                      className="rospin-select"
                      value={selectedBranch}
                      onChange={(e) => setSelectedBranch(e.target.value as BranchCode | '')}
                      disabled={!isEditable}
                    >
                      <option value="">{t.form.branchSelectPlaceholder}</option>
                      {viewer.volunteerBranches.allowedBranches.map((branchCode) => (
                        <option key={branchCode} value={branchCode}>
                          {t.branches[branchCode]}
                        </option>
                      ))}
                    </select>
                  </>
                ) : (
                  <>
                    <span className="rospin-label">{t.form.branchLabel}</span>
                    <div style={{ paddingTop: '0.35rem' }}>
                      <span className="rospin-badge" data-testid="auto-assigned-branch">
                        {selectedBranch ? t.branches[selectedBranch] : t.common.notSet}
                      </span>
                    </div>
                    <p className="rospin-help">{t.form.branchAutoAssignedHint}</p>
                  </>
                )}
              </div>
            </div>

            {/* E07 IBAN control: never displays full IBAN and never submits masked placeholder */}
            {expense?.hasIban ? (
              <div style={{ marginTop: '0.5rem' }}>
                <div className="rospin-label">{t.form.ibanExistingLabel}</div>
                <p
                  className="rospin-mono"
                  style={{ margin: '0.25rem 0 0.5rem', fontWeight: 700 }}
                  data-testid="masked-iban-display"
                >
                  {expense.ibanMasked}
                </p>

                {isEditable ? (
                  <>
                    <div className="rospin-pill-group" role="group" aria-label="IBAN edit mode">
                      <button
                        type="button"
                        className="rospin-pill"
                        aria-pressed={ibanMode === 'keep'}
                        onClick={() => {
                          setIbanMode('keep');
                          setNewIban('');
                        }}
                      >
                        {t.form.ibanKeepAction}
                      </button>
                      <button
                        type="button"
                        className="rospin-pill"
                        aria-pressed={ibanMode === 'replace'}
                        onClick={() => setIbanMode('replace')}
                      >
                        {t.form.ibanReplaceAction}
                      </button>
                      <button
                        type="button"
                        className="rospin-pill"
                        aria-pressed={ibanMode === 'clear'}
                        onClick={() => {
                          setIbanMode('clear');
                          setNewIban('');
                        }}
                      >
                        {t.form.ibanClearAction}
                      </button>
                    </div>

                    {ibanMode === 'keep' ? (
                      <p className="rospin-help">{t.form.ibanWillKeep}</p>
                    ) : null}
                    {ibanMode === 'clear' ? (
                      <p className="rospin-help">{t.form.ibanWillClear}</p>
                    ) : null}
                    {ibanMode === 'replace' ? (
                      <div className="rospin-field">
                        <label htmlFor="expense-iban-new" className="rospin-label">
                          {t.form.ibanNewLabel}
                        </label>
                        <input
                          id="expense-iban-new"
                          type="text"
                          autoComplete="off"
                          spellCheck={false}
                          className="rospin-input rospin-mono"
                          placeholder={t.form.ibanPlaceholder}
                          value={newIban}
                          onChange={(e) => setNewIban(e.target.value)}
                        />
                        <p className="rospin-help">{t.form.ibanHelp}</p>
                      </div>
                    ) : null}
                  </>
                ) : null}
              </div>
            ) : (
              <div className="rospin-field">
                <label htmlFor="expense-iban" className="rospin-label">
                  {t.form.ibanLabel}
                </label>
                <input
                  id="expense-iban"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  className="rospin-input rospin-mono"
                  placeholder={t.form.ibanPlaceholder}
                  value={newIban}
                  onChange={(e) => {
                    setIbanMode('replace');
                    setNewIban(e.target.value);
                  }}
                  disabled={!isEditable}
                />
                <p className="rospin-help">{t.form.ibanHelp}</p>
              </div>
            )}

            {isEditable ? (
              <div className="rospin-row-actions">
                <button
                  type="button"
                  className="rospin-btn rospin-btn-primary"
                  onClick={() => void handleSaveDetails()}
                  disabled={saving || submitting}
                >
                  {saving ? t.form.savingDraft : expense ? t.form.saveChanges : t.form.saveDraft}
                </button>

                {expense?.status === 'DRAFT' ? (
                  <button
                    type="button"
                    className="rospin-btn rospin-btn-danger"
                    onClick={() => void handleDeleteDraft()}
                    disabled={deleting || saving || submitting}
                  >
                    {deleting ? t.form.deletingDraft : t.form.deleteDraft}
                  </button>
                ) : null}
              </div>
            ) : null}
          </section>

          {/* Section 2: Expense Lines & Supporting Documents */}
          <section className="rospin-card" aria-labelledby="section-lines-heading">
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '0.75rem',
                flexWrap: 'wrap',
                marginBottom: '0.75rem',
              }}
            >
              <h2 id="section-lines-heading" className="rospin-h2" style={{ marginBottom: 0 }}>
                {t.form.sectionLines}
              </h2>
              {isEditable ? (
                <button
                  type="button"
                  className="rospin-btn rospin-btn-secondary rospin-btn-sm"
                  onClick={handleAddEmptyLine}
                >
                  {t.form.addLineCta}
                </button>
              ) : null}
            </div>

            {!expense ? <RospinCuiReminder locale={locale} /> : null}

            {lineDrafts.length === 0 ? (
              <p className="rospin-help">{t.form.emptyLinesHint}</p>
            ) : (
              lineDrafts.map((draft, index) => {
                const persistedLine = persistedLines.find((l) => l.id === draft.persistedId);
                const busy = lineBusyKey === draft.localKey;
                return (
                  <article
                    key={draft.localKey}
                    className="rospin-card"
                    style={{ background: 'var(--rospin-surface)' }}
                    data-line-index={index}
                  >
                    <div className="rospin-grid rospin-grid-2">
                      <div className="rospin-field">
                        <label htmlFor={`line-date-${draft.localKey}`} className="rospin-label">
                          {t.form.lineDateLabel}
                        </label>
                        <input
                          id={`line-date-${draft.localKey}`}
                          type="date"
                          className="rospin-input"
                          value={draft.date}
                          onChange={(e) =>
                            updateLocalLine(draft.localKey, { date: e.target.value })
                          }
                          disabled={!isEditable}
                        />
                      </div>

                      <div className="rospin-field">
                        <label htmlFor={`line-supplier-${draft.localKey}`} className="rospin-label">
                          {t.form.lineSupplierLabel}
                        </label>
                        <input
                          id={`line-supplier-${draft.localKey}`}
                          type="text"
                          className="rospin-input"
                          placeholder={t.form.lineSupplierPlaceholder}
                          value={draft.supplier}
                          onChange={(e) =>
                            updateLocalLine(draft.localKey, { supplier: e.target.value })
                          }
                          disabled={!isEditable}
                        />
                      </div>

                      <div className="rospin-field">
                        <label htmlFor={`line-doctype-${draft.localKey}`} className="rospin-label">
                          {t.form.lineDocTypeLabel}
                        </label>
                        <select
                          id={`line-doctype-${draft.localKey}`}
                          className="rospin-select"
                          value={draft.documentType}
                          onChange={(e) =>
                            updateLocalLine(draft.localKey, {
                              documentType: e.target.value as DocumentTypeCode,
                            })
                          }
                          disabled={!isEditable}
                        >
                          {DOCUMENT_TYPES.map((dt) => (
                            <option key={dt} value={dt}>
                              {t.documentTypes[dt]}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="rospin-field">
                        <label htmlFor={`line-docnum-${draft.localKey}`} className="rospin-label">
                          {t.form.lineDocNumberLabel}
                        </label>
                        <input
                          id={`line-docnum-${draft.localKey}`}
                          type="text"
                          className="rospin-input"
                          placeholder={t.form.lineDocNumberPlaceholder}
                          value={draft.documentNumber}
                          onChange={(e) =>
                            updateLocalLine(draft.localKey, { documentNumber: e.target.value })
                          }
                          disabled={!isEditable}
                        />
                      </div>

                      <div className="rospin-field">
                        <label htmlFor={`line-amount-${draft.localKey}`} className="rospin-label">
                          {t.form.lineAmountLabel}
                        </label>
                        <input
                          id={`line-amount-${draft.localKey}`}
                          type="text"
                          inputMode="decimal"
                          className="rospin-input rospin-mono"
                          placeholder={t.form.lineAmountPlaceholder}
                          value={draft.amountInput}
                          onChange={(e) =>
                            updateLocalLine(draft.localKey, { amountInput: e.target.value })
                          }
                          disabled={!isEditable}
                        />
                      </div>
                    </div>

                    {isEditable ? (
                      <div className="rospin-row-actions">
                        {expense ? (
                          <button
                            type="button"
                            className="rospin-btn rospin-btn-secondary rospin-btn-sm"
                            onClick={() => void handleSaveLine(draft)}
                            disabled={busy || saving || submitting}
                          >
                            {t.form.saveLineCta}
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="rospin-btn rospin-btn-danger rospin-btn-sm"
                          onClick={() => void handleRemoveLine(draft)}
                          disabled={busy || saving || submitting}
                        >
                          {t.form.removeLineCta}
                        </button>
                      </div>
                    ) : null}

                    {expense && draft.persistedId ? (
                      <AttachmentUploader
                        locale={locale}
                        expenseId={expense.id}
                        lineId={draft.persistedId}
                        expenseVersion={expense.version}
                        attachments={persistedLine?.attachments ?? []}
                        editable={isEditable}
                        onChanged={() => refreshExpense(expense.id)}
                        apiClient={apiClient}
                      />
                    ) : (
                      <p className="rospin-help" style={{ marginTop: '0.65rem' }}>
                        {t.form.saveDraftFirstForLines}
                      </p>
                    )}
                  </article>
                );
              })
            )}

            {/* Financial summary */}
            <div
              style={{
                marginTop: '1rem',
                padding: '0.85rem',
                borderRadius: 'var(--rospin-radius-sm)',
                background: 'var(--rospin-surface)',
                border: '1px solid var(--rospin-border)',
              }}
            >
              <h3 className="rospin-h3">{t.form.totalsTitle}</h3>
              <div className="rospin-grid rospin-grid-2">
                <div>
                  <div className="rospin-help">{t.form.previewTotalLabel}</div>
                  <div
                    className="rospin-mono"
                    style={{ fontSize: '1.15rem', fontWeight: 800 }}
                    data-testid="live-preview-total"
                  >
                    {formatMinorToRon(liveTotal.totalMinor, locale)}
                  </div>
                </div>
                {expense ? (
                  <div>
                    <div className="rospin-help">{t.form.serverTotalLabel}</div>
                    <div
                      className="rospin-mono"
                      style={{ fontSize: '1.15rem', fontWeight: 800 }}
                      data-testid="server-total"
                    >
                      {formatMinorToRon(expense.totalMinor, locale)}
                    </div>
                  </div>
                ) : null}
              </div>

              {liveTotal.overflow ? (
                <div
                  className="rospin-alert rospin-alert-error"
                  role="alert"
                  style={{ marginTop: '0.6rem', marginBottom: 0 }}
                >
                  {t.form.totalOverflowWarning}
                </div>
              ) : null}
            </div>
          </section>

          {/* Section 3: E09 Submit / Resubmit Readiness & Action */}
          {isEditable && expense ? (
            <section className="rospin-card" aria-labelledby="section-submit-heading">
              <h2 id="section-submit-heading" className="rospin-h2">
                {t.form.submitChecklistTitle}
              </h2>

              <ul className="rospin-checklist">
                <li>
                  <span aria-hidden="true">{readiness.hasValidProject ? '✓' : '○'}</span>
                  <span>{t.form.checkProject}</span>
                </li>
                <li>
                  <span aria-hidden="true">{readiness.hasIban ? '✓' : '○'}</span>
                  <span>{t.form.checkIban}</span>
                </li>
                <li>
                  <span aria-hidden="true">{readiness.hasAtLeastOneLine ? '✓' : '○'}</span>
                  <span>{t.form.checkLines}</span>
                </li>
                <li>
                  <span aria-hidden="true">{readiness.allLinesComplete ? '✓' : '○'}</span>
                  <span>{t.form.checkLineComplete}</span>
                </li>
                <li>
                  <span aria-hidden="true">{readiness.allLinesHaveAttachments ? '✓' : '○'}</span>
                  <span>{t.form.checkAttachments}</span>
                </li>
              </ul>

              <div className="rospin-row-actions">
                <button
                  type="button"
                  className="rospin-btn rospin-btn-primary"
                  onClick={() => void handleSubmitExpense()}
                  disabled={!readiness.canSubmit || submitting || saving}
                >
                  {submitting
                    ? t.form.submittingCta
                    : expense.status === 'REJECTED'
                      ? t.form.resubmitCta
                      : t.form.submitCta}
                </button>
              </div>
            </section>
          ) : null}
        </>
      ) : null}
    </AppShell>
  );
}
