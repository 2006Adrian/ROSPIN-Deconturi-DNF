/**
 * Zod query validation for `GET /api/reports/export` (#12 / G0-07).
 *
 * Contract:
 * - `month` is required in `YYYY-MM` format (`01`..`12`).
 * - `project` is optional (omitted = all projects, matching `CsvExportCard.tsx`); when supplied,
 *   it MUST match the frozen G0 static demo project catalog (`isValidG0ProjectCode`).
 * - `branch` is optional; when supplied, intersected with FINANCIAR E15 branch scope (`rbac.ts`).
 * - Invalid or duplicate query params throw `400 INVALID_QUERY`.
 */

import { Branch } from '@prisma/client';
import { z } from 'zod';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import { isValidG0ProjectCode } from '@/shared/contracts/projects';

const YEAR_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export const CsvExportQuerySchema = z
  .object({
    month: z
      .string()
      .trim()
      .regex(YEAR_MONTH_RE, 'Parametrul `month` trebuie să aibă formatul YYYY-MM.')
      .refine((val) => {
        const year = Number(val.slice(0, 4));
        return year >= 1970 && year <= 2999;
      }, 'Anul din parametrul `month` este invalid.'),
    project: z
      .string()
      .trim()
      .refine((val) => isValidG0ProjectCode(val), 'Proiectul nu există în catalogul demo G0.')
      .optional(),
    branch: z.nativeEnum(Branch).optional(),
  })
  .strict();

export type CsvExportQuery = z.infer<typeof CsvExportQuerySchema>;

export function parseCsvExportQuery(raw: unknown): CsvExportQuery {
  const parsed = CsvExportQuerySchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(400, ERROR_CODES.INVALID_QUERY, 'Parametri de export invalizi.', {
      issues: parsed.error.issues,
    });
  }
  return parsed.data;
}

export function parseCsvExportSearchParams(searchParams: URLSearchParams): CsvExportQuery {
  const raw: Record<string, string> = {};
  for (const [key, value] of searchParams.entries()) {
    if (Object.prototype.hasOwnProperty.call(raw, key)) {
      throw new AppError(400, ERROR_CODES.INVALID_QUERY, `Parametrul query duplicat: ${key}.`);
    }
    raw[key] = value;
  }
  return parseCsvExportQuery(raw);
}
