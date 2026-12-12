/**
 * Frozen Zod validation schemas & parsers for P2 Advance Lifecycle, Association,
 * Reconciliation (Scenarios 1-3), Scenario 4 Full Return, and Operational PDFs (#95 / P2-02, ADR-0005).
 *
 * Enforces:
 * - Integer minor units (`1..P2_MAX_ADVANCE_AMOUNT_MINOR`) — NEVER float.
 * - E06 free-text IBAN rejection (`400 SENSITIVE_DATA_FORBIDDEN_IN_TEXT`) across `purpose`,
 *   `reason`, `overspendJustification`, `reference`, and `note`.
 * - Backward-compatible `PayExpenseInputSchema` (`{ version }` or `{ version, settlementConfirmation }`).
 */

import { AdvanceDocumentKind, AdvanceStatus } from '@prisma/client';
import { z } from 'zod';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import { P2_MAX_ADVANCE_AMOUNT_MINOR } from '@/shared/contracts/p2-contracts';
import {
  assertNoForbiddenIbanInFreeText,
  detectForbiddenIbanInText,
} from '@/shared/privacy/iban-detector';
import { BranchSchema, IsoCalendarDateSchema } from './expense-schemas';
import { OverspendJustificationSchema } from './p2-budget-schemas';

const resourceId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/, 'ID resursă invalid');
const projectCodeSchema = z
  .string()
  .trim()
  .min(1, 'Proiectul este obligatoriu')
  .max(80, 'Codul proiectului depășește 80 de caractere')
  .regex(/^[A-Z0-9_-]+$/, 'Codul proiectului este invalid');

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
      { field: typeof lastSeg === 'string' ? lastSeg : 'purpose' }
    );
  }
}

const advancePurposeSchema = z
  .string()
  .trim()
  .min(5, 'Scopul avansului este obligatoriu (minimum 5 caractere).')
  .max(1000, 'Scopul avansului nu poate depăși 1000 de caractere.')
  .refine(noForbiddenIbanRefinement, ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT);

const advanceReasonSchema = z
  .string()
  .trim()
  .min(5, 'Motivul este obligatoriu (minimum 5 caractere).')
  .max(1000, 'Motivul nu poate depăși 1000 de caractere.')
  .refine(noForbiddenIbanRefinement, ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT);

const transferReferenceSchema = z
  .string()
  .trim()
  .min(2, 'Referința transferului este obligatorie (minimum 2 caractere).')
  .max(120, 'Referința transferului nu poate depăși 120 de caractere.')
  .refine(noForbiddenIbanRefinement, ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT);

const reconciliationNoteSchema = z
  .string()
  .trim()
  .min(1, 'Nota de reconciliere nu poate fi goală.')
  .max(1000, 'Nota de reconciliere nu poate depăși 1000 de caractere.')
  .refine(noForbiddenIbanRefinement, ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT);

const positiveAdvanceMinorSchema = z
  .number()
  .int('Suma avansului trebuie să fie un număr întreg de bani')
  .positive('Suma avansului trebuie să fie strict pozitivă')
  .max(
    P2_MAX_ADVANCE_AMOUNT_MINOR,
    `Suma avansului nu poate depăși ${P2_MAX_ADVANCE_AMOUNT_MINOR} bani`
  );

export const AdvanceIdParamsSchema = z.object({ id: resourceId }).strict();

export const AdvanceCreateInputSchema = z
  .object({
    project: projectCodeSchema,
    branch: BranchSchema.optional(),
    requestedMinor: positiveAdvanceMinorSchema,
    purpose: advancePurposeSchema,
  })
  .strict();

export type AdvanceCreateInput = z.infer<typeof AdvanceCreateInputSchema>;

export function parseAdvanceCreateInput(raw: unknown): AdvanceCreateInput {
  const parsed = AdvanceCreateInputSchema.safeParse(raw);
  if (!parsed.success) {
    throwIfIbanZodIssue(parsed.error.issues);
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Date invalide pentru cererea de avans.',
      {
        issues: parsed.error.issues,
      }
    );
  }
  assertNoForbiddenIbanInFreeText(parsed.data.purpose, 'purpose');
  return parsed.data;
}

export const AdvancePatchInputSchema = z
  .object({
    version: z.number().int().positive(),
    project: projectCodeSchema.optional(),
    requestedMinor: positiveAdvanceMinorSchema.optional(),
    purpose: advancePurposeSchema.optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (
      data.project === undefined &&
      data.requestedMinor === undefined &&
      data.purpose === undefined
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['purpose'],
        message: 'Trebuie specificat cel puțin un câmp de actualizat.',
      });
    }
  });

