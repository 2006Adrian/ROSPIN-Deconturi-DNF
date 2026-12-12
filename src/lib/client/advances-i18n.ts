import en from '../../../messages/p2-advances.en.json';
import ro from '../../../messages/p2-advances.ro.json';
import type { SupportedLocale } from './types';
import { translateApiErrorCode } from './volunteer-i18n';

export type AdvanceMessages = typeof ro;

export function advanceMessages(locale: SupportedLocale): AdvanceMessages {
  return locale === 'ro' ? ro : en;
}

/** Advance-specific wording first, then the shared G0 dictionary, never the raw server text. */
export function translateAdvanceError(code: string, locale: SupportedLocale): string {
  const own: Record<string, string> = advanceMessages(locale).errors;
  return own[code] ?? translateApiErrorCode(code, locale);
}
