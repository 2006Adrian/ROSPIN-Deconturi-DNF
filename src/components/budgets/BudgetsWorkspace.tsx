'use client';

import { useEffect, useId, useState } from 'react';
import {
  defaultVolunteerApiClient,
  getVolunteerMessages,
  type SupportedLocale,
  type ViewerSessionDto,
} from '@/lib/client';
import {
  budgetListUrl,
  defaultBudgetsApiClient,
  type BudgetList,
  type BudgetProject,
  type BudgetSummary,
} from '@/lib/client/budgets-api';
import { budgetMessages } from '@/lib/client/budgets-i18n';
import { LoadState } from '@/components/operations/ExpenseReadPanels';
import { useOperationsRead } from '@/components/operations/useOperationsRead';
import { AppShell } from '@/components/shared/AppShell';
import { AllocationDialog } from './AllocationDialog';
import { formatDay, manageableBudgetBranches, viewableBudgetBranches } from './budget-domain';
import { BudgetFigures } from './BudgetFigures';
import { BudgetLedger } from './BudgetLedger';
import { ProjectRollup } from './ProjectRollup';
import styles from './Budgets.module.css';

const NO_FILTERS = { project: '', branch: '', from: '', to: '' };

function BudgetCard({
  budget,
  locale,
  onEdit,
}: {
  readonly budget: BudgetSummary;
  readonly locale: SupportedLocale;
  readonly onEdit?: () => void;
}) {
  const t = budgetMessages(locale);
  const { branches } = getVolunteerMessages(locale);
  const [ledgerOpen, setLedgerOpen] = useState(false);
  const name = `${budget.projectName} · ${branches[budget.branch]}`;
  return (
    <article className={`rospin-card ${styles.stack}`}>
      <h3 className="rospin-h3">{name}</h3>
      <p className="rospin-help">
        {t.allocations.period}: {formatDay(budget.periodStart, locale)} –{' '}
        {formatDay(budget.periodEnd, locale)} · {t.version} {budget.version}
      </p>
      <BudgetFigures totals={budget} locale={locale} />
      <div className="rospin-row-actions">
        {onEdit ? (
          <button
            type="button"
            className="rospin-btn rospin-btn-secondary"
            aria-label={`${t.allocations.edit}: ${name}`}
            onClick={onEdit}
          >
            {t.allocations.edit}
          </button>
        ) : null}
        <button
          type="button"
          className="rospin-btn rospin-btn-secondary"
          aria-expanded={ledgerOpen}
          aria-label={`${ledgerOpen ? t.allocations.hideLedger : t.allocations.showLedger}: ${name}`}
          onClick={() => setLedgerOpen((open) => !open)}
        >
          {ledgerOpen ? t.allocations.hideLedger : t.allocations.showLedger}
        </button>
      </div>
      {/* A new version means new figures, so the open history is read again. */}
      {ledgerOpen ? (
        <BudgetLedger key={budget.version} budgetId={budget.id} locale={locale} />
      ) : null}
    </article>
  );
}

export function BudgetResults({
  data,
  viewer,
  locale,
  onEdit,
}: {
  readonly data: BudgetList;
  readonly viewer: ViewerSessionDto;
  readonly locale: SupportedLocale;
  readonly onEdit: (budget: BudgetSummary) => void;
}) {
  const t = budgetMessages(locale);
  const manageable = manageableBudgetBranches(viewer);
  // With a single configured branch the total would only repeat the allocation below it.
  const rollups = data.projects.filter(
    ({ totals, branches }) => totals === null || branches.length > 1
  );
  if (!rollups.length && !data.budgets.length) return <p>{t.empty}</p>;
  return (
    <>
      {rollups.length ? (
        <section className={styles.stack}>
          <h2 className="rospin-h2">{t.rollup.title}</h2>
          <p className="rospin-help">{t.rollup.help}</p>
          {rollups.map((project) => (
            <ProjectRollup key={project.projectCode} project={project} locale={locale} />
          ))}
        </section>
      ) : null}
      {data.budgets.length ? (
        <section className={styles.stack}>
          <h2 className="rospin-h2">{t.allocations.title}</h2>
          {data.budgets.map((budget) => (
            <BudgetCard
              key={budget.id}
              budget={budget}
              locale={locale}
              {...(manageable.includes(budget.branch) ? { onEdit: () => onEdit(budget) } : {})}
            />
          ))}
        </section>
      ) : null}
    </>
  );
}

