import { notFound } from 'next/navigation';
import { FinanceWorkspaceView } from '@/components/finance/FinanceWorkspaceView';
import { isSupportedLocale } from '@/lib/client/volunteer-i18n';

export const dynamic = 'force-dynamic';

type PageProps = {
  params: Promise<{ locale: string }>;
};

export default async function FinanceWorkspacePage({ params }: PageProps) {
  const { locale } = await params;
  if (!isSupportedLocale(locale)) {
    notFound();
  }
  return <FinanceWorkspaceView locale={locale} />;
}
