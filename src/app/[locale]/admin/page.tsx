import { notFound } from 'next/navigation';
import { AdminOversightView } from '@/components/admin/AdminOversightView';
import { isSupportedLocale } from '@/lib/client/volunteer-i18n';

export const dynamic = 'force-dynamic';

type PageProps = {
  readonly params: Promise<{ locale: string }>;
};

export default async function AdminOversightPage({ params }: PageProps) {
  const { locale } = await params;
  if (!isSupportedLocale(locale)) {
    notFound();
  }
  return <AdminOversightView locale={locale} />;
}
