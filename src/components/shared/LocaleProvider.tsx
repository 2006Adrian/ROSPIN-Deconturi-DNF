'use client';

import { NextIntlClientProvider, type AbstractIntlMessages } from 'next-intl';
import type { ReactNode } from 'react';

type LocaleProviderProps = {
  readonly locale: string;
  readonly messages: AbstractIntlMessages;
  readonly timeZone?: string;
  readonly children: ReactNode;
};

export function LocaleProvider({
  locale,
  messages,
  timeZone = 'Europe/Bucharest',
  children,
}: LocaleProviderProps) {
  return (
    <NextIntlClientProvider locale={locale} messages={messages} timeZone={timeZone}>
      {children}
    </NextIntlClientProvider>
  );
}
