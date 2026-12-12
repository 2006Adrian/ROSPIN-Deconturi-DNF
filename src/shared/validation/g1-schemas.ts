/**
 * Zod boundaries for the JSON columns and inputs of the G1 extension models (#18, ADR-0001).
 *
 * The PostgreSQL CHECK constraints are the last line of defence; these schemas are the complete one
 * (E06 detector for every IBAN country, length limits, exact types).
 */

import { DocumentType, DuplicateResolution } from '@prisma/client';
import { z } from 'zod';
import {
  DUPLICATE_METADATA_FIELDS,
  MAX_STORED_PAGE_HASHES,
  type DuplicateSignal,
  type PageHashes,
} from '@/shared/contracts/duplicates';
import type { ReceiptExtractionSuggestions, ReceiptExtractionV2 } from '@/shared/contracts/ocr';
import { detectForbiddenIbanInText } from '@/shared/privacy/iban-detector';
import { CurrencyCodeSchema, MAX_LINE_AMOUNT_MINOR } from './expense-schemas';

/** Longest evidence fragment that may be stored for one field. */
export const MAX_EVIDENCE_SNIPPET_LENGTH = 160;

const ibanFreeText = (maxLength: number) =>
  z
    .string()
    .max(maxLength)
    .refine((value) => !detectForbiddenIbanInText(value).detected, {
      message: 'IBAN_NOT_ALLOWED',
    });

const IsoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
  });

const EvidenceListSchema = z
  .array(
    z
      .object({
        page: z.number().int().min(1),
        snippet: ibanFreeText(MAX_EVIDENCE_SNIPPET_LENGTH),
        ruleId: ibanFreeText(80),
        confidence: z.enum(['HIGH', 'MEDIUM', 'LOW']),
      })
      .strict()
  )
  .max(5);

export const AUTO_REDACTION_DETECTED_KINDS = ['IBAN', 'CNP'] as const;
export type AutoRedactionDetectedKind = (typeof AUTO_REDACTION_DETECTED_KINDS)[number];

/**
 * Validated category codes persisted in `Attachment.autoRedactionDetectedKinds` (#69 / #70 / BP-03).
 * Stores ONLY category codes (never raw IBAN/CNP values).
 */
export const AutoRedactionDetectedKindsSchema = z
  .array(z.enum(AUTO_REDACTION_DETECTED_KINDS))
  .max(10)
  .refine((kinds) => new Set(kinds).size === kinds.length, {
    message: 'DUPLICATE_AUTO_REDACTION_KINDS',
  });

export const ReceiptExtractionSuggestionsSchema = z
  .object({
    supplier: ibanFreeText(200).nullable(),
    supplierCui: ibanFreeText(32).nullable().optional(),
    documentDate: IsoDateSchema.nullable(),
    documentType: z.nativeEnum(DocumentType).nullable(),
    documentNumber: ibanFreeText(100).nullable(),
    amountMinor: z.number().int().positive().max(MAX_LINE_AMOUNT_MINOR).nullable(),
    beneficiaryCui: ibanFreeText(20).nullable(),
    detectedCurrency: CurrencyCodeSchema.nullable().optional(),
    foreignAmountMinor: z
      .number()
      .int()
      .positive()
      .max(MAX_LINE_AMOUNT_MINOR)
      .nullable()
      .optional(),
    warnings: z.array(ibanFreeText(200)).max(20),
    evidence: z
      .object({
        supplier: EvidenceListSchema,
        supplierCui: EvidenceListSchema,
        documentDate: EvidenceListSchema,
        documentType: EvidenceListSchema,
        documentNumber: EvidenceListSchema,
        amountMinor: EvidenceListSchema,
        beneficiaryCui: EvidenceListSchema,
        detectedCurrency: EvidenceListSchema,
        foreignAmountMinor: EvidenceListSchema,
        warnings: EvidenceListSchema,
      })
      .partial()
      .strict(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (
      data.foreignAmountMinor != null &&
      (data.detectedCurrency == null || data.detectedCurrency === 'RON')
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['foreignAmountMinor'],
        message: 'FOREIGN_AMOUNT_REQUIRES_NON_RON_CURRENCY',
      });
    }
  });

/**
 * Converts an extractor result into the exact object stored in `ReceiptExtraction.suggestions`.
 * Throws when it holds an IBAN, an unknown key or oversized text: scrub first, then store.
 */
export function toStoredReceiptSuggestions(
  result: ReceiptExtractionV2
): ReceiptExtractionSuggestions {
  const suggestions: Partial<ReceiptExtractionV2> = { ...result };
  delete suggestions.engineVersion;
  delete suggestions.parserVersion;
  return ReceiptExtractionSuggestionsSchema.parse(suggestions);
}

const MetadataFieldsSchema = z
  .array(z.enum(DUPLICATE_METADATA_FIELDS))
  .min(1)
  .max(5)
  .refine((fields) => new Set(fields).size === fields.length, {
    message: 'DUPLICATE_METADATA_FIELDS',
  });

export const DuplicateSignalsSchema: z.ZodType<DuplicateSignal[]> = z
  .array(
    z.discriminatedUnion('type', [
      z.object({ type: z.literal('EXACT_SHA256') }).strict(),
      z.object({ type: z.literal('METADATA_MATCH'), matchedFields: MetadataFieldsSchema }).strict(),
      z
        .object({
          type: z.literal('PERCEPTUAL_SIMILARITY'),
          algorithm: z.string().min(1).max(40),
          page: z.number().int().min(1),
          candidatePage: z.number().int().min(1),
          distance: z.number().finite().min(0),
          threshold: z.number().finite().min(0),
        })
        .strict(),
      z
        .object({
          type: z.literal('INSUFFICIENT_METADATA'),
          missingFields: MetadataFieldsSchema,
        })
        .strict(),
    ])
  )
  .min(1)
  .max(50);

/** Same rule as the CHECK "AttachmentPerceptualHash_pageHashes_shape"; use it for writes and reads. */
export const PageHashesSchema: z.ZodType<PageHashes> = z
  .array(
    z
      .string()
      .regex(/^[a-z0-9][a-z0-9.-]{0,31}:[0-9a-f]{16,192}$/)
      .nullable()
  )
  .max(MAX_STORED_PAGE_HASHES);

/** Body of `POST /api/duplicate-reviews/:id/resolve` (#22). */
export const ResolveDuplicateReviewInputSchema = z
  .object({
    resolution: z.nativeEnum(DuplicateResolution),
    reason: z.string().trim().min(1).pipe(ibanFreeText(1000)),
    // Optional optimistic lock against `DuplicateReview.version`
    version: z.number().int().min(1).optional(),
  })
  .strict();

export type ResolveDuplicateReviewInput = z.infer<typeof ResolveDuplicateReviewInputSchema>;
