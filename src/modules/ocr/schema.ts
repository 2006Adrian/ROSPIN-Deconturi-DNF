import { z } from 'zod';
import type { ReceiptExtractionV2 } from '@/shared/contracts/ocr';
import { isValidIsoCalendarDate, MAX_LINE_AMOUNT_MINOR } from '@/shared/validation/expense-schemas';

/** Stable codes returned in `warnings`; the review UI translates them. */
export const EXTRACTION_WARNINGS = [
  'NO_TEXT_FOUND',
  'DOCUMENT_TYPE_NOT_FOUND',
  'DOCUMENT_TYPE_AMBIGUOUS',
  'NOT_A_FISCAL_DOCUMENT',
  'DOCUMENT_NUMBER_NOT_FOUND',
  'DOCUMENT_NUMBER_AMBIGUOUS',
  'DOCUMENT_NUMBER_LOW_CONFIDENCE',
  'DATE_NOT_FOUND',
  'DATE_AMBIGUOUS',
  'DATE_INVALID',
  'DATE_IN_FUTURE',
  'DATE_TWO_DIGIT_YEAR',
  'DATE_LOW_CONFIDENCE',
  'AMOUNT_NOT_FOUND',
  'AMOUNT_AMBIGUOUS',
  'AMOUNT_NOT_POSITIVE',
  'AMOUNT_FOREIGN_CURRENCY',
  'AMOUNT_PAYMENT_MISMATCH',
  'AMOUNT_LOW_CONFIDENCE',
  'SUPPLIER_NOT_FOUND',
  'SUPPLIER_AMBIGUOUS',
  'SUPPLIER_LOW_CONFIDENCE',
  'BENEFICIARY_CUI_NOT_FOUND',
  'BENEFICIARY_CUI_AMBIGUOUS',
  'BENEFICIARY_CUI_INVALID',
  'BENEFICIARY_CUI_UNCONFIRMED',
  'BENEFICIARY_CUI_MATCHES_SUPPLIER',
] as const;

export type ExtractionWarning = (typeof EXTRACTION_WARNINGS)[number];

const evidenceListSchema = z
  .array(
    z
      .object({
        page: z.number().int().positive(),
        snippet: z.string().max(150),
        ruleId: z.string().min(1).max(60),
        confidence: z.enum(['HIGH', 'MEDIUM', 'LOW']),
      })
      .strict()
  )
  .max(5)
  .optional();

/** Validates extraction results, both fresh from the parser and read back from storage. */
export const receiptExtractionV2Schema = z
  .object({
    supplier: z.string().trim().min(1).max(200).nullable(),
    supplierCui: z.string().trim().min(1).max(32).nullable().optional(),
    documentDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .refine(isValidIsoCalendarDate, { message: 'INVALID_CALENDAR_DATE' })
      .nullable(),
    documentType: z.enum(['FISCAL_RECEIPT', 'INVOICE', 'RECEIPT']).nullable(),
    documentNumber: z.string().trim().min(1).max(100).nullable(),
    amountMinor: z.number().int().positive().max(MAX_LINE_AMOUNT_MINOR).nullable(),
    beneficiaryCui: z
      .string()
      .regex(/^\d{2,10}$/)
      .nullable(),
    detectedCurrency: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{3}$/)
      .nullable()
      .optional(),
    foreignAmountMinor: z
      .number()
      .int()
      .positive()
      .max(MAX_LINE_AMOUNT_MINOR)
      .nullable()
      .optional(),
    warnings: z.array(z.enum(EXTRACTION_WARNINGS)),
    evidence: z
      .object({
        supplier: evidenceListSchema,
        supplierCui: evidenceListSchema,
        documentDate: evidenceListSchema,
        documentType: evidenceListSchema,
        documentNumber: evidenceListSchema,
        amountMinor: evidenceListSchema,
        beneficiaryCui: evidenceListSchema,
        detectedCurrency: evidenceListSchema,
        foreignAmountMinor: evidenceListSchema,
      })
      .strict(),
    engineVersion: z.string().min(1).max(200),
    parserVersion: z.string().min(1).max(100),
  })
  .strict() satisfies z.ZodType<ReceiptExtractionV2>;
