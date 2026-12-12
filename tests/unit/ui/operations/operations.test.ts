import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CsvExportCard } from '@/components/finance/CsvExportCard';
import { DashboardSummary, RevisionTimeline } from '@/components/operations/ExpenseReadPanels';
import { OperationsSettings } from '@/components/operations/OperationsSettings';
import { operationsMessages } from '@/lib/client/operations';

(globalThis as unknown as { React: typeof React }).React = React;

const NOTIFICATION_TYPES = [
  'EXPENSE_SUBMITTED',
  'EXPENSE_RESUBMITTED',
  'EXPENSE_APPROVED',
  'EXPENSE_VERIFIED',
  'EXPENSE_PAID',
  'EXPENSE_REJECTED',
] as const;

const CHECKLIST_CODES = ['COMPLETE_LINES', 'ATTACHMENTS', 'TOTAL', 'REPEATED_FILES'] as const;
const CHECKLIST_LEVELS = ['INFO', 'WARNING', 'BLOCKING'] as const;

describe('G2-04 Operations UI helpers, i18n parity, and flag gating (#29)', () => {
  it('keeps RO and EN operations catalogs strictly in parity and covers every notification and checklist label', () => {
    const ro = operationsMessages('ro');
    const en = operationsMessages('en');
    expect(Object.keys(ro).sort()).toEqual(Object.keys(en).sort());

    for (const key of [...NOTIFICATION_TYPES, ...CHECKLIST_CODES, ...CHECKLIST_LEVELS]) {
      expect(ro[key].trim().length, `ro.${key}`).toBeGreaterThan(0);
      expect(en[key].trim().length, `en.${key}`).toBeGreaterThan(0);
    }
  });

  it('shows the XLSX download link only when XLSX_EXPORT_ENABLED is passed via OperationsSettings', () => {
    const g0Html = renderToStaticMarkup(
      React.createElement(CsvExportCard, { locale: 'ro', defaultMonth: '2026-12' })
    );
    expect(g0Html).not.toContain('format=xlsx');

    const SettingsProvider = OperationsSettings as React.ComponentType<{
      readonly enabled: boolean;
      readonly xlsx: boolean;
      readonly children?: React.ReactNode;
    }>;
    const g2Html = renderToStaticMarkup(
      React.createElement(
        SettingsProvider,
        { enabled: true, xlsx: true },
        React.createElement(CsvExportCard, { locale: 'en', defaultMonth: '2026-12' })
      )
    );
    expect(g2Html).toContain('/api/reports/export?month=2026-12&amp;format=xlsx');
    expect(g2Html).toContain('Download XLSX');
  });

  it('renders accessible loading landmarks for DashboardSummary and RevisionTimeline in both locales', () => {
    const summaryRo = renderToStaticMarkup(React.createElement(DashboardSummary, { locale: 'ro' }));
    expect(summaryRo).toContain('Sumar deconturi');
    expect(summaryRo).toContain('role="status"');

    const timelineEn = renderToStaticMarkup(
      React.createElement(RevisionTimeline, { expenseId: 'exp-1', locale: 'en' })
    );
    expect(timelineEn).toContain('Submitted revisions');
    expect(timelineEn).toContain('role="status"');
  });
});
