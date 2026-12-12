import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AttachmentSensitivityStatus } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import {
  buildAttachmentDownloadHeaders,
  detectMagicMimeType,
  validateAndSanitizeFilename,
  validateUploadedFile,
} from '@/modules/attachments/file-validation';
import {
  parseClassificationPatchInput,
  parseDeleteAttachmentVersion,
  parseGetAttachmentQuery,
  parseRedactedUploadFormData,
  parseUploadAttachmentFormData,
} from '@/modules/attachments/schemas';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';

const FIXTURES_DIR = join(process.cwd(), 'tests', 'fixtures', 'receipts');

function loadFixture(name: string): Buffer {
  return readFileSync(join(FIXTURES_DIR, name));
}

describe('G0-05 Attachment File Validation, Magic Bytes & Download Headers', () => {
  it('accepts valid PNG, JPEG, and PDF magic bytes with matching MIME types and computes SHA-256', async () => {
    const pngBytes = loadFixture('valid-receipt.png');
    const jpgBytes = loadFixture('valid-receipt.jpg');
    const pdfBytes = loadFixture('valid-receipt.pdf');

    expect(detectMagicMimeType(pngBytes)).toBe('image/png');
    expect(detectMagicMimeType(jpgBytes)).toBe('image/jpeg');
    expect(detectMagicMimeType(pdfBytes)).toBe('application/pdf');

    const pngResult = await validateUploadedFile(
      new File([new Uint8Array(pngBytes)], '  bon   demo.png  ', { type: 'image/png' })
    );
    expect(pngResult.mimeType).toBe('image/png');
    expect(pngResult.originalName).toBe('bon demo.png');
    expect(pngResult.sizeBytes).toBe(pngBytes.length);
    expect(pngResult.sha256).toHaveLength(64);

    const pdfResult = await validateUploadedFile(
      new File([new Uint8Array(pdfBytes)], 'factura.pdf', { type: 'application/pdf' })
    );
    expect(pdfResult.mimeType).toBe('application/pdf');
  });

  it('rejects oversized uploads (> MAX_UPLOAD_SIZE_BYTES) with 413 PAYLOAD_TOO_LARGE', async () => {
    const pngBytes = loadFixture('valid-receipt.png');
    await expect(
      validateUploadedFile(new File([new Uint8Array(pngBytes)], 'big.png', { type: 'image/png' }), {
        maxUploadSizeBytes: 10,
      })
    ).rejects.toMatchObject({
      status: 413,
      code: ERROR_CODES.PAYLOAD_TOO_LARGE,
    } satisfies Partial<AppError>);
  });

  it('rejects IBANs in uploaded names and hides legacy names from download headers', async () => {
    const name = 'extras RO00.TEST.0000.0000.0000.1234.png';
    const png = new File([new Uint8Array(loadFixture('valid-receipt.png'))], name, {
      type: 'image/png',
    });
    await expect(validateUploadedFile(png)).rejects.toMatchObject({
      status: 400,
      code: ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT,
    });
    const headers = buildAttachmentDownloadHeaders({
      originalName: name,
      mimeType: 'image/png',
      isRedacted: true,
      sizeBytes: png.size,
    });
    expect(headers['Content-Disposition']).toContain('attachment-redacted.png');
    expect(headers['Content-Disposition']).not.toContain('RO00');
  });

  it('rejects empty files with 400 VALIDATION_ERROR', async () => {
    await expect(
      validateUploadedFile(new File([], 'empty.png', { type: 'image/png' }))
    ).rejects.toMatchObject({
      status: 400,
      code: ERROR_CODES.VALIDATION_ERROR,
    } satisfies Partial<AppError>);
  });

  it('blocks SVG, HTML, scripts, executables, and fake MIME/magic-byte mismatches with 415', async () => {
    const svgBytes = loadFixture('evil-xss.svg');
    const htmlBytes = loadFixture('evil-page.html');
    const fakePngBytes = loadFixture('fake-png.png');
    const realPngBytes = loadFixture('valid-receipt.png');

    const cases: File[] = [
      new File([new Uint8Array(svgBytes)], 'evil-xss.svg', { type: 'image/svg+xml' }),
      new File([new Uint8Array(svgBytes)], 'spoofed.png', { type: 'image/png' }),
      new File([new Uint8Array(htmlBytes)], 'evil-page.html', { type: 'text/html' }),
      new File([new Uint8Array(htmlBytes)], 'spoofed.pdf', { type: 'application/pdf' }),
      new File([new Uint8Array(fakePngBytes)], 'fake-png.png', { type: 'image/png' }),
      new File([new Uint8Array(realPngBytes)], 'wrong-mime.jpg', { type: 'image/jpeg' }),
      new File(['#!/bin/sh\necho hi\n'], 'run.sh', { type: 'application/x-sh' }),
      new File([new Uint8Array(realPngBytes)], 'disguised.svg', { type: 'image/png' }),
      new File(['MZ\x90\x00'], 'payload.png', { type: 'image/png' }),
    ];

    for (const file of cases) {
      await expect(validateUploadedFile(file)).rejects.toMatchObject({
        status: 415,
        code: ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
      } satisfies Partial<AppError>);
    }
  });

  it('rejects path traversal filenames (../, ..\\, /, \\, null bytes) with 400', () => {
    const badNames = ['../evil.png', '..\\evil.pdf', 'a/b.png', 'a\\b.png', 'a\0b.png', '..'];
    for (const name of badNames) {
      expect(() => validateAndSanitizeFilename(name)).toThrow(AppError);
      try {
        validateAndSanitizeFilename(name);
      } catch (err) {
        expect((err as AppError).status).toBe(400);
        expect((err as AppError).code).toBe(ERROR_CODES.VALIDATION_ERROR);
      }
    }
  });

  it('emits no-store, nosniff, and Content-Disposition attachment for PDFs / inline for images', () => {
    const pdfHeaders = buildAttachmentDownloadHeaders({
      mimeType: 'application/pdf',
      originalName: 'factura "test"\r\n.pdf',
      sizeBytes: 123,
      isRedacted: false,
    });
    expect(pdfHeaders['Cache-Control']).toBe('private, no-store');
    expect(pdfHeaders['X-Content-Type-Options']).toBe('nosniff');
    expect(pdfHeaders['Content-Disposition']).toMatch(/^attachment;/);
    expect(pdfHeaders['Content-Disposition']).not.toContain('\r');
    expect(pdfHeaders['Content-Disposition']).not.toContain('\n');

    const imgHeaders = buildAttachmentDownloadHeaders({
      mimeType: 'image/png',
      originalName: 'bon.png',
      sizeBytes: 456,
      isRedacted: true,
    });
    expect(imgHeaders['Content-Disposition']).toMatch(/^inline;/);
    expect(imgHeaders['Content-Disposition']).toContain('bon-redacted.png');
  });
});

