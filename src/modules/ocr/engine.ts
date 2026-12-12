import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { TextPage } from './document-text';
import { OcrError, isOcrErrorCode } from './errors';
import { OCR_LIMITS } from './limits';

export const SUPPORTED_MIME_TYPES = ['image/jpeg', 'image/png', 'application/pdf'] as const;
export type SupportedMimeType = (typeof SUPPORTED_MIME_TYPES)[number];

export interface EngineOptions {
  readonly ocrEnabled: boolean;
  readonly timeoutMs?: number;
}

// Loaded from disk, not bundled: the Dockerfile and next.config.ts ship both folders.
const MODULE_DIR = join(process.cwd(), 'src', 'modules', 'ocr');
const WORKER_PATH = join(MODULE_DIR, 'worker', 'engine-worker.mjs');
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
  return new Promise((resolve, reject) => {
    const waiter: Waiter = {
      start: () => {
        clearTimeout(timer);
        resolve();
      },
    };
    const timer = setTimeout(() => {
      queue.splice(queue.indexOf(waiter), 1);
      reject(new OcrError('OCR_TIMEOUT'));
    }, deadline - Date.now());
    queue.push(waiter);
  });
}

/** Hands the slot to the next waiter, or frees it. */
function releaseSlot(): void {
  const next = queue.shift();
  if (next) next.start();
  else activeWorkers -= 1;
}

function waitForResult(worker: Worker, deadline: number): Promise<readonly TextPage[]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new OcrError('OCR_TIMEOUT')),
      Math.max(0, deadline - Date.now())
    );
    worker.once('message', (message: { ok: boolean; pages?: TextPage[]; code?: unknown }) => {
      clearTimeout(timer);
      if (message.ok && message.pages) resolve(message.pages);
      else reject(new OcrError(isOcrErrorCode(message.code) ? message.code : 'OCR_FAILED'));
    });
    // The original error is dropped: it may quote document content.
    const fail = () => {
      clearTimeout(timer);
      reject(new OcrError('OCR_FAILED'));
    };
    worker.once('error', fail);
    worker.once('exit', fail);
  });
}

/**
 * Reads the text of one document in a dedicated worker thread.
 *
 * A worker never serves two documents, so nothing from one user's file can reach another's. It is
 * terminated on every path, together with the Tesseract thread it started, and its slot is released
 * only after it has really stopped.
 */
export async function readDocument(
  file: Buffer,
  mimeType: SupportedMimeType,
  { ocrEnabled, timeoutMs = OCR_LIMITS.timeoutMs }: EngineOptions
): Promise<readonly TextPage[]> {
  const deadline = Date.now() + timeoutMs;
  await acquireSlot(deadline);
  try {
    const worker = new Worker(WORKER_PATH, {
      workerData: {
        bytes: new Uint8Array(file),
        mimeType,
        ocrEnabled,
        tessdataDir: TESSDATA_DIR,
        limits: OCR_LIMITS,
      },
      // No secrets from the server environment, and no library output in the server logs.
      env: {},
      stdout: true,
      stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 512 },
    });
    try {
      return await waitForResult(worker, deadline);
    } finally {
      await worker.terminate();
    }
  } finally {
    releaseSlot();
  }
}
