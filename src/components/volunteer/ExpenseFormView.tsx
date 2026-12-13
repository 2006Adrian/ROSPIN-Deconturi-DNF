'use client';

import { ExpenseAdvanceSelector } from '@/components/advances/ExpenseAdvanceSelector';
import { useOperationsSettings } from '@/components/operations/OperationsSettings';
import { operationsMessages } from '@/lib/client/operations';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { AppShell } from '@/components/shared/AppShell';
import { RospinCuiReminder } from '@/components/shared/RospinCuiReminder';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { AttachmentUploader } from '@/components/volunteer/AttachmentUploader';
import { OcrReview } from '@/components/receipt-review/OcrReview';
import { DuplicateReviewPanel } from '@/components/receipt-review/DuplicateReviewPanel';
import { canAutoExtractAttachment, reviewableAttachments } from '@/lib/client/receipt-review';
import {
  CLIENT_MAX_EXPENSE_LINES,
  ClientApiError,
  buildSafeExpensePatchPayload,
  defaultVolunteerApiClient,
  evaluateSubmitReadiness,
  formatMinorToRon,
  getVolunteerMessages,
  hasUnsavedExpenseDetails,
  isLineDraftDirty,
  mergeRefreshedLineDrafts,
  minorToInputString,
  rateMicrosToInputString,
  resolveLineDraftRonMinor,
  sumLineAmountsMinor,
  translateApiErrorCode,
  validateAndBuildLinePayload,
  type BranchCode,
  type ClientExpenseLineDto,
  type CurrencyMode,
  type DocumentTypeCode,
  type EditableLineDraft,
  type IbanEditMode,
  type LineFieldErrors,
  type SupportedLocale,
  type ViewerSessionDto,
  type VolunteerApiClient,
  type VolunteerExpenseDto,
} from '@/lib/client';
import { ERROR_CODES } from '@/shared/contracts/errors';
import { G0_DEMO_PROJECTS } from '@/shared/contracts/projects';
import {
  SYNTHETIC_DEMO_IBANS,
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
  readonly receiptFeatures?: { ocr: boolean; pdf: boolean; duplicates: boolean };
}

const DOCUMENT_TYPES: readonly DocumentTypeCode[] = ['FISCAL_RECEIPT', 'INVOICE', 'RECEIPT'];
const CURRENCY_MODES: readonly CurrencyMode[] = ['RON', 'EUR', 'OTHER'];
const DEMO_QUICK_FILL_IBAN = SYNTHETIC_DEMO_IBANS[0] ?? 'RO00TEST0000000000001234';

function toEditableLines(lines: readonly ClientExpenseLineDto[] | undefined): EditableLineDraft[] {
  if (!lines) return [];
  return lines.map((line) => {
    const rawCurrency = line.originalCurrency?.trim().toUpperCase();
    const currencyMode: CurrencyMode =
      !rawCurrency || rawCurrency === 'RON' ? 'RON' : rawCurrency === 'EUR' ? 'EUR' : 'OTHER';
    const isForeign = currencyMode !== 'RON';

    return {
      localKey: line.id,
      persistedId: line.id,
      date: line.date ?? '',
      supplier: line.supplier ?? '',
      supplierCui: line.supplierCui ?? '',
      description: line.description ?? '',
      documentType: line.documentType ?? 'FISCAL_RECEIPT',
      documentNumber: line.documentNumber ?? '',
      amountInput: minorToInputString(line.amountMinor),
      currencyMode,
      customCurrency: currencyMode === 'OTHER' ? (rawCurrency ?? '') : '',
      originalAmountInput: isForeign ? minorToInputString(line.originalAmountMinor) : '',
      exchangeRateInput: isForeign ? rateMicrosToInputString(line.exchangeRateMicros) : '',
      exchangeRateDate: isForeign ? (line.exchangeRateDate ?? '') : '',
      exchangeRateSource: isForeign ? (line.exchangeRateSource ?? 'BNR_MANUAL') : '',
    };
  });
}

function formatMilestoneDate(iso: string | null): string | null {
  if (!iso) return null;
  return iso.slice(0, 10);
}

