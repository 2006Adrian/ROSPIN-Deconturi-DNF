/**
 * Shared Zod validation schemas for G0 Expense & Session API boundaries.
 *
 * Enforces:
 * - [PDF] p. 2: Server-side Zod validation for every input.
 * - [V1] §3.3 & §13.2: Integer minor units consistent with PostgreSQL 32-bit `INT4` (no overflow).
 * - [V1] §4.3: Strictly synthetic `TEST` demo IBANs only (real IBANs rejected).
 * - [DECISION] E06: Free-text IBAN rejection (`SENSITIVE_DATA_FORBIDDEN_IN_TEXT`) on `rejectionReason`.
 * - [DECISION] E07: Exact 5-case PATCH IBAN semantics (`IBAN_EMPTY`, `IBAN_MASKED_PLACEHOLDER_NOT_ACCEPTED`).
 * - [DECISION] E09: Partial `DRAFT` saves vs server-authoritative PostgreSQL snapshot validation on `submit`/`resubmit`.
 */

import {
  AttachmentAutoRedactionStatus,
  AttachmentSensitivityStatus,
  Branch,
  DocumentType,
} from '@prisma/client';
import { z } from 'zod';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import { isValidG0ProjectCode } from '@/shared/contracts/projects';
import {
  hasVerifiedRedactedCopy,
  isAttachmentDtoReadyForCoordinatorReview,
  isAttachmentReadyForCoordinatorReview,
} from '@/shared/privacy/attachment-e01';
import {
  assertNoForbiddenIbanInFreeText,
  detectForbiddenIbanInText,
} from '@/shared/privacy/iban-detector';
import {
  isMaskedIbanPlaceholder,
  isValidDemoIbanFormat,
  normalizeIban,
} from '@/shared/privacy/iban-mask';

/** PostgreSQL signed 32-bit INT4 maximum (Prisma `Int` upper bound). */
export const PG_INT4_MAX = 2_147_483_647;

/** Maximum number of expense lines per expense. */
export const MAX_EXPENSE_LINES = 100;

/**
 * Technical safe upper bound for a single line in bani (10,000,000.00 RON).
 * Strictly below PostgreSQL INT4 max (`2,147,483,647`).
 */
export const MAX_LINE_AMOUNT_MINOR = 1_000_000_000;

/**
 * Technical safe upper bound for the aggregate expense total in bani (20,000,000.00 RON).
 * Strictly below PostgreSQL INT4 max (`2,147,483,647`) so multi-line sums can never overflow DB `Int`.
 */
export const MAX_EXPENSE_TOTAL_MINOR = 2_000_000_000;

/** Alias for single-line upper bound (kept for contract clarity). */
export const MAX_AMOUNT_MINOR = MAX_LINE_AMOUNT_MINOR;

/** Allowed attachment MIME types per [PDF] p. 7 & [V1] §6 (SVG/HTML/executables blocked). */
export const ALLOWED_ATTACHMENT_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'application/pdf',
] as const;

export const DEFAULT_MAX_UPLOAD_SIZE_BYTES = 10 * 1024 * 1024; // 10 MiB

export const BranchSchema = z.nativeEnum(Branch);
export const DocumentTypeSchema = z.nativeEnum(DocumentType);
export const AttachmentSensitivityStatusSchema = z.nativeEnum(AttachmentSensitivityStatus);
export const AttachmentAutoRedactionStatusSchema = z.nativeEnum(AttachmentAutoRedactionStatus);
export const AllowedAttachmentMimeTypeSchema = z.enum(ALLOWED_ATTACHMENT_MIME_TYPES);

/**
 * Validates that a `YYYY-MM-DD` string is a real Gregorian calendar date
 * (rejects e.g. `2026-99-99`, `2026-02-31`, `2026-02-29`; accepts `2024-02-29`).
 */
export function isValidIsoCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parts = value.split('-');
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return false;
  }
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

