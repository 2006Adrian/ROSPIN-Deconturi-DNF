/**
 * Zod validation & E01 derivation schemas for Attachment routes (Issue #10 / G0-05).
 *
 * Enforces:
 * - [PDF] p. 2: Server-side Zod validation on all inputs and query params.
 * - [DECISION] E01 §2.3: Client CANNOT arbitrarily submit `sensitivityStatus` on upload;
 *   server derives `STANDARD` / `RESTRICTED_SENSITIVE` / `UNCLASSIFIED` strictly from
 *   explicit uploader attestation flags.
 */

import { AttachmentSensitivityStatus } from '@prisma/client';
import { z } from 'zod';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import { getMaxUploadSizeBytes } from './file-validation';

const FORBIDDEN_UPLOAD_FIELDS = new Set<string>([
  'sensitivityStatus',
  'classificationSource',
  'autoRedactionStatus',
  'autoRedactionDetectedKinds',
  'storageKey',
  'redactedStorageKey',
  'sha256',
  'redactedSha256',
  'classifiedById',
  'classifiedAt',
  'redactionVerifiedById',
  'redactionVerifiedAt',
]);

const ALLOWED_UPLOAD_FIELDS = new Set<string>([
  'file',
  'version',
  'confirmedNoSensitiveData',
  'containsSensitiveData',
  'declaredSensitive',
]);

const ALLOWED_REDACTED_FIELDS = new Set<string>(['file', 'verifyRedaction']);

const PositiveVersionSchema = z.number().int().positive();

const GetAttachmentQuerySchema = z
  .object({
    variant: z.enum(['original', 'redacted']).optional(),
  })
  .strict();

const DeleteAttachmentBodySchema = z
  .object({
    version: PositiveVersionSchema,
  })
  .strict();

const DeleteAttachmentQuerySchema = z
  .object({
    version: z.coerce.number().int().positive(),
  })
  .strict();

const ClassificationFinanceSchema = z
  .object({
    sensitivityStatus: z.nativeEnum(AttachmentSensitivityStatus),
    version: PositiveVersionSchema.optional(),
  })
  .strict();

const ClassificationAuthorSchema = z
  .object({
    confirmedNoSensitiveData: z.boolean().optional(),
    containsSensitiveData: z.boolean().optional(),
    declaredSensitive: z.boolean().optional(),
    version: PositiveVersionSchema,
  })
  .strict();

export type AttachmentDownloadVariant = 'original' | 'redacted' | undefined;

export interface ParsedUploadAttachmentInput {
  readonly file: Blob & { readonly name?: string };
  readonly version: number;
  readonly derivedSensitivityStatus: AttachmentSensitivityStatus;
}

export interface ParsedRedactedUploadInput {
  readonly file: Blob & { readonly name?: string };
  readonly verifyRedaction: boolean;
}

export type ParsedClassificationPatchInput =
  | {
      readonly kind: 'FINANCE_STATUS';
      readonly sensitivityStatus: AttachmentSensitivityStatus;
      readonly version?: number;
    }
  | {
      readonly kind: 'AUTHOR_ATTESTATION';
      readonly targetStatus: 'STANDARD' | 'RESTRICTED_SENSITIVE';
      readonly version: number;
    };

/**
 * Rejects duplicate multipart field keys (`version` twice, contradictory attestation flags, ...)
 * instead of silently keeping the first/last value.
 */
function assertUniqueFormKeys(formData: FormData): void {
  const seen = new Set<string>();
  for (const key of formData.keys()) {
    if (seen.has(key)) {
      throw new AppError(
        400,
        ERROR_CODES.VALIDATION_ERROR,
        `Câmpul '${key}' nu poate fi trimis de mai multe ori.`
      );
    }
    seen.add(key);
  }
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

function parseFormBoolean(
  value: FormDataEntryValue | null,
  fieldName: string
): boolean | undefined {
  if (value === null) return undefined;
  if (typeof value !== 'string') {
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, `Câmpul ${fieldName} este invalid.`);
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  throw new AppError(
    400,
    ERROR_CODES.VALIDATION_ERROR,
    `Câmpul ${fieldName} trebuie să fie 'true' sau 'false'.`
  );
}

function assertSingleFileEntry(
  formData: FormData,
  fieldName: string = 'file'
): Blob & { readonly name?: string } {
  const entries = formData.getAll(fieldName);
  if (entries.length !== 1) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Este necesar exact un fișier în câmpul `file`.'
    );
  }
  const entry = entries[0];
  if (!entry || typeof entry === 'string' || typeof (entry as Blob).arrayBuffer !== 'function') {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Câmpul `file` trebuie să fie un fișier.'
    );
  }
  return entry as Blob & { readonly name?: string };
}

