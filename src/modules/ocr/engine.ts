import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { TextPage } from './document-text';
import { OcrError, isOcrErrorCode } from './errors';
import { DECODER_LIMITS, OCR_LIMITS } from './limits';
import type { RedactionPageSource } from './redaction/types';

export const SUPPORTED_MIME_TYPES = ['image/jpeg', 'image/png', 'application/pdf'] as const;
export type SupportedMimeType = (typeof SUPPORTED_MIME_TYPES)[number];

const MAGIC_BYTES: Record<SupportedMimeType, readonly number[]> = {
  'image/jpeg': [0xff, 0xd8, 0xff],
  'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  'application/pdf': [0x25, 0x50, 0x44, 0x46, 0x2d],
};

/** Cheap checks before a worker is started. */
export function checkFile(file: Uint8Array, mimeType: string): SupportedMimeType {
  const supported = SUPPORTED_MIME_TYPES.find((type) => type === mimeType);
  if (!supported) throw new OcrError('UNSUPPORTED_FILE_TYPE');
  if (file.length > OCR_LIMITS.maxFileBytes) throw new OcrError('FILE_TOO_LARGE');
  if (!MAGIC_BYTES[supported].every((byte, i) => file[i] === byte)) {
    throw new OcrError('CORRUPT_FILE');
  }
  return supported;
}

export interface GrayscalePage {
  readonly width: number;
  readonly height: number;
  /** Row-major luminance, one byte per pixel, 0 = black, 255 = white. */
  readonly data: Uint8Array;
}

export interface EngineOptions {
  readonly ocrEnabled: boolean;
  readonly timeoutMs?: number;
}

// Loaded from disk, not bundled: the Dockerfile and next.config.ts ship both folders.
const MODULE_DIR = join(process.cwd(), 'src', 'modules', 'ocr');
const OCR_WORKER_PATH = join(MODULE_DIR, 'worker', 'engine-worker.mjs');
const DECODE_WORKER_PATH = join(MODULE_DIR, 'worker', 'decode-worker.mjs');
const REDACT_WORKER_PATH = join(MODULE_DIR, 'worker', 'redact-worker.mjs');
const TESSDATA_DIR = join(MODULE_DIR, 'assets', 'tessdata');

interface Waiter {
  readonly start: () => void;
}

let activeWorkers = 0;
const queue: Waiter[] = [];

/** Workers running and requests waiting; for tests and health checks. */
export function getEngineLoad(): { active: number; queued: number } {
  return { active: activeWorkers, queued: queue.length };
}

function acquireSlot(deadline: number): Promise<void> {
  if (activeWorkers < OCR_LIMITS.maxWorkers) {
    activeWorkers += 1;
    return Promise.resolve();
  }
  if (queue.length >= OCR_LIMITS.maxQueued) return Promise.reject(new OcrError('OCR_BUSY'));
  const remainingMs = deadline - Date.now();
  if (remainingMs <= 0) return Promise.reject(new OcrError('OCR_TIMEOUT'));
  return new Promise((resolve, reject) => {
    const waiter: Waiter = {
      start: () => {
        clearTimeout(timer);
        resolve();
      },
    };
    const timer = setTimeout(() => {
      const index = queue.indexOf(waiter);
      if (index !== -1) queue.splice(index, 1);
      reject(new OcrError('OCR_TIMEOUT'));
    }, remainingMs);
    queue.push(waiter);
  });
}

/** Hands the slot to the next waiter, or frees it. */
function releaseSlot(): void {
  const next = queue.shift();
  if (next) next.start();
  else activeWorkers -= 1;
}

function waitForResult<Page>(worker: Worker, deadline: number): Promise<readonly Page[]> {
  return new Promise((resolve, reject) => {
    const onMessage = (message: { ok: boolean; pages?: Page[]; code?: unknown }) => {
      cleanup();
      if (message.ok && message.pages) resolve(message.pages);
      else reject(new OcrError(isOcrErrorCode(message.code) ? message.code : 'OCR_FAILED'));
    };
    // The original error is dropped: it may quote document content.
    const onFail = () => {
      cleanup();
      reject(new OcrError('OCR_FAILED'));
    };
    const timer = setTimeout(
      () => {
        cleanup();
        reject(new OcrError('OCR_TIMEOUT'));
      },
      Math.max(0, deadline - Date.now())
    );
    const cleanup = () => {
      clearTimeout(timer);
      worker.off('message', onMessage);
      worker.off('error', onFail);
      worker.off('exit', onFail);
    };
    worker.once('message', onMessage);
    worker.once('error', onFail);
    worker.once('exit', onFail);
  });
}

/**
 * Runs one document through a dedicated worker thread.
 *
 * A worker never serves two documents, so nothing from one user's file can reach another's. It is
 * terminated on every path, together with the Tesseract thread it started, and its slot is released
 * only after it has really stopped.
 */
async function runWorker<Page>(
  path: string,
  workerData: object,
  timeoutMs: number
): Promise<readonly Page[]> {
  const deadline = Date.now() + timeoutMs;
  await acquireSlot(deadline);
  try {
    const worker = new Worker(path, {
      workerData,
      // No secrets from the server environment, and no library output in the server logs.
      env: {},
      stdout: true,
      stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 512 },
    });
    try {
      return await waitForResult<Page>(worker, deadline);
    } finally {
      worker.on('error', () => {});
      await worker.terminate();
    }
  } finally {
    releaseSlot();
  }
}

/** Reads the text of one document. */
export function readDocument(
  file: Buffer,
  mimeType: SupportedMimeType,
  { ocrEnabled, timeoutMs = OCR_LIMITS.timeoutMs }: EngineOptions
): Promise<readonly TextPage[]> {
  return runWorker<TextPage>(
    OCR_WORKER_PATH,
    {
      bytes: new Uint8Array(file),
      mimeType,
      ocrEnabled,
      tessdataDir: TESSDATA_DIR,
      limits: OCR_LIMITS,
    },
    timeoutMs
  );
}

/** Decodes the pages of one document without reading them; needs no OCR model. */
export function decodePages(
  file: Uint8Array,
  mimeType: SupportedMimeType,
  timeoutMs: number
): Promise<readonly GrayscalePage[]> {
  return runWorker<GrayscalePage>(
    DECODE_WORKER_PATH,
    {
      bytes: new Uint8Array(file),
      mimeType,
      limits: { ...DECODER_LIMITS, maxDecodedPixels: OCR_LIMITS.maxDecodedPixels },
    },
    timeoutMs
  );
}

/**
 * Inspects a document for sensitive-data redaction: decodes/rasterizes pages to RGBA and gathers
 * PDFium text-layer char boxes + Tesseract OCR word boxes in an isolated worker thread.
 */
export function inspectForRedaction(
  file: Buffer,
  mimeType: SupportedMimeType,
  timeoutMs: number = OCR_LIMITS.timeoutMs
): Promise<readonly RedactionPageSource[]> {
  return runWorker<RedactionPageSource>(
    REDACT_WORKER_PATH,
    {
      bytes: new Uint8Array(file),
      mimeType,
      tessdataDir: TESSDATA_DIR,
      limits: OCR_LIMITS,
    },
    timeoutMs
  );
}
