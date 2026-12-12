'use client';

import { useId, useRef, useState, type ReactNode } from 'react';
import { getVolunteerMessages, type SupportedLocale, type ViewerSessionDto } from '@/lib/client';
import {
  advanceListUrl,
  defaultAdvancesApiClient,
  outstandingAdvancesUrl,
  type Advance,
  type AdvancePage,
} from '@/lib/client/advances-api';
import { advanceMessages } from '@/lib/client/advances-i18n';
import { viewableBudgetBranches } from '@/components/budgets/budget-domain';
import budgetStyles from '@/components/budgets/Budgets.module.css';
import { Dialog } from '@/components/budgets/Dialog';
import { ViewerPage } from '@/components/budgets/ViewerPage';
import { LoadState, PageButtons } from '@/components/operations/ExpenseReadPanels';
import { useOperationsRead } from '@/components/operations/useOperationsRead';
import { getG0DemoProjects } from '@/shared/contracts/projects';
import { AdvanceCard, advanceName } from './AdvanceCard';
import { advanceTabs, type AdvanceTab } from './advance-domain';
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

function AdvanceList({
  urlFor,
  version,
  locale,
  children,
}: {
  readonly urlFor: (page: number) => string;
  readonly version: number;
  readonly locale: SupportedLocale;
  readonly children: (advance: Advance) => ReactNode;
}) {
  const [page, setPage] = useState(1);
  const { result, retry } = useOperationsRead<AdvancePage>(urlFor(page), version);
  if (!result?.data) return <LoadState error={result?.error} retry={retry} locale={locale} />;
  const { advances } = result.data;
  return (
    <div className={budgetStyles.stack}>
      {advances.length ? null : <p>{advanceMessages(locale).empty}</p>}
      {advances.map((advance) => (
        <AdvanceCard key={advance.id} advance={advance} locale={locale}>
          {children(advance)}
        </AdvanceCard>
      ))}
      {advances.length || page > 1 ? (
        <PageButtons {...result.data} onPage={setPage} locale={locale} />
      ) : null}
    </div>
  );
}

function MyAdvances({ viewer, locale, version, onDone, onReload }: SectionProps) {
  const t = advanceMessages(locale);
  const [form, setForm] = useState<'new' | Advance | null>(null);
  const [busy, setBusy] = useState(false);
  const overdue = useOperationsRead<AdvancePage>(
    outstandingAdvancesUrl({ scope: 'mine', overdueOnly: true, pageSize: 1 }),
    version
  );
  const hasOverdue = (overdue.result?.data?.total ?? 0) > 0;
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
        urlFor={(page) => advanceListUrl({ scope: 'mine', page, pageSize: 10 })}
      >
        {(advance) =>
          advance.status === 'DRAFT' || advance.status === 'REJECTED' ? (
            <div className="rospin-row-actions">
              <button
                type="button"
                className="rospin-btn rospin-btn-secondary"
                aria-label={`${t.request.edit}: ${advanceName(advance, locale)}`}
                onClick={() => setForm(advance)}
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
  readonly children: (advance: Advance) => ReactNode;
}) {
  const t = advanceMessages(locale).register;
  const { branches } = getVolunteerMessages(locale);
  const id = useId();
  const [project, setProject] = useState('');
  const [branch, setBranch] = useState('');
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
              onChange={(event) => setBranch(event.target.value)}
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
  const actions = (advance: Advance) => (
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
