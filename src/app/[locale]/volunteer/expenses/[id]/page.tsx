import { notFound } from 'next/navigation';
import { VolunteerExpenseFormRouteClient } from '@/components/volunteer/VolunteerRouteClients';
import { isSupportedLocale } from '@/lib/client/volunteer-i18n';

export const dynamic = 'force-dynamic';

export default async function EditVolunteerExpensePage({
  params,
}: {
  readonly params: Promise<{ locale: string; id: string }>;
}) {
  const { locale, id } = await params;
  if (!isSupportedLocale(locale)) {
    notFound();
  }

  return <VolunteerExpenseFormRouteClient locale={locale} expenseId={id} />;
}
