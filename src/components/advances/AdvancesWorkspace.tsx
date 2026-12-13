'use client';

import { useId, useRef, useState, type ReactNode } from 'react';
import {
  getVolunteerMessages,
  type BranchCode,
  type SupportedLocale,
  type ViewerSessionDto,
} from '@/lib/client';
import {
  advanceListUrl,
  defaultAdvancesApiClient,
  outstandingAdvancesUrl,
  type OutstandingPage,
} from '@/lib/client/advances-api';
import { advanceMessages } from '@/lib/client/advances-i18n';
import type { AdvanceDto, OutstandingAdvanceDto } from '@/shared/dto/advance-dto';
import { viewableBudgetBranches } from '@/components/budgets/budget-domain';
import budgetStyles from '@/components/budgets/Budgets.module.css';
import { Dialog } from '@/components/budgets/Dialog';
import { ViewerPage } from '@/components/budgets/ViewerPage';
import type { Paginated } from '@/lib/client/operations';
import { LoadState, PageButtons } from '@/components/operations/ExpenseReadPanels';
import { useOperationsRead } from '@/components/operations/useOperationsRead';
import { getG0DemoProjects } from '@/shared/contracts/projects';
import { AdvanceCard, advanceName } from './AdvanceCard';
import {
  advanceTabs,
  fromAdvance,
  fromOutstanding,
  type AdvanceTab,
  type AdvanceView,
} from './advance-domain';
import { RequestForm } from './RequestForm';
import { StaffActions } from './StaffActions';

interface SectionProps {
  readonly viewer: ViewerSessionDto;
  readonly locale: SupportedLocale;
  /** Increased after every change, so the lists are read again. */
  readonly version: number;
  readonly onDone: () => void;
  readonly onReload: () => void;
}

/** Paginated cards; the parent remounts it (`key`) when the filters change. */
function AdvanceList<Row>({
  urlFor,
  toView,
  version,
  locale,
  children,
}: {
  readonly urlFor: (page: number) => string;
  /** Returns null for rows that do not belong in this list. */
  readonly toView: (row: Row) => AdvanceView | null;
  readonly version: number;
  readonly locale: SupportedLocale;
  readonly children: (advance: AdvanceView, row: Row) => ReactNode;
}) {
  const [page, setPage] = useState(1);
  const { result, retry } = useOperationsRead<
    Paginated & ({ items: readonly Row[] } | { advances: readonly Row[] })
  >(urlFor(page), version);
  if (!result?.data) return <LoadState error={result?.error} retry={retry} locale={locale} />;
  const { total, pageSize } = result.data;
  const rows = 'items' in result.data ? result.data.items : result.data.advances;
  const cards = rows.flatMap((row) => {
    const view = toView(row);
    return view ? [{ view, row }] : [];
  });
  return (
    <div className={budgetStyles.stack}>
      {cards.length ? null : <p>{advanceMessages(locale).empty}</p>}
      {cards.map(({ view, row }) => (
        <AdvanceCard key={view.id} advance={view} locale={locale}>
          {children(view, row)}
        </AdvanceCard>
      ))}
      {total > pageSize ? (
        <PageButtons {...{ page, total, pageSize, locale }} onPage={setPage} />
      ) : null}
    </div>
  );
}

function MyAdvances({ viewer, locale, version, onDone, onReload }: SectionProps) {
  const t = advanceMessages(locale);
  const [form, setForm] = useState<'new' | AdvanceDto | null>(null);
  const [busy, setBusy] = useState(false);
  // People with a staff role also receive other people's advances from both endpoints.
  const own = ({ authorId }: { readonly authorId: string }) => authorId === viewer.id;
  const overdue = useOperationsRead<OutstandingPage>(
    outstandingAdvancesUrl({ overdueOnly: true, pageSize: 100 }),
    version
  );
  const hasOverdue = overdue.result?.data?.advances.some(own) ?? false;
  // A failed submit can still leave a saved draft behind, so closing then reads the list again.
  const attempted = useRef(false);
  const close = () => {
    setForm(null);
    if (attempted.current) onReload();
    attempted.current = false;
  };
  const closeThen = (next: () => void) => () => {
    setForm(null);
    attempted.current = false;
    next();
  };
  return (
    <>
      {hasOverdue ? (
        <p className="rospin-alert rospin-alert-warn">{t.request.overdueWarning}</p>
      ) : null}
      <div>
        <button
          type="button"
          className="rospin-btn rospin-btn-primary"
          onClick={() => setForm('new')}
        >
          {t.request.new}
        </button>
      </div>
      <AdvanceList
        version={version}
        locale={locale}
        urlFor={(page) => advanceListUrl({ page, pageSize: 100 })}
        toView={(row: AdvanceDto) => (own(row) ? fromAdvance(row) : null)}
      >
        {(advance, row) =>
          advance.status === 'DRAFT' || advance.status === 'REJECTED' ? (
            <div className="rospin-row-actions">
              <button
                type="button"
                className="rospin-btn rospin-btn-secondary"
                aria-label={`${t.request.edit}: ${advanceName(advance, locale)}`}
                onClick={() => setForm(row)}
              >
                {t.request.edit}
              </button>
            </div>
          ) : null
        }
      </AdvanceList>
      {form ? (
        <Dialog
          title={form === 'new' ? t.request.createTitle : t.request.editTitle}
          busy={busy}
          onClose={close}
        >
          <RequestForm
            locale={locale}
            viewer={viewer}
            {...(form === 'new' ? {} : { advance: form })}
            hasOverdue={hasOverdue}
            onBusy={(value) => {
              if (value) attempted.current = true;
              setBusy(value);
            }}
            onClose={close}
            onDone={closeThen(onDone)}
            onReload={closeThen(onReload)}
          />
        </Dialog>
      ) : null}
    </>
  );
}

