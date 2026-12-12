'use client';

import { useRef, useState, type ReactNode } from 'react';
import { RospinCuiReminder } from '@/components/shared/RospinCuiReminder';
import {
  ClientApiError,
  defaultVolunteerApiClient,
  derivePreviewAttachmentClassification,
  formatFileSize,
  getVolunteerMessages,
  translateApiErrorCode,
  validateClientAttachmentFile,
  type ClientAttachmentDto,
  type SupportedLocale,
  type VolunteerApiClient,
} from '@/lib/client';
import { ERROR_CODES } from '@/shared/contracts/errors';

export interface AttachmentUploaderProps {
  readonly locale: SupportedLocale;
  readonly expenseId: string;
  readonly lineId: string;
  readonly expenseVersion: number;
  readonly attachments: readonly ClientAttachmentDto[];
  readonly editable: boolean;
  readonly disabled?: boolean;
  readonly receiptReview?: ReactNode;
  readonly onChanged: () => Promise<void> | void;
  readonly onConflict?: () => Promise<void> | void;
  readonly apiClient?: VolunteerApiClient;
}

/**
 * [DECISION] E01 & [PDF] p. 7 compliant attachment uploader per expense line.
 *
 * - Confirmation checkbox is UNCHECKED by default (`confirmedNoSensitiveData = false` -> `UNCLASSIFIED`).
 * - Checking it explicitly attests `STANDARD`.
 * - Separate mutually exclusive checkbox flags `RESTRICTED_SENSITIVE`.
 * - NEVER submits a raw `sensitivityStatus` field.
 * - Renders the mandatory ROSPIN name & CUI reminder beside every upload control.
 */
