import { readFileSync } from 'node:fs';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AllocationForm } from '@/components/budgets/AllocationDialog';
import { BudgetFigures } from '@/components/budgets/BudgetFigures';
import { BudgetImpactView } from '@/components/budgets/BudgetImpactPanel';
import { LedgerTable } from '@/components/budgets/BudgetLedger';
import { BudgetDashboard, BudgetResults } from '@/components/budgets/BudgetsWorkspace';
import {
  ALL_BRANCHES,
  budgetLevel,
  formatPermille,
  manageableBudgetBranches,
  overspendJustificationError,
  parseAllocationToMinor,
  utilizationPermille,
  viewableBudgetBranches,
} from '@/components/budgets/budget-domain';
import type { BranchCode, RoleCode, ViewerSessionDto } from '@/lib/client';
import {
  BUDGET_ENTRY_KINDS,
  BudgetsApiClient,
  budgetListUrl,
  type BudgetImpact,
  type BudgetSummary,
  type BudgetTotals,
} from '@/lib/client/budgets-api';
import { budgetMessages, translateBudgetError } from '@/lib/client/budgets-i18n';
import { assertMessageParity } from '../i18n/messages-parity.test';

(globalThis as unknown as { React: typeof React }).React = React;

const ro = budgetMessages('ro');
const SYNTHETIC_IBAN = 'RO49AAAA1B31007593840000';

function viewer(...grants: [RoleCode, BranchCode | null][]): ViewerSessionDto {
  return {
    id: 'viewer-1',
    email: 'demo@example.com',
    name: 'Demo',
    branch: null,
    roles: grants.map(([role, branch]) => ({ role, branch })),
    roleNames: grants.map(([role]) => role),
    volunteerBranches: {
      allowedBranches: [],
      autoAssignedBranch: null,
      requiresSelection: false,
    },
  };
}

function totals(limit: number, reserved: number, spent = 0, advance = 0): BudgetTotals {
  return {
    limitMinor: limit,
    reservedMinor: reserved,
    spentMinor: spent,
    advanceMinor: advance,
    availableMinor: limit - reserved - spent - advance,
  };
}

const budget: BudgetSummary = {
  ...totals(100_000, 30_000, 40_000, 15_000),
  id: 'budget-1',
  projectCode: 'ROSDC',
  projectName: 'ROSDC',
  branch: 'CLUJ_NAPOCA',
  periodStart: '2026-01-01',
  periodEnd: '2026-12-31',
  version: 3,
};

const noop = () => undefined;

describe('P2-08 budget messages (#24)', () => {
  it('keeps RO and EN in parity and covers every enum shown in the UI', () => {
    const load = (locale: string) =>
      JSON.parse(readFileSync(`messages/p2-budgets.${locale}.json`, 'utf8')) as Record<
        string,
        unknown
      >;
    expect(() => assertMessageParity(load('ro'), load('en'))).not.toThrow();
    for (const locale of ['ro', 'en'] as const) {
      for (const kind of BUDGET_ENTRY_KINDS) {
        expect(budgetMessages(locale).ledger[kind]).toBeTruthy();
      }
    }
  });

  it('uses budget wording for budget errors and the shared dictionary for the rest', () => {
    expect(translateBudgetError('CONFLICT', 'ro')).toBe(ro.errors.CONFLICT);
    expect(translateBudgetError('BUDGET_PERIOD_OVERLAP', 'en')).toMatch(/already exists/);
    expect(translateBudgetError('UNAUTHENTICATED', 'ro')).toMatch(/Sesiunea/);
    expect(translateBudgetError('SOMETHING_NEW', 'ro')).not.toContain('SOMETHING_NEW');
  });
});

