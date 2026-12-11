/**
 * Frozen transactional WorkflowHook DI contract (Technical Errata E11, AGENTS.md §8).
 *
 * - G0 WorkflowService (#9 / G0-04) instantiates an empty registry (ZERO imports to G1/G2 modules).
 * - Hooks execute strictly inside the caller's Prisma transaction (`tx`).
 * - Forbidden inside hooks: HTTP calls, email, filesystem I/O, OCR, PDF rendering, external queues.
 */

import type { ExpenseStatus, Prisma } from '@prisma/client';

export interface WorkflowHookContext {
  readonly tx: Prisma.TransactionClient;
  readonly actorId: string;
  readonly expenseId: string;
  readonly fromStatus: ExpenseStatus;
  readonly toStatus: ExpenseStatus;
  readonly expenseVersion: number;
}

export interface WorkflowHook {
  readonly name: string;
  readonly order: number;
  beforeTransition?(ctx: WorkflowHookContext): Promise<void>;
  afterTransition?(ctx: WorkflowHookContext): Promise<void>;
}

export interface WorkflowHookRegistryInterface {
  register(hook: WorkflowHook): void;
  getOrderedHooks(): readonly WorkflowHook[];
}
