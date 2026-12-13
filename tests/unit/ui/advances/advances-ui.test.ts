import { readFileSync } from 'node:fs';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AdvanceCard } from '@/components/advances/AdvanceCard';
import { AdvancesDashboard } from '@/components/advances/AdvancesWorkspace';
import { SelectorView, type SelectorExpense } from '@/components/advances/ExpenseAdvanceSelector';
import { RequestForm } from '@/components/advances/RequestForm';
import { SettlementPanel } from '@/components/advances/SettlementPanel';
import { ActionForm, StaffActions } from '@/components/advances/StaffActions';
import {
  actionError,
  advanceTabs,
  bucharestToday,
  EMPTY_ACTION_INPUT,
  EMPTY_SETTLEMENT_INPUT,
  fromAdvance,
  fromOutstanding,
  settlementFigures,
  settlementInputError,
  settlementScenario,
  staffActions,
  toSettlementConfirmation,
} from '@/components/advances/advance-domain';
import type { BranchCode, RoleCode, ViewerSessionDto } from '@/lib/client';
import {
  AdvancesApiClient,
  advanceDocumentsUrl,
  advanceListUrl,
  outstandingAdvancesUrl,
} from '@/lib/client/advances-api';
import { advanceMessages, translateAdvanceError } from '@/lib/client/advances-i18n';
import { P2_ERROR_CODES } from '@/shared/contracts/errors';
import {
  toAdvanceDto,
  type AdvanceDto,
  type AdvanceSettlementDto,
  type OutstandingAdvanceDto,
} from '@/shared/dto/advance-dto';
import {
  AdvanceCreateInputSchema,
  AdvanceListQuerySchema,
  AdvancePatchInputSchema,
  AdvanceWorkflowActionInputSchema,
  ApproveAdvanceInputSchema,
  ExtendAdvanceDeadlineInputSchema,
  FullReturnAdvanceInputSchema,
  IssueAdvanceInputSchema,
  LinkAdvanceToExpenseInputSchema,
  OutstandingAdvancesQuerySchema,
  RejectAdvanceInputSchema,
  SettlementConfirmationInputSchema,
} from '@/shared/validation/p2-advance-schemas';
import { assertMessageParity } from '../i18n/messages-parity.test';

(globalThis as unknown as { React: typeof React }).React = React;

const ro = advanceMessages('ro');
const SYNTHETIC_IBAN = 'RO49AAAA1B31007593840000';
const TODAY = '2026-12-13';
const noop = () => undefined;

function viewer(...grants: [RoleCode, BranchCode | null][]): ViewerSessionDto {
  return {
    id: 'viewer-1',
    email: 'demo@example.com',
    name: 'Demo',
    branch: null,
    roles: grants.map(([role, branch]) => ({ role, branch })),
    roleNames: grants.map(([role]) => role),
    volunteerBranches: {
      allowedBranches: ['CLUJ_NAPOCA', 'BUZAU'],
      autoAssignedBranch: null,
      requiresSelection: true,
    },
  };
}

function advance(status: AdvanceDto['status'], extra: Partial<AdvanceDto> = {}): AdvanceDto {
  const at = new Date('2026-12-01T10:00:00Z');
  return {
    ...toAdvanceDto({
      id: 'advance-1',
      version: 2,
      status,
      authorId: 'author-1',
      author: { id: 'author-1', name: 'Demo Voluntar' },
      project: 'ROSDC',
      branch: 'CLUJ_NAPOCA',
      budgetId: null,
      requestedMinor: 50_000,
      issuedMinor: status === 'ISSUED' || status === 'SETTLED' ? 50_000 : null,
      purpose: 'Materiale atelier',
      rejectionReason: null,
      submittedAt: null,
      approvedAt: null,
      issuedAt: null,
      settledAt: null,
      createdAt: at,
      updatedAt: at,
    }),
    ...extra,
  };
}

const link = (expenseId: string | null, extra: Partial<AdvanceSettlementDto> = {}) =>
  ({
    id: 'settlement-1',
    advanceId: 'advance-1',
    expenseId,
    mode: 'EXPENSE_RECONCILIATION',
    linkedAt: '2026-12-01T10:00:00.000Z',
    unlinkedAt: null,
    expenseVersion: null,
    issuedMinor: null,
    justifiedMinor: null,
    dueToVolunteerMinor: null,
    dueToOrganizationMinor: null,
    returnRecordedAt: null,
    settledAt: null,
    reconciliationConfirmedById: null,
    reconciliationTransactionDate: null,
    reconciliationReference: null,
    reconciliationNote: null,
    scenario: null,
    ...extra,
  }) satisfies AdvanceSettlementDto;

