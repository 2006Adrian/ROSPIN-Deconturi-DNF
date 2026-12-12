'use client';

import { useState } from 'react';
import { useOperationsSettings } from '@/components/operations/OperationsSettings';
import { operationsMessages } from '@/lib/client/operations';
import { getG0DemoProjects } from '@/shared/contracts/projects';
import { buildCsvExportUrl, getDefaultExportMonth } from '@/components/expense-detail/staff-domain';
import { getStaffMessages, type StaffLocale } from '@/components/expense-detail/staff-i18n';

export interface CsvExportCardProps {
  readonly locale: StaffLocale;
  readonly defaultMonth?: string;
}

export function CsvExportCard({ locale, defaultMonth }: CsvExportCardProps) {
  const t = getStaffMessages(locale);
  const { xlsx } = useOperationsSettings();
  const projects = getG0DemoProjects();
  const [project, setProject] = useState<string>('');
  const [month, setMonth] = useState<string>(defaultMonth ?? getDefaultExportMonth());

  const exportUrl = buildCsvExportUrl({ project, month });
  const isMonthValid = /^\d{4}-\d{2}$/.test(month.trim());

  return (
    <aside className="staff-card" aria-labelledby="csv-export-heading">
      <h2 id="csv-export-heading" className="staff-card-title">
        {t.finance.csvTitle}
      </h2>
      <p className="staff-subtitle" style={{ fontSize: '0.82rem', marginBottom: '0.9rem' }}>
        {t.finance.csvSubtitle}
      </p>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
        <div className="staff-field">
          <label htmlFor="csv-project-select" className="staff-label">
            {t.common.projectLabel}
          </label>
          <select
            id="csv-project-select"
            className="staff-select"
            value={project}
            onChange={(e) => setProject(e.target.value)}
          >
            <option value="">{t.common.allProjects}</option>
            {projects.map((p) => (
              <option key={p.code} value={p.code}>
                {locale === 'en' ? p.nameEn : p.nameRo}
              </option>
            ))}
          </select>
        </div>

        <div className="staff-field">
          <label htmlFor="csv-month-input" className="staff-label">
            {t.finance.csvMonthLabel}
          </label>
          <input
            id="csv-month-input"
            type="month"
            className="staff-input staff-mono"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            required
          />
        </div>

        {isMonthValid ? (
          <a href={exportUrl} className="staff-btn staff-btn--primary" download>
            {t.finance.csvDownloadBtn}
          </a>
        ) : (
          <button type="button" className="staff-btn staff-btn--primary" disabled>
            {t.finance.csvDownloadBtn}
          </button>
        )}

        {xlsx &&
          (isMonthValid ? (
            <a href={`${exportUrl}&format=xlsx`} className="staff-btn" download>
              {operationsMessages(locale).xlsx}
            </a>
          ) : (
            <button type="button" className="staff-btn" disabled>
              {operationsMessages(locale).xlsx}
            </button>
          ))}
        <p style={{ fontSize: '0.76rem', color: 'var(--staff-text-muted)', margin: 0 }}>
          {t.finance.csvNote}
        </p>
      </div>
    </aside>
  );
}
