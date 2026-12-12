import { normalizeStaffLocale } from '@/components/expense-detail/staff-i18n';
import { FinanceWorkspaceView } from '@/components/finance/FinanceWorkspaceView';

type PageProps = {
  params: Promise<{ locale: string }>;
};

export default async function FinanceWorkspacePage({ params }: PageProps) {
  const { locale } = await params;
  return <FinanceWorkspaceView locale={normalizeStaffLocale(locale)} />;
}
