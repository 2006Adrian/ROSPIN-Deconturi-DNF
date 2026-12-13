import { LocaleProvider } from '@/components/shared/LocaleProvider';
import { OperationsSettings } from '@/components/operations/OperationsSettings';
import { DemoAccountsRouteClient } from '@/components/volunteer/VolunteerRouteClients';
import { getFeatureFlags } from '@/shared/contracts/feature-flags';

export const dynamic = 'force-dynamic';

export default function DemoAccountsRootPage() {
  const { NOTIFICATIONS_ENABLED, XLSX_EXPORT_ENABLED, PROJECT_BUDGETS_ENABLED, ADVANCES_ENABLED } =
    getFeatureFlags();

  return (
    <LocaleProvider locale="ro" timeZone="Europe/Bucharest">
      <OperationsSettings
        enabled={NOTIFICATIONS_ENABLED}
        xlsx={XLSX_EXPORT_ENABLED}
        budgets={PROJECT_BUDGETS_ENABLED}
        advances={ADVANCES_ENABLED}
      >
        <div lang="ro" data-active-locale="ro">
          <DemoAccountsRouteClient locale="ro" />
        </div>
      </OperationsSettings>
    </LocaleProvider>
  );
}
