/**
 * Single authoritative E01 attachment redaction & coordinator-review readiness predicates
 * (Technical Errata E01 §2.2 & §2.4, E09 §10.2).
 *
 * Kept strictly free of `@prisma/client` runtime imports so it can be shared identically across:
 * - Server DTO serialization (`src/shared/dto/expense-dto.ts`)
 * - Server submit snapshot validation (`src/shared/validation/expense-schemas.ts`)
 * - Server workflow approval gate (`src/modules/workflow/workflow.service.ts`)
 * - Client Volunteer & Staff UIs (`src/lib/client/**`, `src/components/expense-detail/**`)
 */

export type E01SensitivityStatus = 'STANDARD' | 'RESTRICTED_SENSITIVE' | 'UNCLASSIFIED';
export type E01AutoRedactionStatus = 'NONE' | 'REDACTED' | 'FAILED';

export interface E01PersistedAttachmentFields {
  readonly sensitivityStatus: E01SensitivityStatus;
  readonly redactedStorageKey?: string | null;
  readonly redactionVerifiedAt?: Date | string | null;
  readonly autoRedactionStatus?: E01AutoRedactionStatus;
}

export interface E01AttachmentDtoFields {
  readonly sensitivityStatus: E01SensitivityStatus;
  readonly hasVerifiedRedaction: boolean;
  readonly autoRedactionStatus?: E01AutoRedactionStatus;
}

/**
 * [DECISION] E01 — A redacted copy counts as verified ONLY when BOTH:
 * 1. A non-empty `redactedStorageKey` exists (an actual stored redacted file), AND
 * 2. `redactionVerifiedAt` is non-null (explicit Finance verification recorded).
 *
 * A verification timestamp without a stored redacted file MUST NOT count as verified.
 */
export function hasVerifiedRedactedCopy(attachment: {
  readonly redactedStorageKey?: string | null;
  readonly redactionVerifiedAt?: Date | string | null;
}): boolean {
  const hasStoredKey =
    typeof attachment.redactedStorageKey === 'string' &&
    attachment.redactedStorageKey.trim().length > 0;
  const hasVerifiedTimestamp =
    attachment.redactionVerifiedAt !== null && attachment.redactionVerifiedAt !== undefined;
  return hasStoredKey && hasVerifiedTimestamp;
}

/**
 * [DECISION] E01 & E09 — Authoritative server check for whether a persisted attachment
 * is ready for submission / coordinator approval:
 * - `STANDARD`: allowed directly.
 * - `UNCLASSIFIED`: allowed ONLY with a verified redacted copy (`redactedStorageKey` + `redactionVerifiedAt`).
 * - `RESTRICTED_SENSITIVE`: allowed ONLY with a verified redacted copy (`redactedStorageKey` + `redactionVerifiedAt`).
 */
export function isAttachmentReadyForCoordinatorReview(
  attachment: E01PersistedAttachmentFields
): boolean {
  if (attachment.autoRedactionStatus === 'FAILED') {
    return hasVerifiedRedactedCopy(attachment);
  }
  if (attachment.sensitivityStatus === 'STANDARD') {
    return true;
  }
  return hasVerifiedRedactedCopy(attachment);
}

/**
 * [DECISION] E01 & E09 — Authoritative DTO/UI predicate for serialized `AttachmentDto` objects
 * whose `hasVerifiedRedaction` boolean was derived server-side via `hasVerifiedRedactedCopy()`:
 * - `autoRedactionStatus === 'FAILED'`: fails closed unless `hasVerifiedRedaction === true`.
 * - `STANDARD`: allowed directly.
 * - `UNCLASSIFIED` / `RESTRICTED_SENSITIVE`: allowed ONLY when `hasVerifiedRedaction === true`.
 */
export function isAttachmentDtoReadyForCoordinatorReview(
  attachment: E01AttachmentDtoFields
): boolean {
  if (attachment.autoRedactionStatus === 'FAILED') {
    return attachment.hasVerifiedRedaction === true;
  }
  if (attachment.sensitivityStatus === 'STANDARD') {
    return true;
  }
  return attachment.hasVerifiedRedaction === true;
}
