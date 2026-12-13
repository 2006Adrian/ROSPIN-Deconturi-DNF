import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { hasExpenseWorkspace } from '@/components/shared/UnifiedTopBar';
import { AttachmentUploader } from '@/components/volunteer/AttachmentUploader';
import { DemoLoginView } from '@/components/volunteer/DemoLoginView';
import { ExpenseFormView } from '@/components/volunteer/ExpenseFormView';
import { ProductLoginView } from '@/components/volunteer/ProductLoginView';
import { VolunteerDashboard } from '@/components/volunteer/VolunteerDashboard';
import type { ViewerSessionDto, VolunteerExpenseDto } from '@/lib/client';

// Vitest runs without @vitejs/plugin-react (classic JSX transform in esbuild); expose React globally for SSR assertions.
(globalThis as unknown as { React: typeof React }).React = React;

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

function walkFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry)) {
      results.push(full);
    }
  }
  return results;
}

const SINGLE_BRANCH_VOLUNTEER: ViewerSessionDto = {
  id: 'seed-user-voluntar-cluj',
  email: 'voluntar.cluj@example.com',
  name: 'Demo Voluntar Cluj',
  branch: 'CLUJ_NAPOCA',
  roles: [{ role: 'VOLUNTAR', branch: 'CLUJ_NAPOCA' }],
  roleNames: ['VOLUNTAR'],
  volunteerBranches: {
    allowedBranches: ['CLUJ_NAPOCA'],
    autoAssignedBranch: 'CLUJ_NAPOCA',
    requiresSelection: false,
  },
};

const MULTI_BRANCH_VOLUNTEER: ViewerSessionDto = {
  id: 'seed-user-voluntar-multi',
  email: 'voluntar.multi@example.com',
  name: 'Demo Voluntar Multi-Filială (E15)',
  branch: null,
  roles: [
    { role: 'VOLUNTAR', branch: 'CLUJ_NAPOCA' },
    { role: 'VOLUNTAR', branch: 'TIMISOARA' },
  ],
  roleNames: ['VOLUNTAR'],
  volunteerBranches: {
    allowedBranches: ['CLUJ_NAPOCA', 'TIMISOARA'],
    autoAssignedBranch: null,
    requiresSelection: true,
  },
};

const REJECTED_EXPENSE_DTO: VolunteerExpenseDto = {
  id: 'exp-rejected-1',
  authorId: 'seed-user-voluntar-cluj',
  project: 'ROSDC',
  branch: 'CLUJ_NAPOCA',
  status: 'REJECTED',
  ibanMasked: 'RO00 **** 1234',
  hasIban: true,
  totalMinor: 15000,
  version: 2,
  expenseContentVersion: 1,
  rejectionReason: 'Bonul 2 este neclar; vă rugăm să reîncărcați o fotografie lizibilă.',
  submittedAt: '2026-12-10T12:00:00.000Z',
  approvedAt: null,
  verifiedAt: null,
  paidAt: null,
  createdAt: '2026-12-10T10:00:00.000Z',
  updatedAt: '2026-12-11T09:00:00.000Z',
  lines: [
    {
      id: 'line-1',
      expenseId: 'exp-rejected-1',
      date: '2026-12-10',
      supplier: 'Papetărie Demo SRL',
      documentType: 'FISCAL_RECEIPT',
      documentNumber: 'BF-001',
      amountMinor: 4550,
      createdAt: '2026-12-10T10:00:00.000Z',
      updatedAt: '2026-12-10T10:00:00.000Z',
      attachments: [],
    },
    {
      id: 'line-2',
      expenseId: 'exp-rejected-1',
      date: '2026-12-10',
      supplier: 'Transport Demo SA',
      documentType: 'INVOICE',
      documentNumber: 'FAC-104',
      amountMinor: 10450,
      createdAt: '2026-12-10T10:00:00.000Z',
      updatedAt: '2026-12-10T10:00:00.000Z',
      attachments: [],
    },
  ],
};

