'use client';

import type { AttachmentDto, ExpenseDto } from '@/shared/dto/expense-dto';
import { getStaffMessages, type StaffLocale } from './staff-i18n';

const EXPENSE_STATUS_META: Readonly<
  Record<ExpenseDto['status'], { readonly symbol: string; readonly variant: string }>
> = {
  DRAFT: { symbol: '○', variant: 'staff-badge--draft' },
  SUBMITTED: { symbol: '◔', variant: 'staff-badge--submitted' },
  APPROVED: { symbol: '◑', variant: 'staff-badge--approved' },
  VERIFIED: { symbol: '◕', variant: 'staff-badge--verified' },
  PAID: { symbol: '●', variant: 'staff-badge--paid' },
  REJECTED: { symbol: '✕', variant: 'staff-badge--rejected' },
};

export function ExpenseStatusBadge({
  status,
  locale,
}: {
  readonly status: ExpenseDto['status'];
  readonly locale: StaffLocale;
}) {
  const t = getStaffMessages(locale);
  const meta = EXPENSE_STATUS_META[status];
  return (
    <span className={`staff-badge ${meta.variant}`}>
      <span aria-hidden="true">{meta.symbol}</span>
      <span>{t.statuses[status]}</span>
    </span>
  );
}

export function SensitivityStatusBadge({
  status,
  hasVerifiedRedaction,
  locale,
}: {
  readonly status: AttachmentDto['sensitivityStatus'];
  readonly hasVerifiedRedaction: boolean;
  readonly locale: StaffLocale;
}) {
  const t = getStaffMessages(locale);
  if (status === 'STANDARD') {
    return (
      <span className="staff-badge staff-badge--ok">
        <span aria-hidden="true">✓</span>
        <span>{t.sensitivity.STANDARD}</span>
      </span>
    );
  }

  return (
    <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: '0.35rem' }}>
      <span
        className={`staff-badge ${
          status === 'RESTRICTED_SENSITIVE' ? 'staff-badge--danger' : 'staff-badge--warn'
        }`}
      >
        <span aria-hidden="true">!</span>
        <span>{t.sensitivity[status]}</span>
      </span>
      {hasVerifiedRedaction ? (
        <span className="staff-badge staff-badge--ok">
          <span aria-hidden="true">✓</span>
          <span>{t.sensitivity.verifiedRedacted}</span>
        </span>
      ) : null}
    </span>
  );
}

export function DocumentLifecycleBadge({
  lifecycleStatus,
  locale,
}: {
  readonly lifecycleStatus: 'ACTIVE' | 'VOIDED';
  readonly locale: StaffLocale;
}) {
  const t = getStaffMessages(locale);
  const isVoided = lifecycleStatus === 'VOIDED';
  return (
    <span className={`staff-badge ${isVoided ? 'staff-badge--danger' : 'staff-badge--ok'}`}>
      <span aria-hidden="true">{isVoided ? '✕' : '✓'}</span>
      <span>{isVoided ? t.pdf.lifecycleVoided : t.pdf.lifecycleActive}</span>
    </span>
  );
}
