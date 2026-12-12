'use client';

import { useState, type ChangeEvent } from 'react';
import type { AttachmentDto } from '@/shared/dto/expense-dto';
import {
  defaultStaffApiClient,
  StaffApiError,
  type StaffApiClient,
} from '@/components/expense-detail/staff-api';
import { getAttachmentUiAccess } from '@/components/expense-detail/staff-domain';
import {
  getStaffMessages,
  translateStaffError,
  type StaffLocale,
} from '@/components/expense-detail/staff-i18n';
import { SensitivityStatusBadge } from '@/components/expense-detail/StatusBadge';

export interface AttachmentGovernancePanelProps {
  readonly locale: StaffLocale;
  readonly attachment: AttachmentDto;
  readonly isScopedFinance: boolean;
  readonly apiClient?: StaffApiClient;
  readonly onUpdated?: () => Promise<void> | void;
}

export function AttachmentGovernancePanel({
  locale,
  attachment,
  isScopedFinance,
  apiClient = defaultStaffApiClient,
  onUpdated,
}: AttachmentGovernancePanelProps) {
  const t = getStaffMessages(locale);
  const access = getAttachmentUiAccess(attachment, isScopedFinance);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  async function handleMarkRestricted() {
    if (!access.canFinanceMarkRestricted || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      await apiClient.markAttachmentRestricted(attachment.id);
      setFeedback({ kind: 'ok', text: t.finance.e01SuccessRestricted });
      await onUpdated?.();
    } catch (err) {
      if (err instanceof StaffApiError) {
        setFeedback({ kind: 'error', text: translateStaffError(locale, err.code, err.message) });
      } else {
        setFeedback({ kind: 'error', text: t.errors.INTERNAL_ERROR });
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleRedactedUpload(ev: ChangeEvent<HTMLInputElement>) {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file || !access.canFinanceUploadRedacted || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      await apiClient.uploadVerifiedRedactedCopy(attachment.id, file);
      setFeedback({ kind: 'ok', text: t.finance.e01SuccessRedacted });
      await onUpdated?.();
    } catch (err) {
      if (err instanceof StaffApiError) {
        setFeedback({ kind: 'error', text: translateStaffError(locale, err.code, err.message) });
      } else {
        setFeedback({ kind: 'error', text: t.errors.INTERNAL_ERROR });
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="staff-att-item">
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', minWidth: 0 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.45rem' }}>
          <strong style={{ wordBreak: 'break-word' }}>{attachment.originalName}</strong>
          <span
            className="staff-mono"
            style={{ fontSize: '0.76rem', color: 'var(--staff-text-muted)' }}
          >
            {attachment.mimeType} · {Math.max(1, Math.round(attachment.sizeBytes / 1024))} KB
          </span>
          <SensitivityStatusBadge
            status={attachment.sensitivityStatus}
            hasVerifiedRedaction={attachment.hasVerifiedRedaction}
            locale={locale}
          />
        </div>

        {access.mode === 'PLACEHOLDER' ? (
          <span className="staff-att-placeholder" role="note">
            {t.detail.coordinatorPlaceholder}
          </span>
        ) : null}

        {feedback ? (
          <span
            role={feedback.kind === 'error' ? 'alert' : 'status'}
            style={{
              fontSize: '0.78rem',
              color: feedback.kind === 'ok' ? 'var(--staff-green)' : 'var(--staff-red-text)',
            }}
          >
            {feedback.text}
          </span>
        ) : null}
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.4rem' }}>
        {access.downloadUrl ? (
          <a href={access.downloadUrl} className="staff-btn staff-btn--sm staff-btn--info">
            {access.mode === 'ORIGINAL_FINANCE'
              ? t.finance.e01ViewOriginal
              : access.mode === 'VERIFIED_REDACTED'
                ? t.detail.downloadRedactedCopy
                : t.detail.downloadAttachment}
          </a>
        ) : null}

        {access.canFinanceMarkRestricted ? (
          <button
            type="button"
            className="staff-btn staff-btn--sm staff-btn--danger"
            onClick={handleMarkRestricted}
            disabled={busy}
          >
            {busy ? t.common.pendingAction : t.finance.e01MarkRestricted}
          </button>
        ) : null}

        {access.canFinanceUploadRedacted ? (
          <label
            className="staff-btn staff-btn--sm"
            style={{ cursor: busy ? 'not-allowed' : 'pointer' }}
          >
            <span>{busy ? t.common.pendingAction : t.finance.e01UploadRedacted}</span>
            <input
              type="file"
              accept="image/jpeg,image/png,application/pdf"
              onChange={handleRedactedUpload}
              disabled={busy}
              aria-label={t.finance.e01SelectRedactedFile}
              style={{ display: 'none' }}
            />
          </label>
        ) : null}
      </div>
    </div>
  );
}
