/**
 * Server-side attachment validation & secure download header helpers
 * (Issue #10 / G0-05, [PDF] p. 7, [V1] §6, [DECISION] E07, E10).
 *
 * Enforces:
 * - Size limit (`MAX_UPLOAD_SIZE_BYTES`, default 10 MiB -> `413 PAYLOAD_TOO_LARGE`).
 * - Real magic bytes + MIME consistency (`image/jpeg`, `image/png`, `application/pdf` only -> `415`).
 * - Explicit blocking of SVG, HTML, XML, scripts, and executables (`415`).
 * - Filename path-traversal rejection (`../`, `..\`, `/`, `\`, `\0` -> `400`) + sanitization.
 */

import { createHash } from 'node:crypto';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import {
  assertNoForbiddenIbanInFreeText,
  detectForbiddenIbanInText,
} from '@/shared/privacy/iban-detector';
import { noStoreHeaders } from '@/shared/privacy/iban-mask';
import {
  ALLOWED_ATTACHMENT_MIME_TYPES,
  DEFAULT_MAX_UPLOAD_SIZE_BYTES,
} from '@/shared/validation/expense-schemas';

export type AllowedAttachmentMimeType = (typeof ALLOWED_ATTACHMENT_MIME_TYPES)[number];

export interface ValidatedAttachmentFile {
  readonly buffer: Buffer;
  readonly originalName: string;
  readonly mimeType: AllowedAttachmentMimeType;
  readonly sizeBytes: number;
  readonly sha256: string;
}

const ALLOWED_MIME_SET = new Set<string>(ALLOWED_ATTACHMENT_MIME_TYPES);

const DANGEROUS_EXTENSIONS = new Set<string>([
  '.svg',
  '.svgz',
  '.html',
  '.htm',
  '.xhtml',
  '.xml',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.jsx',
  '.sh',
  '.bash',
  '.bat',
  '.cmd',
  '.ps1',
  '.exe',
  '.dll',
  '.msi',
  '.php',
  '.py',
  '.rb',
  '.pl',
  '.jar',
]);

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const MIME_TO_EXT: Readonly<Record<AllowedAttachmentMimeType, string>> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'application/pdf': '.pdf',
};

export function getMaxUploadSizeBytes(
  env: Record<string, string | undefined> = process.env
): number {
  const parsed = Number(env.MAX_UPLOAD_SIZE_BYTES);
  if (Number.isInteger(parsed) && parsed > 0) {
    return parsed;
  }
  return DEFAULT_MAX_UPLOAD_SIZE_BYTES;
}

function getLowerExtension(filename: string): string {
  const dotIndex = filename.lastIndexOf('.');
  if (dotIndex <= 0) return '';
  return filename.slice(dotIndex).toLowerCase();
}

function stripControlChars(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if ((code >= 0 && code <= 0x1f) || code === 0x7f) {
      continue;
    }
    out += value[i];
  }
  return out;
}

/**
 * Rejects path traversal (`..`, `/`, `\`, `\0`, drive letters) and returns a safe display filename.
 */
export function validateAndSanitizeFilename(rawName: string): string {
  if (typeof rawName !== 'string') {
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Numele fișierului lipsește.');
  }

  if (
    rawName.includes('\0') ||
    rawName.includes('/') ||
    rawName.includes('\\') ||
    rawName.includes('..') ||
    /^[A-Za-z]:/.test(rawName)
  ) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Numele fișierului este invalid sau conține secvențe de cale nepermise.'
    );
  }

  const stripped = stripControlChars(rawName).replace(/\s+/g, ' ').trim();

  if (!stripped || stripped === '.' || stripped === '..') {
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Numele fișierului nu poate fi gol.');
  }

  const ext = getLowerExtension(stripped);
  if (ext && DANGEROUS_EXTENSIONS.has(ext)) {
    throw new AppError(
      415,
      ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
      'Tipul de fișier este blocat din motive de securitate (sunt permise doar JPEG, PNG, PDF).'
    );
  }

  if (stripped.length <= 200) {
    return stripped;
  }

  if (ext && ext.length < 20) {
    const baseMax = 200 - ext.length;
    return `${stripped.slice(0, baseMax)}${ext}`;
  }
  return stripped.slice(0, 200);
}

function hasDangerousSignature(buffer: Buffer): boolean {
  if (buffer.length >= 2 && buffer[0] === 0x4d && buffer[1] === 0x5a) {
    // PE/DOS MZ executable
    return true;
  }
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x7f &&
    buffer[1] === 0x45 &&
    buffer[2] === 0x4c &&
    buffer[3] === 0x46
  ) {
    // ELF binary
    return true;
  }
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04
  ) {
    // ZIP/JAR/SVGZ/Office container
    return true;
  }

  let offset = 0;
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    offset = 3;
  }

  const headText = buffer
    .subarray(offset, Math.min(buffer.length, offset + 512))
    .toString('utf8')
    .trimStart()
    .toLowerCase();

  return (
    headText.startsWith('<svg') ||
    headText.startsWith('<!doctype html') ||
    headText.startsWith('<html') ||
    headText.startsWith('<?xml') ||
    headText.startsWith('<script') ||
    headText.startsWith('<iframe') ||
    headText.startsWith('<object') ||
    headText.startsWith('<embed') ||
    headText.startsWith('#!/')
  );
}