describe('G0-05 E01 Upload Attestation & Governance Schemas', () => {
  const dummyFile = new File(
    [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
    'bon.png',
    {
      type: 'image/png',
    }
  );

  it('derives UNCLASSIFIED when unchecked, STANDARD when confirmed, RESTRICTED_SENSITIVE when declared sensitive', () => {
    const unchecked = new FormData();
    unchecked.append('file', dummyFile);
    unchecked.append('version', '1');
    expect(parseUploadAttachmentFormData(unchecked).derivedSensitivityStatus).toBe(
      AttachmentSensitivityStatus.UNCLASSIFIED
    );

    const confirmed = new FormData();
    confirmed.append('file', dummyFile);
    confirmed.append('version', '1');
    confirmed.append('confirmedNoSensitiveData', 'true');
    confirmed.append('containsSensitiveData', 'false');
    expect(parseUploadAttachmentFormData(confirmed).derivedSensitivityStatus).toBe(
      AttachmentSensitivityStatus.STANDARD
    );

    const sensitive = new FormData();
    sensitive.append('file', dummyFile);
    sensitive.append('version', '1');
    sensitive.append('containsSensitiveData', 'true');
    expect(parseUploadAttachmentFormData(sensitive).derivedSensitivityStatus).toBe(
      AttachmentSensitivityStatus.RESTRICTED_SENSITIVE
    );

    const declaredSensitive = new FormData();
    declaredSensitive.append('file', dummyFile);
    declaredSensitive.append('version', '1');
    declaredSensitive.append('declaredSensitive', 'true');
    expect(parseUploadAttachmentFormData(declaredSensitive).derivedSensitivityStatus).toBe(
      AttachmentSensitivityStatus.RESTRICTED_SENSITIVE
    );
  });

  it('rejects client-submitted sensitivityStatus and contradictory attestation flags', () => {
    const spoofed = new FormData();
    spoofed.append('file', dummyFile);
    spoofed.append('version', '1');
    spoofed.append('sensitivityStatus', 'STANDARD');
    expect(() => parseUploadAttachmentFormData(spoofed)).toThrow(AppError);

    const bothTrue = new FormData();
    bothTrue.append('file', dummyFile);
    bothTrue.append('version', '1');
    bothTrue.append('confirmedNoSensitiveData', 'true');
    bothTrue.append('containsSensitiveData', 'true');
    expect(() => parseUploadAttachmentFormData(bothTrue)).toThrow(AppError);
  });

  it('validates classification PATCH payloads and redacted FormData strictly', () => {
    expect(parseClassificationPatchInput({ sensitivityStatus: 'RESTRICTED_SENSITIVE' })).toEqual({
      kind: 'FINANCE_STATUS',
      sensitivityStatus: AttachmentSensitivityStatus.RESTRICTED_SENSITIVE,
    });
    expect(parseClassificationPatchInput({ confirmedNoSensitiveData: true, version: 3 })).toEqual({
      kind: 'AUTHOR_ATTESTATION',
      targetStatus: 'STANDARD',
      version: 3,
    });
    expect(() => parseClassificationPatchInput({ confirmedNoSensitiveData: false })).toThrow(
      AppError
    );

    const redactedFd = new FormData();
    redactedFd.append('file', dummyFile);
    redactedFd.append('verifyRedaction', 'true');
    expect(parseRedactedUploadFormData(redactedFd).verifyRedaction).toBe(true);
  });

  it('requires optimistic `version` on author uploads/classification and rejects duplicate keys', async () => {
    const missingVersion = new FormData();
    missingVersion.append('file', dummyFile);
    expect(() => parseUploadAttachmentFormData(missingVersion)).toThrow(AppError);

    const duplicateVersion = new FormData();
    duplicateVersion.append('file', dummyFile);
    duplicateVersion.append('version', '1');
    duplicateVersion.append('version', '2');
    expect(() => parseUploadAttachmentFormData(duplicateVersion)).toThrow(/mai multe ori/);

    const duplicateFlags = new FormData();
    duplicateFlags.append('file', dummyFile);
    duplicateFlags.append('version', '1');
    duplicateFlags.append('confirmedNoSensitiveData', 'true');
    duplicateFlags.append('confirmedNoSensitiveData', 'false');
    expect(() => parseUploadAttachmentFormData(duplicateFlags)).toThrow(/mai multe ori/);

    expect(() => parseClassificationPatchInput({ confirmedNoSensitiveData: true })).toThrow(
      AppError
    );
    // Finance governance keeps `version` optional for API compatibility.
    expect(
      parseClassificationPatchInput({ sensitivityStatus: 'RESTRICTED_SENSITIVE' }).version
    ).toBeUndefined();

    expect(() =>
      parseGetAttachmentQuery(new URLSearchParams('variant=redacted&variant=original'))
    ).toThrow(AppError);

    await expect(
      parseDeleteAttachmentVersion(new Request('http://localhost:3000/api/attachments/x'))
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      parseDeleteAttachmentVersion(
        new Request('http://localhost:3000/api/attachments/x?version=1&version=2')
      )
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      parseDeleteAttachmentVersion(
        new Request('http://localhost:3000/api/attachments/x', {
          method: 'DELETE',
          body: JSON.stringify({ version: 4 }),
        })
      )
    ).resolves.toBe(4);
  });
});
