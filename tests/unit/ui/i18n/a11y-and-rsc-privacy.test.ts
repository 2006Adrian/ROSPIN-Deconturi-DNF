import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { NextIntlClientProvider } from 'next-intl';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import enCatalog from '../../../../messages/en.json';
import roCatalog from '../../../../messages/ro.json';
import { AdminOversightView } from '@/components/admin/AdminOversightView';
import { CoordinatorInboxView } from '@/components/coordinator/CoordinatorInboxView';
import { ExpenseDetailView } from '@/components/expense-detail/ExpenseDetailView';
import { FinanceWorkspaceView } from '@/components/finance/FinanceWorkspaceView';
import { DemoLoginView } from '@/components/volunteer/DemoLoginView';
import { ExpenseFormView } from '@/components/volunteer/ExpenseFormView';
import { VolunteerDashboard } from '@/components/volunteer/VolunteerDashboard';
import type { VolunteerExpenseDto } from '@/lib/client';
import type { ExpenseDto, ViewerSessionDto } from '@/shared/dto/expense-dto';

// Vitest uses classic JSX transform when tsconfig.json sets jsx: "preserve" for Next.js
(globalThis as unknown as { React: typeof React }).React = React;

const FULL_DEMO_IBAN = 'RO00TEST0000000000001234';
const MASKED_DEMO_IBAN = 'RO00 **** 1234';

function makeViewer(
  id: string,
  roles: ViewerSessionDto['roles'],
  volunteerBranches: ViewerSessionDto['volunteerBranches'] = {
    allowedBranches: ['CLUJ_NAPOCA'],
    autoAssignedBranch: 'CLUJ_NAPOCA',
    requiresSelection: false,
  }
): ViewerSessionDto {
  return {
    id,
    email: `${id}@example.com`,
    name: `Demo ${id}`,
    branch: 'CLUJ_NAPOCA',
    roles,
    roleNames: Array.from(new Set(roles.map((r) => r.role))),
    volunteerBranches,
  };
}

function makeExpense(overrides: Partial<ExpenseDto> = {}): ExpenseDto {
  return {
    id: 'exp-g010-1',
    authorId: 'vol-cluj',
    authorName: 'Voluntar Cluj',
    project: 'ROSDC',
    branch: 'CLUJ_NAPOCA',
    status: 'SUBMITTED',
    ibanMasked: MASKED_DEMO_IBAN,
    hasIban: true,
    totalMinor: 15000,
    version: 2,
    expenseContentVersion: 1,
    rejectionReason: null,
    submittedAt: '2026-12-11T10:00:00.000Z',
    approvedAt: null,
    verifiedAt: null,
    paidAt: null,
    createdAt: '2026-12-11T09:00:00.000Z',
    updatedAt: '2026-12-11T10:00:00.000Z',
    lines: [
      {
        id: 'line-1',
        expenseId: 'exp-g010-1',
        date: '2026-12-10',
        supplier: 'Papetărie Demo SRL',
        documentType: 'FISCAL_RECEIPT',
        documentNumber: 'BF-001',
        amountMinor: 15000,
        createdAt: '2026-12-11T09:00:00.000Z',
        updatedAt: '2026-12-11T09:00:00.000Z',
        attachments: [],
      },
    ],
    ...overrides,
  };
}

function makeVolunteerExpense(overrides: Partial<VolunteerExpenseDto> = {}): VolunteerExpenseDto {
  return {
    ...(makeExpense() as unknown as VolunteerExpenseDto),
    ...overrides,
  };
}

function renderWithIntl(locale: 'ro' | 'en', element: React.ReactElement): string {
  const messages = locale === 'en' ? enCatalog : roCatalog;
  const Provider = NextIntlClientProvider as React.ComponentType<{
    locale: string;
    messages: Record<string, unknown>;
    timeZone: string;
    children?: React.ReactNode;
  }>;
  return renderToStaticMarkup(
    React.createElement(Provider, { locale, messages, timeZone: 'Europe/Bucharest' }, element)
  );
}

/**
 * Verifies basic HTML accessibility invariants on rendered markup:
 * - skip link, `<main>`, `<nav aria-label>`, and `<h1>` present
 * - every `<input>`, `<select>`, and `<textarea>` has either a matching `<label for="...">`,
 *   an `aria-label` / `aria-labelledby`, or sits inside a `<label>`.
 */