/**
 * [DECISION] E01 §2.3 — Derives sensitivity status strictly from explicit flags:
 * - `confirmedNoSensitiveData=true` -> `STANDARD`
 * - `containsSensitiveData=true` / `declaredSensitive=true` -> `RESTRICTED_SENSITIVE`
 * - neither checked -> `UNCLASSIFIED`
 * Rejects `sensitivityStatus` or contradictory flags with `400 VALIDATION_ERROR`.
 */
export function deriveUploadSensitivityStatus(flags: {
  readonly confirmedNoSensitiveData: boolean;
  readonly isDeclaredSensitive: boolean;
}): AttachmentSensitivityStatus {
  if (flags.confirmedNoSensitiveData && flags.isDeclaredSensitive) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Confirmarea lipsei datelor sensibile și declararea datelor sensibile se exclud reciproc.'
    );
  }
  if (flags.isDeclaredSensitive) {
    return AttachmentSensitivityStatus.RESTRICTED_SENSITIVE;
  }
  if (flags.confirmedNoSensitiveData) {
    return AttachmentSensitivityStatus.STANDARD;
  }
  return AttachmentSensitivityStatus.UNCLASSIFIED;
}

export function parseUploadAttachmentFormData(formData: FormData): ParsedUploadAttachmentInput {
  assertUniqueFormKeys(formData);
  for (const key of formData.keys()) {
    if (FORBIDDEN_UPLOAD_FIELDS.has(key)) {
      throw new AppError(
        400,
        ERROR_CODES.VALIDATION_ERROR,
        `Câmpul '${key}' nu poate fi trimis de client; clasificarea este derivată exclusiv pe server.`
      );
    }
    if (!ALLOWED_UPLOAD_FIELDS.has(key)) {
      throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, `Câmp necunoscut în formular: ${key}.`);
    }
  }

  const file = assertSingleFileEntry(formData, 'file');

  const rawVersion = formData.get('version');
  if (rawVersion === null) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Versiunea decontului (`version`) este obligatorie pentru încărcarea unui atașament.'
    );
  }
  if (typeof rawVersion !== 'string' || rawVersion.trim().length === 0) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Versiunea trebuie să fie un întreg pozitiv.'
    );
  }
  const parsedVersion = z.coerce.number().int().positive().safeParse(rawVersion.trim());
  if (!parsedVersion.success) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Versiunea trebuie să fie un întreg pozitiv.',
      {
        issues: parsedVersion.error.issues,
      }
    );
  }
  const version = parsedVersion.data;

  const confirmedNoSensitiveData =
    parseFormBoolean(formData.get('confirmedNoSensitiveData'), 'confirmedNoSensitiveData') ?? false;
  const containsSensitiveData = parseFormBoolean(
    formData.get('containsSensitiveData'),
    'containsSensitiveData'
  );
  const declaredSensitive = parseFormBoolean(
    formData.get('declaredSensitive'),
    'declaredSensitive'
  );

  if (
    containsSensitiveData !== undefined &&
    declaredSensitive !== undefined &&
    containsSensitiveData !== declaredSensitive
  ) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Indicatorii de date sensibile sunt contradictorii.'
    );
  }

  const isDeclaredSensitive = containsSensitiveData ?? declaredSensitive ?? false;
  const derivedSensitivityStatus = deriveUploadSensitivityStatus({
    confirmedNoSensitiveData,
    isDeclaredSensitive,
  });

  return {
    file,
    version,
    derivedSensitivityStatus,
  };
}

export function parseGetAttachmentQuery(searchParams: URLSearchParams): {
  readonly variant: AttachmentDownloadVariant;
} {
  const raw = searchParamsToUniqueRecord(searchParams);
  const parsed = GetAttachmentQuerySchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(400, ERROR_CODES.INVALID_QUERY, 'Parametri de descărcare invalizi.', {
      issues: parsed.error.issues,
    });
  }
  return { variant: parsed.data.variant };
}

