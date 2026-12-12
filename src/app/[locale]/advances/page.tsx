import { notFound } from 'next/navigation';
import { AdvancesWorkspace } from '@/components/advances/AdvancesWorkspace';
import { isSupportedLocale } from '@/lib/client/volunteer-i18n';
import { getFeatureFlags } from '@/shared/contracts/feature-flags';

export const dynamic = 'force-dynamic';

export default async function AdvancesPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const flags = getFeatureFlags();
  if (!isSupportedLocale(locale) || !flags.ADVANCES_ENABLED) notFound();
  return <AdvancesWorkspace locale={locale} budgetsEnabled={flags.PROJECT_BUDGETS_ENABLED} />;
}