function assertAccessibleFormMarkup(html: string, screenName: string): void {
  expect(html, `${screenName}: missing skip link`).toMatch(
    /href="#(?:main-content|staff-main-content)"/
  );
  expect(html, `${screenName}: missing <main>`).toMatch(/<main\b/);
  expect(html, `${screenName}: missing <nav aria-label>`).toMatch(/<nav[^>]+aria-label="[^"]+"/);
  expect(html, `${screenName}: missing <h1>`).toMatch(/<h1\b/);

  const labelFors = new Set<string>();
  for (const match of html.matchAll(/<label[^>]+for="([^"]+)"/g)) {
    if (match[1]) labelFors.add(match[1]);
  }

  // Strip labels that directly wrap an input so wrapped controls count as labeled
  const withoutWrappedLabels = html.replace(/<label\b[^>]*>[\s\S]*?<\/label>/g, '');

  for (const match of withoutWrappedLabels.matchAll(/<(input|select|textarea)\b([^>]*)>/g)) {
    const tag = match[1];
    const attrs = match[2] ?? '';
    if (/type="hidden"/.test(attrs)) continue;
    const idMatch = attrs.match(/\bid="([^"]+)"/);
    const hasForLabel = idMatch?.[1] ? labelFors.has(idMatch[1]) : false;
    const hasAria = /\baria-label="[^"]+"/.test(attrs) || /\baria-labelledby="[^"]+"/.test(attrs);
    expect(hasForLabel || hasAria, `${screenName}: unlabeled <${tag} ${attrs}>`).toBe(true);
  }
}