const staff = (item: AdvanceDto, who: ViewerSessionDto) =>
  renderToStaticMarkup(
    createElement(StaffActions, {
      advance: fromAdvance(item),
      viewer: who,
      locale: 'ro',
      budgetsEnabled: false,
      onDone: noop,
      onReload: noop,
    })
  );

describe('P2-09 advance messages (#99)', () => {
  it('keeps RO and EN in parity', () => {
    const load = (locale: string) =>
      JSON.parse(readFileSync(`messages/p2-advances.${locale}.json`, 'utf8')) as Record<
        string,
        unknown
      >;
    expect(() => assertMessageParity(load('ro'), load('en'))).not.toThrow();
    const own: Record<string, string> = ro.errors;
    for (const code of Object.values(P2_ERROR_CODES)) {
      if (/ADVANCE|OVERSPEND/.test(code)) expect(own[code], code).toBeTruthy();
    }
  });

  it('explains advance errors and falls back to the shared dictionary', () => {
    expect(translateAdvanceError('ADVANCE_ALREADY_LINKED', 'ro')).toBe(
      ro.errors.ADVANCE_ALREADY_LINKED
    );
    expect(translateAdvanceError('FEATURE_DISABLED', 'en')).toMatch(/disabled/);
    expect(translateAdvanceError('UNAUTHENTICATED', 'ro')).toMatch(/Sesiunea/);
  });
});

describe('P2-09 settlement scenarios', () => {
  it.each([
    [65_000, 1, 15_000, 0],
    [50_000, 2, 0, 0],
    [35_000, 3, 0, 15_000],
    [0, 4, 0, 50_000],
  ])('expense %i against an advance of 50000 is scenario %i', (spent, scenario, toV, toO) => {
    const figures = settlementFigures(spent, 50_000);
    expect(settlementScenario(figures)).toBe(scenario);
    expect(figures.dueToVolunteerMinor).toBe(toV);
    expect(figures.dueToOrganizationMinor).toBe(toO);
  });

  const transfer = { ...EMPTY_SETTLEMENT_INPUT, transactionDate: TODAY, reference: ' OP 12 ' };

  it('needs a past or present date and a reference when money moves', () => {
    const figures = settlementFigures(65_000, 50_000);
    const check = (input: typeof transfer) => settlementInputError(figures, input, TODAY);
    expect(check(transfer)).toBeNull();
    expect(check({ ...transfer, transactionDate: '2026-12-14' })).toBe('transactionDateRequired');
    expect(check({ ...transfer, reference: ' ' })).toBe('referenceRequired');
    expect(check({ ...transfer, note: SYNTHETIC_IBAN })).toBe('iban');
    expect(toSettlementConfirmation(figures, transfer)).toEqual({
      transactionDate: TODAY,
      reference: 'OP 12',
    });
  });

  it('needs an explicit confirmation and sends no transfer when the amounts are equal', () => {
    const figures = settlementFigures(50_000, 50_000);
    expect(settlementInputError(figures, transfer, TODAY)).toBe('confirmRequired');
    const confirmed = { ...transfer, noTransferConfirmed: true, note: 'ok' };
    expect(settlementInputError(figures, confirmed, TODAY)).toBeNull();
    expect(toSettlementConfirmation(figures, confirmed)).toEqual({
      confirmZeroDifference: true,
      note: 'ok',
    });
    for (const body of [confirmed, EMPTY_SETTLEMENT_INPUT]) {
      expect(
        SettlementConfirmationInputSchema.safeParse(toSettlementConfirmation(figures, body)).success
      ).toBe(true);
    }
  });

  it('shows transfer fields for scenarios 1 and 3, and only a tick box for scenario 2', () => {
    const render = (spent: number) =>
      renderToStaticMarkup(
        createElement(SettlementPanel, {
          figures: settlementFigures(spent, 50_000),
          input: EMPTY_SETTLEMENT_INPUT,
          onInput: noop,
          error: null,
          locale: 'ro',
        })
      );
    for (const spent of [65_000, 35_000]) {
      expect(render(spent)).toContain('type="date"');
      expect(render(spent)).toContain('150,00 RON');
      expect(render(spent)).not.toContain('type="checkbox"');
    }
    expect(render(50_000)).toContain('type="checkbox"');
    expect(render(50_000)).not.toContain('type="date"');
  });
});

