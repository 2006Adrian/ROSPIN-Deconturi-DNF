import { notFound } from 'next/navigation';
import { ExpenseDetailView } from '@/components/expense-detail/ExpenseDetailView';
import { isSupportedLocale } from '@/lib/client/volunteer-i18n';
import { getFeatureFlags } from '@/shared/contracts/feature-flags';

export const dynamic = 'force-dynamic';

type PageProps = {
  params: Promise<{ locale: string; id: string }>;
};

export default async function SharedExpenseDetailPage({ params }: PageProps) {
  const { locale, id } = await params;
  if (!isSupportedLocale(locale)) {
    notFound();
  }
  return (
    <ExpenseDetailView
      locale={locale}
      expenseId={id}
      duplicateReviewsEnabled={getFeatureFlags().DUPLICATE_REVIEW_ENABLED}
    />
  );
}
