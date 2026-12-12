/**
 * Single serialization boundary for Expense & Session DTOs (Technical Errata E07, AC-4).
 *
 * ALL client-facing reads (Route Handlers, Server Components, RSC props, read models, exports)
 * MUST pass through `toExpenseDto(expense, viewer)`. Raw Prisma `Expense` models MUST NEVER
 * cross the server boundary.
 */

import type {
  AttachmentAutoRedactionStatus,
  AttachmentClassificationSource,
  AttachmentSensitivityStatus,
  Branch,
  DocumentType,
  ExpenseStatus,
  Role,
} from '@prisma/client';
import { resolveVolunteerBranches } from '@/modules/auth/branch-scope';
import { canViewFullIban } from '@/modules/auth/rbac';
import type { AuthenticatedViewer, ViewerRoleGrant } from '@/modules/auth/types';
import { hasVerifiedRedactedCopy } from '@/shared/privacy/attachment-e01';
import { detectForbiddenIbanInText } from '@/shared/privacy/iban-detector';
import { maskIban } from '@/shared/privacy/iban-mask';
import type { AutoRedactionDetectedKind } from '@/shared/validation/g1-schemas';

export interface AttachmentSource {
  readonly id: string;
  readonly expenseLineId: string;
  readonly originalName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly sha256: string | null;
  readonly sensitivityStatus: AttachmentSensitivityStatus;
  readonly classificationSource: AttachmentClassificationSource;
  readonly classifiedAt: Date | null;
  readonly redactedStorageKey?: string | null;
  readonly redactionVerifiedAt: Date | null;
  readonly autoRedactionStatus?: AttachmentAutoRedactionStatus;
  readonly autoRedactionDetectedKinds?: unknown;
  readonly createdAt: Date;
}

export interface ExpenseLineSource {
  readonly id: string;
  readonly expenseId: string;
  readonly date: Date | null;
  readonly supplier: string | null;
  readonly supplierCui?: string | null;
  readonly description?: string | null;
  readonly documentType: DocumentType | null;
  readonly documentNumber: string | null;
  readonly amountMinor: number | null;
  readonly originalCurrency?: string | null;
  readonly originalAmountMinor?: number | null;
  readonly exchangeRateMicros?: number | null;
  readonly exchangeRateDate?: Date | null;
  readonly exchangeRateSource?: string | null;
  readonly exchangeRateVerifiedById?: string | null;
  readonly exchangeRateVerifiedAt?: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly attachments?: readonly AttachmentSource[];
}

export interface ExpenseSource {
  readonly id: string;
  readonly authorId: string;
  readonly project: string | null;
  readonly branch: Branch;
  readonly status: ExpenseStatus;
  readonly iban: string | null;
  readonly totalMinor: number;
  readonly version: number;
  readonly expenseContentVersion: number;
  readonly rejectionReason: string | null;
  readonly submittedAt: Date | null;
  readonly approvedAt: Date | null;
  readonly verifiedAt: Date | null;
  readonly paidAt: Date | null;
  readonly budgetId?: string | null;
  readonly budgetOverspendJustification?: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly author?: {
    readonly id: string;
    readonly name: string;
    readonly email: string;
  };
  readonly lines?: readonly ExpenseLineSource[];
}

export interface AttachmentDto {
  readonly id: string;
  readonly expenseLineId: string;
  readonly originalName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly sensitivityStatus: AttachmentSensitivityStatus;
  readonly classificationSource: AttachmentClassificationSource;
  readonly classifiedAt: string | null;
  readonly hasVerifiedRedaction: boolean;
  readonly autoRedactionStatus?: AttachmentAutoRedactionStatus;
  readonly autoRedactionDetectedKinds?: readonly AutoRedactionDetectedKind[] | null;
  readonly createdAt: string;
  readonly downloadUrl: string;
}