export function BudgetDashboard({
  viewer,
  locale,
}: {
  readonly viewer: ViewerSessionDto;
  readonly locale: SupportedLocale;
}) {
  const t = budgetMessages(locale);
  const { branches: branchNames } = getVolunteerMessages(locale);
  const id = useId();
  const viewable = viewableBudgetBranches(viewer);
  const manageable = manageableBudgetBranches(viewer);
  const allowed = viewable.length > 0;
  const [filters, setFilters] = useState(NO_FILTERS);
  const [version, setVersion] = useState(0);
  const [dialog, setDialog] = useState<'create' | BudgetSummary | null>(null);
  const [saved, setSaved] = useState(false);
  const invalidPeriod = Boolean(filters.from && filters.to && filters.from > filters.to);
  const catalog = useOperationsRead<{ projects: readonly BudgetProject[] }>(
    allowed ? '/api/projects' : null
  );
  const { result, retry } = useOperationsRead<BudgetList>(
    allowed && !invalidPeriod ? budgetListUrl(filters) : null,
    version
  );
  if (!allowed) return <p className="rospin-alert rospin-alert-info">{t.noAccess}</p>;

  const projects = catalog.result?.data?.projects ?? [];
  const setFilter = (key: keyof typeof NO_FILTERS) => (value: string) => {
    setFilters((previous) => ({ ...previous, [key]: value }));
    setSaved(false);
  };
  const reload = () => {
    setDialog(null);
    setVersion((previous) => previous + 1);
  };

  return (
    <div className={styles.stack}>
      <p className="rospin-alert rospin-alert-info">
        {t.warnOnly}
        {manageable.length ? '' : ` ${t.readOnly}`}
      </p>
      {manageable.length ? (
        <div>
          <button
            type="button"
            className="rospin-btn rospin-btn-primary"
            onClick={() => {
              setSaved(false);
              setDialog('create');
            }}
          >
            {t.allocations.create}
          </button>
        </div>
      ) : null}
      <section className="rospin-card" aria-labelledby={`${id}-filters`}>
        <h2 id={`${id}-filters`} className="rospin-h2">
          {t.filters.title}
        </h2>
        <div className={styles.filters}>
          <div className="rospin-field">
            <label className="rospin-label" htmlFor={`${id}-project`}>
              {t.filters.project}
            </label>
            <select
              id={`${id}-project`}
              className="rospin-select"
              value={filters.project}
              onChange={(event) => setFilter('project')(event.target.value)}
            >
              <option value="">{t.filters.allProjects}</option>
              {projects.map((project) => (
                <option key={project.code} value={project.code}>
                  {project.name}
                </option>
              ))}
            </select>
          </div>
          <div className="rospin-field">
            <label className="rospin-label" htmlFor={`${id}-branch`}>
              {t.filters.branch}
            </label>
            <select
              id={`${id}-branch`}
              className="rospin-select"
              value={filters.branch}
              onChange={(event) => setFilter('branch')(event.target.value)}
            >
              <option value="">{t.filters.allBranches}</option>
              {viewable.map((branch) => (
                <option key={branch} value={branch}>
                  {branchNames[branch]}
                </option>
              ))}
            </select>
          </div>
          {(['from', 'to'] as const).map((key) => (
            <div key={key} className="rospin-field">
              <label className="rospin-label" htmlFor={`${id}-${key}`}>
                {t.filters[key]}
              </label>
              <input
                id={`${id}-${key}`}
                type="date"
                className="rospin-input"
                value={filters[key]}
                aria-invalid={invalidPeriod}
                aria-describedby={invalidPeriod ? `${id}-period-error` : undefined}
                onChange={(event) => setFilter(key)(event.target.value)}
              />
            </div>
          ))}
        </div>
        {invalidPeriod ? (
          <p id={`${id}-period-error`} role="alert" className="rospin-field-error">
            {t.filters.invalidPeriod}
          </p>
        ) : null}
        <button
          type="button"
          className="rospin-btn rospin-btn-secondary"
          onClick={() => setFilters(NO_FILTERS)}
        >
          {t.filters.reset}
        </button>
      </section>
      {saved ? (
        <p role="status" className="rospin-alert rospin-alert-success">
          {t.form.saved}
        </p>
      ) : null}
      {invalidPeriod ? null : result?.data ? (
        <BudgetResults data={result.data} viewer={viewer} locale={locale} onEdit={setDialog} />
      ) : (
        <LoadState error={result?.error} retry={retry} locale={locale} />
      )}
      {dialog ? (
        <AllocationDialog
          locale={locale}
          {...(dialog === 'create' ? {} : { budget: dialog })}
          projects={projects}
          branches={manageable}
          onClose={() => setDialog(null)}
          onReload={reload}
          onSaved={() => {
            setSaved(true);
            reload();
          }}
        />
      ) : null}
    </div>
  );
}

export function BudgetsWorkspace({ locale }: { readonly locale: SupportedLocale }) {
  const t = budgetMessages(locale);
  const [viewer, setViewer] = useState<ViewerSessionDto | null | undefined>();
  const [error, setError] = useState<true>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void defaultVolunteerApiClient.getSession().then(
      (value) => {
        if (!active) return;
        setViewer(value);
        setError(undefined);
      },
      () => {
        if (active) setError(true);
      }
    );
    return () => {
      active = false;
    };
  }, [attempt]);
  return (
    <AppShell
      locale={locale}
      activePath="expense-detail"
      currentPathSuffix="/budgets"
      viewer={viewer ?? null}
      onSignedOut={() => defaultBudgetsApiClient.clearClientCache()}
    >
      <div className="rospin-page-header">
        <div>
          <h1 className="rospin-h1">{t.title}</h1>
          <p className="rospin-subtitle">{t.subtitle}</p>
        </div>
      </div>
      {viewer ? (
        <BudgetDashboard key={viewer.id} viewer={viewer} locale={locale} />
      ) : viewer === null ? (
        <p>{t.noSession}</p>
      ) : (
        <LoadState
          locale={locale}
          error={error}
          retry={() => setAttempt((previous) => previous + 1)}
        />
      )}
    </AppShell>
  );
}
