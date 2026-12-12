/**
 * Advance read/write client (#99 / P2-09).
 *
 * The DTO types below follow the field names listed in #95 (P2-02) and ADR-0005. They are local
 * only until #95 publishes `src/shared/dto/advance-dto.ts`; after that they become re-exports.
 * No DTO here carries an IBAN, and nothing is written to localStorage or sessionStorage.
 */

import { P2MutationClient } from './budgets-api';
import type { BranchCode, ExpenseStatusCode } from './types';

export type AdvanceStatus = 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'ISSUED' | 'SETTLED';

export interface AdvanceSettlement {
  readonly mode: 'EXPENSE_RECONCILIATION' | 'FULL_RETURN_WITHOUT_EXPENSE';
  readonly issuedMinor: number;
  readonly justifiedMinor: number;
  readonly dueToVolunteerMinor: number;
  readonly dueToOrganizationMinor: number;
}

export interface AdvanceDocument {
  readonly id: string;
  readonly kind: 'ADVANCE_REQUEST' | 'ADVANCE_ISSUANCE' | 'ADVANCE_SETTLEMENT';
  readonly documentNumber: string;
}

export interface Advance {
  readonly id: string;
  readonly version: number;
  readonly status: AdvanceStatus;
  readonly authorId: string;
  readonly authorName: string;
  readonly project: string;
  readonly projectName: string;
  readonly branch: BranchCode;
  readonly requestedMinor: number;
  readonly issuedMinor: number | null;
  readonly purpose: string;
  readonly rejectionReason: string | null;
  readonly issuedTransactionDate: string | null;
  readonly issuedReference: string | null;
  readonly settlementDueDate: string | null;
  /** Derived by the server from the Bucharest calendar day; never a status of its own. */
  readonly isOverdue: boolean;
  readonly daysUntilDue: number | null;
  readonly daysOverdue: number | null;
  readonly linkedExpense: { readonly id: string; readonly status: ExpenseStatusCode } | null;
  readonly settlement: AdvanceSettlement | null;
  readonly documents: readonly AdvanceDocument[];
}

export interface AdvancePage {
  readonly advances: readonly Advance[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export interface AdvanceRequestPayload {
  readonly project: string;
  readonly branch: BranchCode;
  readonly requestedMinor: number;
  readonly purpose: string;
}

export interface TransferConfirmation {
  readonly transactionDate: string;
  readonly reference: string;
}

/** `settlementConfirmation` of `POST /api/expenses/:id/pay` (ADR-0005 §4.5). */
export interface SettlementConfirmation extends Partial<TransferConfirmation> {
  readonly note?: string;
}

type Query = Readonly<Record<string, string | number | boolean | undefined>>;

function withQuery(path: string, query: Query): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value) params.set(key, String(value));
  return `${path}?${params}`;
}

/** `scope=mine` limits a multi-role viewer to advances they requested themselves. */
export const advanceListUrl = (query: Query) => withQuery('/api/advances', query);
export const outstandingAdvancesUrl = (query: Query) =>
  withQuery('/api/advances/outstanding', query);

export const advanceDocumentUrl = (id: string) =>
  `/api/advance-documents/${encodeURIComponent(id)}?variant=redacted`;

const advancePath = (id: string, action = '') => `/api/advances/${encodeURIComponent(id)}${action}`;

type Versioned = Pick<Advance, 'id' | 'version'>;

export class AdvancesApiClient extends P2MutationClient {
  private async change(
    method: 'POST' | 'PATCH',
    path: string,
    body: Readonly<Record<string, unknown>>
  ): Promise<Advance> {
    return (await this.send<{ advance: Advance }>(method, path, body)).advance;
  }

  create(payload: AdvanceRequestPayload): Promise<Advance> {
    return this.change('POST', '/api/advances', { ...payload });
  }

  update(
    { id, version }: Versioned,
    payload: Pick<AdvanceRequestPayload, 'requestedMinor' | 'purpose'>
  ): Promise<Advance> {
    return this.change('PATCH', advancePath(id), { version, ...payload });
  }

  submit({ id, version }: Versioned): Promise<Advance> {
    return this.change('POST', advancePath(id, '/submit'), { version });
  }

  approve({ id, version }: Versioned, overspendJustification?: string): Promise<Advance> {
    return this.change('POST', advancePath(id, '/approve'), {
      version,
      ...(overspendJustification ? { overspendJustification } : {}),
    });
  }

  reject({ id, version }: Versioned, reason: string): Promise<Advance> {
    return this.change('POST', advancePath(id, '/reject'), { version, reason });
  }

  /** The issued amount is always the approved one; it is sent so the server can verify it. */
  issue(
    { id, version, requestedMinor }: Versioned & Pick<Advance, 'requestedMinor'>,
    transfer: TransferConfirmation
  ): Promise<Advance> {
    return this.change('POST', advancePath(id, '/issue'), {
      version,
      issuedMinor: requestedMinor,
      ...transfer,
    });
  }

  extendDeadline(
    { id, version }: Versioned,
    payload: { readonly newDueDate: string; readonly reason: string }
  ): Promise<Advance> {
    return this.change('POST', advancePath(id, '/extend-deadline'), { version, ...payload });
  }

  fullReturn(
    { id, version }: Versioned,
    payload: TransferConfirmation & { readonly note?: string }
  ): Promise<Advance> {
    return this.change('POST', advancePath(id, '/full-return'), { version, ...payload });
  }

  async linkExpense(expense: Versioned, advanceId: string): Promise<void> {
    await this.send('POST', `/api/expenses/${encodeURIComponent(expense.id)}/advance`, {
      version: expense.version,
      advanceId,
    });
  }

  async unlinkExpense(expense: Versioned): Promise<void> {
    await this.send('DELETE', `/api/expenses/${encodeURIComponent(expense.id)}/advance`, {
      version: expense.version,
    });
  }
}

export const defaultAdvancesApiClient = new AdvancesApiClient();
