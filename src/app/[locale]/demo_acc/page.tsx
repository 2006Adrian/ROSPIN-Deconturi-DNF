import { notFound } from 'next/navigation';
import { DemoAccountsRouteClient } from '@/components/volunteer/VolunteerRouteClients';
import { isSupportedLocale } from '@/lib/client/volunteer-i18n';

export const dynamic = 'force-dynamic';

export default async function LocaleDemoAccountsPage({
  params,
}: {
  readonly params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  if (!isSupportedLocale(locale)) {
    notFound();
  }

  return <DemoAccountsRouteClient locale={locale} />;
}