export const IsoCalendarDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Data trebuie să aibă formatul YYYY-MM-DD')
  .refine(isValidIsoCalendarDate, 'Data trebuie să fie o dată calendaristică validă');

/**
 * Re-export the single authoritative E01 attachment predicates (`src/shared/privacy/attachment-e01.ts`).
 */
export {
  hasVerifiedRedactedCopy,
  isAttachmentDtoReadyForCoordinatorReview,
  isAttachmentReadyForCoordinatorReview,
};

export const SessionLoginInputSchema = z
  .object({
    seedUserId: z.string().trim().min(1, 'seedUserId is required').max(128),
  })
  .strict();

export type SessionLoginInput = z.infer<typeof SessionLoginInputSchema>;

/**
 * Sums integer line amounts safely and enforces the PostgreSQL `INT4`-safe aggregate limit.
 * Never uses floating-point arithmetic.
 */
export function sumExpenseLinesMinor(amounts: readonly number[]): number {
  let total = 0;
  for (const amount of amounts) {
    if (!Number.isInteger(amount) || amount <= 0 || amount > MAX_LINE_AMOUNT_MINOR) {
      throw new AppError(
        400,
        ERROR_CODES.VALIDATION_ERROR,
        `Suma liniei trebuie să fie un întreg între 1 și ${MAX_LINE_AMOUNT_MINOR} bani.`
      );
    }
    total += amount;
    if (total > MAX_EXPENSE_TOTAL_MINOR) {
      throw new AppError(
        400,
        ERROR_CODES.VALIDATION_ERROR,
        `Totalul decontului depășește limita tehnică admisă (${MAX_EXPENSE_TOTAL_MINOR} bani).`
      );
    }
  }
  return total;
}

/**
 * Validated IBAN field helper enforcing E07 semantics + V1 §4.3 synthetic-only demo IBAN rule.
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
      'În mediul demo sunt acceptate exclusiv IBAN-uri evident fictive cu markerul TEST (ex: RO00TEST0000000000001234).'
    );
  }
  return normalizeIban(raw);
}

/** Scale factor for deterministic integer exchange rates (`1.000000 = 1_000_000`). */
export const EXCHANGE_RATE_MICROS_SCALE = 1_000_000n;

/** Maximum integer scaled exchange rate × 1,000,000 (1,000.000000 RON per foreign unit, INT4-safe). */
export const MAX_EXCHANGE_RATE_MICROS = 1_000_000_000;

/**
 * Deterministic `BigInt` foreign-currency-to-RON conversion using half-up rounding (`#69` / `#72` / ADR-0004).
 * Never uses floating-point arithmetic. Rejects results `< 1` ban (underflow) or `> MAX_LINE_AMOUNT_MINOR` (overflow).
 */
export function convertForeignAmountToRonMinor(
  originalAmountMinor: number,
  exchangeRateMicros: number
): number {
  if (
    !Number.isInteger(originalAmountMinor) ||
    originalAmountMinor <= 0 ||
    originalAmountMinor > MAX_LINE_AMOUNT_MINOR
  ) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      `Suma în moneda originală trebuie să fie un întreg între 1 și ${MAX_LINE_AMOUNT_MINOR} unități minore.`
    );
  }
  if (
    !Number.isInteger(exchangeRateMicros) ||
    exchangeRateMicros <= 0 ||
    exchangeRateMicros > MAX_EXCHANGE_RATE_MICROS
  ) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      `Cursul de schimb (micros) trebuie să fie un întreg între 1 și ${MAX_EXCHANGE_RATE_MICROS}.`
    );
  }
  const converted =
    (BigInt(originalAmountMinor) * BigInt(exchangeRateMicros) + 500_000n) /
    EXCHANGE_RATE_MICROS_SCALE;
  if (converted < 1n) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Suma convertită în RON trebuie să fie cel puțin 1 ban (0.01 RON).'
    );
  }
  if (converted > BigInt(MAX_LINE_AMOUNT_MINOR)) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      `Suma convertită în RON depășește limita tehnică admisă (${MAX_LINE_AMOUNT_MINOR} bani).`
    );
  }
  return Number(converted);
}

