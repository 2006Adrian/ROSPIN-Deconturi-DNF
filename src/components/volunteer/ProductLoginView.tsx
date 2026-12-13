'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { AppShell } from '@/components/shared/AppShell';
import { broadcastLogout } from '@/components/shared/auth-redirect';
import { hasExpenseWorkspace, resolveHomePathForViewer } from '@/components/shared/UnifiedTopBar';
import { defaultStaffApiClient } from '@/components/expense-detail/staff-api';
import {
  ClientApiError,
  DEMO_SEED_USERS,
  defaultVolunteerApiClient,
  getVolunteerMessages,
  translateApiErrorCode,
  type SupportedLocale,
  type ViewerSessionDto,
  type VolunteerApiClient,
} from '@/lib/client';

export interface ProductLoginViewProps {
  readonly locale: SupportedLocale;
  readonly initialViewer?: ViewerSessionDto | null;
  readonly onNavigate?: (href: string) => void;
  readonly apiClient?: VolunteerApiClient;
}

export function ProductLoginView({
  locale,
  initialViewer = null,
  onNavigate,
  apiClient = defaultVolunteerApiClient,
}: ProductLoginViewProps) {
  const t = getVolunteerMessages(locale);
  const [viewer, setViewer] = useState<ViewerSessionDto | null>(initialViewer);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (initialViewer !== null) return;
    let active = true;
    apiClient
      .getSession()
      .then((sessionUser) => {
        if (active) setViewer(sessionUser);
      })
      .catch(() => {
        // Unauthenticated state on landing page is expected
      });
    return () => {
      active = false;
    };
  }, [apiClient, initialViewer]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail) {
      setFeedback(
        locale === 'ro'
          ? 'Introdu adresa de e-mail asociată contului tău ROSPIN.'
          : 'Enter the email address associated with your ROSPIN account.'
      );
      return;
    }

    const matched = DEMO_SEED_USERS.find((u) => u.email.toLowerCase() === normalizedEmail);
    if (!matched) {
      setFeedback(
        locale === 'ro'
          ? 'Nu am găsit un cont activ pentru această adresă de e-mail. Verifică datele sau folosește contul tău ROSPIN.'
          : 'No active account was found for this email address. Check your credentials and try again.'
      );
      return;
    }

    setSubmitting(true);
    setFeedback(null);
    try {
      const signedIn = await apiClient.login(matched.id);
      defaultVolunteerApiClient.clearClientCache();
      defaultStaffApiClient.clearClientCache();
      setViewer(signedIn);
      if (hasExpenseWorkspace(signedIn)) {
        const target = resolveHomePathForViewer(signedIn, locale);
        if (onNavigate) {
          onNavigate(target);
        } else if (typeof window !== 'undefined') {
          window.location.assign(target);
        }
      }
    } catch (err) {
      if (err instanceof ClientApiError) {
        setFeedback(translateApiErrorCode(err.code, locale, err.message));
      } else {
        setFeedback(translateApiErrorCode('NETWORK_ERROR', locale));
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSignOutInCard() {
    if (signingOut) return;
    setSigningOut(true);
    setFeedback(null);
    try {
      await apiClient.logout();
    } catch {
      apiClient.clearClientCache();
    } finally {
      defaultVolunteerApiClient.clearClientCache();
      defaultStaffApiClient.clearClientCache();
      broadcastLogout();
      setViewer(null);
      setSigningOut(false);
    }
  }

  const isRo = locale === 'ro';
  const canOpenWorkspace = hasExpenseWorkspace(viewer);
  const homeHref = resolveHomePathForViewer(viewer, locale);

  return (
    <AppShell
      locale={locale}
      activePath="login"
      currentPathSuffix="/login"
      viewer={viewer}
      onSignedOut={() => setViewer(null)}
      onNavigate={onNavigate}
      apiClient={apiClient}
    >
      <div className="rospin-page-header" style={{ marginBottom: '1.5rem' }}>
        <div>
          <h1 className="rospin-h1">
            {isRo ? 'Platforma ROSPIN — Deconturi' : 'ROSPIN Platform — Expenses'}
          </h1>
          <p className="rospin-subtitle">
            {isRo
              ? 'Platforma internă pentru depunerea, aprobarea și rambursarea cheltuielilor voluntarilor Asociației Romanian Space Initiative.'
              : 'Internal platform for submitting, approving, and reimbursing volunteer expenses at Romanian Space Initiative.'}
          </p>
        </div>
      </div>

      <div className="rospin-grid rospin-grid-2" style={{ alignItems: 'start' }}>
        <section className="rospin-card" aria-labelledby="rospin-signin-heading">
          <h2 id="rospin-signin-heading" className="rospin-h2">
            {isRo ? 'Autentificare în cont' : 'Sign in to your account'}
          </h2>

          {viewer ? (
            <div data-testid="active-session-banner">
              <div className="rospin-alert rospin-alert-success" style={{ marginBottom: '1rem' }}>
                <strong>{t.login.activeSessionBanner}</strong> {viewer.name}{' '}
                <span className="rospin-mono">({viewer.email})</span>
              </div>
              {canOpenWorkspace ? (
                <div className="rospin-row-actions">
                  <Link href={homeHref} className="rospin-btn rospin-btn-primary">
                    {isRo ? 'Deschide panoul meu' : 'Open my workspace'}
                  </Link>
                </div>
              ) : (
                <>
                  <div
                    className="rospin-alert rospin-alert-warn"
                    role="status"
                    style={{ marginBottom: '1rem' }}
                  >
                    {isRo
                      ? 'Rolul activ al acestui cont nu are un panou disponibil în Modulul 3 (Deconturi). Deconectează-te pentru a intra cu un alt cont.'
                      : 'The active role on this account does not have a workspace in Module 3 (Expenses). Sign out to log in with another account.'}
                  </div>
                  <div className="rospin-row-actions">
                    <button
                      type="button"
                      className="rospin-btn rospin-btn-primary"
                      onClick={() => void handleSignOutInCard()}
                      disabled={signingOut}
                    >
                      {signingOut
                        ? t.common.loggingOut
                        : isRo
                          ? 'Deconectare și schimbă contul'
                          : 'Sign out & switch account'}
                    </button>
                  </div>
                </>
              )}
            </div>
          ) : (
            <form onSubmit={(e) => void handleSubmit(e)} noValidate>
              <div className="rospin-field">
                <label htmlFor="rospin-login-email" className="rospin-label">
                  {isRo ? 'Adresă de e-mail ROSPIN' : 'ROSPIN email address'}
                </label>
                <input
                  id="rospin-login-email"
                  type="email"
                  autoComplete="email"
                  className="rospin-input"
                  placeholder="prenume.nume@rospin.org"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setFeedback(null);
                  }}
                  disabled={submitting}
                />
              </div>

              <div className="rospin-field">
                <label htmlFor="rospin-login-password" className="rospin-label">
                  {isRo ? 'Parolă' : 'Password'}
                </label>
                <input
                  id="rospin-login-password"
                  type="password"
                  autoComplete="current-password"
                  className="rospin-input"
                  placeholder="••••••••••••"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setFeedback(null);
                  }}
                  disabled={submitting}
                />
              </div>

              {feedback ? (
                <div className="rospin-alert rospin-alert-error" role="alert">
                  {feedback}
                </div>
              ) : null}

              <div className="rospin-row-actions">
                <button
                  type="submit"
                  className="rospin-btn rospin-btn-primary"
                  disabled={submitting}
                >
                  {submitting
                    ? isRo
                      ? 'Se autentifică...'
                      : 'Signing in...'
                    : isRo
                      ? 'Intră în cont'
                      : 'Sign in'}
                </button>
              </div>
            </form>
          )}
        </section>

        <section className="rospin-card" aria-labelledby="rospin-workflow-heading">
          <h2 id="rospin-workflow-heading" className="rospin-h2">
            {isRo ? 'Cum funcționează fluxul de decontare' : 'How the reimbursement workflow works'}
          </h2>
          <div style={{ display: 'grid', gap: '0.75rem' }}>
            <div className="rospin-kpi-card">
              <div className="rospin-kpi-label">{isRo ? '1. Voluntar' : '1. Volunteer'}</div>
              <p className="rospin-subtitle" style={{ marginTop: '0.25rem', fontSize: '0.86rem' }}>
                {isRo
                  ? 'Încarcă bonurile sau facturile cu pre-completare automată OCR, alege proiectul și depune decontul.'
                  : 'Upload receipts or invoices with automatic local OCR pre-fill, pick a project, and submit.'}
              </p>
            </div>
            <div className="rospin-kpi-card rospin-kpi-card-yellow">
              <div className="rospin-kpi-label">
                {isRo ? '2. Coordonator Filială' : '2. Branch Coordinator'}
              </div>
              <p className="rospin-subtitle" style={{ marginTop: '0.25rem', fontSize: '0.86rem' }}>
                {isRo
                  ? 'Verifică documentele justificative din filiala sa și aprobă sau solicită corecții.'
                  : 'Reviews supporting documents within their branch scope and approves or requests revisions.'}
              </p>
            </div>
            <div className="rospin-kpi-card rospin-kpi-card-ok">
              <div className="rospin-kpi-label">
                {isRo ? '3. Echipa Financiar' : '3. Finance Team'}
              </div>
              <p className="rospin-subtitle" style={{ marginTop: '0.25rem', fontSize: '0.86rem' }}>
                {isRo
                  ? 'Confirmă documentele, emite PDF-ul numerotat „Decont de cheltuieli”, înregistrează plata și exportă raportul contabil.'
                  : 'Verifies receipts, issues numbered reimbursement PDFs, records payment, and exports accounting reports.'}
              </p>
            </div>
          </div>
        </section>
      </div>
    </AppShell>
  );
}