/**
 * Inspects actual file magic bytes and rejects SVG/HTML/scripts/executables.
 */
export function detectMagicMimeType(buffer: Buffer): AllowedAttachmentMimeType | null {
  if (buffer.length === 0 || hasDangerousSignature(buffer)) {
    return null;
  }

  if (buffer.length >= PNG_MAGIC.length && buffer.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
    return 'image/png';
  }

  if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }

  if (buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
    return 'application/pdf';
  }

  return null;
}

export async function validateUploadedFile(
  file: Blob & { readonly name?: string },
  options: { readonly maxUploadSizeBytes?: number } = {}
): Promise<ValidatedAttachmentFile> {
  const maxBytes = options.maxUploadSizeBytes ?? getMaxUploadSizeBytes();

  if (file.size > maxBytes) {
    throw new AppError(
      413,
      ERROR_CODES.PAYLOAD_TOO_LARGE,
      `Fișierul depășește dimensiunea maximă admisă (${maxBytes} octeți).`
    );
  }

  if (file.size <= 0) {
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Fișierul încărcat este gol.');
  }

  const filename = typeof file.name === 'string' ? file.name : '';
  const originalName = validateAndSanitizeFilename(filename);
  assertNoForbiddenIbanInFreeText(filename, 'originalName');
  assertNoForbiddenIbanInFreeText(originalName, 'originalName');

  const declaredMime = (file.type || '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (!ALLOWED_MIME_SET.has(declaredMime)) {
    throw new AppError(
      415,
      ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
      'Tip media neacceptat. Sunt permise exclusiv JPEG, PNG și PDF.'
    );
  }

  const buffer = Buffer.from(await file.arrayBuffer());

  if (buffer.length > maxBytes) {
    throw new AppError(
      413,
      ERROR_CODES.PAYLOAD_TOO_LARGE,
      `Fișierul depășește dimensiunea maximă admisă (${maxBytes} octeți).`
    );
  }

  if (buffer.length === 0) {
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Fișierul încărcat este gol.');
  }

  const detectedMime = detectMagicMimeType(buffer);
  if (!detectedMime || detectedMime !== declaredMime) {
    throw new AppError(
      415,
      ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
      'Conținutul fișierului (magic bytes) nu corespunde unui JPEG, PNG sau PDF valid.'
    );
  }

  const sha256 = createHash('sha256').update(buffer).digest('hex');

  return {
    buffer,
    originalName,
    mimeType: detectedMime,
    sizeBytes: buffer.length,
    sha256,
  };
}

function sanitizeHeaderFilename(
  originalName: string,
  mimeType: AllowedAttachmentMimeType,
  isRedacted: boolean
): { readonly ascii: string; readonly utf8: string } {
  const expectedExt = MIME_TO_EXT[mimeType];
  const cleaned = detectForbiddenIbanInText(originalName).detected
    ? ''
    : stripControlChars(originalName.replace(/[\r\n"\\/;]/g, '_')).trim();

  const baseSource = cleaned || `attachment${expectedExt}`;
  let targetName = baseSource;
  if (isRedacted) {
    const ext = getLowerExtension(baseSource);
    const stem = ext ? baseSource.slice(0, -ext.length) : baseSource;
    targetName = `${stem}-redacted${expectedExt}`;
  }

  let ascii = '';
  for (let i = 0; i < targetName.length; i += 1) {
    const code = targetName.charCodeAt(i);
    ascii += code >= 0x20 && code <= 0x7e ? targetName[i] : '_';
  }
  return { ascii: ascii || `attachment${expectedExt}`, utf8: targetName };
}

export function buildAttachmentDownloadHeaders(args: {
  readonly mimeType: AllowedAttachmentMimeType;
  readonly originalName: string;
  readonly sizeBytes: number;
  readonly isRedacted: boolean;
}): Record<string, string> {
  const dispositionType = args.mimeType === 'application/pdf' ? 'attachment' : 'inline';
  const names = sanitizeHeaderFilename(args.originalName, args.mimeType, args.isRedacted);

  return noStoreHeaders({
    'Content-Type': args.mimeType,
    'Content-Length': String(args.sizeBytes),
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': `${dispositionType}; filename="${names.ascii}"; filename*=UTF-8''${encodeURIComponent(names.utf8)}`,
  });
}