export type AdvancePatchInput = z.infer<typeof AdvancePatchInputSchema>;

export function parseAdvancePatchInput(raw: unknown): AdvancePatchInput {
  const parsed = AdvancePatchInputSchema.safeParse(raw);
  if (!parsed.success) {
    throwIfIbanZodIssue(parsed.error.issues);
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Date invalide pentru actualizarea avansului.',
      { issues: parsed.error.issues }
    );
  }
  if (parsed.data.purpose) {
    assertNoForbiddenIbanInFreeText(parsed.data.purpose, 'purpose');
  }
  return parsed.data;
}

export const AdvanceWorkflowActionInputSchema = z
  .object({
    version: z.number().int().positive(),
  })
  .strict();

export type AdvanceWorkflowActionInput = z.infer<typeof AdvanceWorkflowActionInputSchema>;

export const ApproveAdvanceInputSchema = z
  .object({
    version: z.number().int().positive(),
    overspendJustification: OverspendJustificationSchema.nullable().optional(),
  })
  .strict();

export type ApproveAdvanceInput = z.infer<typeof ApproveAdvanceInputSchema>;

export function parseApproveAdvanceInput(raw: unknown): ApproveAdvanceInput {
  const parsed = ApproveAdvanceInputSchema.safeParse(raw);
  if (!parsed.success) {
    throwIfIbanZodIssue(parsed.error.issues);
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Date invalide pentru aprobarea avansului.',
      {
        issues: parsed.error.issues,
      }
    );
  }
  if (parsed.data.overspendJustification) {
    assertNoForbiddenIbanInFreeText(parsed.data.overspendJustification, 'overspendJustification');
  }
  return parsed.data;
}

export const RejectAdvanceInputSchema = z
  .object({
    version: z.number().int().positive(),
    reason: advanceReasonSchema,
  })
  .strict();

export type RejectAdvanceInput = z.infer<typeof RejectAdvanceInputSchema>;

export function parseRejectAdvanceInput(raw: unknown): RejectAdvanceInput {
  const parsed = RejectAdvanceInputSchema.safeParse(raw);
  if (!parsed.success) {
    throwIfIbanZodIssue(parsed.error.issues);
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Motivul respingerii este invalid.', {
      issues: parsed.error.issues,
    });
  }
  assertNoForbiddenIbanInFreeText(parsed.data.reason, 'reason');
  return parsed.data;
}

export const IssueAdvanceInputSchema = z
  .object({
    version: z.number().int().positive(),
    /** Optional explicit echo; service enforces `issuedMinor === requestedMinor` (`409 ADVANCE_ISSUED_AMOUNT_MISMATCH`). */
    issuedMinor: positiveAdvanceMinorSchema.optional(),
    transactionDate: IsoCalendarDateSchema,
    reference: transferReferenceSchema,
  })
  .strict();

export type IssueAdvanceInput = z.infer<typeof IssueAdvanceInputSchema>;

export function parseIssueAdvanceInput(raw: unknown): IssueAdvanceInput {
  const parsed = IssueAdvanceInputSchema.safeParse(raw);
  if (!parsed.success) {
    throwIfIbanZodIssue(parsed.error.issues);
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Date invalide pentru emiterea avansului.',
      {
        issues: parsed.error.issues,
      }
    );
  }
  assertNoForbiddenIbanInFreeText(parsed.data.reference, 'reference');
  return parsed.data;
}

export const ExtendAdvanceDeadlineInputSchema = z
  .object({
    version: z.number().int().positive(),
    newDueDate: IsoCalendarDateSchema,
    reason: advanceReasonSchema,
  })
  .strict();

export type ExtendAdvanceDeadlineInput = z.infer<typeof ExtendAdvanceDeadlineInputSchema>;

export function parseExtendAdvanceDeadlineInput(raw: unknown): ExtendAdvanceDeadlineInput {
  const parsed = ExtendAdvanceDeadlineInputSchema.safeParse(raw);
  if (!parsed.success) {
    throwIfIbanZodIssue(parsed.error.issues);
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Date invalide pentru prelungirea termenului de decontare.',
      { issues: parsed.error.issues }
    );
  }
  assertNoForbiddenIbanInFreeText(parsed.data.reason, 'reason');
  return parsed.data;
}

export const LinkAdvanceToExpenseInputSchema = z
  .object({
    advanceId: resourceId,
    expenseVersion: z.number().int().positive().optional(),
  })
  .strict();

