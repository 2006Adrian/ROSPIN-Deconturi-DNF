import { notFound } from 'next/navigation';
import { BudgetsWorkspace } from '@/components/budgets/BudgetsWorkspace';
import { isSupportedLocale } from '@/lib/client/volunteer-i18n';
import { getFeatureFlags } from '@/shared/contracts/feature-flags';

export const dynamic = 'force-dynamic';

export default async function BudgetsPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isSupportedLocale(locale) || !getFeatureFlags().PROJECT_BUDGETS_ENABLED) notFound();
  return <BudgetsWorkspace locale={locale} />;
}