describe('P2-08 budget rules', () => {
  it('warns at exactly 80, 90 and 100% and reports overspend only below zero', () => {
    expect(budgetLevel(totals(100_000, 79_999))).toBe('NORMAL');
    expect(budgetLevel(totals(100_000, 80_000))).toBe('WARN_80');
    expect(budgetLevel(totals(100_000, 0, 90_000))).toBe('WARN_90');
    expect(budgetLevel(totals(100_000, 0, 0, 100_000))).toBe('WARN_100');
    expect(budgetLevel(totals(100_000, 100_001))).toBe('EXCEEDED');
    expect(budgetLevel(totals(0, 0))).toBe('NORMAL');
    expect(budgetLevel(totals(0, 1))).toBe('EXCEEDED');
  });

  it('never rounds utilization up to the next threshold', () => {
    expect(utilizationPermille(totals(100_000, 79_999))).toBe(799);
    expect(utilizationPermille(totals(0, 0))).toBeNull();
    expect(formatPermille(1205, 'ro')).toBe('120,5%');
    expect(formatPermille(1205, 'en')).toBe('120.5%');
  });

  it('parses allocations with integers only, allows 0 and caps at 20M RON', () => {
    expect(parseAllocationToMinor('12500,5')).toBe(1_250_050);
    expect(parseAllocationToMinor('0')).toBe(0);
    expect(parseAllocationToMinor('20000000')).toBe(2_000_000_000);
    for (const bad of ['', '-5', '1.234', '1e5', '20000000.01', 'abc']) {
      expect(parseAllocationToMinor(bad), bad).toBeNull();
    }
  });

  it('lets only FINANCIAR manage, and only inside the granted branches', () => {
    expect(manageableBudgetBranches(viewer(['FINANCIAR', null]))).toEqual(ALL_BRANCHES);
    expect(manageableBudgetBranches(viewer(['FINANCIAR', 'BUZAU']))).toEqual(['BUZAU']);
    expect(manageableBudgetBranches(viewer(['ADMIN', null]))).toEqual([]);
    expect(manageableBudgetBranches(viewer(['COORDONATOR_FILIALA', 'BUZAU']))).toEqual([]);
    expect(viewableBudgetBranches(viewer(['COORDONATOR_FILIALA', 'BUZAU']))).toEqual(['BUZAU']);
    expect(viewableBudgetBranches(viewer(['VOLUNTAR', null]))).toEqual([]);
  });

  it('asks for a justification only when the server says so, and never for a missing budget', () => {
    const impact: BudgetImpact = {
      status: 'CONFIGURED',
      amountMinor: 20_000,
      current: budget,
      projected: totals(100_000, 105_000),
      requiresOverspendJustification: true,
    };
    expect(overspendJustificationError(impact, '  ')).toBe('OVERSPEND_JUSTIFICATION_REQUIRED');
    expect(overspendJustificationError(impact, 'Cheltuială urgentă')).toBeNull();
    expect(overspendJustificationError(impact, SYNTHETIC_IBAN)).toBe(
      'SENSITIVE_DATA_FORBIDDEN_IN_TEXT'
    );
    expect(overspendJustificationError({ status: 'NOT_CONFIGURED' }, '')).toBeNull();
    expect(overspendJustificationError(null, '')).toBeNull();
  });
});

