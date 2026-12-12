import en from '../../../messages/p2-budgets.en.json';
import ro from '../../../messages/p2-budgets.ro.json';
import type { SupportedLocale } from './types';
import { translateApiErrorCode } from './volunteer-i18n';

export type BudgetMessages = typeof ro;

export function budgetMessages(locale: SupportedLocale): BudgetMessages {
  return locale === 'ro' ? ro : en;
}

/** Budget-specific wording first, then the shared G0 dictionary, never the raw server text. */
export function translateBudgetError(code: string, locale: SupportedLocale): string {
  const own: Record<string, string> = budgetMessages(locale).errors;
  return own[code] ?? translateApiErrorCode(code, locale);
}
