/**
 * Module-local Zod schemas for Expense line CRUD, currency verification, and revision snapshots
 * (Issues #8 / G0-03 & #72 / G1-12).
 * Composes frozen shared schemas from `@/shared/validation/expense-schemas` without modifying `src/shared/**`.
 */

import { ExpenseStatus } from '@prisma/client';
import { z } from 'zod';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import {
  assertNoForbiddenIbanInFreeText,
  detectForbiddenIbanInText,
} from '@/shared/privacy/iban-detector';
import {
  BranchSchema,
  CurrencyCodeSchema,
  DocumentTypeSchema,
  DraftExpenseLineInputSchema,
  IsoCalendarDateSchema,
  MAX_EXCHANGE_RATE_MICROS,
  MAX_EXPENSE_LINES,
  MAX_EXPENSE_TOTAL_MINOR,
  MAX_LINE_AMOUNT_MINOR,
  WorkflowActionInputSchema,
  validateForeignCurrencyLineCoherence,
} from '@/shared/validation/expense-schemas';

const noIbanText = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => !detectForbiddenIbanInText(value).detected, {
      message: 'IBAN_NOT_ALLOWED',
    });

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
 * Additive revision snapshot validator preserving G2 allowlist rules while supporting #69/#72
 * optional ROSPIN form & foreign-currency metadata without modifying protected `g2-schemas.ts`.
 */
export const ExpenseRevisionSnapshotWithCurrencySchema = z
  .object({
    project: noIbanText(80),
    branch: BranchSchema,
    totalMinor: z.number().int().min(0).max(MAX_EXPENSE_TOTAL_MINOR),
    lines: z
      .array(
        z
          .object({
            date: IsoCalendarDateSchema,
            supplier: noIbanText(200).nullable(),
            supplierCui: noIbanText(32).nullable().optional(),
            description: noIbanText(500).nullable().optional(),
            documentType: DocumentTypeSchema,
            documentNumber: noIbanText(120).nullable(),
            amountMinor: z.number().int().min(1).max(MAX_LINE_AMOUNT_MINOR),
            originalCurrency: CurrencyCodeSchema.nullable().optional(),
            originalAmountMinor: z
              .number()
              .int()
              .positive()
              .max(MAX_LINE_AMOUNT_MINOR)
              .nullable()
              .optional(),
            exchangeRateMicros: z
              .number()
              .int()
              .positive()
              .max(MAX_EXCHANGE_RATE_MICROS)
              .nullable()
              .optional(),
            exchangeRateDate: IsoCalendarDateSchema.nullable().optional(),
            exchangeRateSource: noIbanText(120).nullable().optional(),
            attachmentCount: z.number().int().nonnegative(),
          })
          .strict()
      )
      .max(MAX_EXPENSE_LINES),
  })
  .strict();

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

function assertLineFreeTextFieldsSafe(line: {
  description?: string | null;
  supplierCui?: string | null;
  exchangeRateSource?: string | null;
}): void {
  if (typeof line.description === 'string' && line.description.length > 0) {
    assertNoForbiddenIbanInFreeText(line.description, 'description');
  }
  if (typeof line.supplierCui === 'string' && line.supplierCui.length > 0) {
    assertNoForbiddenIbanInFreeText(line.supplierCui, 'supplierCui');
  }
  if (typeof line.exchangeRateSource === 'string' && line.exchangeRateSource.length > 0) {
    assertNoForbiddenIbanInFreeText(line.exchangeRateSource, 'exchangeRateSource');
  }
}

export function parseAddLineInput(raw: unknown): AddLineInput {
  const parsed = AddLineInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Date invalide pentru linie.', {
      issues: parsed.error.issues,
    });
  }
  assertLineFreeTextFieldsSafe(parsed.data);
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
  assertLineFreeTextFieldsSafe(parsed.data);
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