function Register({
  viewer,
  locale,
  version,
  children,
}: Pick<SectionProps, 'viewer' | 'locale' | 'version'> & {
  readonly children: (advance: AdvanceView) => ReactNode;
}) {
  const t = advanceMessages(locale).register;
  const { branches } = getVolunteerMessages(locale);
  const id = useId();
  const [project, setProject] = useState('');
  const [branch, setBranch] = useState<BranchCode | ''>('');
  const [overdueOnly, setOverdueOnly] = useState(false);
  return (
    <>
      <section className="rospin-card" aria-label={t.filters}>
        <div className={budgetStyles.filters}>
          <div className="rospin-field">
            <label className="rospin-label" htmlFor={`${id}-project`}>
              {t.project}
            </label>
            <select
              id={`${id}-project`}
              className="rospin-select"
              value={project}
              onChange={(event) => setProject(event.target.value)}
            >
              <option value="">{t.allProjects}</option>
              {getG0DemoProjects().map(({ code, nameRo, nameEn }) => (
                <option key={code} value={code}>
                  {locale === 'ro' ? nameRo : nameEn}
                </option>
              ))}
            </select>
          </div>
          <div className="rospin-field">
            <label className="rospin-label" htmlFor={`${id}-branch`}>
              {t.branch}
            </label>
            <select
              id={`${id}-branch`}
              className="rospin-select"
              value={branch}
              onChange={(event) => setBranch(event.target.value as BranchCode | '')}
            >
              <option value="">{t.allBranches}</option>
              {viewableBudgetBranches(viewer).map((code) => (
                <option key={code} value={code}>
                  {branches[code]}
                </option>
              ))}
            </select>
          </div>
        </div>
        <label className="rospin-checkbox-row">
          <input
            type="checkbox"
            checked={overdueOnly}
            onChange={(event) => setOverdueOnly(event.target.checked)}
          />
          {t.overdueOnly}
        </label>
      </section>
      <AdvanceList
        key={`${project}|${branch}|${overdueOnly}`}
        version={version}
        locale={locale}
        urlFor={(page) =>
          outstandingAdvancesUrl({ project, branch, overdueOnly, page, pageSize: 10 })
        }
        toView={(row: OutstandingAdvanceDto) => fromOutstanding(row)}
      >
        {children}
      </AdvanceList>
    </>
  );
}

export function AdvancesDashboard({
  viewer,
  locale,
  budgetsEnabled,
}: {
  readonly viewer: ViewerSessionDto;
  readonly locale: SupportedLocale;
  readonly budgetsEnabled: boolean;
}) {
  const t = advanceMessages(locale);
  const tabs = advanceTabs(viewer);
  const [tab, setTab] = useState<AdvanceTab | undefined>(tabs[0]);
  const [version, setVersion] = useState(0);
  const [done, setDone] = useState(false);
  if (!tab) return <p className="rospin-alert rospin-alert-info">{t.noAccess}</p>;

  const onReload = () => {
    setDone(false);
    setVersion((previous) => previous + 1);
  };
  const onDone = () => {
    onReload();
    setDone(true);
  };
  const actions = (advance: AdvanceView) => (
    <StaffActions {...{ advance, viewer, locale, budgetsEnabled, onDone, onReload }} />
  );
  return (
    <div className={budgetStyles.stack}>
      <p className="rospin-alert rospin-alert-info">{t.noPayments}</p>
      {tabs.length > 1 ? (
        <div className="rospin-pill-group" role="group" aria-label={t.tabs.label}>
          {tabs.map((key) => (
            <button
              key={key}
              type="button"
              className="rospin-pill"
              aria-pressed={key === tab}
              onClick={() => {
                setTab(key);
                setDone(false);
              }}
            >
              {t.tabs[key]}
            </button>
          ))}
        </div>
      ) : null}
      <h2 className="rospin-h2">{t.tabs[tab]}</h2>
      {done ? (
        <p role="status" className="rospin-alert rospin-alert-success">
          {t.done}
        </p>
      ) : null}
      {tab === 'mine' ? (
        <MyAdvances {...{ viewer, locale, version, onDone, onReload }} />
      ) : tab === 'register' ? (
        <Register {...{ viewer, locale, version }}>{actions}</Register>
      ) : (
        <AdvanceList
          key={tab}
          version={version}
          locale={locale}
          urlFor={(page) =>
            advanceListUrl({
              status: tab === 'approval' ? 'SUBMITTED' : 'APPROVED',
              page,
              pageSize: 10,
            })
          }
          toView={(row: AdvanceDto) => fromAdvance(row)}
        >
          {actions}
        </AdvanceList>
      )}
    </div>
  );
}

const clearCache = () => defaultAdvancesApiClient.clearClientCache();

export function AdvancesWorkspace({
  locale,
  budgetsEnabled,
}: {
  readonly locale: SupportedLocale;
  readonly budgetsEnabled: boolean;
}) {
  const { title, subtitle, noSession } = advanceMessages(locale);
  return (
    <ViewerPage {...{ locale, title, subtitle, noSession, clearCache }} path="/advances">
      {(viewer) => (
        <AdvancesDashboard viewer={viewer} locale={locale} budgetsEnabled={budgetsEnabled} />
      )}
    </ViewerPage>
  );
}
