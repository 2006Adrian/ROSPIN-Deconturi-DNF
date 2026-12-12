/**
 * Frozen Zod validation schemas & parsers for P2 Budget Management (#95 / P2-02, ADR-0005).
 *
 * Enforces:
 * - Integer minor units (`0..P2_MAX_BUDGET_LIMIT_MINOR`) — NEVER float.
 * - E06 free-text IBAN rejection (`400 SENSITIVE_DATA_FORBIDDEN_IN_TEXT`) on `reason`,
 *   `authorizationRef`, and `overspendJustification`.
 * - Backward-compatible `ApproveExpenseInputSchema` (`{ version }` or `{ version, overspendJustification }`).
 */

import { BudgetEntryKind, BudgetEntrySourceType } from '@prisma/client';
import { z } from 'zod';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import { P2_MAX_BUDGET_LIMIT_MINOR } from '@/shared/contracts/p2-contracts';
import {
  assertNoForbiddenIbanInFreeText,
  detectForbiddenIbanInText,
} from '@/shared/privacy/iban-detector';
import { BranchSchema, IsoCalendarDateSchema } from './expense-schemas';

const resourceId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/, 'ID resursă invalid');
const projectCodeSchema = z
  .string()
  .trim()
  .min(1, 'Codul proiectului este obligatoriu')
  .max(80, 'Codul proiectului depășește 80 de caractere')
  .regex(/^[A-Z0-9_-]+$/, 'Codul proiectului trebuie să conțină doar litere mari, cifre, _ sau -');

function noForbiddenIbanRefinement(val: string | null | undefined): boolean {
  return !val || !detectForbiddenIbanInText(val).detected;
}

function throwIfIbanZodIssue(issues: readonly z.ZodIssue[]): void {
  const ibanIssue = issues.find((i) => i.message === ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT);
  if (ibanIssue) {
    const lastSeg = ibanIssue.path[ibanIssue.path.length - 1];
    throw new AppError(
      400,
      ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT,
      'Câmpul conține date bancare care nu sunt permise în câmpuri text liber.',
      { field: typeof lastSeg === 'string' ? lastSeg : 'reason' }
    );
  }
}

const budgetReasonSchema = z
  .string()
  .trim()
  .min(3, 'Motivul alocării/modificării bugetului este obligatoriu (minimum 3 caractere).')
  .max(500, 'Motivul nu poate depăși 500 de caractere.')
  .refine(noForbiddenIbanRefinement, ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT);

const authorizationRefSchema = z
  .string()
  .trim()
  .min(1, 'Referința de autorizare nu poate fi goală.')
  .max(120, 'Referința de autorizare nu poate depăși 120 de caractere.')
  .refine(noForbiddenIbanRefinement, ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT);

export const OverspendJustificationSchema = z
  .string()
  .trim()
  .min(5, 'Justificarea depășirii bugetului trebuie să aibă minimum 5 caractere.')
  .max(1000, 'Justificarea depășirii bugetului nu poate depăși 1000 de caractere.')
  .refine(noForbiddenIbanRefinement, ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT);

export const BudgetIdParamsSchema = z.object({ id: resourceId }).strict();

export const BudgetCreateInputSchema = z
  .object({
    projectCode: projectCodeSchema,
    branch: BranchSchema,
    periodStart: IsoCalendarDateSchema,
    periodEnd: IsoCalendarDateSchema,
    limitMinor: z
      .number()
      .int('Limita bugetului trebuie să fie un număr întreg de bani')
      .min(0, 'Limita bugetului nu poate fi negativă')
      .max(
        P2_MAX_BUDGET_LIMIT_MINOR,
        `Limita bugetului nu poate depăși ${P2_MAX_BUDGET_LIMIT_MINOR} bani`
      ),
    reason: budgetReasonSchema,
    authorizationRef: authorizationRefSchema.nullable().optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.periodStart > data.periodEnd) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['periodEnd'],
        message: 'Data de final a perioadei trebuie să fie >= data de început.',
      });
    }
  });

export type BudgetCreateInput = z.infer<typeof BudgetCreateInputSchema>;

export function parseBudgetCreateInput(raw: unknown): BudgetCreateInput {
  const parsed = BudgetCreateInputSchema.safeParse(raw);
  if (!parsed.success) {
    throwIfIbanZodIssue(parsed.error.issues);
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Date invalide pentru crearea bugetului.',
      {
        issues: parsed.error.issues,
      }
    );
  }
  assertNoForbiddenIbanInFreeText(parsed.data.reason, 'reason');
  if (parsed.data.authorizationRef) {
    assertNoForbiddenIbanInFreeText(parsed.data.authorizationRef, 'authorizationRef');
  }
  return parsed.data;
}

