import { getVolunteerMessages, type SupportedLocale } from '@/lib/client';

export interface RospinCuiReminderProps {
  readonly locale: SupportedLocale;
}

/**
 * Mandatory [PDF] p. 7 ROSPIN legal name & CIF/CUI reminder displayed beside every supporting
 * document upload (`Asociația Romanian Space Initiative`, CIF/CUI `45667935`).
 */
export function RospinCuiReminder({ locale }: RospinCuiReminderProps) {
  const t = getVolunteerMessages(locale);

  return (
    <aside
      className="rospin-cui-box"
      aria-label={t.cuiReminder.title}
      data-testid="rospin-cui-reminder"
    >
      <div style={{ fontWeight: 700, marginBottom: '0.25rem' }}>{t.cuiReminder.title}</div>
      <div>
        <strong>{t.cuiReminder.orgNameLabel}</strong> {t.cuiReminder.orgNameValue}
      </div>
      <div>
        <strong>{t.cuiReminder.cuiLabel}</strong>{' '}
        <span className="rospin-mono" data-testid="rospin-cui-value">
          {t.cuiReminder.cuiValue}
        </span>
      </div>
      <p className="rospin-help" style={{ marginTop: '0.35rem' }}>
        {t.cuiReminder.guidance}
      </p>
    </aside>
  );
}
