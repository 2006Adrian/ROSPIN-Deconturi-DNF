import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuditService } from '@/modules/audit/audit.service';
import { loadViewerById } from '@/modules/auth/session';
import { ExpenseService } from '@/modules/expenses/expense.service';
import { SEED_IDS, runSeed } from '../../../prisma/seed';

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL?.trim());
const describePg = hasDatabaseUrl ? describe : describe.skip;

describePg('G0-03 Atomic AuditLog Rollback Integration (real PostgreSQL, E14)', () => {
  const client = new PrismaClient();
  const createdExpenseIds: string[] = [];

  beforeAll(async () => {
    await runSeed(client);
  });

  afterAll(async () => {
    if (createdExpenseIds.length > 0) {
      await client.auditLog.deleteMany({
        where: { entity: 'Expense', entityId: { in: createdExpenseIds } },
      });
      await client.expense.deleteMany({
        where: { id: { in: createdExpenseIds } },
      });
    }
    await client.$disconnect();
  });

  it('rolls back Expense update and ExpenseLine creation completely when AuditLog insert fails', async () => {
    const viewer = await loadViewerById(SEED_IDS.users.voluntarCluj, client);
    expect(viewer).not.toBeNull();

    const normalService = new ExpenseService({ db: client });
    const created = await normalService.create(viewer!, { project: 'ROSDC' });
    createdExpenseIds.push(created.id);

    const failingAudit: AuditService = {
      async log() {
        throw new Error('INJECTED_AUDIT_FAILURE');
      },
    };
    const faultyService = new ExpenseService({ db: client, audit: failingAudit });

    await expect(
      faultyService.update(viewer!, created.id, { version: 1, project: 'MASTERCLASS' })
    ).rejects.toThrow('INJECTED_AUDIT_FAILURE');

    await expect(
      faultyService.addLine(viewer!, created.id, {
        version: 1,
        supplier: 'Should Rollback SRL',
        amountMinor: 5000,
      })
    ).rejects.toThrow('INJECTED_AUDIT_FAILURE');

    const persisted = await client.expense.findUniqueOrThrow({
      where: { id: created.id },
      include: { lines: true },
    });
    expect(persisted.project).toBe('ROSDC');
    expect(persisted.version).toBe(1);
    expect(persisted.totalMinor).toBe(0);
    expect(persisted.lines).toHaveLength(0);
  });
});
