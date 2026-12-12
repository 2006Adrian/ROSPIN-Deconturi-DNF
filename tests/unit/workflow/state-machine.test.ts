import { ExpenseStatus } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import type { WorkflowTransitionAction } from '@/modules/auth/rbac';
import { isValidTransition, resolveTargetStatus } from '@/modules/workflow/state-machine';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';

const ALL_STATUSES: readonly ExpenseStatus[] = [
  ExpenseStatus.DRAFT,
  ExpenseStatus.SUBMITTED,
  ExpenseStatus.APPROVED,
  ExpenseStatus.VERIFIED,
  ExpenseStatus.PAID,
  ExpenseStatus.REJECTED,
];

const ALL_ACTIONS: readonly WorkflowTransitionAction[] = [
  'submit',
  'approve',
  'reject',
  'verify',
  'pay',
];

const EXPECTED_VALID: Record<string, ExpenseStatus> = {
  'submit:DRAFT': ExpenseStatus.SUBMITTED,
  'submit:REJECTED': ExpenseStatus.SUBMITTED,
  'approve:SUBMITTED': ExpenseStatus.APPROVED,
  'verify:APPROVED': ExpenseStatus.VERIFIED,
  'pay:VERIFIED': ExpenseStatus.PAID,
  'reject:SUBMITTED': ExpenseStatus.REJECTED,
  'reject:APPROVED': ExpenseStatus.REJECTED,
  'reject:VERIFIED': ExpenseStatus.REJECTED,
};

describe('G0-04 Workflow State Machine (PDF p. 7, V1 §5)', () => {
  it('enforces the exact 6-status x 5-action transition matrix with PAID strictly terminal', () => {
    for (const action of ALL_ACTIONS) {
      for (const status of ALL_STATUSES) {
        const key = `${action}:${status}`;
        const expected = EXPECTED_VALID[key];

        if (expected) {
          expect(isValidTransition(action, status)).toBe(true);
          expect(resolveTargetStatus(action, status)).toBe(expected);
        } else {
          expect(isValidTransition(action, status)).toBe(false);
          try {
            resolveTargetStatus(action, status);
            expect.unreachable(`Expected ${key} to throw 409 CONFLICT`);
          } catch (err) {
            expect(err).toBeInstanceOf(AppError);
            expect((err as AppError).status).toBe(409);
            expect((err as AppError).code).toBe(ERROR_CODES.CONFLICT);
          }
        }
      }
    }

    // Explicitly verify PAID is terminal for every action
    for (const action of ALL_ACTIONS) {
      expect(isValidTransition(action, ExpenseStatus.PAID)).toBe(false);
    }
  });
});
