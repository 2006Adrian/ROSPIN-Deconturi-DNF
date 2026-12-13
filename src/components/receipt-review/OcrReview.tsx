'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ClientApiError, type VolunteerApiClient } from '@/lib/client/api-client';
import type { EditableLineDraft } from '@/lib/client/iban-client';
import { minorToInputString } from '@/lib/client/money';
import {
  mergeOcrSuggestionsRespectingUserEdits,
  receiptReviewMessages,
  snapshotReceiptDraft,
  toReceiptDraft,
  type ReceiptDraftFieldKey,
  type ReceiptDraftValues,
} from '@/lib/client/receipt-review';
import type { ClientAttachmentDto, SupportedLocale } from '@/lib/client/types';
import type { ReceiptExtractionV2 } from '@/shared/contracts/ocr';
import styles from './Review.module.css';

const REVIEW_FIELDS = [
  ['supplier', 'supplier'],
  ['date', 'documentDate'],
  ['documentType', 'documentType'],
  ['documentNumber', 'documentNumber'],
  ['amountInput', 'amountMinor'],
] as const;

type ExtractionState =
  | { readonly phase: 'idle' }
  | { readonly phase: 'reading'; readonly auto: boolean }
  | { readonly phase: 'skipped' }
  | { readonly phase: 'error'; readonly kind: 'timeout' | 'manual' }
  | {
      readonly phase: 'ready';
      readonly result: ReceiptExtractionV2;
      readonly appliedFields: readonly ReceiptDraftFieldKey[];
      readonly preservedUserFields: readonly ReceiptDraftFieldKey[];
    };

function confidenceBadgeClass(confidence: 'HIGH' | 'MEDIUM' | 'LOW'): string {
  if (confidence === 'HIGH') return styles.badgeHigh ?? '';
  if (confidence === 'MEDIUM') return styles.badgeMedium ?? '';
  return styles.badgeLow ?? '';
}

function formatSuggestedFieldValue(
  result: ReceiptExtractionV2,
  key: ReceiptDraftFieldKey,
  t: ReturnType<typeof receiptReviewMessages>
): string | null {
  switch (key) {
    case 'supplier':
      return result.supplier;
    case 'date':
      return result.documentDate;
    case 'documentType':
      return result.documentType ? t[result.documentType] : null;
    case 'documentNumber':
      return result.documentNumber;
    case 'amountInput':
      return result.amountMinor === null ? null : `${minorToInputString(result.amountMinor)} RON`;
  }
}

export interface OcrReviewProps {
  readonly attachments: readonly ClientAttachmentDto[];
  readonly draft: EditableLineDraft;
  readonly locale: SupportedLocale;
  readonly apiClient: Pick<VolunteerApiClient, 'extractReceipt'>;
  readonly onApply: (values: Partial<ReceiptDraftValues>) => void;
  readonly autoRunAttachmentId?: string | null;
  readonly onAutoRunConsumed?: () => void;
}

/**
 * Streamlined inline OCR-first receipt review assistant (`#23 / G1-06`).
 *
 * - Automatically extracts receipt fields after upload (`autoRunAttachmentId`) and pre-fills the
 *   editable line form in-place WITHOUT auto-saving confirmed totals or auto-submitting (`AGENTS.md` §14).
 * - Preserves manual volunteer edits and discards stale responses via monotonic request guards
 *   and `mergeOcrSuggestionsRespectingUserEdits`.
 * - Provides one-tap cancel / skip to manual entry and instant manual fallback on timeout/error.
 */