describe('P2-08 budget screens', () => {
  it('shows the bar with a text equivalent and the five amounts as a table', () => {
    const html = renderToStaticMarkup(
      createElement(BudgetFigures, { totals: budget, locale: 'ro' })
    );
    expect(html).toContain('role="meter"');
    expect(html).toContain('aria-valuetext="85,0%, Peste 80% utilizat"');
    for (const label of ['limit', 'reserved', 'spent', 'advance', 'available'] as const) {
      expect(html).toContain(ro.totals[label]);
    }
    expect(html).toContain('150,00 RON');
  });

  it('shows a negative available amount as it is while the bar stays at 100', () => {
    const html = renderToStaticMarkup(
      createElement(BudgetFigures, { totals: totals(100_000, 120_500), locale: 'ro' })
    );
    expect(html).toContain('-205,00 RON');
    expect(html).toContain('120,5%');
    expect(html).toContain('aria-valuenow="100"');
    expect(html).toContain(ro.utilization.EXCEEDED);
  });

  const results = (who: ViewerSessionDto) =>
    renderToStaticMarkup(
      createElement(BudgetResults, {
        locale: 'ro',
        viewer: who,
        onEdit: noop,
        data: {
          budgets: [budget],
          projects: [
            {
              projectCode: 'ROSDC',
              projectName: 'ROSDC',
              totals: budget,
              branches: [
                { ...budget, status: 'CONFIGURED' },
                { branch: 'BUZAU', status: 'NOT_CONFIGURED' },
              ],
            },
            { projectCode: 'OTHER', projectName: 'Altele', totals: null, branches: [] },
          ],
        },
      })
    );

  it('marks missing budgets explicitly instead of showing 0 RON', () => {
    const html = results(viewer(['FINANCIAR', null]));
    expect(html.split(ro.notConfigured).length - 1).toBe(2);
    expect(html).toContain(ro.notConfiguredHelp);
    expect(html).not.toMatch(/(?<!\d)0,00 RON/);
  });

  it('offers editing to scoped FINANCIAR only', () => {
    expect(results(viewer(['FINANCIAR', 'CLUJ_NAPOCA']))).toContain(ro.allocations.edit);
    for (const who of [
      viewer(['FINANCIAR', 'BUZAU']),
      viewer(['ADMIN', null]),
      viewer(['COORDONATOR_FILIALA', 'CLUJ_NAPOCA']),
    ]) {
      const html = results(who);
      expect(html).not.toContain(ro.allocations.edit);
      expect(html).toContain(ro.allocations.showLedger);
    }
  });

  it('gives VOLUNTAR no filters, data or actions', () => {
    const html = renderToStaticMarkup(
      createElement(BudgetDashboard, { viewer: viewer(['VOLUNTAR', null]), locale: 'ro' })
    );
    expect(html).toContain(ro.noAccess);
    expect(html).not.toContain('<select');
    expect(html).not.toContain('<button');
  });

  it('shows the create action to FINANCIAR and the read-only note to the others', () => {
    const render = (role: RoleCode) =>
      renderToStaticMarkup(
        createElement(BudgetDashboard, { viewer: viewer([role, null]), locale: 'ro' })
      );
    expect(render('FINANCIAR')).toContain(ro.allocations.create);
    for (const role of ['ADMIN', 'COORDONATOR_FILIALA'] as const) {
      expect(render(role)).not.toContain(ro.allocations.create);
      expect(render(role)).toContain(ro.readOnly);
    }
  });

  it('labels every field of the allocation form', () => {
    for (const extra of [{}, { budget }]) {
      const html = renderToStaticMarkup(
        createElement(AllocationForm, {
          locale: 'ro',
          projects: [],
          branches: ['CLUJ_NAPOCA'],
          onSaved: noop,
          onReload: noop,
          onClose: noop,
          ...extra,
        })
      );
      const ids = [...html.matchAll(/<(?:input|select|textarea) id="([^"]+)"/g)].map((m) => m[1]);
      expect(ids.length).toBe('budget' in extra ? 5 : 7);
      for (const id of ids) expect(html).toContain(`for="${id}"`);
    }
  });

  it('lists ledger entries with signed deltas, actor and time', () => {
    const html = renderToStaticMarkup(
      createElement(LedgerTable, {
        locale: 'en',
        entries: [
          {
            id: 'entry-1',
            kind: 'SPEND',
            reservedDeltaMinor: -5_000,
            spentDeltaMinor: 5_000,
            advanceDeltaMinor: 0,
            actorName: 'Demo Finance',
            createdAt: '2026-12-01T10:00:00.000Z',
          },
        ],
      })
    );
    expect(html).toContain('Expenditure');
    expect(html).toContain('-50.00 RON');
    expect(html).toContain('+50.00 RON');
    expect(html).toContain('Demo Finance');
    expect(html).toContain('dateTime="2026-12-01T10:00:00.000Z"');
  });

  it('asks for a justification on overspend and links the error to the field', () => {
    const impact: BudgetImpact = {
      status: 'CONFIGURED',
      amountMinor: 20_000,
      current: budget,
      projected: totals(100_000, 105_000),
      requiresOverspendJustification: true,
    };
    const render = (errorCode: string | null, value: BudgetImpact | null = impact) =>
      renderToStaticMarkup(
        createElement(BudgetImpactView, {
          impact: value,
          locale: 'ro',
          justification: '',
          onJustificationChange: noop,
          errorCode,
        })
      );
    expect(render(null)).toContain('-50,00 RON');
    expect(render(null)).toContain('aria-invalid="false"');
    expect(render('OVERSPEND_JUSTIFICATION_REQUIRED')).toContain('aria-invalid="true"');
    expect(render(null, { status: 'NOT_CONFIGURED' })).not.toContain('<textarea');
    expect(render(null, null)).toContain(ro.impact.unavailable);
    // The preview failed but the server asked for a justification on approval.
    expect(render('OVERSPEND_JUSTIFICATION_REQUIRED', null)).toContain('<textarea');
  });
});

describe('P2-08 budgets API client', () => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const payload = {
    version: 3,
    periodStart: '2026-01-01',
    periodEnd: '2026-12-31',
    limitMinor: 50_000,
    reason: 'Realocare',
  };

  it('sends the session CSRF token and refreshes a stale one once', async () => {
    const tokens: (string | null)[] = [];
    let issued = 0;
    const client = new BudgetsApiClient(
      vi.fn<typeof fetch>(async (url, init) => {
        if (url === '/api/csrf') return json({ token: `token-${++issued}` });
        tokens.push(new Headers(init?.headers).get('X-CSRF-Token'));
        return tokens.length === 1 ? json({ error: { code: 'CSRF_INVALID' } }, 403) : json({});
      })
    );
    await client.updateBudget('budget/1', payload);
    expect(tokens).toEqual(['token-1', 'token-2']);
  });

  it('stops after one refresh and reports the code, not the server text', async () => {
    for (const code of ['CSRF_INVALID', 'BUDGET_PERIOD_OVERLAP']) {
      const client = new BudgetsApiClient(async (url) =>
        url === '/api/csrf' ? json({ token: 't' }) : json({ error: { code, message: 'raw' } }, 409)
      );
      await expect(client.updateBudget('b', payload)).rejects.toMatchObject({
        code,
        message: code,
      });
    }
  });

  it('leaves empty filters out of the list URL', () => {
    expect(budgetListUrl({ project: '', branch: '' })).toBe('/api/budgets');
    expect(budgetListUrl({ project: 'ROSDC', from: '2026-01-01' })).toBe(
      '/api/budgets?project=ROSDC&from=2026-01-01'
    );
  });
});