export function AttachmentUploader({
  locale,
  expenseId,
  lineId,
  expenseVersion,
  attachments,
  editable,
  disabled = false,
  receiptReview,
  onChanged,
  onConflict,
  apiClient = defaultVolunteerApiClient,
}: AttachmentUploaderProps) {
  const t = getVolunteerMessages(locale);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  // E01 invariant: unchecked by default!
  const [confirmedNoSensitiveData, setConfirmedNoSensitiveData] = useState(false);
  const [containsSensitiveData, setContainsSensitiveData] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [hasConflict, setHasConflict] = useState(false);

  const previewClassification = derivePreviewAttachmentClassification({
    confirmedNoSensitiveData,
    containsSensitiveData,
  });

  const fileInputId = `att-file-${lineId}`;
  const confirmCheckboxId = `att-confirm-standard-${lineId}`;
  const sensitiveCheckboxId = `att-mark-sensitive-${lineId}`;
  const isBusy = disabled || uploading || deletingId !== null;

  async function handleUpload() {
    if (!editable || isBusy) return;
    setErrorMessage(null);
    setHasConflict(false);

    if (!selectedFile) {
      setErrorMessage(t.attachment.chooseFileFirst);
      return;
    }

    if (confirmedNoSensitiveData && containsSensitiveData) {
      setErrorMessage(t.attachment.mutuallyExclusiveError);
      return;
    }

    const fileCheck = validateClientAttachmentFile(selectedFile);
    if (!fileCheck.ok) {
      if (fileCheck.reason === 'EMPTY') setErrorMessage(t.attachment.fileEmpty);
      else if (fileCheck.reason === 'TOO_LARGE') setErrorMessage(t.attachment.fileTooLarge);
      else setErrorMessage(t.attachment.invalidFileType);
      return;
    }

    setUploading(true);
    try {
      await apiClient.uploadAttachment(expenseId, lineId, {
        version: expenseVersion,
        file: selectedFile,
        confirmedNoSensitiveData,
        containsSensitiveData,
      });
      setSelectedFile(null);
      setConfirmedNoSensitiveData(false);
      setContainsSensitiveData(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      await onChanged();
    } catch (err) {
      if (err instanceof ClientApiError) {
        setHasConflict(err.code === ERROR_CODES.CONFLICT);
        setErrorMessage(translateApiErrorCode(err.code, locale, err.message));
      } else {
        setErrorMessage(translateApiErrorCode('NETWORK_ERROR', locale));
      }
    } finally {
      setUploading(false);
    }
  }

  async function handleDelete(attachmentId: string) {
    if (!editable || isBusy) return;
    setDeletingId(attachmentId);
    setErrorMessage(null);
    setHasConflict(false);
    try {
      await apiClient.deleteAttachment(attachmentId, expenseVersion);
      await onChanged();
    } catch (err) {
      if (err instanceof ClientApiError) {
        setHasConflict(err.code === ERROR_CODES.CONFLICT);
        setErrorMessage(translateApiErrorCode(err.code, locale, err.message));
      } else {
        setErrorMessage(translateApiErrorCode('NETWORK_ERROR', locale));
      }
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div
      style={{
        marginTop: '0.85rem',
        paddingTop: '0.85rem',
        borderTop: '1px solid var(--rospin-border)',
      }}
    >
      <h4 className="rospin-h3">{t.attachment.sectionTitle}</h4>

      <RospinCuiReminder locale={locale} />

      {attachments.length === 0 ? (
        <p className="rospin-help">{t.attachment.emptyList}</p>
      ) : (
        <ul className="rospin-attachment-list">
          {attachments.map((att) => (
            <li key={att.id} className="rospin-attachment-item">
              <div>
                <div style={{ fontWeight: 700, overflowWrap: 'anywhere' }}>{att.originalName}</div>
                <div className="rospin-help">
                  {att.mimeType} · {formatFileSize(att.sizeBytes)} ·{' '}
                  <span>{t.sensitivity[att.sensitivityStatus]}</span>
                </div>
              </div>

              <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                <a
                  href={att.downloadUrl}
                  className="rospin-btn rospin-btn-secondary rospin-btn-sm"
                  target="_blank"
                  rel="noreferrer"
                >
                  {t.attachment.downloadLink}
                </a>
                {editable ? (
                  <button
                    type="button"
                    className="rospin-btn rospin-btn-danger rospin-btn-sm"
                    onClick={() => void handleDelete(att.id)}
                    disabled={isBusy}
                  >
                    {t.attachment.removeCta}
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}

      {editable ? (
        <div style={{ marginTop: '0.75rem' }}>
          <div className="rospin-field">
            <label htmlFor={fileInputId} className="rospin-label">
              {t.attachment.fileInputLabel}
            </label>
            <input
              ref={fileInputRef}
              id={fileInputId}
              type="file"
              accept=".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf"
              className="rospin-input"
              disabled={isBusy}
              onChange={(e) => {
                setErrorMessage(null);
                setHasConflict(false);
                setSelectedFile(e.target.files?.[0] ?? null);
              }}
            />
            <p className="rospin-help">{t.attachment.fileRequirements}</p>
            {selectedFile ? (
              <p className="rospin-help" style={{ color: 'var(--rospin-text)' }}>
                <strong>{t.attachment.selectedFileLabel}</strong> {selectedFile.name} (
                {formatFileSize(selectedFile.size)})
              </p>
            ) : null}
          </div>

          <label htmlFor={confirmCheckboxId} className="rospin-checkbox-row">
            <input
              id={confirmCheckboxId}
              type="checkbox"
              checked={confirmedNoSensitiveData}
              disabled={isBusy}
              onChange={(e) => {
                const checked = e.target.checked;
                setConfirmedNoSensitiveData(checked);
                if (checked) setContainsSensitiveData(false);
              }}
            />
            <span>{t.attachment.confirmNoSensitiveLabel}</span>
          </label>

          <label htmlFor={sensitiveCheckboxId} className="rospin-checkbox-row">
            <input
              id={sensitiveCheckboxId}
              type="checkbox"
              checked={containsSensitiveData}
              disabled={isBusy}
              onChange={(e) => {
                const checked = e.target.checked;
                setContainsSensitiveData(checked);
                if (checked) setConfirmedNoSensitiveData(false);
              }}
            />
            <span>{t.attachment.markSensitiveLabel}</span>
          </label>

          <p className="rospin-help" style={{ marginTop: '0.35rem' }}>
            <strong>{t.attachment.previewWillBeLabel}</strong>{' '}
            <span>{t.sensitivity[previewClassification]}</span>
          </p>

          {errorMessage ? (
            <div
              className="rospin-alert rospin-alert-error"
              role="alert"
              style={{ marginTop: '0.5rem' }}
            >
              <div>{errorMessage}</div>
              {hasConflict && onConflict ? (
                <div className="rospin-row-actions">
                  <button
                    type="button"
                    className="rospin-btn rospin-btn-secondary rospin-btn-sm"
                    onClick={() => {
                      setHasConflict(false);
                      setErrorMessage(null);
                      void onConflict();
                    }}
                  >
                    {t.form.reloadLatestCta}
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="rospin-row-actions">
            <button
              type="button"
              className="rospin-btn rospin-btn-secondary rospin-btn-sm"
              onClick={() => void handleUpload()}
              disabled={isBusy}
            >
              {uploading ? t.attachment.uploadingCta : t.attachment.uploadCta}
            </button>
          </div>
        </div>
      ) : null}
      {!isBusy ? receiptReview : null}
    </div>
  );
}
