/**
 * Client-side DTO types for ROSPIN Deconturi Volunteer UI (#13 / G0-08).
 *
 * Security & Ownership invariants:
 * - ZERO Prisma imports (`@prisma/client` is never imported in frontend/client modules).
 * - Matches the frozen G0 DTO contract (`docs/api-contract.md`, `src/shared/dto/expense-dto.ts`).
 * - Volunteer DTOs deliberately omit full `iban` (`E07`, `AC-4`); only `ibanMasked` and `hasIban` exist.
 */

import type { ErrorCode } from '@/shared/contracts/errors';

export type SupportedLocale = 'ro' | 'en';

export type BranchCode = 'BUCURESTI' | 'CLUJ_NAPOCA' | 'TIMISOARA' | 'PITESTI' | 'BUZAU';

export type RoleCode =
  | 'ADMIN'
  | 'COORDONATOR_FILIALA'
  | 'RESPONSABIL_VOLUNTARI'
  | 'FINANCIAR'
  | 'EDITOR_CURS'
  | 'EDITOR_STIRI'
  | 'STAFF_EVENIMENT'
  | 'VOLUNTAR'
  | 'PARTICIPANT';

export type ExpenseStatusCode =
  | 'DRAFT'
  | 'SUBMITTED'
  | 'APPROVED'
  | 'VERIFIED'
  | 'PAID'
  | 'REJECTED';

export type DocumentTypeCode = 'FISCAL_RECEIPT' | 'INVOICE' | 'RECEIPT';

export type AttachmentSensitivityCode = 'UNCLASSIFIED' | 'STANDARD' | 'RESTRICTED_SENSITIVE';

export type AttachmentClassificationSourceCode =
  | 'UPLOADER_ATTESTATION'
  | 'FINANCE_OVERRIDE'
  | 'FINANCE_REVIEW'
  | 'AUTO_OCR_REDACTION'
  | 'DEMO_FIXTURE';

export type AutoRedactionStatusCode = 'NONE' | 'REDACTED' | 'FAILED';

export type DetectedSensitiveKindCode = 'IBAN' | 'CNP';

export interface ViewerRoleGrantDto {
  readonly role: RoleCode;
  readonly branch: BranchCode | null;
}

export interface VolunteerBranchesDto {
  readonly allowedBranches: readonly BranchCode[];
  readonly autoAssignedBranch: BranchCode | null;
  readonly requiresSelection: boolean;
}

export interface ViewerSessionDto {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly branch: BranchCode | null;
  readonly roles: readonly ViewerRoleGrantDto[];
  readonly roleNames: readonly RoleCode[];
  readonly volunteerBranches: VolunteerBranchesDto;
}

export interface ClientAttachmentDto {
  readonly id: string;
  readonly expenseLineId: string;
  readonly originalName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly sensitivityStatus: AttachmentSensitivityCode;
  readonly classificationSource: AttachmentClassificationSourceCode;
  readonly classifiedAt: string | null;
  readonly hasVerifiedRedaction: boolean;
  readonly autoRedactionStatus?: AutoRedactionStatusCode;
  readonly autoRedactionDetectedKinds?: readonly DetectedSensitiveKindCode[] | null;
  readonly createdAt: string;
  readonly downloadUrl: string;
}

export interface ClientExpenseLineDto {
  readonly id: string;
  readonly expenseId: string;
  readonly date: string | null;
  readonly supplier: string | null;
  readonly supplierCui?: string | null;
  readonly description?: string | null;
  readonly documentType: DocumentTypeCode | null;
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
  readonly attachments?: readonly ClientAttachmentDto[];
}

/**
 * Volunteer-facing Expense DTO — never carries full `iban` (`E07`, `AC-4`).
 */
export interface VolunteerExpenseDto {
  readonly id: string;
  readonly authorId: string;
  readonly authorName?: string;
  readonly project: string | null;
  readonly branch: BranchCode;
  readonly status: ExpenseStatusCode;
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
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lines?: readonly ClientExpenseLineDto[];
}

export interface DraftExpenseLinePayload {
  readonly date?: string | null;
  readonly supplier?: string | null;
  readonly supplierCui?: string | null;
  readonly description?: string | null;
  readonly documentType?: DocumentTypeCode | null;
  readonly documentNumber?: string | null;
  readonly amountMinor?: number | null;
  readonly originalCurrency?: string | null;
  readonly originalAmountMinor?: number | null;
  readonly exchangeRateMicros?: number | null;
  readonly exchangeRateDate?: string | null;
  readonly exchangeRateSource?: string | null;
}

export interface CreateDraftExpensePayload {
  readonly project?: string | null;
  readonly branch?: BranchCode;
  readonly iban?: string | null;
  readonly lines?: readonly DraftExpenseLinePayload[];
}

export interface PatchExpensePayload {
  readonly version: number;
  readonly project?: string | null;
  readonly iban?: string | null;
}

export interface UpsertLinePayload {
  readonly version: number;
  readonly date?: string | null;
  readonly supplier?: string | null;
  readonly supplierCui?: string | null;
  readonly description?: string | null;
  readonly documentType?: DocumentTypeCode | null;
  readonly documentNumber?: string | null;
  readonly amountMinor?: number | null;
  readonly originalCurrency?: string | null;
  readonly originalAmountMinor?: number | null;
  readonly exchangeRateMicros?: number | null;
  readonly exchangeRateDate?: string | null;
  readonly exchangeRateSource?: string | null;
}

export interface UploadAttachmentInput {
  readonly version: number;
  readonly file: File;
  /** E01: Unchecked by default (`false` -> `UNCLASSIFIED`). Explicit checked `true` -> `STANDARD`. */
  readonly confirmedNoSensitiveData: boolean;
  /** E01: Explicit flag for sensitive documents (`true` -> `RESTRICTED_SENSITIVE`). */
  readonly containsSensitiveData: boolean;
}

export interface ApiErrorEnvelope {
  readonly error?: {
    readonly code?: ErrorCode | string;
    readonly message?: string;
    readonly details?: Record<string, unknown>;
  };
}