describe('G0-10 RO/EN Localization, Accessibility, 360px CSS & Live Privacy Integration', () => {
  const volViewer = makeViewer('vol-cluj', [{ role: 'VOLUNTAR', branch: 'CLUJ_NAPOCA' }]);
  const coordViewer = makeViewer('coord-cluj', [
    { role: 'COORDONATOR_FILIALA', branch: 'CLUJ_NAPOCA' },
  ]);
  const finViewer = makeViewer('fin-cluj', [{ role: 'FINANCIAR', branch: 'CLUJ_NAPOCA' }]);
  const adminViewer = makeViewer('admin-global', [{ role: 'ADMIN', branch: null }]);

  it('switches every G0 screen cleanly between RO (default) and EN and satisfies accessibility landmarks & form labels', () => {
    const screens: Array<{
      name: string;
      render: (locale: 'ro' | 'en') => string;
      roExpected: string;
      enExpected: string;
    }> = [
      {
        name: 'DemoLoginView',
        render: (locale) =>
          renderWithIntl(
            locale,
            React.createElement(DemoLoginView, { locale, initialViewer: volViewer })
          ),
        roExpected: 'Comutator de conturi',
        enExpected: 'Live Account Switcher',
      },
      {
        name: 'VolunteerDashboard',
        render: (locale) =>
          renderWithIntl(
            locale,
            React.createElement(VolunteerDashboard, {
              locale,
              initialViewer: volViewer,
              initialExpenses: [makeVolunteerExpense()],
              skipInitialFetch: true,
            })
          ),
        roExpected: roCatalog.volunteer.dashboard.title,
        enExpected: enCatalog.volunteer.dashboard.title,
      },
      {
        name: 'ExpenseFormView',
        render: (locale) =>
          renderWithIntl(
            locale,
            React.createElement(ExpenseFormView, {
              locale,
              initialViewer: volViewer,
              initialExpense: null,
              skipInitialFetch: true,
            })
          ),
        roExpected: roCatalog.volunteer.form.newTitle,
        enExpected: enCatalog.volunteer.form.newTitle,
      },
      {
        name: 'CoordinatorInboxView',
        render: (locale) =>
          renderWithIntl(
            locale,
            React.createElement(CoordinatorInboxView, {
              locale,
              initialViewer: coordViewer,
              initialExpenses: [makeExpense()],
            })
          ),
        roExpected: 'Listă Coordonator Filială',
        enExpected: 'Branch Coordinator Inbox',
      },
      {
        name: 'FinanceWorkspaceView',
        render: (locale) =>
          renderWithIntl(
            locale,
            React.createElement(FinanceWorkspaceView, {
              locale,
              initialViewer: finViewer,
              initialExpenses: [makeExpense({ status: 'APPROVED', iban: FULL_DEMO_IBAN })],
            })
          ),
        roExpected: 'Consolă Financiar',
        enExpected: 'Finance Console',
      },
      {
        name: 'ExpenseDetailView',
        render: (locale) =>
          renderWithIntl(
            locale,
            React.createElement(ExpenseDetailView, {
              locale,
              expenseId: 'exp-g010-1',
              initialViewer: coordViewer,
              initialExpense: makeExpense(),
              initialDocuments: [],
            })
          ),
        roExpected: 'Stadiu și traseu de aprobare',
        enExpected: 'Approval status &amp; timeline',
      },
      {
        name: 'AdminOversightView',
        render: (locale) =>
          renderWithIntl(
            locale,
            React.createElement(AdminOversightView, {
              locale,
              initialViewer: adminViewer,
              initialExpenses: [makeExpense({ iban: FULL_DEMO_IBAN })],
            })
          ),
        roExpected: 'Administrare — Supraveghere globală',
        enExpected: 'Admin — Global Oversight',
      },
    ];

    for (const screen of screens) {
      const roHtml = screen.render('ro');
      const enHtml = screen.render('en');
      expect(roHtml).toContain(screen.roExpected);
      expect(enHtml).toContain(screen.enExpected);
      assertAccessibleFormMarkup(roHtml, `${screen.name} (ro)`);
      assertAccessibleFormMarkup(enHtml, `${screen.name} (en)`);
    }
  });

  it('enforces E07/AC-4 privacy across all non-finance views and verifies 360px overflow & focus CSS guards', () => {
    const expWithIban = makeExpense({ iban: FULL_DEMO_IBAN });

    const volHtml = renderWithIntl(
      'ro',
      React.createElement(VolunteerDashboard, {
        locale: 'ro',
        initialViewer: volViewer,
        initialExpenses: [
          { ...makeVolunteerExpense(), iban: FULL_DEMO_IBAN } as unknown as VolunteerExpenseDto,
        ],
        skipInitialFetch: true,
      })
    );
    const coordHtml = renderWithIntl(
      'ro',
      React.createElement(CoordinatorInboxView, {
        locale: 'ro',
        initialViewer: coordViewer,
        initialExpenses: [expWithIban],
      })
    );
    const coordDetailHtml = renderWithIntl(
      'ro',
      React.createElement(ExpenseDetailView, {
        locale: 'ro',
        expenseId: expWithIban.id,
        initialViewer: coordViewer,
        initialExpense: expWithIban,
        initialDocuments: [],
      })
    );

    const adminHtml = renderWithIntl(
      'ro',
      React.createElement(AdminOversightView, {
        locale: 'ro',
        initialViewer: adminViewer,
        initialExpenses: [expWithIban],
      })
    );
    const adminFinanceHtml = renderWithIntl(
      'ro',
      React.createElement(FinanceWorkspaceView, {
        locale: 'ro',
        initialViewer: adminViewer,
        initialExpenses: [makeExpense({ status: 'APPROVED', iban: FULL_DEMO_IBAN })],
      })
    );

    expect(volHtml).not.toContain(FULL_DEMO_IBAN);
    expect(coordHtml).not.toContain(FULL_DEMO_IBAN);
    expect(coordDetailHtml).not.toContain(FULL_DEMO_IBAN);
    expect(adminHtml).not.toContain(FULL_DEMO_IBAN);
    expect(adminFinanceHtml).not.toContain(FULL_DEMO_IBAN);
    expect(adminFinanceHtml).toContain('Mod supraveghere (doar consultare)');

    // Verify role-gated top-bar navigation across both AppShell and StaffShell
    expect(volHtml).toContain('/ro/volunteer');
    expect(volHtml).not.toContain('href="/ro/finance"');
    expect(volHtml).not.toContain('href="/ro/admin"');
    expect(coordHtml).toContain('/ro/coordinator');
    expect(coordHtml).not.toContain('href="/ro/finance"');
    expect(adminHtml).toContain('/ro/admin');
    expect(adminHtml).not.toContain('id="rospin-quick-role-select"');

    // Quick role switcher lives exclusively on /demo_acc (DemoLoginView)
    const demoAccHtml = renderWithIntl(
      'ro',
      React.createElement(DemoLoginView, { locale: 'ro', initialViewer: volViewer })
    );
    expect(demoAccHtml).toContain('id="demo-acc-role-select"');

    // Verify 360px overflow protection & keyboard focus styles in global + shell CSS
    for (const cssRel of [
      'src/app/globals.css',
      'src/components/shared/rospin-shell.css',
      'src/components/expense-detail/staff-shell.css',
    ]) {
      const css = readFileSync(resolve(process.cwd(), cssRel), 'utf8');
      expect(css, `${cssRel} missing overflow-x: clip`).toContain('overflow-x: clip');
      expect(css, `${cssRel} missing focus-visible ring`).toContain(':focus-visible');
    }
  });
});
