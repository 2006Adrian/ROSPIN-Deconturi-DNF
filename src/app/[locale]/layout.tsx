import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { LocaleProvider } from '@/components/shared/LocaleProvider';
import type { ReactNode } from 'react';
import enCatalog from '../../../messages/en.json';
import roCatalog from '../../../messages/ro.json';
import { isSupportedLocale } from '@/lib/client/volunteer-i18n';
import { getFeatureFlags } from '@/shared/contracts/feature-flags';
import { OperationsSettings } from '@/components/operations/OperationsSettings';

export const dynamic = 'force-dynamic';

const MESSAGE_CATALOGS = {
  ro: roCatalog,
  en: enCatalog,
} as const;

type LocaleLayoutProps = {
  readonly children: ReactNode;
  readonly params: Promise<{ locale: string }>;
};

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const resolved = isSupportedLocale(locale) ? locale : 'ro';
  const catalog = MESSAGE_CATALOGS[resolved];
  return {
    title: catalog.meta.title,
    description: catalog.meta.description,
  };
}

export default async function LocaleLayout({ children, params }: LocaleLayoutProps) {
  const { locale } = await params;
  if (!isSupportedLocale(locale)) {
    notFound();
  }

  const { NOTIFICATIONS_ENABLED, XLSX_EXPORT_ENABLED, PROJECT_BUDGETS_ENABLED, ADVANCES_ENABLED } =
    getFeatureFlags();
  return (
    <LocaleProvider locale={locale} timeZone="Europe/Bucharest">
      <OperationsSettings
        enabled={NOTIFICATIONS_ENABLED}
        xlsx={XLSX_EXPORT_ENABLED}
        budgets={PROJECT_BUDGETS_ENABLED}
        advances={ADVANCES_ENABLED}
      >
        <div lang={locale} data-active-locale={locale}>
          {children}
        </div>
      </OperationsSettings>
    </LocaleProvider>
  );
}
