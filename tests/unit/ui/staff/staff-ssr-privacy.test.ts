import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CoordinatorInboxView } from '@/components/coordinator/CoordinatorInboxView';
import { ExpenseDetailView } from '@/components/expense-detail/ExpenseDetailView';
import type { ExpenseDocumentRegistryDto } from '@/components/expense-detail/staff-domain';
import { FinanceWorkspaceView } from '@/components/finance/FinanceWorkspaceView';
import type { ExpenseDto, ViewerSessionDto } from '@/shared/dto/expense-dto';

// Vitest uses classic JSX transform when tsconfig.json sets jsx: "preserve" for Next.js
(globalThis as unknown as { React: typeof React }).React = React;

const FULL_DEMO_IBAN = 'RO00TEST0000000000001234';
const MASKED_DEMO_IBAN = 'RO00 **** 1234';

function makeViewer(id: string, roles: ViewerSessionDto['roles']): ViewerSessionDto {
  return {
    id,
    email: `${id}@example.com`,
    name: `Demo ${id}`,
    branch: 'CLUJ_NAPOCA',
    roles,
    roleNames: Array.from(new Set(roles.map((r) => r.role))),
    volunteerBranches: {
      allowedBranches: [],
      autoAssignedBranch: null,
      requiresSelection: false,
    },
  };
}

function makeExpense(overrides: Partial<ExpenseDto> = {}): ExpenseDto {
  return {
    id: 'exp-ssr-1',
    authorId: 'user-vol-cluj',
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
        expenseId: 'exp-ssr-1',
        date: '2026-12-10',
        supplier: 'Papetărie Demo SRL',
        documentType: 'FISCAL_RECEIPT',
        documentNumber: 'BF-001',
        amountMinor: 15000,
        createdAt: '2026-12-11T09:00:00.000Z',
        updatedAt: '2026-12-11T09:00:00.000Z',
        attachments: [
          {
            id: 'att-restricted',
            expenseLineId: 'line-1',
            originalName: 'factura-sensibila.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 4096,
            sensitivityStatus: 'RESTRICTED_SENSITIVE',
            classificationSource: 'DEMO_FIXTURE',
            classifiedAt: '2026-12-11T09:30:00.000Z',
            hasVerifiedRedaction: false,
            createdAt: '2026-12-11T09:30:00.000Z',
            downloadUrl: '/api/attachments/att-restricted',
          },
        ],
      },
    ],
    ...overrides,
  };
}

function walkTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      results.push(...walkTsFiles(full));
    } else if (full.endsWith('.ts') || full.endsWith('.tsx')) {
      results.push(full);
    }
  }
  return results;
}

