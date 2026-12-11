/**
 * Shared Zod validation schemas for G0 Expense & Session API boundaries.
 *
 * Enforces:
 * - [PDF] p. 2: Server-side Zod validation for every input.
 * - [DECISION] E06: Free-text IBAN rejection (`SENSITIVE_DATA_FORBIDDEN_IN_TEXT`) on `rejectionReason`.
 * - [DECISION] E07: Exact 5-case PATCH IBAN semantics (`IBAN_EMPTY`, `IBAN_MASKED_PLACEHOLDER_NOT_ACCEPTED`).
 * - [DECISION] E09: Partial `DRAFT` saves vs complete `submit`/`resubmit` validation against static G0 projects.
 */

import { Branch, DocumentType } from '@prisma/client';
import { z } from 'zod';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import { isValidG0ProjectCode } from '@/shared/contracts/projects';
import { assertNoForbiddenIbanInFreeText } from '@/shared/privacy/iban-detector';
import {
  isMaskedIbanPlaceholder,
  isValidDemoIbanFormat,
  normalizeIban,
} from '@/shared/privacy/iban-mask';

/** Technical safe upper bound for a single line or expense total in bani (100,000,000.00 RON). */
export const MAX_AMOUNT_MINOR = 10_000_000_000;

export const BranchSchema = z.nativeEnum(Branch);
export const DocumentTypeSchema = z.nativeEnum(DocumentType);

export const SessionLoginInputSchema = z
  .object({
    seedUserId: z.string().trim().min(1, 'seedUserId is required').max(128),
  })
  .strict();

export type SessionLoginInput = z.infer<typeof SessionLoginInputSchema>;

/**
 * Validated IBAN field helper enforcing E07 semantics when provided as a non-null string.
 */
function validateProvidedIbanString(raw: string): string {
  if (raw.trim().length === 0) {
    throw new AppError(400, ERROR_CODES.IBAN_EMPTY, 'IBAN-ul nu poate fi gol.');
  }
  if (isMaskedIbanPlaceholder(raw)) {
    throw new AppError(
      400,
      ERROR_CODES.IBAN_MASKED_PLACEHOLDER_NOT_ACCEPTED,
      'Placeholder-ul mascat al IBAN-ului nu este acceptat ca valoare nouă.'
    );
  }
  if (!isValidDemoIbanFormat(raw)) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Format IBAN invalid pentru mediul demo.'
    );
  }
  return normalizeIban(raw);
}

/**
 * [DECISION] E09 — Partial DRAFT creation / line input.
 * Allows empty lines, incomplete fields, missing project, and missing IBAN.
 * Forbids client-supplied `status`, `authorId`, `totalMinor`.
 */
export const DraftExpenseLineInputSchema = z
  .object({
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Data trebuie să aibă formatul YYYY-MM-DD')
      .nullable()
      .optional(),
    supplier: z.string().trim().max(200).nullable().optional(),
    documentType: DocumentTypeSchema.nullable().optional(),
    documentNumber: z.string().trim().max(100).nullable().optional(),
    amountMinor: z
      .number()
      .int('Suma trebuie să fie un număr întreg de bani')
      .positive('Suma trebuie să fie strict pozitivă')
      .max(MAX_AMOUNT_MINOR)
      .nullable()
      .optional(),
  })
  .strict();

export type DraftExpenseLineInput = z.infer<typeof DraftExpenseLineInputSchema>;

export const DraftExpenseInputSchema = z
  .object({
    project: z
      .string()
      .trim()
      .refine((v) => isValidG0ProjectCode(v), 'Proiectul nu există în catalogul demo G0')
      .nullable()
      .optional(),
    branch: BranchSchema.optional(),
    iban: z.string().nullable().optional(),
    lines: z.array(DraftExpenseLineInputSchema).max(100).optional(),
  })
  .strict();

export type DraftExpenseInput = z.infer<typeof DraftExpenseInputSchema>;

export function parseDraftExpenseInput(raw: unknown): DraftExpenseInput {
  const parsed = DraftExpenseInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Date invalide pentru draft.', {
      issues: parsed.error.issues,
    });
  }
  const data = { ...parsed.data };
  if (typeof data.iban === 'string') {
    data.iban = validateProvidedIbanString(data.iban);
  }
  return data;
}

/**
 * [DECISION] E07 — Exact 5-case PATCH IBAN contract:
 * 1. `iban` property absent (`undefined`) -> preserve existing DB value
 * 2. `iban: "..."` non-empty -> validate and replace
 * 3. `iban: null` -> clear in DRAFT/REJECTED
 * 4. `iban: ""` or whitespace -> 400 IBAN_EMPTY
 * 5. Masked placeholder (e.g. `RO49 **** 1234`) -> 400 IBAN_MASKED_PLACEHOLDER_NOT_ACCEPTED
 *
 * Strictly rejects generic mutation of `status`, `authorId`, `branch`, `totalMinor`.
 */
