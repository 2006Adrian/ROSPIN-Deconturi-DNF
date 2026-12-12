import { notFound } from 'next/navigation';
import { CoordinatorInboxView } from '@/components/coordinator/CoordinatorInboxView';
import { isSupportedLocale } from '@/lib/client/volunteer-i18n';

export const dynamic = 'force-dynamic';

type PageProps = {
  params: Promise<{ locale: string }>;
};

export default async function CoordinatorInboxPage({ params }: PageProps) {
  const { locale } = await params;
  if (!isSupportedLocale(locale)) {
    notFound();
  }
  return <CoordinatorInboxView locale={locale} />;
}