describe('P2-09 staff actions', () => {
  it('follows the role, the branch and the state', () => {
    const coordinator = viewer(['COORDONATOR_FILIALA', 'CLUJ_NAPOCA']);
    const finance = viewer(['FINANCIAR', null]);
    expect(staffActions(advance('SUBMITTED'), coordinator)).toEqual(['approve', 'reject']);
    expect(staffActions(advance('SUBMITTED', { branch: 'BUZAU' }), coordinator)).toEqual([]);
    expect(staffActions(advance('APPROVED'), coordinator)).toEqual([]);
    expect(staffActions(advance('APPROVED'), finance)).toEqual(['issue', 'reject']);
    expect(staffActions(advance('ISSUED'), finance)).toEqual(['extend', 'fullReturn']);
    for (const status of ['SUBMITTED', 'APPROVED', 'ISSUED'] as const) {
      expect(staffActions(advance(status), viewer(['ADMIN', null]))).toEqual([]);
    }
  });

  it('disables every action on the viewer’s own advance and says why (AC-3)', () => {
    const who = viewer(['VOLUNTAR', null], ['COORDONATOR_FILIALA', null], ['FINANCIAR', null]);
    for (const status of ['SUBMITTED', 'APPROVED', 'ISSUED'] as const) {
      const html = staff(advance(status, { authorId: who.id }), who);
      expect(html.match(/<button/g)?.length).toBe(2);
      expect(html.match(/ disabled=""/g)?.length).toBe(2);
      expect(html).toContain(ro.actions.selfApproval);
      expect(html).toContain('aria-describedby');
      expect(staff(advance(status), who)).not.toContain('disabled=""');
    }
  });

  it('blocks only the full return while an expense is linked', () => {
    const html = staff(
      advance('ISSUED', { activeSettlement: link('expense-1') }),
      viewer(['FINANCIAR', null])
    );
    expect(html.match(/ disabled=""/g)?.length).toBe(1);
    expect(html).toContain(ro.actions.linkedBlocksReturn);
  });

  it('checks the fields of each action', () => {
    const input = { ...EMPTY_ACTION_INPUT, reason: 'Motiv', reference: 'OP 1' };
    const due = '2026-12-20';
    expect(actionError('approve', EMPTY_ACTION_INPUT, null, TODAY)).toBeNull();
    expect(actionError('reject', EMPTY_ACTION_INPUT, null, TODAY)).toBe('reasonRequired');
    expect(actionError('reject', { ...input, reason: SYNTHETIC_IBAN }, null, TODAY)).toBe('iban');
    expect(actionError('issue', input, null, TODAY)).toBe('transactionDateRequired');
    expect(actionError('issue', { ...input, transactionDate: TODAY }, null, TODAY)).toBeNull();
    expect(actionError('extend', input, due, TODAY)).toBe('dueDateInvalid');
    expect(actionError('extend', { ...input, newDueDate: due }, due, TODAY)).toBe('dueDateInvalid');
    // An overdue advance still needs a deadline in the future.
    expect(actionError('extend', { ...input, newDueDate: TODAY }, '2026-12-01', TODAY)).toBe(
      'dueDateInvalid'
    );
    expect(actionError('extend', { ...input, newDueDate: '2026-12-21' }, due, TODAY)).toBeNull();
  });

  it('uses the Bucharest calendar day', () => {
    expect(bucharestToday(new Date('2026-12-13T22:30:00Z'))).toBe('2026-12-14');
  });

  it('loads the budget impact on approval only when budgets are enabled', () => {
    const render = (budgetsEnabled: boolean) =>
      renderToStaticMarkup(
        createElement(ActionForm, {
          kind: 'approve',
          advance: advance('SUBMITTED'),
          locale: 'ro',
          budgetsEnabled,
          onDone: noop,
          onReload: noop,
          onClose: noop,
        })
      );
    expect(render(true)).toContain('efectul asupra bugetului');
    expect(render(false)).not.toContain('efectul asupra bugetului');
  });
});

