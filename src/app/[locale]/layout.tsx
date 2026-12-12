import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { LocaleProvider } from '@/components/shared/LocaleProvider';
import type { ReactNode } from 'react';
import enCatalog from '../../../messages/en.json';
import roCatalog from '../../../messages/ro.json';
import { isSupportedLocale } from '@/lib/client/volunteer-i18n';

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

  const messages = MESSAGE_CATALOGS[locale];

  return (
    <LocaleProvider locale={locale} messages={messages} timeZone="Europe/Bucharest">
      <div lang={locale} data-active-locale={locale}>
        {children}
      </div>
    </LocaleProvider>
  );
}