describe('G0-09 SSR HTML Privacy, AC-3, E01 & E05 UI Guarantees', () => {
  it('Coordinator inbox HTML renders masked IBAN ONLY, ZERO full IBAN, and disables Approve with AC-3 notice for dual-role author', () => {
    const dualAuthor = makeViewer('user-dual-cluj', [
      { role: 'VOLUNTAR', branch: 'CLUJ_NAPOCA' },
      { role: 'COORDONATOR_FILIALA', branch: 'CLUJ_NAPOCA' },
    ]);

    // Even if an expense object accidentally carries `iban`, CoordinatorInboxView MUST never render it
    const ownExpense = makeExpense({
      authorId: 'user-dual-cluj',
      iban: FULL_DEMO_IBAN,
      status: 'SUBMITTED',
    });

    const html = renderToStaticMarkup(
      React.createElement(CoordinatorInboxView, {
        locale: 'ro',
        initialViewer: dualAuthor,
        initialExpenses: [ownExpense],
      })
    );

    expect(html).toContain(MASKED_DEMO_IBAN);
    expect(html).not.toContain(FULL_DEMO_IBAN);
    expect(html).toContain('Autoaprobarea este interzisă (AC-3)');
    expect(html).toMatch(/disabled=""[^>]*>Aprobă decontul<\/button>/);
  });

  it('Coordinator ExpenseDetail HTML hides unverified RESTRICTED_SENSITIVE original URL behind E01 placeholder and leaks ZERO full IBAN', () => {
    const coord = makeViewer('user-coord-cluj', [
      { role: 'COORDONATOR_FILIALA', branch: 'CLUJ_NAPOCA' },
    ]);
    const restrictedExp = makeExpense({
      iban: FULL_DEMO_IBAN,
      status: 'SUBMITTED',
    });

    const html = renderToStaticMarkup(
      React.createElement(ExpenseDetailView, {
        locale: 'ro',
        expenseId: restrictedExp.id,
        initialViewer: coord,
        initialExpense: restrictedExp,
        initialDocuments: [],
      })
    );

    expect(html).toContain(MASKED_DEMO_IBAN);
    expect(html).not.toContain(FULL_DEMO_IBAN);
    expect(html).toContain('Document restricționat sau neclasificat (E01)');
    expect(html).not.toContain('/api/attachments/att-restricted');

    // Once Finance verifies a redacted copy for an UNCLASSIFIED document, Coordinator can approve
    // and receives ONLY the ?variant=redacted download link (zero full IBAN).
    const verifiedUnclassExp = makeExpense({
      iban: FULL_DEMO_IBAN,
      status: 'SUBMITTED',
      lines: [
        {
          ...restrictedExp.lines![0]!,
          attachments: [
            {
              ...restrictedExp.lines![0]!.attachments![0]!,
              id: 'att-unclass-verified',
              sensitivityStatus: 'UNCLASSIFIED',
              hasVerifiedRedaction: true,
              downloadUrl: '/api/attachments/att-unclass-verified',
            },
          ],
        },
      ],
    });
    const verifiedHtml = renderToStaticMarkup(
      React.createElement(ExpenseDetailView, {
        locale: 'ro',
        expenseId: verifiedUnclassExp.id,
        initialViewer: coord,
        initialExpense: verifiedUnclassExp,
        initialDocuments: [],
      })
    );
    expect(verifiedHtml).not.toContain(FULL_DEMO_IBAN);
    expect(verifiedHtml).toContain('/api/attachments/att-unclass-verified?variant=redacted');
    expect(verifiedHtml).not.toMatch(/disabled=""[^>]*>Aprobă decontul<\/button>/);
  });

  it('Finance workspace HTML renders full IBAN for scoped FINANCIAR, E05 PRE_PAYMENT/FINAL/VOIDED registry, and CSV export form', () => {
    const fin = makeViewer('user-fin-cluj', [{ role: 'FINANCIAR', branch: 'CLUJ_NAPOCA' }]);
    const approvedExp = makeExpense({
      id: 'exp-fin-1',
      status: 'APPROVED',
      iban: FULL_DEMO_IBAN,
    });
    const docs: ExpenseDocumentRegistryDto[] = [
      {
        id: 'doc-voided',
        expenseId: 'exp-fin-1',
        documentNumber: 'DEC-2026-000001',
        expenseContentVersion: 1,
        lifecycleStatus: 'VOIDED',
        createdAt: '2026-12-11T10:00:00.000Z',
        voidedAt: '2026-12-11T11:00:00.000Z',
        voidReason: 'EXPENSE_REJECTED_FROM_VERIFIED',
        revisions: [
          {
            id: 'rev-1',
            revision: 1,
            kind: 'PRE_PAYMENT',
            statusAtGeneration: 'VERIFIED',
            generatedAt: '2026-12-11T10:00:00.000Z',
          },
        ],
      },
      {
        id: 'doc-active',
        expenseId: 'exp-fin-1',
        documentNumber: 'DEC-2026-000002',
        expenseContentVersion: 2,
        lifecycleStatus: 'ACTIVE',
        createdAt: '2026-12-11T12:00:00.000Z',
        voidedAt: null,
        voidReason: null,
        revisions: [
          {
            id: 'rev-2',
            revision: 1,
            kind: 'FINAL',
            statusAtGeneration: 'PAID',
            generatedAt: '2026-12-11T12:00:00.000Z',
          },
        ],
      },
    ];

    const html = renderToStaticMarkup(
      React.createElement(FinanceWorkspaceView, {
        locale: 'ro',
        initialViewer: fin,
        initialExpenses: [approvedExp],
        initialDocumentsByExpense: { 'exp-fin-1': docs },
      })
    );

    expect(html).toContain(FULL_DEMO_IBAN);
    expect(html).toContain('DEC-2026-000001');
    expect(html).toContain('VOIDED');
    expect(html).toContain('DEC-2026-000002');
    expect(html).toContain('FINAL');
    expect(html).toContain('/api/reports/export');
  });

  it('static guard: ZERO @prisma/client imports and ZERO localStorage/sessionStorage usage across all #14 UI files', () => {
    const dirs = [
      resolve(process.cwd(), 'src/app/[locale]/coordinator'),
      resolve(process.cwd(), 'src/app/[locale]/finance'),
      resolve(process.cwd(), 'src/app/[locale]/expenses'),
      resolve(process.cwd(), 'src/components/coordinator'),
      resolve(process.cwd(), 'src/components/finance'),
      resolve(process.cwd(), 'src/components/expense-detail'),
    ];

    const files = dirs.flatMap(walkTsFiles);
    expect(files.length).toBeGreaterThanOrEqual(10);

    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      expect(source).not.toMatch(/from\s+['"]@prisma\/client['"]/);
      expect(source).not.toMatch(/\blocalStorage\s*[.[]/);
      expect(source).not.toMatch(/\bsessionStorage\s*[.[]/);
    }
  });
});
