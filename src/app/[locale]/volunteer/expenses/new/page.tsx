import { notFound } from 'next/navigation';
import { VolunteerExpenseFormRouteClient } from '@/components/volunteer/VolunteerRouteClients';
import { isSupportedLocale } from '@/lib/client/volunteer-i18n';

export const dynamic = 'force-dynamic';

export default async function NewVolunteerExpensePage({
  params,
}: {
  readonly params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  if (!isSupportedLocale(locale)) {
    notFound();
  }

  return <VolunteerExpenseFormRouteClient locale={locale} />;
}