export interface ExpenseLineDto {
  readonly id: string;
  readonly expenseId: string;
  readonly date: string | null;
  readonly supplier: string | null;
  readonly supplierCui?: string | null;
  readonly description?: string | null;
  readonly documentType: DocumentType | null;
  readonly documentNumber: string | null;
  readonly amountMinor: number | null;
  readonly originalCurrency?: string | null;
  readonly originalAmountMinor?: number | null;
  readonly exchangeRateMicros?: number | null;
  readonly exchangeRateDate?: string | null;
  readonly exchangeRateSource?: string | null;
  readonly exchangeRateVerifiedById?: string | null;
  readonly exchangeRateVerifiedAt?: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly attachments?: readonly AttachmentDto[];
}

export interface ExpenseDto {
  readonly id: string;
  readonly authorId: string;
  readonly authorName?: string;
  readonly project: string | null;
  readonly branch: Branch;
  readonly status: ExpenseStatus;
  /** Present ONLY when `canViewFullIban(viewer, expense)` is true (in-scope FINANCIAR). Omitted otherwise. */
  readonly iban?: string | null;
  /** Masked representation (e.g., `RO49 **** 1234`) safe for all authorized viewers. */
  readonly ibanMasked: string | null;
  readonly hasIban: boolean;
  readonly totalMinor: number;
  readonly version: number;
  readonly expenseContentVersion: number;
  readonly rejectionReason: string | null;
  readonly submittedAt: string | null;
  readonly approvedAt: string | null;
  readonly verifiedAt: string | null;
  readonly paidAt: string | null;
  /** Additive P2 budget binding (#95 / ADR-0005); omitted when null/unconfigured to preserve G0 DTO shape. */
  readonly budgetId?: string;
  /** Additive P2 overspend justification (#95 / ADR-0005, E06-scrubbed); omitted when null. */
  readonly budgetOverspendJustification?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lines?: readonly ExpenseLineDto[];
}

function toIsoDateOnly(date: Date | null): string | null {
  if (!date) return null;
  return date.toISOString().slice(0, 10);
}

function toSafeDetectedKinds(raw: unknown): readonly AutoRedactionDetectedKind[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<AutoRedactionDetectedKind>();
  for (const item of raw) {
    if (item === 'IBAN' || item === 'CNP') {
      seen.add(item);
    }
  }
  return Array.from(seen);
}

function scrubFreeTextIban(value: string | null): string | null {
  return value && detectForbiddenIbanInText(value).detected ? '•••' : value;
}

function toAttachmentDto(att: AttachmentSource): AttachmentDto {
  // Never expose physical `storageKey` or `redactedStorageKey` to client (E10)
  return {
    id: att.id,
    expenseLineId: att.expenseLineId,
    originalName: detectForbiddenIbanInText(att.originalName).detected
      ? 'attachment'
      : att.originalName,
    mimeType: att.mimeType,
    sizeBytes: att.sizeBytes,
    sensitivityStatus: att.sensitivityStatus,
    classificationSource: att.classificationSource,
    classifiedAt: att.classifiedAt ? att.classifiedAt.toISOString() : null,
    hasVerifiedRedaction: hasVerifiedRedactedCopy(att),
    ...(att.autoRedactionStatus !== undefined
      ? { autoRedactionStatus: att.autoRedactionStatus }
      : {}),
    ...(att.autoRedactionDetectedKinds !== undefined
      ? { autoRedactionDetectedKinds: toSafeDetectedKinds(att.autoRedactionDetectedKinds) }
      : {}),
    createdAt: att.createdAt.toISOString(),
    downloadUrl: `/api/attachments/${encodeURIComponent(att.id)}`,
  };
}

