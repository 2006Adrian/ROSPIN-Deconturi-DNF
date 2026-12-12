import { PrismaClient, type PointTransaction, type Prisma } from '@prisma/client';

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

export const prisma: PrismaClient =
  globalForPrisma.prisma ??
  // Prisma's raw errors can contain entire PostgreSQL rows. Route handlers log safe error codes.
  new PrismaClient();

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}

/**
 * [PDF] p. 4 — Common ROSPIN Platform `awardPoints` local simulation helper.
 *
 * Key format: `<source>:<id>:<user>` (e.g., `event:42:user_7`).
 * Preserves idempotency via unique `idempotencyKey` and append-only reversal semantics
 * (negative `points` for cancellation; never deletes rows).
 *
 * Note: Module 3 (Deconturi) does NOT invoke `awardPoints` in its expense flows ([V1] §3.1).
 */
export async function awardPoints(
  userId: string,
  points: number,
  reason: string,
  source: string,
  sourceId: string,
  idempotencyKey: string,
  tx: Prisma.TransactionClient | PrismaClient = prisma
): Promise<PointTransaction> {
  if (!Number.isInteger(points) || points === 0) {
    throw new Error('Points must be a non-zero integer (negative for reversal).');
  }
  const expectedPrefix = `${source}:${sourceId}:${userId}`;
  if (idempotencyKey !== expectedPrefix) {
    throw new Error(`Invalid idempotencyKey format; expected "${expectedPrefix}".`);
  }

  return tx.pointTransaction.upsert({
    where: { idempotencyKey },
    update: {},
    create: {
      userId,
      points,
      reason,
      source,
      sourceId,
      idempotencyKey,
    },
  });
}
