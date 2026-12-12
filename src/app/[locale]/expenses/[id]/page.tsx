import { ExpenseDetailView } from '@/components/expense-detail/ExpenseDetailView';
import { normalizeStaffLocale } from '@/components/expense-detail/staff-i18n';

type PageProps = {
  params: Promise<{ locale: string; id: string }>;
};

export default async function SharedExpenseDetailPage({ params }: PageProps) {
  const { locale, id } = await params;
  return <ExpenseDetailView locale={normalizeStaffLocale(locale)} expenseId={id} />;
}
