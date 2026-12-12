/**
 * Shared transactional AuditService (Issue #8 / G0-03).
 *
 * Consumed by:
 * - #8 (ExpenseService)
 * - #9 (WorkflowService)
 * - #10 (Attachments), #11 (PDF Documents), #12 (CSV Export)
 *
 * Security & atomicity invariants ([PDF] p. 3, [V1] §9, [DECISION] E06, E07, E14, AGENTS.md §§7, 10):
 * - Accepts ONLY an active `Prisma.TransactionClient`; NEVER opens an independent transaction.
 * - Scrubs sensitive keys (`iban`, `ocr`, `rawText`, `secret`, `token`, `password`, `cookie`).
 * - Fails CLOSED (throwing an error to roll back the enclosing transaction) if any remaining
 *   string value in `details` contains a forbidden IBAN detected by E06.
 */

import type { Prisma } from '@prisma/client';
import { detectForbiddenIbanInText } from '@/shared/privacy/iban-detector';

export type G0AuditAction =
  | 'decont.created'
  | 'decont.updated'
  | 'decont.deleted'
  | 'decont.submitted'
  | 'decont.approved'
  | 'decont.rejected'
  | 'decont.verified'
  | 'decont.paid'
  | 'decont.attachment_added'
  | 'decont.attachment_removed'
  | 'decont.attachment_classified'
  | 'decont.attachment_accessed'
  | 'decont.pdf_generated'
  | 'decont.exported';

export type AuditAction = G0AuditAction | (string & {});

export type AuditEntity = 'Expense' | 'Attachment' | 'ExpenseDocument' | 'Report' | (string & {});

export interface AuditLogEntryInput {
  readonly actorId: string;
  readonly action: AuditAction;
  readonly entity: AuditEntity;
  readonly entityId: string;
  readonly details: Record<string, unknown>;
}

export interface AuditService {
  log(tx: Prisma.TransactionClient, entry: AuditLogEntryInput): Promise<void>;
}

const FORBIDDEN_KEY_PATTERN = /iban|ocr|rawtext|secret|token|password|cookie/i;

function scrubValue(value: unknown, path: string): Prisma.InputJsonValue | null {
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value === 'string') {
    const detection = detectForbiddenIbanInText(value, path);
    if (detection.detected) {
      throw new Error('AUDIT_DETAILS_SENSITIVE');
    }
    return value;
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (Array.isArray(value)) {
    const sanitized: Array<Prisma.InputJsonValue | null> = [];
    for (let i = 0; i < value.length; i++) {
      sanitized.push(scrubValue(value[i], `${path}[${i}]`));
    }
    return sanitized;
  }

  if (typeof value === 'object') {
    const out: Record<string, Prisma.InputJsonValue | null> = {};
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_KEY_PATTERN.test(key)) {
        continue;
      }
      if (nested === undefined) {
        continue;
      }
      out[key] = scrubValue(nested, path ? `${path}.${key}` : key);
    }
    return out;
  }

  return String(value);
}

/**
 * Recursively strips forbidden sensitive keys and fails closed if any remaining string
 * value contains a detectable IBAN (E06 / E07 / AGENTS.md §10).
 */
export function scrubAuditDetails(details: Record<string, unknown>): Prisma.InputJsonObject {
  const scrubbed = scrubValue(details, 'details');
  if (scrubbed === null || typeof scrubbed !== 'object' || Array.isArray(scrubbed)) {
    return {};
  }
  return scrubbed as Prisma.InputJsonObject;
}

export function createAuditService(): AuditService {
  return {
    async log(tx: Prisma.TransactionClient, entry: AuditLogEntryInput): Promise<void> {
      if (
        !tx ||
        typeof tx !== 'object' ||
        !('auditLog' in tx) ||
        typeof tx.auditLog?.create !== 'function'
      ) {
        throw new Error('AuditService.log requires an active Prisma.TransactionClient.');
      }
      // Guard against accidentally passing root PrismaClient instead of a transaction client
      if ('$transaction' in tx) {
        throw new Error(
          'AuditService.log must receive a Prisma.TransactionClient, not a root PrismaClient.'
        );
      }

      const safeDetails = scrubAuditDetails(entry.details);

      await tx.auditLog.create({
        data: {
          actorId: entry.actorId,
          action: entry.action,
          entity: entry.entity,
          entityId: entry.entityId,
          details: safeDetails,
        },
      });
    },
  };
}

export const auditService: AuditService = createAuditService();
