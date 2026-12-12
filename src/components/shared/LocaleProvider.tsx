'use client';

import { NextIntlClientProvider } from 'next-intl';
import { useEffect, type ReactNode } from 'react';

type LocaleProviderProps = {
  readonly locale: string;
  readonly timeZone?: string;
  readonly children: ReactNode;
};

export function LocaleProvider({
  locale,
  timeZone = 'Europe/Bucharest',
  children,
}: LocaleProviderProps) {
  // WCAG 3.1.1: the document root language must match the active locale (`/en/*` was announced
  // as Romanian because the root layout is shared). The catalogs are imported directly by the
  // UI accessors, so no `messages` payload needs to be serialized into the RSC response.
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  return (
    <NextIntlClientProvider locale={locale} timeZone={timeZone}>
      {children}
    </NextIntlClientProvider>
  );
}
