import { PrismaClient } from '@prisma/client';
import { localDiskStorageProvider } from '../src/infrastructure/storage/local-disk-storage.provider';

async function reconcile() {
  const db = new PrismaClient();
  try {
    const [attachments, revisionAttachments] = await Promise.all([
      db.attachment.findMany({
        select: { storageKey: true, redactedStorageKey: true },
      }),
      db.expenseRevisionAttachment.findMany({
        select: { storageKey: true, redactedStorageKey: true },
      }),
    ]);
    const retained = new Set(
      [...attachments, ...revisionAttachments].flatMap(({ storageKey, redactedStorageKey }) =>
        redactedStorageKey ? [storageKey, redactedStorageKey] : [storageKey]
      )
    );
    const removed = await localDiskStorageProvider.cleanupOrphans(retained);
    console.log(JSON.stringify({ retainedKeys: retained.size, removedOrphans: removed.length }));
  } finally {
    await db.$disconnect();
  }
}

void reconcile().catch(() => {
  console.error('Storage reconciliation failed.');
  process.exitCode = 1;
});
