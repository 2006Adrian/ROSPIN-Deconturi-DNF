import type { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { createAuditService, scrubAuditDetails } from '@/modules/audit/audit.service';

describe('G0-03 Shared Transactional AuditService (E06, E07, E14)', () => {
  it('writes scrubbed details using the provided Prisma.TransactionClient', async () => {
    const createMock = vi.fn().mockResolvedValue({ id: 'audit-1' });
    const fakeTx = {
      auditLog: { create: createMock },
    } as unknown as Prisma.TransactionClient;

    const svc = createAuditService();
    await svc.log(fakeTx, {
      actorId: 'seed-user-voluntar-cluj',
      action: 'decont.updated',
      entity: 'Expense',
      entityId: 'exp-1',
      details: {
        version: 2,
        iban: 'RO00TEST0000000000001234',
        rawText: 'secret receipt ocr dump',
        ocrPayload: { text: 'raw' },
        sessionToken: 'abc',
        nested: {
          keep: 'ok',
          userIban: 'RO00TEST0000000000001234',
        },
      },
    });

    expect(createMock).toHaveBeenCalledTimes(1);
    expect(createMock).toHaveBeenCalledWith({
      data: {
        actorId: 'seed-user-voluntar-cluj',
        action: 'decont.updated',
        entity: 'Expense',
        entityId: 'exp-1',
        details: {
          version: 2,
          nested: { keep: 'ok' },
        },
      },
    });
  });

  it('fails closed when a non-IBAN-named string field contains a detectable IBAN', () => {
    expect(() =>
      scrubAuditDetails({
        note: 'Transfer to RO00TEST0000000000001234 please',
      })
    ).toThrow('AUDIT_DETAILS_SENSITIVE');
  });

  it('rejects missing transaction client or root PrismaClient with $transaction', async () => {
    const svc = createAuditService();

    await expect(
      svc.log(null as unknown as Prisma.TransactionClient, {
        actorId: 'u1',
        action: 'decont.created',
        entity: 'Expense',
        entityId: 'e1',
        details: {},
      })
    ).rejects.toThrow();

    const fakeRootPrisma = {
      $transaction: vi.fn(),
      auditLog: { create: vi.fn() },
    } as unknown as Prisma.TransactionClient;

    await expect(
      svc.log(fakeRootPrisma, {
        actorId: 'u1',
        action: 'decont.created',
        entity: 'Expense',
        entityId: 'e1',
        details: {},
      })
    ).rejects.toThrow();
  });
});