function toExpenseLineDto(line: ExpenseLineSource): ExpenseLineDto {
  return {
    id: line.id,
    expenseId: line.expenseId,
    date: toIsoDateOnly(line.date),
    supplier: line.supplier,
    ...(line.supplierCui !== undefined ? { supplierCui: scrubFreeTextIban(line.supplierCui) } : {}),
    ...(line.description !== undefined ? { description: scrubFreeTextIban(line.description) } : {}),
    documentType: line.documentType,
    documentNumber: line.documentNumber,
    amountMinor: line.amountMinor,
    ...(line.originalCurrency !== undefined ? { originalCurrency: line.originalCurrency } : {}),
    ...(line.originalAmountMinor !== undefined
      ? { originalAmountMinor: line.originalAmountMinor }
      : {}),
    ...(line.exchangeRateMicros !== undefined
      ? { exchangeRateMicros: line.exchangeRateMicros }
      : {}),
    ...(line.exchangeRateDate !== undefined
      ? { exchangeRateDate: toIsoDateOnly(line.exchangeRateDate) }
      : {}),
    ...(line.exchangeRateSource !== undefined
      ? { exchangeRateSource: scrubFreeTextIban(line.exchangeRateSource) }
      : {}),
    ...(line.exchangeRateVerifiedById !== undefined
      ? { exchangeRateVerifiedById: line.exchangeRateVerifiedById }
      : {}),
    ...(line.exchangeRateVerifiedAt !== undefined
      ? {
          exchangeRateVerifiedAt: line.exchangeRateVerifiedAt
            ? line.exchangeRateVerifiedAt.toISOString()
            : null,
        }
      : {}),
    createdAt: line.createdAt.toISOString(),
    updatedAt: line.updatedAt.toISOString(),
    ...(line.attachments !== undefined
      ? { attachments: line.attachments.map(toAttachmentDto) }
      : {}),
  };
}

/**
 * Mandatory single serialization boundary for Expense responses (Technical Errata E07).
 */
export function toExpenseDto(expense: ExpenseSource, viewer: AuthenticatedViewer): ExpenseDto {
  const allowFullIban = canViewFullIban(viewer, expense);
  const masked = maskIban(expense.iban);
  const hasIban = Boolean(expense.iban && expense.iban.trim().length > 0);

  const dto: ExpenseDto = {
    id: expense.id,
    authorId: expense.authorId,
    ...(expense.author ? { authorName: expense.author.name } : {}),
    project: expense.project,
    branch: expense.branch,
    status: expense.status,
    ...(allowFullIban ? { iban: expense.iban } : {}),
    ibanMasked: masked,
    hasIban,
    totalMinor: expense.totalMinor,
    version: expense.version,
    expenseContentVersion: expense.expenseContentVersion,
    rejectionReason:
      expense.rejectionReason && detectForbiddenIbanInText(expense.rejectionReason).detected
        ? '•••'
        : expense.rejectionReason,
    submittedAt: expense.submittedAt ? expense.submittedAt.toISOString() : null,
    approvedAt: expense.approvedAt ? expense.approvedAt.toISOString() : null,
    verifiedAt: expense.verifiedAt ? expense.verifiedAt.toISOString() : null,
    paidAt: expense.paidAt ? expense.paidAt.toISOString() : null,
    ...(expense.budgetId != null ? { budgetId: expense.budgetId } : {}),
    ...(expense.budgetOverspendJustification != null
      ? {
          budgetOverspendJustification:
            scrubFreeTextIban(expense.budgetOverspendJustification) ?? '•••',
        }
      : {}),
    createdAt: expense.createdAt.toISOString(),
    updatedAt: expense.updatedAt.toISOString(),
    ...(expense.lines !== undefined ? { lines: expense.lines.map(toExpenseLineDto) } : {}),
  };

  return dto;
}

export interface ViewerSessionDto {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly branch: Branch | null;
  readonly roles: readonly ViewerRoleGrant[];
  readonly roleNames: readonly Role[];
  readonly volunteerBranches: {
    readonly allowedBranches: readonly Branch[];
    readonly autoAssignedBranch: Branch | null;
    readonly requiresSelection: boolean;
  };
}

export function toViewerSessionDto(viewer: AuthenticatedViewer): ViewerSessionDto {
  const volunteerBranches = resolveVolunteerBranches(viewer);
  const roleNames = Array.from(new Set(viewer.roles.map((r) => r.role)));

  return {
    id: viewer.id,
    email: viewer.email,
    name: viewer.name,
    branch: viewer.branch,
    roles: viewer.roles.map((r) => ({ role: r.role, branch: r.branch })),
    roleNames,
    volunteerBranches,
  };
}
