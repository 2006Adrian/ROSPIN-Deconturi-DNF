'use client';

import { useRouter } from 'next/navigation';
import { useCallback } from 'react';
import { DemoLoginView } from './DemoLoginView';
import { ExpenseFormView } from './ExpenseFormView';
import { ProductLoginView } from './ProductLoginView';
import { VolunteerDashboard } from './VolunteerDashboard';
import type { SupportedLocale } from '@/lib/client';

export function LoginRouteClient({ locale }: { readonly locale: SupportedLocale }) {
  const router = useRouter();
  const handleNavigate = useCallback(
    (href: string) => {
      router.push(href);
      router.refresh();
    },
    [router]
  );

  return <ProductLoginView locale={locale} onNavigate={handleNavigate} />;
}

export function DemoAccountsRouteClient({ locale }: { readonly locale: SupportedLocale }) {
  return <DemoLoginView locale={locale} />;
}

export function VolunteerDashboardRouteClient({ locale }: { readonly locale: SupportedLocale }) {
  const router = useRouter();
  const handleNavigate = useCallback(
    (href: string) => {
      router.push(href);
      router.refresh();
    },
    [router]
  );

  return <VolunteerDashboard locale={locale} onNavigate={handleNavigate} />;
}

export function VolunteerExpenseFormRouteClient({
  locale,
  expenseId,
  receiptFeatures,
}: {
  readonly locale: SupportedLocale;
  readonly expenseId?: string;
  readonly receiptFeatures?: { ocr: boolean; pdf: boolean; duplicates: boolean };
}) {
  const router = useRouter();
  const handleNavigate = useCallback(
    (href: string) => {
      router.push(href);
      router.refresh();
    },
    [router]
  );

  return (
    <ExpenseFormView
      locale={locale}
      expenseId={expenseId}
      onNavigate={handleNavigate}
      receiptFeatures={receiptFeatures}
    />
  );
}