export const CurrencyCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, 'Moneda trebuie să fie un cod ISO-4217 din 3 litere (ex: RON, EUR, USD).');

function noForbiddenIbanRefinement(val: string | null | undefined): boolean {
  return !val || !detectForbiddenIbanInText(val).detected;
}

/**
 * [DECISION] E09 & ADR-0004 (#69 / #72) — Partial DRAFT creation / line input.
 * Allows empty lines, incomplete fields, missing project, and missing IBAN.
 * Supports additive ROSPIN Google Form fields (`supplierCui`, `description`) and coherent
 * foreign-currency conversion metadata (`originalCurrency`, `originalAmountMinor`,
 * `exchangeRateMicros`, `exchangeRateDate`, `exchangeRateSource`).
 * Forbids client-supplied `status`, `authorId`, `totalMinor`, and `exchangeRateVerified*`.
 *
 * Defense in depth: `description`, `supplierCui`, and `exchangeRateSource` reject E06 IBANs
 * directly on the base schema so `.extend()` callers (`AddLineInputSchema`, `PatchLineInputSchema`)
 * can never bypass E06. Downstream parsers should also invoke `assertLineFreeTextSafe` and
 * `validateForeignCurrencyLineCoherence` to emit exact `400 SENSITIVE_DATA_FORBIDDEN_IN_TEXT`.
 */
export const DraftExpenseLineInputSchema = z
  .object({
    date: IsoCalendarDateSchema.nullable().optional(),
    supplier: z.string().trim().max(200).nullable().optional(),
    supplierCui: z
      .string()
      .trim()
      .max(32)
      .refine(noForbiddenIbanRefinement, ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT)
      .nullable()
      .optional(),
    description: z
      .string()
      .trim()
      .max(500)
      .refine(noForbiddenIbanRefinement, ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT)
      .nullable()
      .optional(),
    documentType: DocumentTypeSchema.nullable().optional(),
    documentNumber: z.string().trim().max(100).nullable().optional(),
    amountMinor: z
      .number()
      .int('Suma trebuie să fie un număr întreg de bani')
      .positive('Suma trebuie să fie strict pozitivă')
      .max(MAX_LINE_AMOUNT_MINOR, `Suma liniei nu poate depăși ${MAX_LINE_AMOUNT_MINOR} bani`)
      .nullable()
      .optional(),
    originalCurrency: CurrencyCodeSchema.nullable().optional(),
    originalAmountMinor: z
      .number()
      .int('Suma în moneda originală trebuie să fie un întreg (unități minore)')
      .positive('Suma în moneda originală trebuie să fie strict pozitivă')
      .max(
        MAX_LINE_AMOUNT_MINOR,
        `Suma în moneda originală nu poate depăși ${MAX_LINE_AMOUNT_MINOR} unități minore`
      )
      .nullable()
      .optional(),
    exchangeRateMicros: z
      .number()
      .int('Cursul de schimb trebuie să fie un întreg scalat (× 1.000.000)')
      .positive('Cursul de schimb trebuie să fie strict pozitiv')
      .max(MAX_EXCHANGE_RATE_MICROS, 'Cursul de schimb depășește limita tehnică admisă')
      .nullable()
      .optional(),
    exchangeRateDate: IsoCalendarDateSchema.nullable().optional(),
    exchangeRateSource: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .refine(noForbiddenIbanRefinement, ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT)
      .nullable()
      .optional(),
  })
  .strict();

export type DraftExpenseLineInput = z.infer<typeof DraftExpenseLineInputSchema>;

export interface ForeignCurrencyLineFields {
  readonly amountMinor?: number | null;
  readonly originalCurrency?: string | null;
  readonly originalAmountMinor?: number | null;
  readonly exchangeRateMicros?: number | null;
  readonly exchangeRateDate?: string | null;
  readonly exchangeRateSource?: string | null;
}

