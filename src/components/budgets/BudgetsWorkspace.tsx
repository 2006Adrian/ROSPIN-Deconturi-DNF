'use client';

import { useId, useState } from 'react';
import {
  getVolunteerMessages,
  type BranchCode,
  type SupportedLocale,
  type ViewerSessionDto,
} from '@/lib/client';
import {
  budgetListUrl,
  defaultBudgetsApiClient,
  type BudgetList,
  type BudgetProject,
} from '@/lib/client/budgets-api';
import { budgetMessages } from '@/lib/client/budgets-i18n';
import type { BudgetDto } from '@/shared/dto/budget-dto';
import { LoadState, PageButtons } from '@/components/operations/ExpenseReadPanels';
import { useOperationsRead } from '@/components/operations/useOperationsRead';
import { AllocationDialog } from './AllocationDialog';
import { formatPeriod, manageableBudgetBranches, viewableBudgetBranches } from './budget-domain';
import { BudgetFigures } from './BudgetFigures';
import { BudgetLedger } from './BudgetLedger';
import { ProjectRollup } from './ProjectRollup';
import { ViewerPage } from './ViewerPage';
import styles from './Budgets.module.css';

const NO_FILTERS = { projectCode: '', branch: '', date: '' };

function BudgetCard({
  budget,
  locale,
  onEdit,
}: {
  readonly budget: BudgetDto;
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
        {t.allocations.period}: {formatPeriod(budget, locale)} · {t.version} {budget.version}
      </p>
      <BudgetFigures balance={budget.balance} locale={locale} />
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
  branches,
  locale,
  onEdit,
}: {
  readonly data: BudgetList;
  readonly viewer: ViewerSessionDto;
  /** The branches covered by the current filter. */
  readonly branches: readonly BranchCode[];
  readonly locale: SupportedLocale;
  readonly onEdit: (budget: BudgetDto) => void;
}) {
  const t = budgetMessages(locale);
  const manageable = manageableBudgetBranches(viewer);
  // With one branch and one allocation the total would only repeat the card below it.
  const rollups = (data.consolidated ?? []).filter(
    ({ balance, budgetCount }) => balance === null || budgetCount > 1 || branches.length > 1
  );
  if (!rollups.length && !data.budgets.length) return <p>{t.empty}</p>;
  return (
    <>
      {rollups.length ? (
        <section className={styles.stack}>
          <h2 className="rospin-h2">{t.rollup.title}</h2>
          <p className="rospin-help">{t.rollup.help}</p>
          {rollups.map((summary) => (
            <ProjectRollup
              key={summary.projectCode}
              summary={summary}
              branches={branches}
              locale={locale}
            />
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
  const [page, setPage] = useState(1);
  const [version, setVersion] = useState(0);
  const [dialog, setDialog] = useState<'create' | BudgetDto | null>(null);
  const [saved, setSaved] = useState(false);
  const catalog = useOperationsRead<{ projects: readonly BudgetProject[] }>(
    allowed ? '/api/projects' : null
  );
  const { result, retry } = useOperationsRead<BudgetList>(
    allowed ? budgetListUrl(filters, page) : null,
    version
  );
  if (!allowed) return <p className="rospin-alert rospin-alert-info">{t.noAccess}</p>;

  const projects = catalog.result?.data?.projects ?? [];
  const setFilter = (key: keyof typeof NO_FILTERS) => (value: string) => {
    setFilters((previous) => ({ ...previous, [key]: value }));
    setPage(1);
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
              value={filters.projectCode}
              onChange={(event) => setFilter('projectCode')(event.target.value)}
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
          <div className="rospin-field">
            <label className="rospin-label" htmlFor={`${id}-date`}>
              {t.filters.date}
            </label>
            <input
              id={`${id}-date`}
              type="date"
              className="rospin-input"
              value={filters.date}
              onChange={(event) => setFilter('date')(event.target.value)}
            />
          </div>
        </div>
        <button
          type="button"
          className="rospin-btn rospin-btn-secondary"
          onClick={() => {
            setFilters(NO_FILTERS);
            setPage(1);
          }}
        >
          {t.filters.reset}
        </button>
      </section>
      {saved ? (
        <p role="status" className="rospin-alert rospin-alert-success">
          {t.form.saved}
        </p>
      ) : null}
      {result?.data ? (
        <>
          <BudgetResults
            data={result.data}
            viewer={viewer}
            branches={viewable.filter((branch) => !filters.branch || branch === filters.branch)}
            locale={locale}
            onEdit={(budget) => {
              setSaved(false);
              setDialog(budget);
            }}
          />
          {result.data.total > result.data.pageSize ? (
            <PageButtons {...result.data} onPage={setPage} locale={locale} />
          ) : null}
        </>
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

const clearCache = () => defaultBudgetsApiClient.clearClientCache();

export function BudgetsWorkspace({ locale }: { readonly locale: SupportedLocale }) {
  const { title, subtitle, noSession } = budgetMessages(locale);
  return (
    <ViewerPage {...{ locale, title, subtitle, noSession, clearCache }} path="/budgets">
      {(viewer) => <BudgetDashboard viewer={viewer} locale={locale} />}
    </ViewerPage>
  );
}