export const ExpensePatchInputSchema = z
  .object({
    version: z.number().int().positive(),
    project: z
      .string()
      .trim()
      .refine((v) => isValidG0ProjectCode(v), 'Proiectul nu există în catalogul demo G0')
      .nullable()
      .optional(),
    iban: z.string().nullable().optional(),
  })
  .strict();

export interface ParsedExpensePatchInput {
  readonly version: number;
  readonly project?: string | null;
  /** Explicit discriminated action so callers never confuse omitted vs null. */
  readonly ibanAction:
    | { readonly kind: 'PRESERVE' }
    | { readonly kind: 'CLEAR' }
    | { readonly kind: 'REPLACE'; readonly value: string };
}

export function parseExpensePatchInput(raw: unknown): ParsedExpensePatchInput {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Payload JSON invalid.');
  }

  const record = raw as Record<string, unknown>;
  const hasIbanProp = Object.prototype.hasOwnProperty.call(record, 'iban');

  const parsed = ExpensePatchInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Date invalide pentru actualizare.', {
      issues: parsed.error.issues,
    });
  }

  let ibanAction: ParsedExpensePatchInput['ibanAction'];
  if (!hasIbanProp || parsed.data.iban === undefined) {
    ibanAction = { kind: 'PRESERVE' };
  } else if (parsed.data.iban === null) {
    ibanAction = { kind: 'CLEAR' };
  } else {
    const normalized = validateProvidedIbanString(parsed.data.iban);
    ibanAction = { kind: 'REPLACE', value: normalized };
  }

  return {
    version: parsed.data.version,
    ...(Object.prototype.hasOwnProperty.call(record, 'project')
      ? { project: parsed.data.project }
      : {}),
    ibanAction,
  };
}

/**
 * [DECISION] E09 — Full Submit / Resubmit validation schema.
 * Validates against the static fictional G0 demo project catalog (`ROSDC`, `MASTERCLASS`, `ROSPIN_ACADEMY`).
 */
export const SubmitExpenseLineSchema = z
  .object({
    id: z.string().min(1),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data documentului este obligatorie'),
    supplier: z.string().trim().min(1, 'Furnizorul este obligatoriu').max(200),
    documentType: DocumentTypeSchema,
    documentNumber: z.string().trim().min(1, 'Numărul documentului este obligatoriu').max(100),
    amountMinor: z
      .number()
      .int('Suma trebuie să fie un număr întreg de bani')
      .positive('Suma trebuie să fie strict pozitivă')
      .max(MAX_AMOUNT_MINOR),
    attachmentCount: z
      .number()
      .int()
      .min(1, 'Fiecare linie necesită cel puțin un document justificativ'),
  })
  .strict();

export const SubmitExpenseInputSchema = z
  .object({
    project: z
      .string()
      .trim()
      .min(1, 'Proiectul este obligatoriu')
      .refine((v) => isValidG0ProjectCode(v), 'Proiectul nu este valid în catalogul demo G0'),
    branch: BranchSchema,
    iban: z
      .string()
      .trim()
      .min(1, 'IBAN-ul este obligatoriu')
      .refine((v) => !isMaskedIbanPlaceholder(v), 'IBAN-ul nu poate fi un placeholder mascat')
      .refine((v) => isValidDemoIbanFormat(v), 'Format IBAN invalid pentru mediul demo'),
    lines: z
      .array(SubmitExpenseLineSchema)
      .min(1, 'Decontul trebuie să conțină cel puțin o linie de cheltuială'),
  })
  .strict();

export type SubmitExpenseInput = z.infer<typeof SubmitExpenseInputSchema>;

/**
 * [PDF] p. 7 & [DECISION] E06 — Rejection input (mandatory non-trivial reason, free-text IBAN forbidden).
 */
export const RejectExpenseInputSchema = z
  .object({
    version: z.number().int().positive(),
    reason: z
      .string()
      .trim()
      .min(5, 'Motivul respingerii este obligatoriu (minimum 5 caractere).')
      .max(1000, 'Motivul respingerii depășește 1000 de caractere.'),
  })
  .strict();

export type RejectExpenseInput = z.infer<typeof RejectExpenseInputSchema>;

export function parseRejectExpenseInput(raw: unknown): RejectExpenseInput {
  const parsed = RejectExpenseInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Motivul respingerii este invalid.', {
      issues: parsed.error.issues,
    });
  }
  assertNoForbiddenIbanInFreeText(parsed.data.reason, 'reason');
  return parsed.data;
}

export const WorkflowActionInputSchema = z
  .object({
    version: z.number().int().positive(),
  })
  .strict();

export type WorkflowActionInput = z.infer<typeof WorkflowActionInputSchema>;
