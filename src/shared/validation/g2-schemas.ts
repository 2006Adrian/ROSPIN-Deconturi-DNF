import { ExpenseStatus } from '@prisma/client';
import { z } from 'zod';
import { isValidG0ProjectCode } from '@/shared/contracts/projects';
import { detectForbiddenIbanInText } from '@/shared/privacy/iban-detector';
import {
  BranchSchema,
  CurrencyCodeSchema,
  DocumentTypeSchema,
  IsoCalendarDateSchema,
  MAX_EXCHANGE_RATE_MICROS,
  MAX_EXPENSE_LINES,
  MAX_EXPENSE_TOTAL_MINOR,
  MAX_LINE_AMOUNT_MINOR,
} from './expense-schemas';

const resourceId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const noIban = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => !detectForbiddenIbanInText(value).detected, {
      message: 'IBAN_NOT_ALLOWED',
    });

export const ExpenseRevisionSnapshotSchema = z
  .object({
    project: noIban(80),
    branch: BranchSchema,
    totalMinor: z.number().int().min(0).max(MAX_EXPENSE_TOTAL_MINOR),
    lines: z
      .array(
        z
          .object({
            date: IsoCalendarDateSchema,
            supplier: noIban(200).nullable(),
            supplierCui: noIban(32).nullable().optional(),
            description: noIban(500).nullable().optional(),
            documentType: DocumentTypeSchema,
            documentNumber: noIban(120).nullable(),
            amountMinor: z.number().int().min(1).max(MAX_LINE_AMOUNT_MINOR),
            originalCurrency: CurrencyCodeSchema.nullable().optional(),
            originalAmountMinor: z
              .number()
              .int()
              .min(1)
              .max(MAX_LINE_AMOUNT_MINOR)
              .nullable()
              .optional(),
            exchangeRateMicros: z
              .number()
              .int()
              .min(1)
              .max(MAX_EXCHANGE_RATE_MICROS)
              .nullable()
              .optional(),
            exchangeRateDate: IsoCalendarDateSchema.nullable().optional(),
            exchangeRateSource: noIban(120).nullable().optional(),
            attachmentCount: z.number().int().nonnegative(),
          })
          .strict()
      )
      .max(MAX_EXPENSE_LINES),
  })
  .strict();

export type ExpenseRevisionSnapshot = z.infer<typeof ExpenseRevisionSnapshotSchema>;

const page = z.coerce.number().int().min(1).max(10_000).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(25);
const paginated = z.object({ page, pageSize });
const month = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
  .refine((value) => Number(value.slice(0, 4)) >= 1970 && Number(value.slice(0, 4)) <= 2999);
const project = z.string().trim().refine(isValidG0ProjectCode);

export const ExpenseRevisionParamsSchema = z.object({ id: resourceId }).strict();
export const ExpenseRevisionQuerySchema = paginated.strict();
export const ReportSummaryQuerySchema = z
  .object({
    month: month.optional(),
    project: project.optional(),
    branch: BranchSchema.optional(),
  })
  .strict();
export const ReportExportV2QuerySchema = ReportSummaryQuerySchema.extend({
  month,
  format: z.enum(['csv', 'xlsx']).default('csv'),
}).strict();
export const NotificationListQuerySchema = paginated
  .extend({
    unread: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true')
      .optional(),
  })
  .strict();
export const NotificationReadParamsSchema = z.object({ id: resourceId }).strict();
export const ExpenseQueueQuerySchema = paginated
  .extend({
    status: z.nativeEnum(ExpenseStatus).optional(),
    branch: BranchSchema.optional(),
    q: z.string().trim().min(1).max(100).optional(),
    sort: z.enum(['createdAt', 'totalMinor']).default('createdAt'),
    direction: z.enum(['asc', 'desc']).default('desc'),
  })
  .strict();
