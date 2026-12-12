'use client';

import { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import type {
  DuplicateReviewDto,
  DuplicateReviewListDto,
} from '@/modules/duplicates/duplicate-review.service';
import { ClientApiError, defaultVolunteerApiClient } from '@/lib/client/api-client';
import { receiptReviewMessages } from '@/lib/client/receipt-review';
import type { SupportedLocale } from '@/lib/client/types';
import { ERROR_CODES } from '@/shared/contracts/errors';
import styles from './Review.module.css';

const RESOLUTIONS = ['NEEDS_REVIEW', 'DISMISSED', 'CONFIRMED_DUPLICATE'] as const;

export function DuplicateReviewPanel({
  expenseId,
  locale,
  apiClient = defaultVolunteerApiClient,
  staff = false,
}: {
  readonly expenseId: string;
  readonly locale: SupportedLocale;
  readonly staff?: boolean;
  readonly apiClient?: Pick<
    typeof defaultVolunteerApiClient,
    'listDuplicateReviews' | 'resolveDuplicateReview'
  >;
}) {
  const t = receiptReviewMessages(locale);
  const heading = useId();
  const decisionHeading = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef(0);
  const mounted = useRef(true);
  const checkAbort = useRef<AbortController | null>(null);
  const prevExpenseId = useRef(expenseId);
  const [results, setResults] = useState<DuplicateReviewListDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'loadError' | 'decisionError' | 'ibanForbidden' | null>(null);
  const [selected, setSelected] = useState<DuplicateReviewDto | null>(null);
  const [resolution, setResolution] = useState<DuplicateReviewDto['resolution']>('NEEDS_REVIEW');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const expensePath = `/${locale}${staff ? '' : '/volunteer'}/expenses`;

  useEffect(() => {
    mounted.current = true;
    if (prevExpenseId.current !== expenseId) {
      prevExpenseId.current = expenseId;
      setResults(null);
      setBusy(false);
      setError(null);
      setSelected(null);
      setSaving(false);
    }
    const dialogEl = dialog.current;
    return () => {
      mounted.current = false;
      request.current += 1;
      checkAbort.current?.abort();
      checkAbort.current = null;
      if (dialogEl?.open) {
        dialogEl.close();
      }
    };
  }, [expenseId]);

  async function check() {
    checkAbort.current?.abort();
    const controller = new AbortController();
    checkAbort.current = controller;
    const active = ++request.current;
    setBusy(true);
    setError(null);
    setResults(null);
    try {
      const next = await apiClient.listDuplicateReviews(expenseId, { signal: controller.signal });
      if (!mounted.current || request.current !== active || controller.signal.aborted) return;
      setResults(next);
    } catch {
      if (mounted.current && request.current === active && !controller.signal.aborted) {
        setError('loadError');
      }
    } finally {
      if (checkAbort.current === controller) {
        checkAbort.current = null;
      }
      if (mounted.current && request.current === active) {
        setBusy(false);
      }
    }
  }

  async function save() {
    if (!selected || !reason.trim() || saving) return;
    const active = request.current;
    const targetId = selected.id;
    setSaving(true);
    setError(null);
    try {
      const { review } = await apiClient.resolveDuplicateReview(targetId, {
        version: selected.version,
        resolution,
        reason: reason.trim(),
      });
      if (!mounted.current || request.current !== active) return;
      setResults(
        (current) =>
          current && {
            ...current,
            reviews: current.reviews.map((entry) => (entry.id === targetId ? review : entry)),
          }
      );
      dialog.current?.close();
    } catch (cause) {
      if (!mounted.current || request.current !== active) return;
      if (
        cause instanceof ClientApiError &&
        cause.code === ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT
      ) {
        setError('ibanForbidden');
      } else {
        setError('decisionError');
      }
    } finally {
      if (mounted.current && request.current === active) {
        setSaving(false);
      }
    }
  }

  return (
    <section className={styles.panel} aria-labelledby={heading}>
      <h2 id={heading}>{t.duplicates}</h2>
      <div>
        <button
          type="button"
          className="rospin-btn rospin-btn-secondary"
          disabled={busy}
          onClick={() => void check()}
        >
          {t.check}
        </button>
      </div>
      {busy ? <p role="status">{t.checking}</p> : null}
      {error === 'loadError' ? <p role="alert">{t.loadError}</p> : null}
      {results ? (
        <div className={styles.panel} aria-live="polite">
          {results.reviews.length === 0 ? <p>{t.none}</p> : null}
          {results.visualComparison !== 'COMPLETE' ? <p>{t.partial}</p> : null}
          {results.truncated ? <p>{t.truncated}</p> : null}
          {results.insufficientMetadata.length > 0 ? <p>{t.insufficient}</p> : null}
          {results.reviews.map((item) => (
            <article key={item.id} className={`rospin-card ${styles.panel}`}>
              <p>
                <strong>{t[item.resolution]}</strong>
              </p>
              <div className={styles.actions}>
                <Link href={`${expensePath}/${encodeURIComponent(item.attachment.expenseId)}`}>
                  {t.firstExpense}
                </Link>
                <Link href={`${expensePath}/${encodeURIComponent(item.candidate.expenseId)}`}>
                  {t.secondExpense}
                </Link>
              </div>
              {item.outdated ? <p>{t.outdated}</p> : null}
              {item.decision?.reason ? <p>{item.decision.reason}</p> : null}
              {item.previousDecision ? (
                <p>
                  {t.earlier} · {t[item.previousDecision.resolution]}
                </p>
              ) : null}
              {item.signals.length > 0 ? (
                <ul className={styles.list}>
                  {item.signals.map((signal, index) => (
                    <li key={index}>
                      {t[signal.type]}
                      {signal.type === 'PERCEPTUAL_SIMILARITY'
                        ? ` · ${t.page} ${signal.page} / ${signal.candidatePage}`
                        : null}
                    </li>
                  ))}
                </ul>
              ) : null}
              {item.canResolve ? (
                <div>
                  <button
                    type="button"
                    className="rospin-btn rospin-btn-secondary"
                    onClick={() => {
                      setSelected(item);
                      setResolution(item.resolution);
                      setReason('');
                      setError(null);
                      dialog.current?.showModal();
                    }}
                  >
                    {t.decide}
                  </button>
                </div>
              ) : null}
            </article>
          ))}
        </div>
      ) : null}
      <dialog
        ref={dialog}
        className={styles.dialog}
        aria-labelledby={decisionHeading}
        onCancel={(event) => {
          if (saving) event.preventDefault();
        }}
      >
        <form
          className={styles.panel}
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <h2 id={decisionHeading}>{t.decide}</h2>
          <label className={styles.field}>
            {t.resolution}
            <select
              className="rospin-input"
              value={resolution}
              disabled={saving}
              onChange={(event) => {
                const next = RESOLUTIONS.find((item) => item === event.target.value);
                if (next) setResolution(next);
              }}
            >
              {RESOLUTIONS.map((item) => (
                <option key={item} value={item}>
                  {t[item]}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.field}>
            {t.reason}
            <textarea
              className="rospin-input"
              required
              value={reason}
              disabled={saving}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          {error === 'decisionError' || error === 'ibanForbidden' ? (
            <p role="alert">{t[error]}</p>
          ) : null}
          <div className={styles.actions}>
            <button
              type="submit"
              className="rospin-btn rospin-btn-primary"
              disabled={saving || !reason.trim()}
            >
              {t.submit}
            </button>
            <button
              type="button"
              className="rospin-btn rospin-btn-secondary"
              disabled={saving}
              onClick={() => dialog.current?.close()}
            >
              {t.cancel}
            </button>
          </div>
        </form>
      </dialog>
    </section>
  );
}
