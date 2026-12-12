import en from '../../../messages/en.json';
import ro from '../../../messages/ro.json';
import type { ExpenseStatusCode, SupportedLocale } from './types';

export type OperationsLocale = SupportedLocale;
export const OPERATIONS_INBOX_UPDATED = 'rospin-inbox-updated';

export function operationsMessages(locale: OperationsLocale) {
  return (locale === 'ro' ? ro : en).operations;
}

export interface OperationsSummary {
  statuses: { status: ExpenseStatusCode; count: number; totalMinor: number }[];
  grossPaidMinor: number;
  netReimbursedMinor: number;
}

export interface Paginated {
  total: number;
  page: number;
  pageSize: number;
}

export interface NotificationItem {
  id: string;
  type:
    | 'EXPENSE_SUBMITTED'
    | 'EXPENSE_RESUBMITTED'
    | 'EXPENSE_APPROVED'
    | 'EXPENSE_VERIFIED'
    | 'EXPENSE_PAID'
    | 'EXPENSE_REJECTED';
  entityId: string;
  createdAt: string;
  readAt: string | null;
}
