'use client';

import { useState } from 'react';
import type { ExpenseDto } from '@/shared/dto/expense-dto';
import {
  defaultStaffApiClient,
  StaffApiError,
  type StaffApiClient,
} from '@/components/expense-detail/staff-api';
import {
  formatDateTime,
  type ExpenseDocumentRegistryDto,
} from '@/components/expense-detail/staff-domain';
import {
  getStaffMessages,
  translateStaffError,
  type StaffLocale,
} from '@/components/expense-detail/staff-i18n';
import { DocumentLifecycleBadge } from '@/components/expense-detail/StatusBadge';

export interface PdfRegistryPanelProps {
  readonly locale: StaffLocale;
  readonly expense: ExpenseDto;
  readonly documents: readonly ExpenseDocumentRegistryDto[];
  readonly isScopedFinance: boolean;
  readonly apiClient?: StaffApiClient;
  readonly onDocumentsChanged?: () => Promise<void> | void;
  readonly onStaleConflict?: () => void;
}

export function PdfRegistryPanel({
  locale,
  expense,
  documents,
  isScopedFinance,
  apiClient = defaultStaffApiClient,
  onDocumentsChanged,
  onStaleConflict,
}: PdfRegistryPanelProps) {
  const t = getStaffMessages(locale);
  const [generating, setGenerating] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const canGenerate =
    isScopedFinance && (expense.status === 'VERIFIED' || expense.status === 'PAID');

  const activeDoc = documents.find((d) => d.lifecycleStatus === 'ACTIVE');
  const hasFinalRevision = Boolean(activeDoc?.revisions.some((r) => r.kind === 'FINAL'));
  const needsFinalOnPaid = expense.status === 'PAID' && !hasFinalRevision;

  async function handleGenerate() {
    if (!canGenerate || generating) return;
    setGenerating(true);
    setFeedback(null);
    try {
      await apiClient.generateDocument(expense.id, expense.version);
      setFeedback({ kind: 'ok', text: t.pdf.generateSuccess });
      await onDocumentsChanged?.();
    } catch (err) {
      if (err instanceof StaffApiError) {
        if (err.status === 409 && err.code === 'CONFLICT') {
          onStaleConflict?.();
        }
        setFeedback({ kind: 'error', text: translateStaffError(locale, err.code, err.message) });
      } else {
        setFeedback({ kind: 'error', text: t.errors.INTERNAL_ERROR });
      }
    } finally {
      setGenerating(false);
    }
  }

  return (
    <section className="staff-card" aria-labelledby="pdf-registry-heading">
      <div className="staff-expense-row-top" style={{ marginBottom: '0.65rem' }}>
        <div>
          <h2
            id="pdf-registry-heading"
            className="staff-card-title"
            style={{ marginBottom: '0.2rem' }}
          >
            {t.pdf.title}
          </h2>
          <p
            className="staff-subtitle"
            style={{ fontSize: '0.82rem' }}
            data-testid="pdf-registry-description"
          >
            {t.pdf.provisionalNotice}
          </p>
        </div>

        {canGenerate ? (
          <button
            type="button"
            className="staff-btn staff-btn--primary staff-btn--sm"
            onClick={handleGenerate}
            disabled={generating}
          >
            {generating
              ? t.common.pendingAction
              : expense.status === 'PAID'
                ? t.pdf.generateFinalBtn
                : t.pdf.generatePrePaymentBtn}
          </button>
        ) : null}
      </div>

      {!isScopedFinance && expense.status !== 'VERIFIED' && expense.status !== 'PAID' ? (
        <p style={{ fontSize: '0.84rem', color: 'var(--staff-text-muted)', margin: 0 }}>
          {t.pdf.unavailableBeforeVerified}
        </p>
      ) : null}

      {needsFinalOnPaid ? (
        <div className="staff-alert staff-alert--warn" role="status">
          <span>{t.pdf.finalNotGeneratedHint}</span>
        </div>
      ) : null}

      {feedback ? (
        <div
          className={`staff-alert ${feedback.kind === 'ok' ? 'staff-alert--ok' : 'staff-alert--error'}`}
          role={feedback.kind === 'error' ? 'alert' : 'status'}
        >
          <span>{feedback.text}</span>
        </div>
      ) : null}

      {documents.length === 0 ? (
        <p style={{ fontSize: '0.85rem', color: 'var(--staff-text-secondary)', margin: 0 }}>
          {t.pdf.emptyRegistry}
        </p>
      ) : (
        <div className="staff-table-wrap">
          <table className="staff-table">
            <thead>
              <tr>
                <th>{t.pdf.colNumber}</th>
                <th>{t.pdf.colRevision}</th>
                <th>{t.pdf.colKind}</th>
                <th>{t.pdf.colStatus}</th>
                <th>{t.pdf.colGeneratedAt}</th>
                <th>{t.pdf.colActions}</th>
              </tr>
            </thead>
            <tbody>
              {documents.flatMap((doc) => {
                // Non-finance roles must NEVER see VOIDED archives (E05 §6.3)
                if (doc.lifecycleStatus === 'VOIDED' && !isScopedFinance) {
                  return [];
                }

                const rows =
                  doc.revisions.length > 0
                    ? doc.revisions
                    : [
                        {
                          id: `${doc.id}-placeholder`,
                          revision: 1,
                          kind: 'PRE_PAYMENT' as const,
                          statusAtGeneration: 'VERIFIED' as const,
                          generatedAt: doc.createdAt,
                        },
                      ];

                return rows.map((rev) => {
                  const isVoided = doc.lifecycleStatus === 'VOIDED';
                  return (
                    <tr key={`${doc.id}-${rev.id}`}>
                      <td className="staff-mono">{doc.documentNumber}</td>
                      <td className="staff-mono">v{rev.revision}</td>
                      <td>
                        <span
                          className={`staff-badge ${
                            rev.kind === 'FINAL' ? 'staff-badge--ok' : 'staff-badge--warn'
                          }`}
                        >
                          {rev.kind === 'FINAL' ? t.pdf.kindFinal : t.pdf.kindPrePayment}
                        </span>
                      </td>
                      <td>
                        <DocumentLifecycleBadge
                          lifecycleStatus={doc.lifecycleStatus}
                          locale={locale}
                        />
                      </td>
                      <td>{formatDateTime(rev.generatedAt, locale)}</td>
                      <td>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                          {isScopedFinance ? (
                            <a
                              href={apiClient.getDocumentDownloadUrl(doc.id, {
                                variant: 'full',
                                revision: rev.revision,
                              })}
                              className={`staff-btn staff-btn--sm ${
                                isVoided ? 'staff-btn--danger' : 'staff-btn--info'
                              }`}
                            >
                              {isVoided ? t.pdf.downloadVoidedBtn : t.pdf.downloadFullBtn}
                            </a>
                          ) : null}
                          {!isVoided ? (
                            <a
                              href={apiClient.getDocumentDownloadUrl(doc.id, {
                                variant: 'redacted',
                                revision: rev.revision,
                              })}
                              className="staff-btn staff-btn--sm"
                            >
                              {t.pdf.downloadRedactedBtn}
                            </a>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                });
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
