/**
 * Frozen StorageProvider contract for private uploaded attachments (Technical Errata E10).
 *
 * - Implemented by DEV3 (#10 / G0-05) as `LocalDiskStorageProvider` on a private volume outside `public/`.
 * - Generated PDFs do NOT use StorageProvider; they are stored in PostgreSQL `bytea` (E05, E10).
 */

export interface StagedFileHandle {
  /** Random opaque storage key (never original filename, never a public URL). */
  readonly storageKey: string;
  readonly sizeBytes: number;
  readonly sha256: string;
}

export interface StorageProvider {
  /** Writes binary content to a private staging location before DB commit. */
  stage(content: Buffer, mimeType: string): Promise<StagedFileHandle>;

  /** Finalizes a staged key after DB commit (idempotent). */
  finalize(storageKey: string): Promise<void>;

  /** Reads binary content by opaque storage key (caller must enforce RBAC & E01 first). */
  read(storageKey: string): Promise<Buffer>;

  /** Deletes an attachment or cleans up a staged file after rollback (idempotent if missing). */
  delete(storageKey: string): Promise<void>;

  /** Checks whether an opaque key exists in private storage. */
  exists(storageKey: string): Promise<boolean>;

  /** Lists/removes orphaned files not present in the authoritative DB set (returns deleted keys). */
  cleanupOrphans(validStorageKeys: ReadonlySet<string>): Promise<string[]>;
}