export function ExpenseFormView({
  locale,
  expenseId,
  initialViewer = null,
  initialExpense = null,
  skipInitialFetch = false,
  onNavigate,
  apiClient = defaultVolunteerApiClient,
  receiptFeatures,
}: ExpenseFormViewProps) {
  const t = getVolunteerMessages(locale);
  const { enabled: operationsEnabled, advances: advancesEnabled } = useOperationsSettings();
  const operations = operationsMessages(locale);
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
  const [formStep, setFormStep] = useState<'project' | 'documents' | 'iban' | 'review'>('project');
  const [saving, setSaving] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [lineBusyKey, setLineBusyKey] = useState<string | null>(null);
  const [autoOcrTargetByLine, setAutoOcrTargetByLine] = useState<Record<string, string>>({});
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [hasConflict, setHasConflict] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Inline field-level error states for accessibility (aria-invalid + aria-describedby)
  const [branchError, setBranchError] = useState<string | null>(null);
  const [ibanError, setIbanError] = useState<string | null>(null);
  const [lineErrors, setLineErrors] = useState<Record<string, LineFieldErrors>>({});

  const syncFromExpense = useCallback((loaded: VolunteerExpenseDto) => {
    setExpense(loaded);
    setProject(loaded.project ?? '');
    setSelectedBranch(loaded.branch);
    setIbanMode(loaded.hasIban ? 'keep' : 'replace');
    setNewIban('');
    setLineDrafts(toEditableLines(loaded.lines));
    setLineErrors({});
    setBranchError(null);
    setIbanError(null);
    setHasConflict(false);
    setConfirmingDelete(false);
  }, []);

  /**
   * Merges refreshed server state after a line or attachment change WITHOUT wiping
   * unrelated unsaved local draft lines or dirty header fields.
   * For attachment-only changes, omit `savedLocalKey` so unsaved edits on that same line are preserved.
   */
  const refreshExpensePreservingUnsaved = useCallback(
    async (targetId: string, savedLocalKey?: string) => {
      const loaded = await apiClient.getExpense(targetId);
      setExpense(loaded);
      setSelectedBranch(loaded.branch);
      setHasConflict(false);

      const serverLines = toEditableLines(loaded.lines);
      setLineDrafts((prev) => mergeRefreshedLineDrafts(prev, serverLines, savedLocalKey));
    },
    [apiClient]
  );

  const reloadLatestFull = useCallback(
    async (targetId: string) => {
      setErrorMessage(null);
      setSuccessMessage(null);
      try {
        const loaded = await apiClient.getExpense(targetId);
        syncFromExpense(loaded);
      } catch (err) {
        if (err instanceof ClientApiError) {
          if (err.status === 401) {
            setViewer(null);
            setExpense(null);
            setLineDrafts([]);
          } else if (err.status === 403 || err.status === 404) {
            setExpense(null);
            setLineDrafts([]);
          }
          setErrorMessage(translateApiErrorCode(err.code, locale, err.message));
        } else {
          setErrorMessage(translateApiErrorCode('NETWORK_ERROR', locale));
        }
      }
    },
    [apiClient, locale, syncFromExpense]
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

        if (!sessionUser) {
          setExpense(null);
          setLineDrafts([]);
          return;
        }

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
          if (err.status === 401) {
            setViewer(null);
            setExpense(null);
            setLineDrafts([]);
          } else if (err.status === 403 || err.status === 404) {
            setExpense(null);
            setLineDrafts([]);
          }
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
  const anyMutationBusy = saving || submitting || deleting || lineBusyKey !== null;

  // Live integer preview total from line inputs (direct RON or BigInt foreign conversion)
  const lineResolutions = lineDrafts.map((draft) => resolveLineDraftRonMinor(draft));
  const parsedLineAmounts = lineResolutions.map((res) => res.amountMinor);
  const liveTotal = sumLineAmountsMinor(parsedLineAmounts);

  const persistedLines = expense?.lines ?? [];
  const detailsDirty = hasUnsavedExpenseDetails(expense, { project, ibanMode, newIban });

  const dirtyLineKeys = new Set<string>();
  if (expense) {
    lineDrafts.forEach((draft, idx) => {
      const persisted = persistedLines.find((l) => l.id === draft.persistedId);
      const resolution = lineResolutions[idx];
      if (
        isLineDraftDirty(
          {
            persistedId: draft.persistedId,
            date: draft.date,
            supplier: draft.supplier,
            supplierCui: draft.supplierCui,
            description: draft.description,
            documentType: draft.documentType,
            documentNumber: draft.documentNumber,
            amountMinor: resolution?.amountMinor ?? null,
            currencyMode: draft.currencyMode,
            customCurrency: draft.customCurrency,
            originalAmountMinor: resolution?.originalAmountMinor ?? null,
            exchangeRateMicros: resolution?.exchangeRateMicros ?? null,
            exchangeRateDate: draft.exchangeRateDate,
            exchangeRateSource: draft.exchangeRateSource,
          },
          persisted
        )
      ) {
        dirtyLineKeys.add(draft.localKey);
      }
    });
  }
  const hasAnyUnsavedChanges = detailsDirty || dirtyLineKeys.size > 0;

  const readiness = expense
    ? evaluateSubmitReadiness(expense, persistedLines)
    : evaluateSubmitReadiness({ project: project || null, hasIban: Boolean(newIban.trim()) }, []);

  function handleApiError(err: unknown) {
    if (err instanceof ClientApiError) {
      setHasConflict(err.code === ERROR_CODES.CONFLICT);
      setErrorMessage(translateApiErrorCode(err.code, locale, err.message));
    } else {
      setHasConflict(false);
      setErrorMessage(translateApiErrorCode('NETWORK_ERROR', locale));
    }
  }

  async function handleSaveDetails() {
    if (!viewer || !isEditable || anyMutationBusy) return;
    setErrorMessage(null);
    setSuccessMessage(null);
    setHasConflict(false);
    setBranchError(null);
    setIbanError(null);

    if (liveTotal.overflow) {
      setErrorMessage(t.form.totalOverflowWarning);
      return;
    }

    // Creating a new DRAFT (E09 allows partial draft: 0 lines, no project, no IBAN!)
    if (!expense) {
      if (requiresBranchSelection && !selectedBranch) {
        setBranchError(t.form.clientValidation.branchRequired);
        setErrorMessage(t.form.clientValidation.branchRequired);
        return;
      }

      let normalizedIban: string | null | undefined = undefined;
      const trimmedIban = newIban.trim();
      if (trimmedIban.length > 0) {
        if (isMaskedIbanPlaceholder(trimmedIban)) {
          setIbanError(t.form.clientValidation.ibanMaskedRejected);
          setErrorMessage(t.form.clientValidation.ibanMaskedRejected);
          return;
        }
        if (!isValidDemoIbanFormat(trimmedIban)) {
          setIbanError(t.form.clientValidation.ibanRealRejected);
          setErrorMessage(t.form.clientValidation.ibanRealRejected);
          return;
        }
        normalizedIban = normalizeIban(trimmedIban);
      }

      // Optional draft lines added before first save
      const draftLinesPayload = [];
      const nextLineErrors: Record<string, LineFieldErrors> = {};
      for (const draft of lineDrafts) {
        const res = validateAndBuildLinePayload(draft, undefined, t);
        if (!res.ok) {
          nextLineErrors[draft.localKey] = res.fieldErrors;
        } else {
          draftLinesPayload.push(res.payload);
        }
      }

      if (Object.keys(nextLineErrors).length > 0) {
        setLineErrors(nextLineErrors);
        const firstErrGroup = Object.values(nextLineErrors)[0];
        const firstMsg = firstErrGroup ? Object.values(firstErrGroup).find(Boolean) : undefined;
        setErrorMessage(firstMsg ?? t.errors.VALIDATION_ERROR);
        return;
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
        handleApiError(err);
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
      const msg = t.form.clientValidation[patchResult.errorKey];
      setIbanError(msg);
      setErrorMessage(msg);
      return;
    }

    setSaving(true);
    try {
      const updated = await apiClient.patchExpense(expense.id, patchResult.payload);
      setExpense(updated);
      setProject(updated.project ?? '');
      setSelectedBranch(updated.branch);
      setIbanMode(updated.hasIban ? 'keep' : 'replace');
      setNewIban('');
      setIbanError(null);
      setHasConflict(false);
      setSuccessMessage(t.form.draftSavedSuccess);
    } catch (err) {
      handleApiError(err);
    } finally {
      setSaving(false);
    }
  }

  function handleAddEmptyLine() {
    if (!isEditable || lineDrafts.length >= CLIENT_MAX_EXPENSE_LINES) return;
    setLineDrafts((prev) => [
      ...prev,
      {
        localKey: `draft-line-${Date.now()}-${prev.length + 1}`,
        date: '',
        supplier: '',
        supplierCui: '',
        description: '',
        documentType: 'FISCAL_RECEIPT',
        documentNumber: '',
        amountInput: '',
        currencyMode: 'RON',
        customCurrency: '',
        originalAmountInput: '',
        exchangeRateInput: '',
        exchangeRateDate: '',
        exchangeRateSource: '',
      },
    ]);
  }

  function updateLocalLine(localKey: string, patch: Partial<EditableLineDraft>) {
    setLineDrafts((prev) =>
      prev.map((item) => (item.localKey === localKey ? { ...item, ...patch } : item))
    );
    setLineErrors((prev) => {
      if (!prev[localKey]) return prev;
      const next = { ...prev };
      delete next[localKey];
      return next;
    });
  }

  async function handleSaveLine(draft: EditableLineDraft) {
    if (!expense || !isEditable || anyMutationBusy) return;
    setErrorMessage(null);
    setSuccessMessage(null);
    setHasConflict(false);

    if (liveTotal.overflow) {
      setErrorMessage(t.form.totalOverflowWarning);
      return;
    }

    const persistedLine = persistedLines.find((l) => l.id === draft.persistedId);
    const built = validateAndBuildLinePayload(draft, persistedLine, t);
    if (!built.ok) {
      setLineErrors((prev) => ({ ...prev, [draft.localKey]: built.fieldErrors }));
      const firstMsg = Object.values(built.fieldErrors).find(Boolean);
      setErrorMessage(firstMsg ?? t.errors.VALIDATION_ERROR);
      return;
    }

    setLineBusyKey(draft.localKey);
    try {
      const payload = {
        version: expense.version,
        ...built.payload,
      };
      if (draft.persistedId) {
        await apiClient.updateExpenseLine(expense.id, draft.persistedId, payload);
      } else {
        await apiClient.addExpenseLine(expense.id, payload);
      }
      await refreshExpensePreservingUnsaved(expense.id, draft.localKey);
    } catch (err) {
      handleApiError(err);
    } finally {
      setLineBusyKey(null);
    }
  }

  async function handleRemoveLine(draft: EditableLineDraft) {
    if (!isEditable || anyMutationBusy) return;
    if (operationsEnabled && !window.confirm(operations.removeLine)) return;
    if (!draft.persistedId || !expense) {
      setLineDrafts((prev) => prev.filter((item) => item.localKey !== draft.localKey));
      return;
    }

    setLineBusyKey(draft.localKey);
    setErrorMessage(null);
    setHasConflict(false);
    try {
      await apiClient.deleteExpenseLine(expense.id, draft.persistedId, expense.version);
      await refreshExpensePreservingUnsaved(expense.id, draft.localKey);
    } catch (err) {
      handleApiError(err);
    } finally {
      setLineBusyKey(null);
    }
  }

  async function handleDeleteDraft() {
    if (!expense || expense.status !== 'DRAFT' || anyMutationBusy) return;
    setDeleting(true);
    setErrorMessage(null);
    setHasConflict(false);
    try {
      await apiClient.deleteDraftExpense(expense.id, expense.version);
      const target = `/${locale}/volunteer`;
      if (onNavigate) {
        onNavigate(target);
      } else if (typeof window !== 'undefined') {
        window.location.assign(target);
      }
    } catch (err) {
      handleApiError(err);
    } finally {
      setDeleting(false);
      setConfirmingDelete(false);
    }
  }

  async function handleSubmitExpense() {
    if (!expense || !isEditable || anyMutationBusy) return;
    setErrorMessage(null);
    setSuccessMessage(null);
    setHasConflict(false);

    if (hasAnyUnsavedChanges) {
      setErrorMessage(t.form.saveBeforeSubmitWarning);
      return;
    }

    setSubmitting(true);
    try {
      // Server validates PostgreSQL snapshot authoritatively; client sends ONLY `{ version }`
      const submitted = await apiClient.submitExpense(expense.id, expense.version);
      syncFromExpense(submitted);
      setSuccessMessage(t.form.submitSuccess);
    } catch (err) {
      handleApiError(err);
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
            {hasAnyUnsavedChanges ? (
              <span className="rospin-badge rospin-badge-verified" data-testid="unsaved-badge">
                ● {t.form.unsavedChangesBadge}
              </span>
            ) : null}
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

          {expense && expense.status !== 'DRAFT' ? (
            <section
              className="rospin-card"
              aria-labelledby="workflow-timeline-heading"
              data-testid="workflow-timeline"
            >
              <h2 id="workflow-timeline-heading" className="rospin-h3">
                {t.form.timelineTitle}
              </h2>
              <ol className="rospin-timeline">
                {(
                  [
                    { label: t.form.timelineSubmitted, at: expense.submittedAt },
                    { label: t.form.timelineApproved, at: expense.approvedAt },
                    { label: t.form.timelineVerified, at: expense.verifiedAt },
                    { label: t.form.timelinePaid, at: expense.paidAt },
                  ] as const
                ).map((step) => {
                  const dateLabel = formatMilestoneDate(step.at);
                  return (
                    <li
                      key={step.label}
                      className={`rospin-timeline-step${dateLabel ? ' rospin-timeline-step-done' : ''}`}
                    >
                      <div style={{ fontWeight: 700 }}>
                        <span aria-hidden="true">{dateLabel ? '✓ ' : '○ '}</span>
                        {step.label}
                      </div>
                      <div className="rospin-help rospin-mono">{dateLabel ?? '—'}</div>
                    </li>
                  );
                })}
              </ol>
            </section>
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
              <div>{errorMessage}</div>
              {hasConflict && expense ? (
                <div className="rospin-row-actions">
                  <button
                    type="button"
                    className="rospin-btn rospin-btn-secondary rospin-btn-sm"
                    onClick={() => void reloadLatestFull(expense.id)}
                  >
                    {t.form.reloadLatestCta}
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          {successMessage ? (
            <div className="rospin-alert rospin-alert-success" role="status" aria-live="polite">
              {successMessage}
            </div>
          ) : null}

          {/* Section 1: Expense metadata (Project, E15 Branch, E07 IBAN) */}
          {operationsEnabled && isEditable && expense ? (
            <nav
              className="rospin-row-actions rospin-mobile-steps"
              aria-label={operations.steps}
              data-active-step={formStep}
            >
              {(
                [
                  ['project', 'section-details-heading'],
                  ['documents', 'section-lines-heading'],
                  ['iban', 'expense-iban'],
                  ['review', 'section-submit-heading'],
                ] as const
              ).map(([step, target]) => (
                <button
                  key={step}
                  type="button"
                  className="rospin-btn"
                  aria-current={formStep === step ? 'step' : undefined}
                  onClick={() => {
                    setFormStep(step);
                    window.requestAnimationFrame(() => document.getElementById(target)?.focus());
                  }}
                >
                  {operations[step]}
                </button>
              ))}
            </nav>
          ) : null}
          <section
            className="rospin-card"
            aria-labelledby="section-details-heading"
            data-operations-section="details"
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '0.5rem',
                flexWrap: 'wrap',
                marginBottom: '0.75rem',
              }}
            >
              <h2
                id="section-details-heading"
                tabIndex={-1}
                className="rospin-h2"
                style={{ marginBottom: 0 }}
              >
                {t.form.sectionDetails}
              </h2>
              {detailsDirty ? (
                <span className="rospin-badge rospin-badge-verified">
                  {t.form.unsavedChangesBadge}
                </span>
              ) : null}
            </div>

            <div className="rospin-grid rospin-grid-2" data-operations-project>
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
                      aria-invalid={branchError ? 'true' : undefined}
                      aria-describedby={branchError ? 'expense-branch-error' : undefined}
                      onChange={(e) => {
                        setBranchError(null);
                        setSelectedBranch(e.target.value as BranchCode | '');
                      }}
                      disabled={!isEditable}
                    >
                      <option value="">{t.form.branchSelectPlaceholder}</option>
                      {viewer.volunteerBranches.allowedBranches.map((branchCode) => (
                        <option key={branchCode} value={branchCode}>
                          {t.branches[branchCode]}
                        </option>
                      ))}
                    </select>
                    {branchError ? (
                      <p id="expense-branch-error" className="rospin-field-error" role="alert">
                        {branchError}
                      </p>
                    ) : null}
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
              <div
                id="expense-iban"
                data-operations-iban
                tabIndex={-1}
                style={{ marginTop: '0.5rem' }}
              >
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
                    <div
                      className="rospin-pill-group"
                      role="group"
                      aria-label={t.form.ibanExistingLabel}
                    >
                      <button
                        type="button"
                        className="rospin-pill"
                        aria-pressed={ibanMode === 'keep'}
                        onClick={() => {
                          setIbanMode('keep');
                          setNewIban('');
                          setIbanError(null);
                        }}
                      >
                        {t.form.ibanKeepAction}
                      </button>
                      <button
                        type="button"
                        className="rospin-pill"
                        aria-pressed={ibanMode === 'replace'}
                        onClick={() => {
                          setIbanMode('replace');
                          setIbanError(null);
                        }}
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
                          setIbanError(null);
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
                          aria-invalid={ibanError ? 'true' : undefined}
                          aria-describedby={ibanError ? 'expense-iban-error' : 'expense-iban-help'}
                          onChange={(e) => {
                            setIbanError(null);
                            setNewIban(e.target.value);
                          }}
                        />
                        {ibanError ? (
                          <p id="expense-iban-error" className="rospin-field-error" role="alert">
                            {ibanError}
                          </p>
                        ) : null}
                        <p id="expense-iban-help" className="rospin-help">
                          {t.form.ibanHelp}
                        </p>
                        <div>
                          <button
                            type="button"
                            className="rospin-btn rospin-btn-secondary rospin-btn-sm"
                            onClick={() => {
                              setIbanError(null);
                              setNewIban(DEMO_QUICK_FILL_IBAN);
                            }}
                          >
                            {t.form.fillDemoIbanCta}
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </>
                ) : null}
              </div>
            ) : (
              <div className="rospin-field" data-operations-iban>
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
                  aria-invalid={ibanError ? 'true' : undefined}
                  aria-describedby={ibanError ? 'expense-iban-error' : 'expense-iban-help'}
                  onChange={(e) => {
                    setIbanError(null);
                    setIbanMode('replace');
                    setNewIban(e.target.value);
                  }}
                  disabled={!isEditable}
                />
                {ibanError ? (
                  <p id="expense-iban-error" className="rospin-field-error" role="alert">
                    {ibanError}
                  </p>
                ) : null}
                <p id="expense-iban-help" className="rospin-help">
                  {t.form.ibanHelp}
                </p>
                {isEditable ? (
                  <div>
                    <button
                      type="button"
                      className="rospin-btn rospin-btn-secondary rospin-btn-sm"
                      onClick={() => {
                        setIbanError(null);
                        setIbanMode('replace');
                        setNewIban(DEMO_QUICK_FILL_IBAN);
                      }}
                    >
                      {t.form.fillDemoIbanCta}
                    </button>
                  </div>
                ) : null}
              </div>
            )}

            {isEditable ? (
              <>
                <div className="rospin-row-actions">
                  <button
                    type="button"
                    className="rospin-btn rospin-btn-primary"
                    onClick={() => void handleSaveDetails()}
                    disabled={anyMutationBusy}
                  >
                    {saving ? t.form.savingDraft : expense ? t.form.saveChanges : t.form.saveDraft}
                  </button>

                  {expense?.status === 'DRAFT' && !confirmingDelete ? (
                    <button
                      type="button"
                      className="rospin-btn rospin-btn-danger"
                      onClick={() => setConfirmingDelete(true)}
                      disabled={anyMutationBusy}
                    >
                      {t.form.deleteDraft}
                    </button>
                  ) : null}
                </div>

                {expense?.status === 'DRAFT' && confirmingDelete ? (
                  <div
                    className="rospin-confirm-box"
                    role="alertdialog"
                    aria-label={t.form.confirmDeletePrompt}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') setConfirmingDelete(false);
                    }}
                  >
                    <div>{t.form.confirmDeletePrompt}</div>
                    <div className="rospin-row-actions">
                      <button
                        type="button"
                        className="rospin-btn rospin-btn-danger rospin-btn-sm"
                        onClick={() => void handleDeleteDraft()}
                        disabled={deleting}
                      >
                        {deleting ? t.form.deletingDraft : t.form.confirmDeleteCta}
                      </button>
                      <button
                        type="button"
                        className="rospin-btn rospin-btn-secondary rospin-btn-sm"
                        onClick={() => setConfirmingDelete(false)}
                        disabled={deleting}
                      >
                        {t.form.cancelCta}
                      </button>
                    </div>
                  </div>
                ) : null}
              </>
            ) : null}
          </section>

          {advancesEnabled &&
          expense &&
          isEditable &&
          viewer &&
          expense.authorId === viewer.id &&
          expense.project ? (
            <ExpenseAdvanceSelector
              expense={{
                id: expense.id,
                authorId: expense.authorId,
                version: expense.version,
                status: expense.status,
                project: expense.project,
                branch: expense.branch,
              }}
              locale={locale}
              onChanged={() => void reloadLatestFull(expense.id)}
            />
          ) : null}

          {/* Section 2: Expense Lines & Supporting Documents */}
          <section
            className="rospin-card"
            aria-labelledby="section-lines-heading"
            data-operations-section="documents"
          >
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
              <h2
                id="section-lines-heading"
                tabIndex={-1}
                className="rospin-h2"
                style={{ marginBottom: 0 }}
              >
                {t.form.sectionLines}
              </h2>
              {isEditable ? (
                <button
                  type="button"
                  className="rospin-btn rospin-btn-secondary rospin-btn-sm"
                  onClick={handleAddEmptyLine}
                  disabled={lineDrafts.length >= CLIENT_MAX_EXPENSE_LINES || anyMutationBusy}
                >
                  {t.form.addLineCta}
                </button>
              ) : null}
            </div>

            {lineDrafts.length >= CLIENT_MAX_EXPENSE_LINES ? (
              <p className="rospin-help" role="status">
                {t.form.maxLinesReached}
              </p>
            ) : null}

            {!expense ? <RospinCuiReminder locale={locale} /> : null}

            {lineDrafts.length === 0 ? (
              <p className="rospin-help">{t.form.emptyLinesHint}</p>
            ) : (
              lineDrafts.map((draft, index) => {
                const persistedLine = persistedLines.find((l) => l.id === draft.persistedId);
                const receipts = persistedLine?.attachments ?? [];
                const ocrReceipts =
                  receiptFeatures?.ocr && isEditable
                    ? reviewableAttachments(receipts, receiptFeatures.pdf)
                    : [];
                const lineErr = lineErrors[draft.localKey];
                const isDirty = dirtyLineKeys.has(draft.localKey);
                return (
                  <article
                    key={draft.localKey}
                    className="rospin-card"
                    style={{ background: 'var(--rospin-surface)' }}
                    data-line-index={index}
                  >
                    {expense && isDirty ? (
                      <div style={{ marginBottom: '0.5rem' }}>
                        <span className="rospin-badge rospin-badge-verified">
                          {t.form.unsavedChangesBadge}
                        </span>
                      </div>
                    ) : null}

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
                          aria-invalid={lineErr?.date ? 'true' : undefined}
                          aria-describedby={
                            lineErr?.date ? `line-date-err-${draft.localKey}` : undefined
                          }
                          onChange={(e) =>
                            updateLocalLine(draft.localKey, { date: e.target.value })
                          }
                          disabled={!isEditable}
                        />
                        {lineErr?.date ? (
                          <p
                            id={`line-date-err-${draft.localKey}`}
                            className="rospin-field-error"
                            role="alert"
                          >
                            {lineErr.date}
                          </p>
                        ) : null}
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
                        <label
                          htmlFor={`line-supplier-cui-${draft.localKey}`}
                          className="rospin-label"
                        >
                          {t.form.lineSupplierCuiLabel}
                        </label>
                        <input
                          id={`line-supplier-cui-${draft.localKey}`}
                          type="text"
                          maxLength={32}
                          className="rospin-input rospin-mono"
                          placeholder={t.form.lineSupplierCuiPlaceholder}
                          value={draft.supplierCui ?? ''}
                          aria-invalid={lineErr?.supplierCui ? 'true' : undefined}
                          aria-describedby={
                            lineErr?.supplierCui
                              ? `line-supplier-cui-err-${draft.localKey}`
                              : undefined
                          }
                          onChange={(e) =>
                            updateLocalLine(draft.localKey, { supplierCui: e.target.value })
                          }
                          disabled={!isEditable}
                        />
                        {lineErr?.supplierCui ? (
                          <p
                            id={`line-supplier-cui-err-${draft.localKey}`}
                            className="rospin-field-error"
                            role="alert"
                          >
                            {lineErr.supplierCui}
                          </p>
                        ) : null}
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
                        <label htmlFor={`line-currency-${draft.localKey}`} className="rospin-label">
                          {t.form.lineCurrencyLabel}
                        </label>
                        <select
                          id={`line-currency-${draft.localKey}`}
                          className="rospin-select"
                          value={draft.currencyMode ?? 'RON'}
                          onChange={(e) => {
                            const nextMode = e.target.value as CurrencyMode;
                            if (nextMode === 'RON') {
                              updateLocalLine(draft.localKey, { currencyMode: 'RON' });
                            } else {
                              updateLocalLine(draft.localKey, {
                                currencyMode: nextMode,
                                exchangeRateSource: draft.exchangeRateSource?.trim()
                                  ? draft.exchangeRateSource
                                  : 'BNR_MANUAL',
                              });
                            }
                          }}
                          disabled={!isEditable}
                        >
                          {CURRENCY_MODES.map((mode) => (
                            <option key={mode} value={mode}>
                              {mode === 'RON'
                                ? t.form.currencyOptionRon
                                : mode === 'EUR'
                                  ? t.form.currencyOptionEur
                                  : t.form.currencyOptionOther}
                            </option>
                          ))}
                        </select>
                      </div>

                      {(draft.currencyMode ?? 'RON') === 'RON' ? (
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
                            aria-invalid={lineErr?.amount ? 'true' : undefined}
                            aria-describedby={
                              lineErr?.amount ? `line-amount-err-${draft.localKey}` : undefined
                            }
                            onChange={(e) =>
                              updateLocalLine(draft.localKey, { amountInput: e.target.value })
                            }
                            disabled={!isEditable}
                          />
                          {lineErr?.amount ? (
                            <p
                              id={`line-amount-err-${draft.localKey}`}
                              className="rospin-field-error"
                              role="alert"
                            >
                              {lineErr.amount}
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                    </div>

                    {(draft.currencyMode ?? 'RON') !== 'RON' ? (
                      <div
                        className="rospin-cui-box"
                        data-testid={`foreign-currency-panel-${draft.localKey}`}
                      >
                        {persistedLine?.originalCurrency &&
                        persistedLine.originalCurrency !== 'RON' ? (
                          <div style={{ marginBottom: '0.6rem' }}>
                            <span
                              className={`rospin-badge ${
                                persistedLine.exchangeRateVerifiedAt
                                  ? 'rospin-badge-paid'
                                  : 'rospin-badge-verified'
                              }`}
                            >
                              {persistedLine.exchangeRateVerifiedAt
                                ? t.form.lineRateVerifiedBadge
                                : t.form.lineRatePendingBadge}
                            </span>
                          </div>
                        ) : null}

                        <div className="rospin-grid rospin-grid-2">
                          {draft.currencyMode === 'OTHER' ? (
                            <div className="rospin-field">
                              <label
                                htmlFor={`line-custom-currency-${draft.localKey}`}
                                className="rospin-label"
                              >
                                {t.form.lineCustomCurrencyLabel}
                              </label>
                              <input
                                id={`line-custom-currency-${draft.localKey}`}
                                type="text"
                                maxLength={3}
                                className="rospin-input rospin-mono"
                                placeholder={t.form.lineCustomCurrencyPlaceholder}
                                value={draft.customCurrency ?? ''}
                                aria-invalid={lineErr?.customCurrency ? 'true' : undefined}
                                aria-describedby={
                                  lineErr?.customCurrency
                                    ? `line-custom-currency-err-${draft.localKey}`
                                    : undefined
                                }
                                onChange={(e) =>
                                  updateLocalLine(draft.localKey, {
                                    customCurrency: e.target.value.toUpperCase(),
                                  })
                                }
                                disabled={!isEditable}
                              />
                              {lineErr?.customCurrency ? (
                                <p
                                  id={`line-custom-currency-err-${draft.localKey}`}
                                  className="rospin-field-error"
                                  role="alert"
                                >
                                  {lineErr.customCurrency}
                                </p>
                              ) : null}
                            </div>
                          ) : null}

                          <div className="rospin-field">
                            <label
                              htmlFor={`line-orig-amount-${draft.localKey}`}
                              className="rospin-label"
                            >
                              {t.form.lineOriginalAmountLabel}
                            </label>
                            <input
                              id={`line-orig-amount-${draft.localKey}`}
                              type="text"
                              inputMode="decimal"
                              className="rospin-input rospin-mono"
                              placeholder={t.form.lineOriginalAmountPlaceholder}
                              value={draft.originalAmountInput ?? ''}
                              aria-invalid={lineErr?.originalAmount ? 'true' : undefined}
                              aria-describedby={
                                lineErr?.originalAmount
                                  ? `line-orig-amount-err-${draft.localKey}`
                                  : undefined
                              }
                              onChange={(e) =>
                                updateLocalLine(draft.localKey, {
                                  originalAmountInput: e.target.value,
                                })
                              }
                              disabled={!isEditable}
                            />
                            {lineErr?.originalAmount ? (
                              <p
                                id={`line-orig-amount-err-${draft.localKey}`}
                                className="rospin-field-error"
                                role="alert"
                              >
                                {lineErr.originalAmount}
                              </p>
                            ) : null}
                          </div>

                          <div className="rospin-field">
                            <label
                              htmlFor={`line-exchange-rate-${draft.localKey}`}
                              className="rospin-label"
                            >
                              {t.form.lineExchangeRateLabel}
                            </label>
                            <input
                              id={`line-exchange-rate-${draft.localKey}`}
                              type="text"
                              inputMode="decimal"
                              className="rospin-input rospin-mono"
                              placeholder={t.form.lineExchangeRatePlaceholder}
                              value={draft.exchangeRateInput ?? ''}
                              aria-invalid={lineErr?.exchangeRate ? 'true' : undefined}
                              aria-describedby={
                                lineErr?.exchangeRate
                                  ? `line-exchange-rate-err-${draft.localKey}`
                                  : undefined
                              }
                              onChange={(e) =>
                                updateLocalLine(draft.localKey, {
                                  exchangeRateInput: e.target.value,
                                })
                              }
                              disabled={!isEditable}
                            />
                            {lineErr?.exchangeRate ? (
                              <p
                                id={`line-exchange-rate-err-${draft.localKey}`}
                                className="rospin-field-error"
                                role="alert"
                              >
                                {lineErr.exchangeRate}
                              </p>
                            ) : null}
                          </div>

                          <div className="rospin-field">
                            <label
                              htmlFor={`line-exchange-rate-date-${draft.localKey}`}
                              className="rospin-label"
                            >
                              {t.form.lineExchangeRateDateLabel}
                            </label>
                            <input
                              id={`line-exchange-rate-date-${draft.localKey}`}
                              type="date"
                              className="rospin-input"
                              value={draft.exchangeRateDate ?? ''}
                              aria-invalid={lineErr?.exchangeRateDate ? 'true' : undefined}
                              aria-describedby={
                                lineErr?.exchangeRateDate
                                  ? `line-exchange-rate-date-err-${draft.localKey}`
                                  : undefined
                              }
                              onChange={(e) =>
                                updateLocalLine(draft.localKey, {
                                  exchangeRateDate: e.target.value,
                                })
                              }
                              disabled={!isEditable}
                            />
                            {lineErr?.exchangeRateDate ? (
                              <p
                                id={`line-exchange-rate-date-err-${draft.localKey}`}
                                className="rospin-field-error"
                                role="alert"
                              >
                                {lineErr.exchangeRateDate}
                              </p>
                            ) : null}
                          </div>

                          <div className="rospin-field">
                            <label
                              htmlFor={`line-exchange-rate-source-${draft.localKey}`}
                              className="rospin-label"
                            >
                              {t.form.lineExchangeRateSourceLabel}
                            </label>
                            <input
                              id={`line-exchange-rate-source-${draft.localKey}`}
                              type="text"
                              maxLength={120}
                              className="rospin-input rospin-mono"
                              placeholder={t.form.lineExchangeRateSourcePlaceholder}
                              value={draft.exchangeRateSource ?? ''}
                              aria-invalid={lineErr?.exchangeRateSource ? 'true' : undefined}
                              aria-describedby={
                                lineErr?.exchangeRateSource
                                  ? `line-exchange-rate-source-err-${draft.localKey}`
                                  : undefined
                              }
                              onChange={(e) =>
                                updateLocalLine(draft.localKey, {
                                  exchangeRateSource: e.target.value,
                                })
                              }
                              disabled={!isEditable}
                            />
                            {lineErr?.exchangeRateSource ? (
                              <p
                                id={`line-exchange-rate-source-err-${draft.localKey}`}
                                className="rospin-field-error"
                                role="alert"
                              >
                                {lineErr.exchangeRateSource}
                              </p>
                            ) : null}
                          </div>
                        </div>

                        <div style={{ marginTop: '0.25rem' }}>
                          <div className="rospin-help">{t.form.lineRonPreviewLabel}</div>
                          <div
                            className="rospin-mono"
                            style={{ fontWeight: 800, fontSize: '1.05rem', marginTop: '0.15rem' }}
                            data-testid={`line-ron-preview-${draft.localKey}`}
                          >
                            {lineResolutions[index]?.amountMinor !== null &&
                            lineResolutions[index]?.amountMinor !== undefined
                              ? formatMinorToRon(lineResolutions[index]!.amountMinor!, locale)
                              : t.form.lineRonPreviewPending}
                          </div>
                          <p className="rospin-help" style={{ marginTop: '0.25rem' }}>
                            {t.form.lineForeignRateHint}
                          </p>
                        </div>
                      </div>
                    ) : null}

                    <div className="rospin-field">
                      <label
                        htmlFor={`line-description-${draft.localKey}`}
                        className="rospin-label"
                      >
                        {t.form.lineDescriptionLabel}
                      </label>
                      <input
                        id={`line-description-${draft.localKey}`}
                        type="text"
                        maxLength={500}
                        className="rospin-input"
                        placeholder={t.form.lineDescriptionPlaceholder}
                        value={draft.description ?? ''}
                        aria-invalid={lineErr?.description ? 'true' : undefined}
                        aria-describedby={
                          lineErr?.description
                            ? `line-description-err-${draft.localKey}`
                            : undefined
                        }
                        onChange={(e) =>
                          updateLocalLine(draft.localKey, { description: e.target.value })
                        }
                        disabled={!isEditable}
                      />
                      {lineErr?.description ? (
                        <p
                          id={`line-description-err-${draft.localKey}`}
                          className="rospin-field-error"
                          role="alert"
                        >
                          {lineErr.description}
                        </p>
                      ) : null}
                    </div>

                    {isEditable ? (
                      <div className="rospin-row-actions">
                        {expense ? (
                          <button
                            type="button"
                            className="rospin-btn rospin-btn-secondary rospin-btn-sm"
                            onClick={() => void handleSaveLine(draft)}
                            disabled={anyMutationBusy}
                          >
                            {t.form.saveLineCta}
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="rospin-btn rospin-btn-danger rospin-btn-sm"
                          onClick={() => void handleRemoveLine(draft)}
                          disabled={anyMutationBusy}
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
                        attachments={receipts}
                        ocrAutoEnabled={Boolean(receiptFeatures?.ocr && isEditable)}
                        receiptReview={
                          ocrReceipts.length ? (
                            <OcrReview
                              key={draft.persistedId}
                              attachments={ocrReceipts}
                              draft={draft}
                              locale={locale}
                              apiClient={apiClient}
                              autoRunAttachmentId={autoOcrTargetByLine[draft.localKey] ?? null}
                              onAutoRunConsumed={() =>
                                setAutoOcrTargetByLine((prev) => {
                                  if (!(draft.localKey in prev)) return prev;
                                  const next = { ...prev };
                                  delete next[draft.localKey];
                                  return next;
                                })
                              }
                              onApply={(values) => updateLocalLine(draft.localKey, values)}
                            />
                          ) : null
                        }
                        editable={isEditable}
                        disabled={anyMutationBusy}
                        onChanged={() => refreshExpensePreservingUnsaved(expense.id)}
                        onUploaded={(uploadedAttachment) => {
                          if (canAutoExtractAttachment(uploadedAttachment, receiptFeatures)) {
                            setAutoOcrTargetByLine((prev) => ({
                              ...prev,
                              [draft.localKey]: uploadedAttachment.id,
                            }));
                          }
                        }}
                        onConflict={() => reloadLatestFull(expense.id)}
                        apiClient={apiClient}
                      />
                    ) : isEditable ? (
                      <p className="rospin-help" style={{ marginTop: '0.65rem' }}>
                        {t.form.saveDraftFirstForLines}
                      </p>
                    ) : null}
                  </article>
                );
              })
            )}

            {expense && viewer && receiptFeatures?.duplicates ? (
              <DuplicateReviewPanel
                key={`duplicates:${viewer.id}:${expense.id}:${expense.version}`}
                expenseId={expense.id}
                locale={locale}
                apiClient={apiClient}
              />
            ) : null}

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
            <section
              className="rospin-card"
              aria-labelledby="section-submit-heading"
              data-operations-section="review"
            >
              <h2 id="section-submit-heading" tabIndex={-1} className="rospin-h2">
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
                <li>
                  <span aria-hidden="true">
                    {readiness.allAttachmentsClassifiedSafe ? '✓' : '○'}
                  </span>
                  <span>{t.form.checkAttachmentClassification}</span>
                </li>
              </ul>

              {hasAnyUnsavedChanges ? (
                <div className="rospin-alert rospin-alert-warn" role="status">
                  {t.form.saveBeforeSubmitWarning}
                </div>
              ) : null}

              <div className="rospin-row-actions">
                <button
                  type="button"
                  className="rospin-btn rospin-btn-primary"
                  onClick={() => void handleSubmitExpense()}
                  disabled={!readiness.canSubmit || hasAnyUnsavedChanges || anyMutationBusy}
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