export const BudgetPatchInputSchema = z
  .object({
    version: z.number().int().positive(),
    periodStart: IsoCalendarDateSchema.optional(),
    periodEnd: IsoCalendarDateSchema.optional(),
    limitMinor: z
      .number()
      .int('Limita bugetului trebuie să fie un număr întreg de bani')
      .min(0, 'Limita bugetului nu poate fi negativă')
      .max(
        P2_MAX_BUDGET_LIMIT_MINOR,
        `Limita bugetului nu poate depăși ${P2_MAX_BUDGET_LIMIT_MINOR} bani`
      )
      .optional(),
    reason: budgetReasonSchema,
    authorizationRef: authorizationRefSchema.nullable().optional(),
    confirmBelowCommitments: z.boolean().optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.periodStart && data.periodEnd && data.periodStart > data.periodEnd) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['periodEnd'],
        message: 'Data de final a perioadei trebuie să fie >= data de început.',
      });
    }
    if (
      data.periodStart === undefined &&
      data.periodEnd === undefined &&
      data.limitMinor === undefined &&
      data.authorizationRef === undefined
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['limitMinor'],
        message: 'Trebuie specificat cel puțin un câmp de actualizat.',
      });
    }
  });

export type BudgetPatchInput = z.infer<typeof BudgetPatchInputSchema>;

export function parseBudgetPatchInput(raw: unknown): BudgetPatchInput {
  const parsed = BudgetPatchInputSchema.safeParse(raw);
  if (!parsed.success) {
    throwIfIbanZodIssue(parsed.error.issues);
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Date invalide pentru actualizarea bugetului.',
      { issues: parsed.error.issues }
    );
  }
  assertNoForbiddenIbanInFreeText(parsed.data.reason, 'reason');
  if (parsed.data.authorizationRef) {
    assertNoForbiddenIbanInFreeText(parsed.data.authorizationRef, 'authorizationRef');
  }
  return parsed.data;
}

const page = z.coerce.number().int().min(1).max(10_000).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(25);

export const BudgetListQuerySchema = z
  .object({
    projectCode: projectCodeSchema.optional(),
    branch: BranchSchema.optional(),
    date: IsoCalendarDateSchema.optional(),
    includeConsolidated: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
    page,
    pageSize,
  })
  .strict();

export type BudgetListQuery = z.infer<typeof BudgetListQuerySchema>;

export const BudgetEntriesQuerySchema = z
  .object({
    page,
    pageSize,
    kind: z.nativeEnum(BudgetEntryKind).optional(),
    sourceType: z.nativeEnum(BudgetEntrySourceType).optional(),
  })
  .strict();

export type BudgetEntriesQuery = z.infer<typeof BudgetEntriesQuerySchema>;

export const BudgetImpactQuerySchema = z
  .object({
    projectCode: projectCodeSchema,
    branch: BranchSchema,
    amountMinor: z.coerce
      .number()
      .int('Suma trebuie să fie un număr întreg de bani')
      .min(0, 'Suma nu poate fi negativă')
      .max(P2_MAX_BUDGET_LIMIT_MINOR),
    referenceDate: IsoCalendarDateSchema.optional(),
    budgetId: resourceId.optional(),
    linkedAdvanceId: resourceId.optional(),
  })
  .strict();

export type BudgetImpactQuery = z.infer<typeof BudgetImpactQuerySchema>;

/**
 * Backward-compatible `POST /api/expenses/:id/approve` input schema (#95 / ADR-0005).
 * Accepts `{ version }` (G0/G1/G2 callers unchanged) OR `{ version, overspendJustification }`.
 */
export const ApproveExpenseInputSchema = z
  .object({
    version: z.number().int().positive(),
    overspendJustification: OverspendJustificationSchema.nullable().optional(),
  })
  .strict();

export type ApproveExpenseInput = z.infer<typeof ApproveExpenseInputSchema>;

export function parseApproveExpenseInput(raw: unknown): ApproveExpenseInput {
  const parsed = ApproveExpenseInputSchema.safeParse(raw);
  if (!parsed.success) {
    throwIfIbanZodIssue(parsed.error.issues);
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Date invalide pentru aprobare.', {
      issues: parsed.error.issues,
    });
  }
  if (parsed.data.overspendJustification) {
    assertNoForbiddenIbanInFreeText(parsed.data.overspendJustification, 'overspendJustification');
  }
  return parsed.data;
}
