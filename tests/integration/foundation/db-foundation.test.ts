import { Branch, PrismaClient, Role } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { awardPoints } from '@/infrastructure/db/prisma';
import { SEED_IDS, runSeed } from '../../../prisma/seed';

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL?.trim());
const describePg = hasDatabaseUrl ? describe : describe.skip;

describePg('G0-01 Real PostgreSQL Foundation, Seed & Integrity Constraints (E14)', () => {
  const client = new PrismaClient();

  beforeAll(async () => {
    await runSeed(client);
  });

  afterAll(async () => {
    await client.$disconnect();
  });

  it('seeds all 9 official ROSPIN roles, both minor fixtures (15yo/17yo), and is idempotent on repeat', async () => {
    const firstUserCount = await client.user.count();
    const firstRoleCount = await client.userRole.count();

    await runSeed(client);

    const secondUserCount = await client.user.count();
    const secondRoleCount = await client.userRole.count();

    expect(secondUserCount).toBe(firstUserCount);
    expect(secondRoleCount).toBe(firstRoleCount);

    const roleRows = await client.userRole.findMany({ select: { role: true } });
    const presentRoles = new Set(roleRows.map((r) => r.role));
    for (const role of Object.values(Role)) {
      expect(presentRoles.has(role)).toBe(true);
    }

    const minor15 = await client.user.findUniqueOrThrow({
      where: { id: SEED_IDS.users.minor15 },
    });
    const minor17 = await client.user.findUniqueOrThrow({
      where: { id: SEED_IDS.users.minor17 },
    });
    expect(minor15.birthDate).not.toBeNull();
    expect(minor15.syntheticParentalConsentRecorded).toBe(true);
    expect(minor17.birthDate).not.toBeNull();
  });

  it('allocates monotonic document numbers from PostgreSQL sequence expense_document_number_seq (E05)', async () => {
    const first = await client.$queryRaw<Array<{ nextval: bigint }>>`
      SELECT nextval('expense_document_number_seq')
    `;
    const second = await client.$queryRaw<Array<{ nextval: bigint }>>`
      SELECT nextval('expense_document_number_seq')
    `;

    expect(second[0]!.nextval).toBe(first[0]!.nextval + 1n);
  });

  it('enforces PostgreSQL CHECK constraints against negative totalMinor and non-positive amountMinor', async () => {
    await expect(
      client.$executeRaw`
        INSERT INTO "Expense" ("id", "authorId", "branch", "status", "totalMinor", "version", "expenseContentVersion", "updatedAt")
        VALUES ('bad-neg-total', ${SEED_IDS.users.voluntarCluj}, 'CLUJ_NAPOCA', 'DRAFT', -100, 1, 1, NOW())
      `
    ).rejects.toThrow();

    await expect(
      client.$executeRaw`
        INSERT INTO "ExpenseLine" ("id", "expenseId", "amountMinor", "updatedAt")
        VALUES ('bad-zero-line', ${SEED_IDS.expenses.draftVolunteer}, 0, NOW())
      `
    ).rejects.toThrow();
  });

  it('preserves common-model awardPoints idempotency and negative reversal semantics', async () => {
    const key = `events:test-42:${SEED_IDS.users.participant}`;
    const first = await awardPoints(
      SEED_IDS.users.participant,
      10,
      'event.checkin',
      'events',
      'test-42',
      key,
      client
    );
    const duplicate = await awardPoints(
      SEED_IDS.users.participant,
      10,
      'event.checkin',
      'events',
      'test-42',
      key,
      client
    );
    expect(duplicate.id).toBe(first.id);

    const reversalKey = `events:test-42-rev:${SEED_IDS.users.participant}`;
    const reversal = await awardPoints(
      SEED_IDS.users.participant,
      -10,
      'event.checkin.reversed',
      'events',
      'test-42-rev',
      reversalKey,
      client
    );
    expect(reversal.points).toBe(-10);

    // Ensure common model Branch enum matches all 5 cities
    expect(Object.values(Branch)).toEqual([
      'BUCURESTI',
      'CLUJ_NAPOCA',
      'TIMISOARA',
      'PITESTI',
      'BUZAU',
    ]);
  });
});