/**
 * Validates cross-field foreign-currency coherence, converted RON bounds (`1..MAX_LINE_AMOUNT_MINOR`),
 * and optional `amountMinor` consistency for an `ExpenseLine` input or persisted snapshot (#69 / ADR-0004).
 * Kept separate from `DraftExpenseLineInputSchema` so downstream modules can `.extend()` the base ZodObject.
 */
export function validateForeignCurrencyLineCoherence(
  line: ForeignCurrencyLineFields
): z.ZodIssue[] {
  const issues: z.ZodIssue[] = [];
  const isForeign = typeof line.originalCurrency === 'string' && line.originalCurrency !== 'RON';
  const hasAnyForeignMeta =
    line.originalAmountMinor != null ||
    line.exchangeRateMicros != null ||
    line.exchangeRateDate != null ||
    line.exchangeRateSource != null;

  if (!isForeign && hasAnyForeignMeta) {
    issues.push({
      code: z.ZodIssueCode.custom,
      path: ['originalCurrency'],
      message:
        'Metadatele de curs valutar pot fi furnizate doar când moneda originală este diferită de RON.',
    });
    return issues;
  }

  if (isForeign) {
    if (line.originalAmountMinor == null) {
      issues.push({
        code: z.ZodIssueCode.custom,
        path: ['originalAmountMinor'],
        message: 'Suma în moneda originală este obligatorie pentru cheltuieli în valută.',
      });
    }
    if (line.exchangeRateMicros == null) {
      issues.push({
        code: z.ZodIssueCode.custom,
        path: ['exchangeRateMicros'],
        message: 'Cursul de schimb (micros) este obligatoriu pentru cheltuieli în valută.',
      });
    }
    if (line.exchangeRateDate == null) {
      issues.push({
        code: z.ZodIssueCode.custom,
        path: ['exchangeRateDate'],
        message: 'Data cursului de schimb este obligatorie pentru cheltuieli în valută.',
      });
    }
    if (line.exchangeRateSource == null || line.exchangeRateSource.trim().length === 0) {
      issues.push({
        code: z.ZodIssueCode.custom,
        path: ['exchangeRateSource'],
        message: 'Sursa cursului de schimb este obligatorie pentru cheltuieli în valută.',
      });
    }

    if (
      typeof line.originalAmountMinor === 'number' &&
      typeof line.exchangeRateMicros === 'number' &&
      Number.isInteger(line.originalAmountMinor) &&
      line.originalAmountMinor > 0 &&
      Number.isInteger(line.exchangeRateMicros) &&
      line.exchangeRateMicros > 0
    ) {
      const converted =
        (BigInt(line.originalAmountMinor) * BigInt(line.exchangeRateMicros) + 500_000n) /
        EXCHANGE_RATE_MICROS_SCALE;
      if (converted < 1n) {
        issues.push({
          code: z.ZodIssueCode.custom,
          path: ['originalAmountMinor'],
          message: 'Suma convertită în RON trebuie să fie cel puțin 1 ban (0.01 RON).',
        });
      } else if (converted > BigInt(MAX_LINE_AMOUNT_MINOR)) {
        issues.push({
          code: z.ZodIssueCode.custom,
          path: ['originalAmountMinor'],
          message: `Suma convertită în RON depășește limita tehnică admisă (${MAX_LINE_AMOUNT_MINOR} bani).`,
        });
      } else if (typeof line.amountMinor === 'number' && BigInt(line.amountMinor) !== converted) {
        issues.push({
          code: z.ZodIssueCode.custom,
          path: ['amountMinor'],
          message:
            'Suma în RON trebuie să corespundă conversiei deterministe (half-up) din moneda originală.',
        });
      }
    }
  }

  return issues;
}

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
    lines: z.array(DraftExpenseLineInputSchema).max(MAX_EXPENSE_LINES).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (!data.lines) return;
    let total = 0;
    for (let i = 0; i < data.lines.length; i++) {
      const line = data.lines[i]!;
      const currencyIssues = validateForeignCurrencyLineCoherence(line);
      for (const issue of currencyIssues) {
        ctx.addIssue({
          ...issue,
          path: ['lines', i, ...issue.path],
        });
      }
      let effectiveAmountMinor: number | null =
        typeof line.amountMinor === 'number' ? line.amountMinor : null;
      if (
        effectiveAmountMinor === null &&
        currencyIssues.length === 0 &&
        typeof line.originalCurrency === 'string' &&
        line.originalCurrency !== 'RON' &&
        typeof line.originalAmountMinor === 'number' &&
        typeof line.exchangeRateMicros === 'number'
      ) {
        effectiveAmountMinor = convertForeignAmountToRonMinor(
          line.originalAmountMinor,
          line.exchangeRateMicros
        );
      }
      if (typeof effectiveAmountMinor === 'number') {
        total += effectiveAmountMinor;
        if (total > MAX_EXPENSE_TOTAL_MINOR) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['lines'],
            message: `Totalul cumulat al liniilor depășește limita tehnică admisă (${MAX_EXPENSE_TOTAL_MINOR} bani).`,
          });
          return;
        }
      }
    }
  });

