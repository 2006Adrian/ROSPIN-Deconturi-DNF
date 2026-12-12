import { notFound } from 'next/navigation';
import { NotificationInbox } from '@/components/operations/NotificationInbox';
import { isSupportedLocale } from '@/lib/client/volunteer-i18n';
import { getFeatureFlags } from '@/shared/contracts/feature-flags';

export const dynamic = 'force-dynamic';

export default async function NotificationsPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  if (!isSupportedLocale(locale) || !getFeatureFlags().NOTIFICATIONS_ENABLED) notFound();
  return <NotificationInbox locale={locale} />;
}
