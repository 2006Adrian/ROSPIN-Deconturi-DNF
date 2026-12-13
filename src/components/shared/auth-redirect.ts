'use client';

import { useEffect } from 'react';
import type { SupportedLocale } from '@/lib/client';

export const AUTH_BROADCAST_CHANNEL = 'rospin-auth';

export function broadcastLogout(): void {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return;
  try {
    const channel = new BroadcastChannel(AUTH_BROADCAST_CHANNEL);
    channel.postMessage({ type: 'logout', at: Date.now() });
    channel.close();
  } catch {
    // Ignore restricted environments where BroadcastChannel is unavailable
  }
}

export function redirectToLogin(locale: SupportedLocale): void {
  if (typeof window === 'undefined') return;
  const path = window.location.pathname;
  if (path === `/${locale}/login` || path === '/demo_acc' || path === `/${locale}/demo_acc`) {
    return;
  }
  window.location.replace(`/${locale}/login`);
}

export function useRedirectIfUnauthenticated(
  locale: SupportedLocale,
  isUnauthenticated: boolean
): void {
  useEffect(() => {
    if (!isUnauthenticated) return;
    redirectToLogin(locale);
  }, [locale, isUnauthenticated]);
}
