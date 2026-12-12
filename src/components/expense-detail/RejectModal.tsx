'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { validateRejectReasonClient } from './staff-domain';
import { getStaffMessages, type StaffLocale } from './staff-i18n';

export interface RejectModalProps {
  readonly locale: StaffLocale;
  readonly expenseId: string;
  readonly open: boolean;
  readonly submitting: boolean;
  readonly serverError: string | null;
  readonly isStaleConflict: boolean;
  readonly onCancel: () => void;
  readonly onReload: () => void;
  readonly onConfirm: (reason: string) => Promise<void> | void;
}

export function RejectModal({
  locale,
  expenseId,
  open,
  submitting,
  serverError,
  isStaleConflict,
  onCancel,
  onReload,
  onConfirm,
}: RejectModalProps) {
  const t = getStaffMessages(locale);
  const [reason, setReason] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) {
      setReason('');
      setValidationError(null);
    }
  }, [open, expenseId]);

  useEffect(() => {
    if (!open) return;
    previouslyFocusedRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    function onKeyDown(ev: KeyboardEvent) {
      if (ev.key === 'Escape' && !submitting) {
        onCancel();
        return;
      }
      if (ev.key === 'Tab' && dialogRef.current) {
        const focusable = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), a[href]'
          )
        );
        if (focusable.length === 0) return;
        const first = focusable[0]!;
        const last = focusable[focusable.length - 1]!;
        if (ev.shiftKey && document.activeElement === first) {
          ev.preventDefault();
          last.focus();
        } else if (!ev.shiftKey && document.activeElement === last) {
          ev.preventDefault();
          first.focus();
        }
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      previouslyFocusedRef.current?.focus();
    };
  }, [open, submitting, onCancel]);

  if (!open) return null;

  async function handleSubmit(ev: FormEvent) {
    ev.preventDefault();
    if (submitting) return;

    const check = validateRejectReasonClient(reason);
    if (!check.valid) {
      setValidationError(
        check.errorKey === 'IBAN_FORBIDDEN'
          ? t.errors.SENSITIVE_DATA_FORBIDDEN_IN_TEXT
          : t.rejectModal.reasonTooShort
      );
      return;
    }

    setValidationError(null);
    await onConfirm(reason.trim());
  }

  return (
    <div
      className="staff-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="reject-modal-title"
    >
      <div className="staff-modal" ref={dialogRef}>
        <h2 id="reject-modal-title" className="staff-card-title">
          {t.rejectModal.title} — <span className="staff-mono">{expenseId.slice(0, 12)}</span>
        </h2>
        <p className="staff-subtitle" style={{ marginBottom: '0.85rem' }}>
          {t.rejectModal.description}
        </p>

        {serverError ? (
          <div className="staff-alert staff-alert--error" role="alert">
            <span>{serverError}</span>
            {isStaleConflict ? (
              <button
                type="button"
                className="staff-btn staff-btn--sm"
                onClick={onReload}
                disabled={submitting}
              >
                {t.common.reloadExpense}
              </button>
            ) : null}
          </div>
        ) : null}

        {validationError ? (
          <div className="staff-alert staff-alert--error" role="alert">
            <span>{validationError}</span>
          </div>
        ) : null}

        <form onSubmit={handleSubmit}>
          <div className="staff-field">
            <label htmlFor="reject-reason-textarea" className="staff-label">
              {t.rejectModal.reasonLabel}
            </label>
            <textarea
              id="reject-reason-textarea"
              className="staff-textarea"
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                if (validationError) setValidationError(null);
              }}
              placeholder={t.rejectModal.reasonPlaceholder}
              required
              minLength={5}
              maxLength={1000}
              disabled={submitting}
              autoFocus
            />
            <span style={{ fontSize: '0.78rem', color: 'var(--staff-text-muted)' }}>
              {t.rejectModal.ibanWarning}
            </span>
          </div>

          <div className="staff-modal-actions">
            <button type="button" className="staff-btn" onClick={onCancel} disabled={submitting}>
              {t.rejectModal.cancelBtn}
            </button>
            <button type="submit" className="staff-btn staff-btn--danger" disabled={submitting}>
              {submitting ? t.common.pendingAction : t.rejectModal.confirmBtn}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
