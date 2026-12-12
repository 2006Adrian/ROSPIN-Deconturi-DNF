import { CoordinatorInboxView } from '@/components/coordinator/CoordinatorInboxView';
import { normalizeStaffLocale } from '@/components/expense-detail/staff-i18n';

type PageProps = {
  params: Promise<{ locale: string }>;
};

export default async function CoordinatorInboxPage({ params }: PageProps) {
  const { locale } = await params;
  return <CoordinatorInboxView locale={normalizeStaffLocale(locale)} />;
}
