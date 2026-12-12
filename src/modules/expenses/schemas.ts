/**
 * Module-local Zod schemas for Expense line CRUD and query parameters (Issue #8 / G0-03).
 * Composes frozen shared schemas from `@/shared/validation/expense-schemas` without modifying `src/shared/**`.
 */

import { ExpenseStatus } from '@prisma/client';
import { z } from 'zod';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import { DraftExpenseLineInputSchema } from '@/shared/validation/expense-schemas';

export const AddLineInputSchema = DraftExpenseLineInputSchema.extend({
  version: z.number().int().positive(),
}).strict();

export type AddLineInput = z.infer<typeof AddLineInputSchema>;

export const PatchLineInputSchema = DraftExpenseLineInputSchema.extend({
  version: z.number().int().positive(),
}).strict();

export type PatchLineInput = z.infer<typeof PatchLineInputSchema>;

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

export function parseAddLineInput(raw: unknown): AddLineInput {
  const parsed = AddLineInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Date invalide pentru linie.', {
      issues: parsed.error.issues,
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
  return {
    data: parsed.data,
    presentKeys: new Set(Object.keys(raw as Record<string, unknown>)),
  };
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
