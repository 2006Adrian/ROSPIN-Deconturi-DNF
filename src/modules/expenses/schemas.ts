/**
 * Module-local Zod schemas for Expense line CRUD, currency verification, and revision snapshots
 * (Issues #8 / G0-03 & #72 / G1-12).
 * Composes frozen shared schemas from `@/shared/validation/expense-schemas` and `g2-schemas`.
 */

import { ExpenseStatus } from '@prisma/client';
import { z } from 'zod';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import {
  DraftExpenseLineInputSchema,
  WorkflowActionInputSchema,
  assertLineFreeTextSafe,
  validateForeignCurrencyLineCoherence,
} from '@/shared/validation/expense-schemas';
import { ExpenseRevisionSnapshotSchema } from '@/shared/validation/g2-schemas';

export const AddLineInputSchema = DraftExpenseLineInputSchema.extend({
  version: z.number().int().positive(),
}).strict();

export type AddLineInput = z.infer<typeof AddLineInputSchema>;

export const PatchLineInputSchema = DraftExpenseLineInputSchema.extend({
  version: z.number().int().positive(),
}).strict();

export type PatchLineInput = z.infer<typeof PatchLineInputSchema>;

export const VerifyLineCurrencyInputSchema = WorkflowActionInputSchema;

export type VerifyLineCurrencyInput = z.infer<typeof VerifyLineCurrencyInputSchema>;

/**
 * Re-export of frozen `ExpenseRevisionSnapshotSchema` (which includes additive #69/#72 form &
 * foreign-currency metadata with strict allowlist & E06 IBAN guards).
 */
export const ExpenseRevisionSnapshotWithCurrencySchema = ExpenseRevisionSnapshotSchema;

export type ExpenseRevisionSnapshotWithCurrency = z.infer<
  typeof ExpenseRevisionSnapshotWithCurrencySchema
>;

export const VersionQuerySchema = z
  .object({
    version: z.coerce.number().int().positive(),
  })
  .strict();

export const ListExpensesQuerySchema = z
  .object({
    status: z.nativeEnum(ExpenseStatus).optional(),
  })
  .strict();

export type ListExpensesQuery = z.infer<typeof ListExpensesQuerySchema>;

function assertRawLineFreeTextFieldsSafe(raw: unknown): void {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  const rec = raw as Record<string, unknown>;
  assertLineFreeTextSafe({
    description: typeof rec.description === 'string' ? rec.description : undefined,
    supplierCui: typeof rec.supplierCui === 'string' ? rec.supplierCui : undefined,
    exchangeRateSource:
      typeof rec.exchangeRateSource === 'string' ? rec.exchangeRateSource : undefined,
  });
}

export function parseAddLineInput(raw: unknown): AddLineInput {
  // Check E06 IBAN ban before Zod schema so callers receive exact 400 SENSITIVE_DATA_FORBIDDEN_IN_TEXT.
  assertRawLineFreeTextFieldsSafe(raw);
  const parsed = AddLineInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Date invalide pentru linie.', {
      issues: parsed.error.issues,
    });
  }
  assertLineFreeTextSafe(parsed.data);
  const currencyIssues = validateForeignCurrencyLineCoherence(parsed.data);
  if (currencyIssues.length > 0) {
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Metadate valutare invalide.', {
      issues: currencyIssues,
    });
  }
  return parsed.data;
}

export function parsePatchLineInput(raw: unknown): {
  readonly data: PatchLineInput;
  readonly presentKeys: ReadonlySet<string>;
} {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Payload JSON invalid.');
  }
  // Check E06 IBAN ban before Zod schema so callers receive exact 400 SENSITIVE_DATA_FORBIDDEN_IN_TEXT.
  assertRawLineFreeTextFieldsSafe(raw);
  const parsed = PatchLineInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Date invalide pentru actualizarea liniei.',
      {
        issues: parsed.error.issues,
      }
    );
  }
  const presentKeys = new Set(Object.keys(raw as Record<string, unknown>));
  if (
    presentKeys.has('originalCurrency') &&
    (parsed.data.originalCurrency === null || parsed.data.originalCurrency === 'RON')
  ) {
    const hasNonNullForeignMeta =
      parsed.data.originalAmountMinor != null ||
      parsed.data.exchangeRateMicros != null ||
      parsed.data.exchangeRateDate != null ||
      parsed.data.exchangeRateSource != null;
    if (hasNonNullForeignMeta) {
      throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Metadate valutare invalide.', {
        issues: validateForeignCurrencyLineCoherence(parsed.data),
      });
    }
  }
  assertLineFreeTextSafe(parsed.data);
  return {
    data: parsed.data,
    presentKeys,
  };
}

export function parseVerifyLineCurrencyInput(raw: unknown): VerifyLineCurrencyInput {
  const parsed = VerifyLineCurrencyInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Date invalide pentru verificarea conversiei valutare.',
      {
        issues: parsed.error.issues,
      }
    );
  }
  return parsed.data;
}

export function parseVersionQuery(searchParams: URLSearchParams): number {
  const raw: Record<string, string> = {};
  for (const [k, v] of searchParams.entries()) {
    raw[k] = v;
  }
  const parsed = VersionQuerySchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(
      400,
      ERROR_CODES.INVALID_QUERY,
      'Parametrul query `version` (întreg pozitiv) este obligatoriu.',
      { issues: parsed.error.issues }
    );
  }
  return parsed.data.version;
}

export function parseListExpensesQuery(searchParams: URLSearchParams): ListExpensesQuery {
  const raw: Record<string, string> = {};
  for (const [k, v] of searchParams.entries()) {
    raw[k] = v;
  }
  const parsed = ListExpensesQuerySchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(400, ERROR_CODES.INVALID_QUERY, 'Parametri de filtrare invalizi.', {
      issues: parsed.error.issues,
    });
  }
  return parsed.data;
}