export type DraftExpenseInput = z.infer<typeof DraftExpenseInputSchema>;

function throwIfIbanZodIssue(issues: readonly z.ZodIssue[]): void {
  const ibanIssue = issues.find((i) => i.message === ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT);
  if (ibanIssue) {
    const lastSeg = ibanIssue.path[ibanIssue.path.length - 1];
    throw new AppError(
      400,
      ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT,
      'Câmpul conține date bancare care trebuie introduse numai în câmpul dedicat.',
      { field: typeof lastSeg === 'string' ? lastSeg : 'description' }
    );
  }
}

/**
 * Enforces E06 IBAN-in-free-text prohibition (`400 SENSITIVE_DATA_FORBIDDEN_IN_TEXT`) on additive
 * `ExpenseLine` free-text fields (`description`, `supplierCui`, `exchangeRateSource`).
 * Exported so downstream line route parsers (`AddLineInputSchema`, `PatchLineInputSchema`) reuse it.
 */
export function assertLineFreeTextSafe(line: {
  readonly description?: string | null;
  readonly supplierCui?: string | null;
  readonly exchangeRateSource?: string | null;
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

/**
 * Validates a single line input and enforces E06 IBAN-in-free-text prohibition
 * (`400 SENSITIVE_DATA_FORBIDDEN_IN_TEXT`) on `description`, `supplierCui`, and `exchangeRateSource`.
 */
export function parseDraftExpenseLineInput(raw: unknown): DraftExpenseLineInput {
  const parsed = DraftExpenseLineInputSchema.safeParse(raw);
  if (!parsed.success) {
    throwIfIbanZodIssue(parsed.error.issues);
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Date invalide pentru linia de decont.', {
      issues: parsed.error.issues,
    });
  }
  const currencyIssues = validateForeignCurrencyLineCoherence(parsed.data);
  if (currencyIssues.length > 0) {
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Metadate valutare invalide.', {
      issues: currencyIssues,
    });
  }
  assertLineFreeTextSafe(parsed.data);
  return parsed.data;
}

export function parseDraftExpenseInput(raw: unknown): DraftExpenseInput {
  const parsed = DraftExpenseInputSchema.safeParse(raw);
  if (!parsed.success) {
    throwIfIbanZodIssue(parsed.error.issues);
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Date invalide pentru draft.', {
      issues: parsed.error.issues,
    });
  }
  const data = { ...parsed.data };
  if (typeof data.iban === 'string') {
    data.iban = validateProvidedIbanString(data.iban);
  }
  if (data.lines) {
    for (const line of data.lines) {
      assertLineFreeTextSafe(line);
    }
  }
  return data;
}

