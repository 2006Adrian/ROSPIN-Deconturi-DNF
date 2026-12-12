/**
 * Server-side Zod validation schemas for PDF document registry endpoints (Issue #11 / G0-06).
 */

import { z } from 'zod';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';

export const GenerateDocumentInputSchema = z
  .object({
    version: z.number().int().positive(),
  })
  .strict();

export type GenerateDocumentInput = z.infer<typeof GenerateDocumentInputSchema>;

const BooleanStringSchema = z.enum(['true', 'false']);

const PositiveRevisionStringSchema = z
  .string()
  .regex(/^[1-9]\d{0,8}$/, 'Revizia trebuie să fie un întreg strict pozitiv.');

export const ListDocumentsQuerySchema = z
  .object({
    current: BooleanStringSchema.optional(),
  })
  .strict();

export interface ListDocumentsQuery {
  readonly current: boolean;
}

export const DownloadDocumentQuerySchema = z
  .object({
    variant: z.enum(['full', 'redacted']).optional().default('redacted'),
    revision: PositiveRevisionStringSchema.optional(),
    current: BooleanStringSchema.optional(),
  })
  .strict()
  .refine((value) => !(value.revision !== undefined && value.current === 'true'), {
    message: 'Parametrii `revision` și `current=true` nu pot fi combinați.',
    path: ['current'],
  });

export interface DownloadDocumentQuery {
  readonly variant: 'full' | 'redacted';
  readonly revision?: number;
  readonly current: boolean;
}

function searchParamsToUniqueRecord(searchParams: URLSearchParams): Record<string, string> {
  const raw: Record<string, string> = {};
  for (const [key, value] of searchParams.entries()) {
    if (Object.prototype.hasOwnProperty.call(raw, key)) {
      throw new AppError(
        400,
        ERROR_CODES.INVALID_QUERY,
        `Parametrul query "${key}" nu poate fi duplicat.`
      );
    }
    raw[key] = value;
  }
  return raw;
}

export function parseGenerateDocumentInput(raw: unknown): GenerateDocumentInput {
  const parsed = GenerateDocumentInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Date invalide pentru generarea documentului PDF.',
      { issues: parsed.error.issues }
    );
  }
  return parsed.data;
}

export function parseListDocumentsQuery(searchParams: URLSearchParams): ListDocumentsQuery {
  const raw = searchParamsToUniqueRecord(searchParams);
  const parsed = ListDocumentsQuerySchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(400, ERROR_CODES.INVALID_QUERY, 'Parametri query invalizi.', {
      issues: parsed.error.issues,
    });
  }
  return {
    current: parsed.data.current === 'true',
  };
}

export function parseDownloadDocumentQuery(searchParams: URLSearchParams): DownloadDocumentQuery {
  const raw = searchParamsToUniqueRecord(searchParams);
  const parsed = DownloadDocumentQuerySchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(
      400,
      ERROR_CODES.INVALID_QUERY,
      'Parametri query invalizi pentru descărcarea PDF.',
      { issues: parsed.error.issues }
    );
  }
  return {
    variant: parsed.data.variant,
    ...(parsed.data.revision !== undefined ? { revision: Number(parsed.data.revision) } : {}),
    current: parsed.data.current === 'true',
  };
}
