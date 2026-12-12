'use client';

import { useId, useRef, useState } from 'react';
import { ClientApiError, type VolunteerApiClient } from '@/lib/client/api-client';
import type { EditableLineDraft } from '@/lib/client/iban-client';
import { receiptReviewMessages, toReceiptDraft } from '@/lib/client/receipt-review';
import type { ClientAttachmentDto, SupportedLocale } from '@/lib/client/types';
import type { ReceiptExtractionV2 } from '@/shared/contracts/ocr';
import styles from './Review.module.css';

const TEXT_FIELDS = [
  ['supplier', 'supplier', 'text'],
  ['date', 'documentDate', 'date'],
  ['documentNumber', 'documentNumber', 'text'],
  ['amountInput', 'amountMinor', 'text'],
] as const;
const DOCUMENT_TYPES = ['FISCAL_RECEIPT', 'INVOICE', 'RECEIPT'] as const;

export function OcrReview({
  attachments,
  draft,
  locale,
  apiClient,
  onApply,
}: {
  readonly attachments: readonly ClientAttachmentDto[];
  readonly draft: EditableLineDraft;
  readonly locale: SupportedLocale;
  readonly apiClient: Pick<VolunteerApiClient, 'extractReceipt'>;
  readonly onApply: (values: ReturnType<typeof toReceiptDraft>) => void;
}) {
  const t = receiptReviewMessages(locale);
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const request = useRef(0);
  const [attachmentId, setAttachmentId] = useState(attachments[0]?.id ?? '');
  const [result, setResult] = useState<ReceiptExtractionV2 | null>(null);
  const [values, setValues] = useState<ReturnType<typeof toReceiptDraft> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'timeout' | 'manual' | null>(null);

  function reset() {
    request.current += 1;
    setResult(null);
    setValues(null);
    setBusy(false);
    setError(null);
  }

  async function extract() {
    const active = ++request.current;
    setBusy(true);
    setResult(null);
    setValues(null);
    setError(null);
    try {
      const current = await apiClient.extractReceipt(attachmentId);
      if (request.current !== active || !dialog.current?.open) return;
      setResult(current);
      setValues(toReceiptDraft(current, draft));
    } catch (cause) {
      if (request.current === active && dialog.current?.open) {
        setError(cause instanceof ClientApiError && cause.status === 504 ? 'timeout' : 'manual');
      }
    } finally {
      if (request.current === active && dialog.current?.open) setBusy(false);
    }
  }

  function evidence(field: keyof ReceiptExtractionV2['evidence']) {
    const entries = result?.evidence[field];
    if (!entries?.length) return null;
    return (
      <ul className={styles.list}>
        {entries.map((entry, index) => (
          <li key={index}>
            {t[entry.confidence]} · {t.page} {entry.page} · {entry.snippet}
          </li>
        ))}
      </ul>
    );
  }

  function close() {
    reset();
    dialog.current?.close();
  }

  return (
    <>
      <button
        type="button"
        className="rospin-btn rospin-btn-secondary"
        onClick={() => dialog.current?.showModal()}
      >
        {t.read}
      </button>
      <dialog ref={dialog} className={styles.dialog} aria-labelledby={titleId} onCancel={reset}>
        <div className={styles.panel}>
          <h2 id={titleId}>{t.title}</h2>
          <label className={styles.field}>
            {t.source}
            <select
              className="rospin-input"
              value={attachmentId}
              onChange={(event) => {
                reset();
                setAttachmentId(event.target.value);
              }}
            >
              {attachments.map(({ id, originalName }) => (
                <option key={id} value={id}>
                  {originalName}
                </option>
              ))}
            </select>
          </label>
          <div className={styles.actions}>
            <button
              type="button"
              className="rospin-btn rospin-btn-secondary"
              disabled={busy || !attachmentId}
              onClick={() => void extract()}
            >
              {t.run}
            </button>
            <button type="button" className="rospin-btn rospin-btn-secondary" onClick={close}>
              {t.cancel}
            </button>
          </div>
          {busy ? <p role="status">{t.reading}</p> : null}
          {error ? <p role="alert">{t[error]}</p> : null}
          {result && values ? (
            <>
              <p>{t.review}</p>
              {result.warnings.length > 0 ? (
                <ul className={styles.list}>
                  {result.warnings.map((warning) => (
                    <li key={warning}>
                      {Object.hasOwn(t.warnings, warning)
                        ? t.warnings[warning as keyof typeof t.warnings]
                        : t.unknownWarning}
                    </li>
                  ))}
                </ul>
              ) : null}
              {TEXT_FIELDS.map(([key, field, type]) => (
                <div key={key} className={styles.field}>
                  <label className={styles.field}>
                    {t[key]}
                    <input
                      className="rospin-input"
                      type={type}
                      value={values[key]}
                      inputMode={key === 'amountInput' ? 'decimal' : undefined}
                      onChange={(event) => setValues({ ...values, [key]: event.target.value })}
                    />
                  </label>
                  {evidence(field)}
                </div>
              ))}
              <label className={styles.field}>
                {t.documentType}
                <select
                  className="rospin-input"
                  value={values.documentType}
                  onChange={(event) => {
                    const selected = DOCUMENT_TYPES.find((type) => type === event.target.value);
                    if (selected) setValues({ ...values, documentType: selected });
                  }}
                >
                  {DOCUMENT_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {t[type]}
                    </option>
                  ))}
                </select>
              </label>
              {evidence('documentType')}
              {result.beneficiaryCui ? (
                <>
                  <label className={styles.field}>
                    {t.cui}
                    <input className="rospin-input" value={result.beneficiaryCui} readOnly />
                  </label>
                  <p>{t.cuiHint}</p>
                  {evidence('beneficiaryCui')}
                </>
              ) : null}
              <button
                type="button"
                className="rospin-btn rospin-btn-primary"
                onClick={() => {
                  close();
                  onApply(values);
                }}
              >
                {t.apply}
              </button>
            </>
          ) : null}
        </div>
      </dialog>
    </>
  );
}
