/**
 * Cache of perceptual page hashes (`AttachmentPerceptualHash`, ADR-0001 amendment, #22).
 *
 * - Hashes are internal: never returned to a client and never logged.
 * - The original file is read and decoded on the server only to derive the hash; no viewer receives it
 *   (E01 applies to downloads and is untouched).
 * - Without a decoder every document counts as not processed and the visual signal is unavailable.
 */

import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import type { PageHashes } from '@/shared/contracts/duplicates';
import type { StorageProvider } from '@/shared/contracts/storage';
import { PageHashesSchema } from '@/shared/validation/g1-schemas';
import {
  computePageHashes,
  PERCEPTUAL_HASH_VERSION,
  type ReceiptImageDecoder,
} from './perceptual-hash';

/** Files decoded while answering one request; the rest are processed by later requests. */
export const MAX_DECODES_PER_REQUEST = 10;

export interface HashableAttachment {
  readonly id: string;
  readonly sha256: string | null;
  readonly storageKey: string;
  readonly mimeType: string;
}

export class PageHashStore {
  /** Identifies the hash algorithm and the decoder; `null` when no decoder is configured. */
  private readonly algorithmVersion: string | null;

  constructor(
    private readonly db: PrismaClient,
    private readonly storage: StorageProvider,
    private readonly decoder: ReceiptImageDecoder | null
  ) {
    this.algorithmVersion =
      decoder === null ? null : `${PERCEPTUAL_HASH_VERSION}+${decoder.version}`;
  }

  get isAvailable(): boolean {
    return this.algorithmVersion !== null;
  }

  /** Stored hashes of the current content. A missing key means "not processed". */
  async read(
    attachments: readonly HashableAttachment[],
    client: PrismaClient | Prisma.TransactionClient = this.db
  ): Promise<Map<string, PageHashes>> {
    const result = new Map<string, PageHashes>();
    if (this.algorithmVersion === null || attachments.length === 0) return result;

    const contentHashes = new Map(attachments.map((a) => [a.id, a.sha256]));
    const rows = await client.attachmentPerceptualHash.findMany({
      where: {
        attachmentId: { in: [...contentHashes.keys()] },
        algorithmVersion: this.algorithmVersion,
      },
      select: { attachmentId: true, contentHash: true, pageHashes: true },
    });
    for (const row of rows) {
      if (contentHashes.get(row.attachmentId) === row.contentHash) {
        result.set(row.attachmentId, PageHashesSchema.parse(row.pageHashes));
      }
    }
    return result;
  }

  /**
   * Like `read`, but first processes up to MAX_DECODES_PER_REQUEST missing files, in the given order.
   * Must run outside a database transaction (file access and decoding).
   */
  async readOrCompute(
    attachments: readonly HashableAttachment[]
  ): Promise<Map<string, PageHashes>> {
    const result = await this.read(attachments);
    if (this.decoder === null || this.algorithmVersion === null) return result;

    const created: Prisma.AttachmentPerceptualHashCreateManyInput[] = [];
    let decodes = 0;
    for (const attachment of attachments) {
      if (decodes >= MAX_DECODES_PER_REQUEST) break;
      if (attachment.sha256 === null || result.has(attachment.id)) continue;

      const file = await this.storage.read(attachment.storageKey).catch(() => null);
      // A missing or altered file has nothing trustworthy to hash.
      if (file === null || sha256Hex(file) !== attachment.sha256) continue;

      decodes += 1;
      let pageHashes: PageHashes;
      try {
        pageHashes = await computePageHashes(this.decoder, file, attachment.mimeType);
      } catch (err) {
        // No row: the document stays "not processed" instead of looking compared.
        const errorName = err instanceof Error ? err.name : 'UnknownError';
        console.warn(`[duplicates] Attachment could not be decoded: ${errorName}`);
        continue;
      }
      result.set(attachment.id, pageHashes);
      created.push({
        attachmentId: attachment.id,
        contentHash: attachment.sha256,
        algorithmVersion: this.algorithmVersion,
        pageHashes: PageHashesSchema.parse(pageHashes) as Prisma.InputJsonValue,
      });
    }
    if (created.length > 0) await this.store(created);
    return result;
  }

  private async store(rows: Prisma.AttachmentPerceptualHashCreateManyInput[]): Promise<void> {
    // An attachment may have been deleted while its file was decoded; it must not fail the others.
    const existing = await this.db.attachment.findMany({
      where: { id: { in: rows.map((row) => row.attachmentId) } },
      select: { id: true },
    });
    const ids = new Set(existing.map((row) => row.id));
    await this.db.attachmentPerceptualHash.createMany({
      data: rows.filter((row) => ids.has(row.attachmentId)),
      skipDuplicates: true,
    });
  }
}

function sha256Hex(content: Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}