describe('P2-09 advance screens', () => {
  it('opens the sections of each role', () => {
    expect(advanceTabs(viewer(['VOLUNTAR', null]))).toEqual(['mine']);
    expect(advanceTabs(viewer(['COORDONATOR_FILIALA', null]))).toEqual(['approval', 'register']);
    expect(advanceTabs(viewer(['FINANCIAR', null]))).toEqual(['issuance', 'register']);
    expect(advanceTabs(viewer(['ADMIN', null]))).toEqual(['register']);
    expect(advanceTabs(viewer(['PARTICIPANT', null]))).toEqual([]);
    const html = renderToStaticMarkup(
      createElement(AdvancesDashboard, {
        viewer: viewer(['PARTICIPANT', null]),
        locale: 'ro',
        budgetsEnabled: true,
      })
    );
    expect(html).toContain(ro.noAccess);
    expect(html).not.toContain('<button');
  });

  const card = (item: AdvanceDto) =>
    renderToStaticMarkup(createElement(AdvanceCard, { advance: fromAdvance(item), locale: 'ro' }));

  it('marks an overdue advance with text, not only with color', () => {
    const html = card(
      advance('ISSUED', { settlementDueDate: '2026-12-10', isOverdue: true, daysOverdue: 3 })
    );
    expect(html).toContain(ro.status.OVERDUE);
    expect(html).toContain('10.12.2026');
    expect(html).toContain(`<dt>${ro.card.daysOverdue}</dt><dd>3</dd>`);
    expect(html).not.toContain(ro.card.daysLeft);
  });

  it('offers PDF documents even when the advance list omits the document registry', () => {
    const html = card(advance('SUBMITTED'));
    expect(html).toContain(`aria-expanded="false" aria-controls="`);
    expect(html).toContain(ro.card.documents);
    expect(html).not.toContain('download=');
    expect(advanceDocumentsUrl('advance/1')).toBe('/api/advances/advance%2F1/documents');
  });

  it('shows the rejection reason, documents and the final settlement', () => {
    expect(card(advance('REJECTED', { rejectionReason: 'Lipsește devizul' }))).toContain(
      'Lipsește devizul'
    );
    const html = card(
      advance('SETTLED', {
        activeSettlement: link(null, {
          mode: 'FULL_RETURN_WITHOUT_EXPENSE',
          settledAt: '2026-12-05T10:00:00.000Z',
          ...settlementFigures(0, 50_000),
        }),
        documents: [
          {
            id: 'doc-1',
            advanceId: 'advance-1',
            kind: 'ADVANCE_SETTLEMENT',
            documentNumber: 'ADV-2026-000001',
            lifecycleStatus: 'ACTIVE',
            createdAt: '2026-12-05T10:00:00.000Z',
            voidedAt: null,
            voidReason: null,
            latestRevision: {
              id: 'rev-1',
              revision: 1,
              advanceRowVersionAtGeneration: 2,
              templateVersion: '1',
              generatedById: 'finance-1',
              generatedAt: '2026-12-05T10:00:00.000Z',
              fullSha256: 'a',
              redactedSha256: 'b',
              downloadUrl: '/api/advance-documents/doc-1?revision=1',
            },
          },
        ],
      })
    );
    expect(html).toContain(ro.settlement.scenario4);
    expect(html).toContain('href="/api/advance-documents/doc-1?revision=1"');
  });

  it('turns a register row into the same card', () => {
    const row: OutstandingAdvanceDto = {
      id: 'advance-1',
      authorId: 'author-1',
      project: 'ROSDC',
      branch: 'CLUJ_NAPOCA',
      issuedMinor: 50_000,
      issuedTransactionDate: '2026-12-01',
      settlementDueDate: '2026-12-31',
      isOverdue: false,
      daysUntilDue: 18,
      daysOverdue: 0,
      linkedExpenseId: 'expense-1',
      linkedExpenseStatus: 'DRAFT',
      purpose: 'Materiale',
    };
    const html = renderToStaticMarkup(
      createElement(AdvanceCard, { advance: fromOutstanding(row), locale: 'ro' })
    );
    expect(html).toContain(`<dt>${ro.card.daysLeft}</dt><dd>18</dd>`);
    expect(html).toContain('/ro/expenses/expense-1');
    expect(html).not.toContain(ro.card.daysOverdue);
  });

  it('warns about overdue advances without disabling the request form', () => {
    const html = renderToStaticMarkup(
      createElement(RequestForm, {
        locale: 'ro',
        viewer: viewer(['VOLUNTAR', null]),
        hasOverdue: true,
        onDone: noop,
        onReload: noop,
        onClose: noop,
      })
    );
    expect(html).toContain(ro.request.overdueWarning);
    expect(html).not.toContain('disabled=""');
    const ids = [...html.matchAll(/<(?:input|select|textarea) id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toHaveLength(4);
    for (const id of ids) expect(html).toContain(`for="${id}"`);
  });

  it('offers only free issued advances from the same project and branch', () => {
    const expense: SelectorExpense = {
      id: 'expense-1',
      authorId: 'author-1',
      version: 1,
      status: 'DRAFT',
      project: 'ROSDC',
      branch: 'CLUJ_NAPOCA',
    };
    const render = (advances: AdvanceDto[]) =>
      renderToStaticMarkup(
        createElement(SelectorView, {
          expense,
          advances,
          pending: false,
          locale: 'ro',
          onLink: noop,
          onUnlink: noop,
        })
      );
    const html = render([
      advance('ISSUED', { id: 'good' }),
      advance('APPROVED', { id: 'not-issued' }),
      advance('ISSUED', { id: 'other-branch', branch: 'BUZAU' }),
      advance('ISSUED', { id: 'other-project', project: 'OTHER' }),
      advance('ISSUED', { id: 'other-author', authorId: 'author-2' }),
      advance('ISSUED', { id: 'taken', activeSettlement: link('expense-2') }),
    ]);
    expect([...html.matchAll(/value="([^"]+)"/g)].map((m) => m[1])).toEqual(['good']);
    expect(render([])).toContain(ro.selector.none);
    expect(render([advance('ISSUED', { activeSettlement: link('expense-1') })])).toContain(
      ro.selector.unlink
    );
  });
});

describe('P2-09 advances API client', () => {
  it('attaches the CSRF token to every mutation and issues exactly the approved amount', async () => {
    const calls: { url: string; method?: string; csrf: string | null; body: unknown }[] = [];
    const client = new AdvancesApiClient(
      vi.fn<typeof fetch>(async (url, init) => {
        if (url === '/api/csrf') return new Response(JSON.stringify({ token: 'token' }));
        calls.push({
          url: String(url),
          method: init?.method,
          csrf: new Headers(init?.headers).get('X-CSRF-Token'),
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        });
        return new Response(JSON.stringify({ advance: advance('ISSUED') }));
      })
    );
    const item = advance('APPROVED');
    const transfer = { transactionDate: TODAY, reference: 'OP 1' };
    await client.create({
      project: 'ROSDC',
      branch: 'BUZAU',
      requestedMinor: 50_000,
      purpose: 'Atelier',
    });
    await client.update(item, { requestedMinor: 1, purpose: 'Atelier' });
    await client.submit(item);
    await client.approve(item, 'Urgent');
    await client.reject(item, 'Motiv');
    await client.issue(item, transfer);
    await client.extendDeadline(item, { newDueDate: '2027-01-30', reason: 'Motiv' });
    await client.fullReturn(item, transfer);
    await client.linkExpense({ id: 'expense-1', version: 4 }, item.id);
    await client.unlinkExpense({ id: 'expense-1', version: 5 });

    expect(calls.map(({ method, url }) => `${method} ${url}`)).toEqual([
      'POST /api/advances',
      'PATCH /api/advances/advance-1',
      'POST /api/advances/advance-1/submit',
      'POST /api/advances/advance-1/approve',
      'POST /api/advances/advance-1/reject',
      'POST /api/advances/advance-1/issue',
      'POST /api/advances/advance-1/extend-deadline',
      'POST /api/advances/advance-1/full-return',
      'POST /api/expenses/expense-1/advance',
      'DELETE /api/expenses/expense-1/advance',
    ]);
    expect(calls.every(({ csrf }) => csrf === 'token')).toBe(true);
    const schemas = [
      AdvanceCreateInputSchema,
      AdvancePatchInputSchema,
      AdvanceWorkflowActionInputSchema,
      ApproveAdvanceInputSchema,
      RejectAdvanceInputSchema,
      IssueAdvanceInputSchema,
      ExtendAdvanceDeadlineInputSchema,
      FullReturnAdvanceInputSchema,
      LinkAdvanceToExpenseInputSchema,
    ];
    schemas.forEach((schema, index) => {
      expect(schema.safeParse(calls[index]?.body).success, calls[index]?.url).toBe(true);
    });
    expect(calls[3]?.body).toEqual({ version: 2, overspendJustification: 'Urgent' });
    expect(calls[5]?.body).toEqual({ version: 2, issuedMinor: 50_000, ...transfer });
    expect(calls[9]?.body).toEqual({ expenseVersion: 5 });
  });

  it('builds list URLs that the frozen schemas accept', () => {
    const query = (url: string) =>
      Object.fromEntries(new URL(url, 'http://localhost').searchParams);
    expect(advanceListUrl({ status: 'SUBMITTED', project: '', page: 1 })).toBe(
      '/api/advances?status=SUBMITTED&page=1'
    );
    const list = advanceListUrl({
      status: 'ISSUED',
      project: 'ROSDC',
      branch: 'BUZAU',
      pageSize: 100,
    });
    expect(AdvanceListQuerySchema.safeParse(query(list)).success).toBe(true);
    for (const overdueOnly of [true, false]) {
      const url = outstandingAdvancesUrl({ project: '', branch: '', overdueOnly, page: 1 });
      expect(OutstandingAdvancesQuerySchema.safeParse(query(url)).success).toBe(true);
    }
  });
});