describe('G0-08 Privacy, Hygiene & Ownership Static Guards', () => {
  it('contains ZERO Prisma imports and ZERO localStorage/sessionStorage writes across #13 UI/client files', () => {
    const dirs = [
      join(process.cwd(), 'src/lib/client'),
      join(process.cwd(), 'src/components/shared'),
      join(process.cwd(), 'src/components/volunteer'),
      join(process.cwd(), 'src/app/[locale]/login'),
      join(process.cwd(), 'src/app/[locale]/volunteer'),
    ];

    for (const dir of dirs) {
      for (const filePath of walkFiles(dir)) {
        const content = stripComments(readFileSync(filePath, 'utf8'));
        expect(content, `Prisma import found in ${filePath}`).not.toMatch(
          /from\s+['"]@prisma\/client['"]|@\/infrastructure\/db\/prisma/
        );
        expect(content, `localStorage/sessionStorage access found in ${filePath}`).not.toMatch(
          /\blocalStorage\b|\bsessionStorage\b/
        );
      }
    }
  });
});

describe('G0-08 SSR HTML Privacy, E01, E04, E07, E15 & Accessibility Verification', () => {
  it('renders E04 minor badges (15yo synthetic consent & 17yo), role group filters, active user highlight, and AC-3 dual-role user on Login screen', () => {
    const html = renderToStaticMarkup(
      React.createElement(DemoLoginView, { locale: 'ro', initialViewer: SINGLE_BRANCH_VOLUNTEER })
    );
    expect(html).toContain('Minor 15 ani · Acord parental');
    expect(html).toContain('Minor 17 ani');
    expect(html).toContain('Rol dublu Voluntar + Coordonator');
    expect(html).toContain('voluntar.cluj@example.com');
    expect(html).toContain('Toți utilizatorii (16)');
    expect(html).toContain('rospin-card-active');
    expect(html).toContain('Activ acum');
  });

  it('renders Volunteer Dashboard KPIs, status counts, masked IBAN, server total (150,00 RON), rejection reason, and ZERO full IBAN', () => {
    const html = renderToStaticMarkup(
      React.createElement(VolunteerDashboard, {
        locale: 'ro',
        initialViewer: SINGLE_BRANCH_VOLUNTEER,
        initialExpenses: [REJECTED_EXPENSE_DTO],
        skipInitialFetch: true,
      })
    );
    expect(html).toContain('data-testid="dashboard-kpis"');
    expect(html).toContain('Toate (1)');
    expect(html).toContain('RO00 **** 1234');
    expect(html).toContain('150,00 RON');
    expect(html).toContain('Bonul 2 este neclar');
    expect(html).not.toContain('RO00TEST0000000000001234');
  });

  it('renders E01 upload checkbox UNCHECKED by default and displays official ROSPIN legal name and CIF/CUI 45667935', () => {
    const html = renderToStaticMarkup(
      React.createElement(AttachmentUploader, {
        locale: 'ro',
        expenseId: 'exp-1',
        lineId: 'line-1',
        expenseVersion: 1,
        attachments: [],
        editable: true,
        onChanged: () => undefined,
      })
    );
    // Unchecked by default -> no `checked=""` on either checkbox
    expect(html).not.toMatch(/type="checkbox"[^>]*checked/);
    expect(html).toContain('Neclasificat (necesită verificare)');
    expect(html).toContain('Asociația Romanian Space Initiative');
    expect(html).toContain('CIF / CUI:');
    expect(html).toContain('45667935');
    expect(html).not.toContain('ref. #38');
    expect(html).not.toContain('Asociația ROSPIN');
  });

  it('renders E15 auto-assigned branch badge for single-branch volunteer vs branch <select> for multi-branch volunteer', () => {
    const singleHtml = renderToStaticMarkup(
      React.createElement(ExpenseFormView, {
        locale: 'ro',
        initialViewer: SINGLE_BRANCH_VOLUNTEER,
        initialExpense: null,
        skipInitialFetch: true,
      })
    );
    expect(singleHtml).toContain('data-testid="auto-assigned-branch"');
    expect(singleHtml).toContain('Cluj-Napoca');
    expect(singleHtml).not.toContain('id="expense-branch"');

    const multiHtml = renderToStaticMarkup(
      React.createElement(ExpenseFormView, {
        locale: 'ro',
        initialViewer: MULTI_BRANCH_VOLUNTEER,
        initialExpense: null,
        skipInitialFetch: true,
      })
    );
    expect(multiHtml).toContain('id="expense-branch"');
    expect(multiHtml).toContain('value="CLUJ_NAPOCA"');
    expect(multiHtml).toContain('value="TIMISOARA"');
    expect(multiHtml).not.toContain('value="BUCURESTI"');
  });

  it('renders REJECTED expense with rejection banner, masked IBAN only, resubmit CTA, and bound labels on every input/select', () => {
    const html = renderToStaticMarkup(
      React.createElement(ExpenseFormView, {
        locale: 'ro',
        expenseId: REJECTED_EXPENSE_DTO.id,
        initialViewer: SINGLE_BRANCH_VOLUNTEER,
        initialExpense: REJECTED_EXPENSE_DTO,
        skipInitialFetch: true,
      })
    );

    expect(html).toContain('data-testid="rejected-banner"');
    expect(html).toContain('Bonul 2 este neclar');
    expect(html).toContain('Retrimite spre aprobare');
    expect(html).toContain('RO00 **** 1234');
    expect(html).toContain('150,00 RON');
    expect(html).not.toContain('RO00TEST0000000000001234');

    // Every <input id="..."> and <select id="..."> must have a matching <label for="...">
    const controlIds = Array.from(html.matchAll(/<(?:input|select)[^>]*\sid="([^"]+)"/g)).map(
      (m) => m[1]
    );
    expect(controlIds.length).toBeGreaterThan(0);
    for (const id of controlIds) {
      expect(html, `Missing <label for="${id}">`).toContain(`for="${id}"`);
    }
  });

  it('renders read-only PAID expense with workflow timeline, English localization, masked IBAN only, and zero full IBAN', () => {
    const paidExpense: VolunteerExpenseDto = {
      ...REJECTED_EXPENSE_DTO,
      id: 'exp-paid-1',
      status: 'PAID',
      rejectionReason: null,
      submittedAt: '2026-12-10T10:00:00.000Z',
      approvedAt: '2026-12-10T12:00:00.000Z',
      verifiedAt: '2026-12-11T09:00:00.000Z',
      paidAt: '2026-12-11T15:00:00.000Z',
    };
    const html = renderToStaticMarkup(
      React.createElement(ExpenseFormView, {
        locale: 'en',
        expenseId: paidExpense.id,
        initialViewer: SINGLE_BRANCH_VOLUNTEER,
        initialExpense: paidExpense,
        skipInitialFetch: true,
      })
    );
    expect(html).toContain('data-testid="workflow-timeline"');
    expect(html).toContain('Approval progress');
    expect(html).toContain('2026-12-11');
    expect(html).toContain('150.00 RON');
    expect(html).toContain('RO00 **** 1234');
    expect(html).not.toContain('RO00TEST0000000000001234');
    expect(html).not.toContain('Submit expense for approval');
  });

  it('displays E01 classification readiness in checklist and keeps Submit disabled for UNCLASSIFIED attachments', () => {
    const unclassifiedDraft: VolunteerExpenseDto = {
      ...REJECTED_EXPENSE_DTO,
      id: 'exp-unclassified-draft',
      status: 'DRAFT',
      rejectionReason: null,
      lines: [
        {
          ...REJECTED_EXPENSE_DTO.lines![0]!,
          attachments: [
            {
              id: 'att-unclass',
              expenseLineId: 'line-1',
              originalName: 'bon-neclasificat.png',
              mimeType: 'image/png',
              sizeBytes: 1024,
              sensitivityStatus: 'UNCLASSIFIED',
              classificationSource: 'UPLOADER_ATTESTATION',
              classifiedAt: null,
              hasVerifiedRedaction: false,
              createdAt: '2026-12-10T10:05:00.000Z',
              downloadUrl: '/api/attachments/att-unclass',
            },
          ],
        },
      ],
    };

    const blockedHtml = renderToStaticMarkup(
      React.createElement(ExpenseFormView, {
        locale: 'ro',
        expenseId: unclassifiedDraft.id,
        initialViewer: SINGLE_BRANCH_VOLUNTEER,
        initialExpense: unclassifiedDraft,
        skipInitialFetch: true,
      })
    );
    expect(blockedHtml).toContain(
      'Toate documentele sunt atestate Standard sau au o copie redactată verificată'
    );
    expect(blockedHtml).toMatch(/disabled=""[^>]*>Depune decontul spre aprobare</);

    const standardDraft: VolunteerExpenseDto = {
      ...unclassifiedDraft,
      lines: [
        {
          ...unclassifiedDraft.lines![0]!,
          attachments: [
            {
              ...unclassifiedDraft.lines![0]!.attachments![0]!,
              sensitivityStatus: 'STANDARD',
            },
          ],
        },
      ],
    };
    const readyHtml = renderToStaticMarkup(
      React.createElement(ExpenseFormView, {
        locale: 'ro',
        expenseId: standardDraft.id,
        initialViewer: SINGLE_BRANCH_VOLUNTEER,
        initialExpense: standardDraft,
        skipInitialFetch: true,
      })
    );
    expect(readyHtml).not.toMatch(/disabled=""[^>]*>Depune decontul spre aprobare</);
  });

  it('prevents non-expense roles from looping back to /login on ProductLoginView and DemoLoginView', () => {
    const nonExpenseViewer: ViewerSessionDto = {
      id: 'seed-user-resp-voluntari',
      email: 'responsabil.voluntari@example.com',
      name: 'Demo Responsabil Voluntari',
      branch: 'CLUJ_NAPOCA',
      roles: [{ role: 'RESPONSABIL_VOLUNTARI', branch: 'CLUJ_NAPOCA' }],
      roleNames: ['RESPONSABIL_VOLUNTARI'],
      volunteerBranches: {
        allowedBranches: [],
        autoAssignedBranch: null,
        requiresSelection: false,
      },
    };

    expect(hasExpenseWorkspace(nonExpenseViewer)).toBe(false);
    expect(hasExpenseWorkspace(SINGLE_BRANCH_VOLUNTEER)).toBe(true);

    const productHtml = renderToStaticMarkup(
      React.createElement(ProductLoginView, { locale: 'ro', initialViewer: nonExpenseViewer })
    );
    expect(productHtml).not.toContain('Deschide panoul meu');
    expect(productHtml).toContain('Deconectare și schimbă contul');

    const demoHtml = renderToStaticMarkup(
      React.createElement(DemoLoginView, { locale: 'ro', initialViewer: nonExpenseViewer })
    );
    expect(demoHtml).not.toContain('Mergi la panoul rolului activ');
  });
});