export async function parseDeleteAttachmentVersion(request: Request): Promise<number> {
  const searchParams = new URL(request.url).searchParams;
  let queryVersion: number | undefined;
  if ([...searchParams.keys()].length > 0) {
    const rawQuery = searchParamsToUniqueRecord(searchParams);
    const parsedQuery = DeleteAttachmentQuerySchema.safeParse(rawQuery);
    if (!parsedQuery.success) {
      throw new AppError(
        400,
        ERROR_CODES.INVALID_QUERY,
        'Parametrul query `version` (întreg pozitiv) este invalid.',
        { issues: parsedQuery.error.issues }
      );
    }
    queryVersion = parsedQuery.data.version;
  }

  let bodyVersion: number | undefined;
  const rawText = await request.text();
  if (rawText.trim().length > 0) {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Corp JSON invalid.');
    }
    const parsedBody = DeleteAttachmentBodySchema.safeParse(parsedJson);
    if (!parsedBody.success) {
      throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Versiune invalidă pentru ștergere.', {
        issues: parsedBody.error.issues,
      });
    }
    bodyVersion = parsedBody.data.version;
  }

  if (queryVersion !== undefined && bodyVersion !== undefined && queryVersion !== bodyVersion) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Versiunea din query nu coincide cu cea din corpul cererii.'
    );
  }

  const resolvedVersion = bodyVersion ?? queryVersion;
  if (resolvedVersion === undefined) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Versiunea decontului (`version`) este obligatorie pentru ștergerea unui atașament.'
    );
  }
  return resolvedVersion;
}

export function parseClassificationPatchInput(raw: unknown): ParsedClassificationPatchInput {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Payload JSON invalid.');
  }

  const record = raw as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(record, 'sensitivityStatus')) {
    const parsed = ClassificationFinanceSchema.safeParse(raw);
    if (!parsed.success) {
      throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Clasificare invalidă.', {
        issues: parsed.error.issues,
      });
    }
    return {
      kind: 'FINANCE_STATUS',
      sensitivityStatus: parsed.data.sensitivityStatus,
      ...(parsed.data.version !== undefined ? { version: parsed.data.version } : {}),
    };
  }

  const parsed = ClassificationAuthorSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Date invalide pentru clasificare.', {
      issues: parsed.error.issues,
    });
  }

  const confirmed = parsed.data.confirmedNoSensitiveData ?? false;
  if (
    parsed.data.containsSensitiveData !== undefined &&
    parsed.data.declaredSensitive !== undefined &&
    parsed.data.containsSensitiveData !== parsed.data.declaredSensitive
  ) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Indicatorii de date sensibile sunt contradictorii.'
    );
  }
  const sensitive = parsed.data.containsSensitiveData ?? parsed.data.declaredSensitive ?? false;

  if (confirmed && sensitive) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Confirmarea STANDARD și declararea datelor sensibile se exclud reciproc.'
    );
  }

  if (!confirmed && !sensitive) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Este necesară confirmarea explicită sau declararea datelor sensibile.'
    );
  }

  return {
    kind: 'AUTHOR_ATTESTATION',
    targetStatus: sensitive ? 'RESTRICTED_SENSITIVE' : 'STANDARD',
    version: parsed.data.version,
  };
}

export async function readMultipartFormData(request: Request): Promise<FormData> {
  const contentLengthHeader = request.headers.get('content-length');
  if (contentLengthHeader !== null) {
    const contentLength = Number(contentLengthHeader);
    const maxBytes = getMaxUploadSizeBytes();
    // Allow a small multipart envelope overhead while still rejecting obviously oversized bodies
    // before Next.js buffers the whole request into memory.
    if (Number.isFinite(contentLength) && contentLength > maxBytes + 64 * 1024) {
      throw new AppError(
        413,
        ERROR_CODES.PAYLOAD_TOO_LARGE,
        `Fișierul depășește dimensiunea maximă admisă (${maxBytes} octeți).`
      );
    }
  }

  try {
    return await request.formData();
  } catch {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Cererea trebuie să conțină un formular multipart/form-data valid.'
    );
  }
}

export function parseRedactedUploadFormData(formData: FormData): ParsedRedactedUploadInput {
  assertUniqueFormKeys(formData);
  for (const key of formData.keys()) {
    if (!ALLOWED_REDACTED_FIELDS.has(key)) {
      throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, `Câmp necunoscut în formular: ${key}.`);
    }
  }

  const file = assertSingleFileEntry(formData, 'file');
  const verifyRedaction =
    parseFormBoolean(formData.get('verifyRedaction'), 'verifyRedaction') ?? false;

  return { file, verifyRedaction };
}
