import { notFound } from 'next/navigation';
import { VolunteerExpenseFormRouteClient } from '@/components/volunteer/VolunteerRouteClients';
import { isSupportedLocale } from '@/lib/client/volunteer-i18n';
import { getFeatureFlags } from '@/shared/contracts/feature-flags';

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

  const { OCR_ENABLED, PDF_EXTRACTION_ENABLED, DUPLICATE_REVIEW_ENABLED } = getFeatureFlags();
  return (
    <VolunteerExpenseFormRouteClient
      locale={locale}
      expenseId={id}
      receiptFeatures={{
        ocr: OCR_ENABLED,
        pdf: PDF_EXTRACTION_ENABLED,
        duplicates: DUPLICATE_REVIEW_ENABLED,
      }}
    />
  );
}
