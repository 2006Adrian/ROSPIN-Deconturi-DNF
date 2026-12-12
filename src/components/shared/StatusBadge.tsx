import { getVolunteerMessages, type ExpenseStatusCode, type SupportedLocale } from '@/lib/client';

const STATUS_STYLE: Record<ExpenseStatusCode, { className: string; symbol: string }> = {
  DRAFT: { className: 'rospin-badge-draft', symbol: '○' },
  SUBMITTED: { className: 'rospin-badge-submitted', symbol: '◔' },
  APPROVED: { className: 'rospin-badge-approved', symbol: '◑' },
  VERIFIED: { className: 'rospin-badge-verified', symbol: '◕' },
  PAID: { className: 'rospin-badge-paid', symbol: '●' },
  REJECTED: { className: 'rospin-badge-rejected', symbol: '!' },
};

export interface StatusBadgeProps {
  readonly status: ExpenseStatusCode;
  readonly locale: SupportedLocale;
}

/**
 * Accessible status indicator — always combines symbol + explicit text label (never color-only).
 */
export function StatusBadge({ status, locale }: StatusBadgeProps) {
  const t = getVolunteerMessages(locale);
  const style = STATUS_STYLE[status];

  return (
    <span className={`rospin-badge ${style.className}`} data-status={status}>
      <span aria-hidden="true">{style.symbol}</span>
      <span>{t.statuses[status]}</span>
    </span>
  );
}
