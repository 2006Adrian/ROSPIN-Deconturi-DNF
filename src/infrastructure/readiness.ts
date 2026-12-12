import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { prisma } from '@/infrastructure/db/prisma';
import { logOperationsWarning } from '@/infrastructure/logger';
import { localDiskStorageProvider } from '@/infrastructure/storage/local-disk-storage.provider';

export async function isReady(
  checkDatabase: () => PromiseLike<unknown> = () =>
    prisma.$queryRaw`SELECT 1 FROM "Expense" LIMIT 1`,
  checkStorage = async () => {
    const root = localDiskStorageProvider.getBaseDir();
    if (!(await stat(root)).isDirectory())
      throw new Error('Configured attachment root is not a directory');
    await access(root, constants.R_OK | constants.W_OK | constants.X_OK);
  }
): Promise<boolean> {
  const [database, storage] = await Promise.allSettled([
    Promise.resolve().then(checkDatabase),
    Promise.resolve().then(checkStorage),
  ]);
  if (database.status === 'rejected') logOperationsWarning('READY_DATABASE_UNAVAILABLE');
  if (storage.status === 'rejected') logOperationsWarning('READY_STORAGE_UNAVAILABLE');
  return database.status === 'fulfilled' && storage.status === 'fulfilled';
}