export type LinkAdvanceToExpenseInput = z.infer<typeof LinkAdvanceToExpenseInputSchema>;

export function parseLinkAdvanceToExpenseInput(raw: unknown): LinkAdvanceToExpenseInput {
  const parsed = LinkAdvanceToExpenseInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Date invalide pentru asocierea avansului.',
      { issues: parsed.error.issues }
    );
  }
  return parsed.data;
}

export const SettlementConfirmationInputSchema = z
  .object({
    transactionDate: IsoCalendarDateSchema.optional(),
    reference: transferReferenceSchema.optional(),
    note: reconciliationNoteSchema.nullable().optional(),
    confirmZeroDifference: z.boolean().optional(),
  })
  .strict();

export type SettlementConfirmationInput = z.infer<typeof SettlementConfirmationInputSchema>;

/**
 * Backward-compatible `POST /api/expenses/:id/pay` input schema (#95 / ADR-0005).
 * Accepts `{ version }` (ordinary expenses) OR `{ version, settlementConfirmation }` (advance-linked expenses).
 */
export const PayExpenseInputSchema = z
  .object({
    version: z.number().int().positive(),
    settlementConfirmation: SettlementConfirmationInputSchema.optional(),
  })
  .strict();

export type PayExpenseInput = z.infer<typeof PayExpenseInputSchema>;

export function parsePayExpenseInput(raw: unknown): PayExpenseInput {
  const parsed = PayExpenseInputSchema.safeParse(raw);
  if (!parsed.success) {
    throwIfIbanZodIssue(parsed.error.issues);
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Date invalide pentru finalizarea plății.',
      {
        issues: parsed.error.issues,
      }
    );
  }
  if (parsed.data.settlementConfirmation?.reference) {
    assertNoForbiddenIbanInFreeText(
      parsed.data.settlementConfirmation.reference,
      'reconciliationReference'
    );
  }
  if (parsed.data.settlementConfirmation?.note) {
    assertNoForbiddenIbanInFreeText(parsed.data.settlementConfirmation.note, 'reconciliationNote');
  }
  return parsed.data;
}

/**
 * Scenario 4 (`FULL_RETURN_WITHOUT_EXPENSE`): full advance return without creating any fictitious Expense.
 */
export const FullReturnAdvanceInputSchema = z
  .object({
    version: z.number().int().positive(),
    /** Optional explicit echo; service enforces `amountMinor === issuedMinor`. */
    amountMinor: positiveAdvanceMinorSchema.optional(),
    transactionDate: IsoCalendarDateSchema,
    reference: transferReferenceSchema,
    note: reconciliationNoteSchema.nullable().optional(),
  })
  .strict();

export type FullReturnAdvanceInput = z.infer<typeof FullReturnAdvanceInputSchema>;

export function parseFullReturnAdvanceInput(raw: unknown): FullReturnAdvanceInput {
  const parsed = FullReturnAdvanceInputSchema.safeParse(raw);
  if (!parsed.success) {
    throwIfIbanZodIssue(parsed.error.issues);
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Date invalide pentru restituirea integrală a avansului.',
      { issues: parsed.error.issues }
    );
  }
  assertNoForbiddenIbanInFreeText(parsed.data.reference, 'reconciliationReference');
  if (parsed.data.note) {
    assertNoForbiddenIbanInFreeText(parsed.data.note, 'reconciliationNote');
  }
  return parsed.data;
}

const page = z.coerce.number().int().min(1).max(10_000).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(25);

export const AdvanceListQuerySchema = z
  .object({
    status: z.nativeEnum(AdvanceStatus).optional(),
    branch: BranchSchema.optional(),
    project: projectCodeSchema.optional(),
    page,
    pageSize,
  })
  .strict();

export type AdvanceListQuery = z.infer<typeof AdvanceListQuerySchema>;

export const OutstandingAdvancesQuerySchema = z
  .object({
    overdueOnly: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
    branch: BranchSchema.optional(),
    project: projectCodeSchema.optional(),
    page,
    pageSize,
  })
  .strict();

export type OutstandingAdvancesQuery = z.infer<typeof OutstandingAdvancesQuerySchema>;

export const GenerateAdvanceDocumentInputSchema = z
  .object({
    kind: z.nativeEnum(AdvanceDocumentKind),
  })
  .strict();

export type GenerateAdvanceDocumentInput = z.infer<typeof GenerateAdvanceDocumentInputSchema>;