/**
 * [DECISION] E07 — Exact 5-case PATCH IBAN contract:
 * 1. `iban` property absent (`undefined`) -> preserve existing DB value
 * 2. `iban: "..."` non-empty -> validate (synthetic demo IBAN only) and replace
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
 * [DECISION] E09 — Server-authoritative PostgreSQL snapshot validation for `submit` / `resubmit`.
 *
 * IMPORTANT SECURITY BOUNDARY:
 * - NEVER apply this schema directly to an untrusted client HTTP body.
 * - Client HTTP requests to `POST /api/expenses/:id/submit` MUST be parsed with `WorkflowActionInputSchema`
 *   (`{ version }` only).
 * - The workflow service loads the persisted `Expense`, its `ExpenseLine[]`, and each line's actual
 *   persisted `Attachment[]` from PostgreSQL inside the transaction, then validates that DB snapshot
 *   with `validatePersistedExpenseForSubmit()`.
 * - `branch` comes strictly from the persisted authorized expense, and attachment completeness is
 *   derived strictly from persisted `Attachment` rows (valid MIME type, size bounds, classification).
 */
export function buildPersistedSubmitExpenseSnapshotSchema(
  maxUploadSizeBytes: number = DEFAULT_MAX_UPLOAD_SIZE_BYTES
) {
  const attachmentSchema = z
    .object({
      id: z.string().min(1),
      mimeType: AllowedAttachmentMimeTypeSchema,
      sizeBytes: z
        .number()
        .int('Dimensiunea fișierului trebuie să fie un întreg pozitiv')
        .positive('Fișierul atașat nu poate fi gol')
        .max(maxUploadSizeBytes, `Fișierul depășește limita de ${maxUploadSizeBytes} octeți`),
      sensitivityStatus: AttachmentSensitivityStatusSchema,
      autoRedactionStatus: AttachmentAutoRedactionStatusSchema.optional(),
      redactedStorageKey: z.string().nullable().optional().default(null),
      redactionVerifiedAt: z
        .union([z.date(), z.string().datetime()])
        .nullable()
        .optional()
        .default(null),
    })
    .strict()
    .superRefine((att, ctx) => {
      if (!isAttachmentReadyForCoordinatorReview(att)) {
        const missingKey =
          typeof att.redactedStorageKey !== 'string' || att.redactedStorageKey.trim().length === 0;
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [missingKey ? 'redactedStorageKey' : 'redactionVerifiedAt'],
          message:
            'Atașamentele UNCLASSIFIED, RESTRICTED_SENSITIVE sau cu auto-redactare eșuată necesită o copie redactată stocată și verificată (E01/E09).',
        });
      }
    });

  const lineSchema = z
    .object({
      id: z.string().min(1),
      date: IsoCalendarDateSchema,
      supplier: z.string().trim().min(1, 'Furnizorul este obligatoriu').max(200),
      supplierCui: z
        .string()
        .trim()
        .max(32)
        .refine(noForbiddenIbanRefinement, ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT)
        .nullable()
        .optional(),
      description: z
        .string()
        .trim()
        .max(500)
        .refine(noForbiddenIbanRefinement, ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT)
        .nullable()
        .optional(),
      documentType: DocumentTypeSchema,
      documentNumber: z.string().trim().min(1, 'Numărul documentului este obligatoriu').max(100),
      amountMinor: z
        .number()
        .int('Suma trebuie să fie un număr întreg de bani')
        .positive('Suma trebuie să fie strict pozitivă')
        .max(MAX_LINE_AMOUNT_MINOR, `Suma liniei nu poate depăși ${MAX_LINE_AMOUNT_MINOR} bani`),
      originalCurrency: CurrencyCodeSchema.nullable().optional(),
      originalAmountMinor: z
        .number()
        .int('Suma în moneda originală trebuie să fie un întreg (unități minore)')
        .positive('Suma în moneda originală trebuie să fie strict pozitivă')
        .max(
          MAX_LINE_AMOUNT_MINOR,
          `Suma în moneda originală nu poate depăși ${MAX_LINE_AMOUNT_MINOR} unități minore`
        )
        .nullable()
        .optional(),
      exchangeRateMicros: z
        .number()
        .int('Cursul de schimb trebuie să fie un întreg scalat (× 1.000.000)')
        .positive('Cursul de schimb trebuie să fie strict pozitiv')
        .max(MAX_EXCHANGE_RATE_MICROS, 'Cursul de schimb depășește limita tehnică admisă')
        .nullable()
        .optional(),
      exchangeRateDate: IsoCalendarDateSchema.nullable().optional(),
      exchangeRateSource: z
        .string()
        .trim()
        .min(1)
        .max(120)
        .refine(noForbiddenIbanRefinement, ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT)
        .nullable()
        .optional(),
      attachments: z
        .array(attachmentSchema)
        .min(1, 'Fiecare linie necesită cel puțin un document justificativ încărcat în sistem'),
    })
    .strict()
    .superRefine((line, ctx) => {
      for (const issue of validateForeignCurrencyLineCoherence(line)) {
        ctx.addIssue(issue);
      }
    });

  return z
    .object({
      id: z.string().min(1),
      authorId: z.string().min(1),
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
        .refine(
          (v) => isValidDemoIbanFormat(v),
          'IBAN-ul trebuie să respecte formatul sintetic demo (cu markerul TEST)'
        ),
      lines: z
        .array(lineSchema)
        .min(1, 'Decontul trebuie să conțină cel puțin o linie de cheltuială')
        .max(MAX_EXPENSE_LINES, `Decontul nu poate depăși ${MAX_EXPENSE_LINES} linii`),
    })
    .strict()
    .superRefine((data, ctx) => {
      let total = 0;
      for (const line of data.lines) {
        total += line.amountMinor;
        if (total > MAX_EXPENSE_TOTAL_MINOR) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['lines'],
            message: `Totalul cumulat al decontului depășește limita tehnică admisă (${MAX_EXPENSE_TOTAL_MINOR} bani).`,
          });
          return;
        }
      }
    });
}

