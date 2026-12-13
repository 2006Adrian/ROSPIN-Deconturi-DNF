/**
 * Advance read/write client (#99 / P2-09) for the contract frozen in #95 (docs/api-contract.md §7).
 *
 * Request and response shapes come from the shared DTOs and Zod schemas as types only. No DTO here
 * carries an IBAN, and nothing is written to localStorage or sessionStorage.
 */

import type { AdvanceDto, OutstandingAdvanceDto } from '@/shared/dto/advance-dto';
import type {
  AdvanceCreateInput,
  AdvanceListQuery,
  ExtendAdvanceDeadlineInput,
  FullReturnAdvanceInput,
  IssueAdvanceInput,
  OutstandingAdvancesQuery,
} from '@/shared/validation/p2-advance-schemas';
import { P2MutationClient, withQuery } from './budgets-api';

export type {
  AdvanceDocumentRegistryDto,
  AdvanceDto,
  AdvanceSettlementDto,
  OutstandingAdvanceDto,
} from '@/shared/dto/advance-dto';

interface Page {
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

/** The two lists name their rows differently (#20 and #101). */
export interface AdvancePage extends Page {
  readonly items: readonly AdvanceDto[];
}

export interface OutstandingPage extends Page {
  readonly advances: readonly OutstandingAdvanceDto[];
}

/** An empty string means "no filter" and is left out of the URL. */
type Filters<T> = { readonly [K in keyof T]?: T[K] | '' };

export const advanceListUrl = (query: Filters<AdvanceListQuery>) =>
  withQuery('/api/advances', query);

export const outstandingAdvancesUrl = (query: Filters<OutstandingAdvancesQuery>) =>
  withQuery('/api/advances/outstanding', query);

export const advanceUrl = (id: string) => advancePath(id);

export const advanceDocumentsUrl = (id: string) => advancePath(id, '/documents');

const advancePath = (id: string, action = '') => `/api/advances/${encodeURIComponent(id)}${action}`;

type Versioned = Pick<AdvanceDto, 'id' | 'version'>;

export class AdvancesApiClient extends P2MutationClient {
  private async change(
    method: 'POST' | 'PATCH',
    path: string,
    body: Readonly<Record<string, unknown>>
  ): Promise<AdvanceDto> {
    return (await this.send<{ advance: AdvanceDto }>(method, path, body)).advance;
  }

  create(payload: AdvanceCreateInput): Promise<AdvanceDto> {
    return this.change('POST', '/api/advances', payload);
  }

  update(
    { id, version }: Versioned,
    payload: Pick<AdvanceCreateInput, 'requestedMinor' | 'purpose'>
  ): Promise<AdvanceDto> {
    return this.change('PATCH', advancePath(id), { version, ...payload });
  }

  submit({ id, version }: Versioned): Promise<AdvanceDto> {
    return this.change('POST', advancePath(id, '/submit'), { version });
  }

  approve({ id, version }: Versioned, overspendJustification?: string): Promise<AdvanceDto> {
    return this.change('POST', advancePath(id, '/approve'), {
      version,
      ...(overspendJustification ? { overspendJustification } : {}),
    });
  }

  reject({ id, version }: Versioned, reason: string): Promise<AdvanceDto> {
    return this.change('POST', advancePath(id, '/reject'), { version, reason });
  }

  /** The issued amount is always the approved one; it is sent so the server can verify it. */
  issue(
    { id, version, requestedMinor }: Versioned & Pick<AdvanceDto, 'requestedMinor'>,
    transfer: Pick<IssueAdvanceInput, 'transactionDate' | 'reference'>
  ): Promise<AdvanceDto> {
    return this.change('POST', advancePath(id, '/issue'), {
      version,
      issuedMinor: requestedMinor,
      ...transfer,
    });
  }

  extendDeadline(
    { id, version }: Versioned,
    payload: Omit<ExtendAdvanceDeadlineInput, 'version'>
  ): Promise<AdvanceDto> {
    return this.change('POST', advancePath(id, '/extend-deadline'), { version, ...payload });
  }

  fullReturn(
    { id, version }: Versioned,
    payload: Omit<FullReturnAdvanceInput, 'version'>
  ): Promise<AdvanceDto> {
    return this.change('POST', advancePath(id, '/full-return'), { version, ...payload });
  }

  async linkExpense(expense: Versioned, advanceId: string): Promise<void> {
    await this.send('POST', `/api/expenses/${encodeURIComponent(expense.id)}/advance`, {
      advanceId,
      expenseVersion: expense.version,
    });
  }

  async unlinkExpense({ id, version }: Versioned): Promise<void> {
    await this.send('DELETE', `/api/expenses/${encodeURIComponent(id)}/advance`, {
      expenseVersion: version,
    });
  }
}

export const defaultAdvancesApiClient = new AdvancesApiClient();
