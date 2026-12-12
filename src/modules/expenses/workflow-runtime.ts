/**
 * Workflow & P2 Financial Operations Runtime Wiring (#98 / P2-07, Technical Errata E11).
 *
 * Sole composition root that registers P2 (`advanceWorkflowHook` @ 100, `budgetWorkflowHook` @ 110)
 * and G2 (`revisionWorkflowHook` @ 200, `notificationWorkflowHook` @ 210) hooks into
 * `WorkflowHookRegistry` while keeping G0 `WorkflowService` 100% free of P2/G2 imports.
 *
 * Also wires `advanceService` lifecycle hooks and `advanceSettlementService` Scenario 4 full-return
 * hooks idempotently via `ensureP2WorkflowRuntime()`.
 */

import { advanceService } from '@/modules/advances/advance.service';
import { advanceSettlementService } from '@/modules/advances/advance-settlement.service';
import {
  advanceWorkflowHook,
  createAdvanceLifecycleHooks,
  createFullReturnSettledHook,
} from '@/modules/advances/advance-workflow-hook';
import { budgetWorkflowHook } from '@/modules/budgets/budget-workflow-hook';
import { revisionWorkflowHook } from '@/modules/expenses/revision-hook';
import { notificationWorkflowHook } from '@/modules/notifications/notification-hook';
import { WorkflowHookRegistry } from '@/modules/workflow/hook-registry';
import { WorkflowService } from '@/modules/workflow/workflow.service';
import { getFeatureFlags } from '@/shared/contracts/feature-flags';
import type { WorkflowHook } from '@/shared/contracts/workflow';

const workflowServiceCache = new Map<string, WorkflowService>();
let p2RuntimeWired = false;

/**
 * Idempotently attaches transactional P2 budget-ledger and notification hooks onto the shared
 * `advanceService` and `advanceSettlementService` singletons.
 */
export function ensureP2WorkflowRuntime(): void {
  if (p2RuntimeWired) {
    return;
  }
  advanceService.setLifecycleHooks(createAdvanceLifecycleHooks());
  advanceSettlementService.setOnFullReturnSettled(createFullReturnSettledHook());
  p2RuntimeWired = true;
}

ensureP2WorkflowRuntime();

/**
 * Returns the runtime `WorkflowService` configured for the current feature-flag combination.
 *
 * `advanceWorkflowHook` (`order: 100`) is always registered so that disabling `ADVANCES_ENABLED`
 * on a populated DB with active unsettled `AdvanceSettlement` links fails closed with
 * `409 ADVANCE_SETTLEMENT_ACTIVE_WHILE_FLAG_DISABLED` on `VERIFIED -> PAID`.
 */
export function getWorkflowService(): WorkflowService {
  ensureP2WorkflowRuntime();

  const flags = getFeatureFlags();
  const key = `${Number(flags.PROJECT_BUDGETS_ENABLED)}:${Number(flags.ADVANCES_ENABLED)}:${Number(flags.NOTIFICATIONS_ENABLED)}`;
  const cached = workflowServiceCache.get(key);
  if (cached) {
    return cached;
  }

  const hooks: WorkflowHook[] = [advanceWorkflowHook];
  if (flags.PROJECT_BUDGETS_ENABLED) {
    hooks.push(budgetWorkflowHook);
  }
  if (flags.NOTIFICATIONS_ENABLED) {
    hooks.push(revisionWorkflowHook, notificationWorkflowHook);
  }

  const service = new WorkflowService({
    hooks: new WorkflowHookRegistry(hooks),
  });
  workflowServiceCache.set(key, service);
  return service;
}