export function OcrReview({
  attachments,
  draft,
  locale,
  apiClient,
  onApply,
  autoRunAttachmentId = null,
  onAutoRunConsumed,
}: OcrReviewProps) {
  const t = receiptReviewMessages(locale);
  const headingId = useId();
  const selectId = useId();
  const mountedRef = useRef(true);
  const requestRef = useRef(0);
  const activeAttachmentRef = useRef<string | null>(null);
  const consumedAutoIdsRef = useRef<Set<string>>(new Set());
  const draftRef = useRef<EditableLineDraft>(draft);
  const attachmentsRef = useRef<readonly ClientAttachmentDto[]>(attachments);
  const onApplyRef = useRef(onApply);

  draftRef.current = draft;
  attachmentsRef.current = attachments;
  onApplyRef.current = onApply;

  const [attachmentId, setAttachmentId] = useState<string>(attachments[0]?.id ?? '');
  const [state, setState] = useState<ExtractionState>({ phase: 'idle' });
  const [detailsExpanded, setDetailsExpanded] = useState(true);

  const cancelActiveExtraction = useCallback((nextPhase: 'idle' | 'skipped' = 'idle') => {
    requestRef.current += 1;
    activeAttachmentRef.current = null;
    setState({ phase: nextPhase });
  }, []);

  const runExtraction = useCallback(
    async (targetAttachmentId: string, options: { readonly auto: boolean }) => {
      if (!targetAttachmentId) return;
      const activeRequest = ++requestRef.current;
      activeAttachmentRef.current = targetAttachmentId;
      const baselineDraft = snapshotReceiptDraft(draftRef.current);

      setState({ phase: 'reading', auto: options.auto });
      setDetailsExpanded(true);

      try {
        const extracted = await apiClient.extractReceipt(targetAttachmentId);
        const stillValid =
          mountedRef.current &&
          requestRef.current === activeRequest &&
          activeAttachmentRef.current === targetAttachmentId &&
          attachmentsRef.current.some((att) => att.id === targetAttachmentId);

        if (!stillValid) return;

        const merged = mergeOcrSuggestionsRespectingUserEdits(
          extracted,
          snapshotReceiptDraft(draftRef.current),
          baselineDraft
        );

        if (merged.appliedFields.length > 0) {
          onApplyRef.current(merged.patch);
        }

        setState({
          phase: 'ready',
          result: extracted,
          appliedFields: merged.appliedFields,
          preservedUserFields: merged.preservedUserFields,
        });
      } catch (cause) {
        const stillValid =
          mountedRef.current &&
          requestRef.current === activeRequest &&
          activeAttachmentRef.current === targetAttachmentId &&
          attachmentsRef.current.some((att) => att.id === targetAttachmentId);
        if (!stillValid) return;

        setState({
          phase: 'error',
          kind: cause instanceof ClientApiError && cause.status === 504 ? 'timeout' : 'manual',
        });
      }
    },
    [apiClient]
  );

  // Track live mount state without invalidating an in-flight auto-extraction during React StrictMode
  // dev remounts, while still preventing late responses from mutating state after a real unmount.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Keep selected attachment synchronized when attachments are uploaded or removed.
  useEffect(() => {
    const exists = attachments.some((item) => item.id === attachmentId);
    if (!exists) {
      const nextId = attachments[0]?.id ?? '';
      setAttachmentId(nextId);
      if (
        activeAttachmentRef.current &&
        !attachments.some((item) => item.id === activeAttachmentRef.current)
      ) {
        cancelActiveExtraction('idle');
      }
    }
  }, [attachments, attachmentId, cancelActiveExtraction]);

  // Auto-run local OCR right after upload when requested by ExpenseFormView.
  useEffect(() => {
    if (!autoRunAttachmentId) return;
    if (!attachments.some((item) => item.id === autoRunAttachmentId)) return;
    if (consumedAutoIdsRef.current.has(autoRunAttachmentId)) return;

    consumedAutoIdsRef.current.add(autoRunAttachmentId);
    setAttachmentId(autoRunAttachmentId);
    onAutoRunConsumed?.();
    void runExtraction(autoRunAttachmentId, { auto: true });
  }, [autoRunAttachmentId, attachments, onAutoRunConsumed, runExtraction]);

  if (attachments.length === 0) return null;

  const effectiveAttachmentId = attachments.some((a) => a.id === attachmentId)
    ? attachmentId
    : (attachments[0]?.id ?? '');
  const activeAttachment = attachments.find((a) => a.id === effectiveAttachmentId);
  const isBusy = state.phase === 'reading';

  return (
    <section
      className={styles.assistant}
      aria-labelledby={headingId}
      data-testid="ocr-inline-assistant"
    >
      <div className={styles.assistantHeader}>
        <h5 id={headingId} className={styles.assistantTitle}>
          {t.assistantTitle}
        </h5>
        {activeAttachment && attachments.length === 1 ? (
          <span className="rospin-help" style={{ margin: 0 }}>
            {activeAttachment.originalName}
          </span>
        ) : null}
      </div>

      <div className={styles.assistantControls}>
        {attachments.length > 1 ? (
          <div className={`${styles.field} ${styles.assistantSelect}`}>
            <label htmlFor={selectId} className="rospin-label">
              {t.source}
            </label>
            <select
              id={selectId}
              className="rospin-select"
              value={effectiveAttachmentId}
              disabled={isBusy}
              onChange={(event) => {
                const nextId = event.target.value;
                cancelActiveExtraction('idle');
                setAttachmentId(nextId);
              }}
            >
              {attachments.map(({ id, originalName }) => (
                <option key={id} value={id}>
                  {originalName}
                </option>
              ))}
            </select>
          </div>
        ) : null}

        <div className={styles.actions}>
          <button
            type="button"
            className="rospin-btn rospin-btn-secondary rospin-btn-sm"
            disabled={isBusy || !effectiveAttachmentId}
            onClick={() => void runExtraction(effectiveAttachmentId, { auto: false })}
          >
            {state.phase === 'ready' ? t.reread : t.read}
          </button>

          {isBusy ? (
            <button
              type="button"
              className="rospin-btn rospin-btn-secondary rospin-btn-sm"
              onClick={() => cancelActiveExtraction('skipped')}
            >
              {t.skipToManual}
            </button>
          ) : null}

          {state.phase === 'ready' ? (
            <button
              type="button"
              className="rospin-btn rospin-btn-secondary rospin-btn-sm"
              onClick={() => setDetailsExpanded((prev) => !prev)}
            >
              {detailsExpanded ? t.dismiss : t.showDetails}
            </button>
          ) : null}
        </div>
      </div>

      {state.phase === 'idle' ? (
        <p className="rospin-help" style={{ margin: 0 }}>
          {t.readyHint}
        </p>
      ) : null}

      {state.phase === 'reading' ? (
        <div className={styles.statusBox} role="status" aria-live="polite">
          <span>{state.auto ? t.autoReading : t.reading}</span>
        </div>
      ) : null}

      {state.phase === 'skipped' ? (
        <div className={styles.statusBox} role="status" aria-live="polite">
          <span>{t.skippedManual}</span>
        </div>
      ) : null}

      {state.phase === 'error' ? (
        <div className={`${styles.statusBox} ${styles.statusAlert}`} role="alert">
          <span>{t[state.kind]}</span>
          <div className={styles.actions}>
            <button
              type="button"
              className="rospin-btn rospin-btn-secondary rospin-btn-sm"
              onClick={() => void runExtraction(effectiveAttachmentId, { auto: false })}
            >
              {t.retry}
            </button>
          </div>
        </div>
      ) : null}

      {state.phase === 'ready' ? (
        <div
          className={`${styles.statusBox} ${state.appliedFields.length > 0 ? styles.statusOk : ''}`}
          aria-live="polite"
        >
          <div role="status">
            {state.appliedFields.length > 0 ? t.autoPrefilled : t.noSuggestions}
          </div>

          {state.preservedUserFields.length > 0 ? (
            <div className="rospin-help" style={{ margin: 0 }}>
              <strong>{t.preservedEdits}</strong>{' '}
              {state.preservedUserFields.map((fieldKey) => t[fieldKey]).join(', ')}
            </div>
          ) : null}

          {detailsExpanded ? (
            <>
              {state.result.warnings.length > 0 ? (
                <ul className={styles.list}>
                  {state.result.warnings.map((warning) => (
                    <li key={warning}>
                      {Object.hasOwn(t.warnings, warning)
                        ? t.warnings[warning as keyof typeof t.warnings]
                        : t.unknownWarning}
                    </li>
                  ))}
                </ul>
              ) : null}

              <div className={styles.panel}>
                <strong style={{ fontSize: '0.84rem' }}>{t.evidenceTitle}</strong>
                <div className={styles.evidenceGrid}>
                  {REVIEW_FIELDS.map(([draftKey, evidenceKey]) => {
                    const suggestedVal = formatSuggestedFieldValue(state.result, draftKey, t);
                    const entries = state.result.evidence[evidenceKey] ?? [];
                    const primary = entries[0];
                    if (suggestedVal === null && entries.length === 0) return null;
                    return (
                      <div key={draftKey} className={styles.evidenceCard}>
                        <div className={styles.badgeRow}>
                          <strong>{t[draftKey]}</strong>
                          {primary ? (
                            <span
                              className={`${styles.badge} ${confidenceBadgeClass(primary.confidence)}`}
                            >
                              {t[primary.confidence]}
                            </span>
                          ) : null}
                        </div>
                        {suggestedVal !== null ? (
                          <div>
                            <span className="rospin-help">{t.detectedValue} </span>
                            <span>{suggestedVal}</span>
                          </div>
                        ) : null}
                        {entries.map((entry, idx) => (
                          <p key={idx} className={styles.evidenceSnippet}>
                            {t.page} {entry.page} · {entry.snippet}
                          </p>
                        ))}
                      </div>
                    );
                  })}
                </div>
              </div>

              {state.result.beneficiaryCui ? (
                <div className={styles.cuiBox} data-testid="ocr-beneficiary-cui">
                  <div className={styles.badgeRow}>
                    <strong>{t.cui}:</strong>
                    <span className="rospin-mono">{state.result.beneficiaryCui}</span>
                  </div>
                  <p className="rospin-help" style={{ margin: 0 }}>
                    {t.cuiHint}
                  </p>
                  {(state.result.evidence.beneficiaryCui ?? []).map((entry, idx) => (
                    <p key={idx} className={styles.evidenceSnippet}>
                      {t[entry.confidence]} · {t.page} {entry.page} · {entry.snippet}
                    </p>
                  ))}
                </div>
              ) : null}

              <div className={styles.actions}>
                <button
                  type="button"
                  className="rospin-btn rospin-btn-secondary rospin-btn-sm"
                  onClick={() => onApplyRef.current(toReceiptDraft(state.result, draftRef.current))}
                >
                  {t.reapply}
                </button>
              </div>
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