export const PersistedSubmitExpenseSnapshotSchema = buildPersistedSubmitExpenseSnapshotSchema();

export type PersistedSubmitExpenseSnapshot = z.infer<typeof PersistedSubmitExpenseSnapshotSchema>;

/**
 * Validates a PostgreSQL-loaded expense snapshot before `DRAFT`/`REJECTED -> SUBMITTED` transition.
 * Throws `422 EXPENSE_INCOMPLETE` with structured non-sensitive issues when incomplete or invalid.
 */
export function validatePersistedExpenseForSubmit(
  snapshot: unknown,
  options: { maxUploadSizeBytes?: number } = {}
): { readonly snapshot: PersistedSubmitExpenseSnapshot; readonly totalMinor: number } {
  const schema =
    options.maxUploadSizeBytes !== undefined
      ? buildPersistedSubmitExpenseSnapshotSchema(options.maxUploadSizeBytes)
      : PersistedSubmitExpenseSnapshotSchema;

  const parsed = schema.safeParse(snapshot);
  if (!parsed.success) {
    throw new AppError(
      422,
      ERROR_CODES.EXPENSE_INCOMPLETE,
      'Decontul este incomplet sau conține date invalide pentru depunere.',
      { issues: parsed.error.issues }
    );
  }

  const totalMinor = sumExpenseLinesMinor(parsed.data.lines.map((line) => line.amountMinor));
  return {
    snapshot: parsed.data,
    totalMinor,
  };
}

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

/**
 * Client HTTP body schema for `submit`, `approve`, `verify`, and `pay`.
 * Strictly accepts ONLY `{ version }` so clients can never spoof lines, attachments, branch, or totals.
 */
export const WorkflowActionInputSchema = z
  .object({
    version: z.number().int().positive(),
  })
  .strict();

export type WorkflowActionInput = z.infer<typeof WorkflowActionInputSchema>;
