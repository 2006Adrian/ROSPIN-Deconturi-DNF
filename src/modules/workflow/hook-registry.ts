/**
 * Transactional WorkflowHook Registry via Dependency Injection (Issue #9 / G0-04, Technical Errata E11).
 *
 * Invariants (AGENTS.md §8.1):
 * - G0 WorkflowService instantiates an empty registry with ZERO imports to G1/G2 modules.
 * - Deterministic ordering: ascending numeric `order`, tie-break by ASCII `name`.
 * - Rejects duplicate hook names at bootstrap.
 */

import type { WorkflowHook, WorkflowHookRegistryInterface } from '@/shared/contracts/workflow';

function compareHooks(a: WorkflowHook, b: WorkflowHook): number {
  if (a.order !== b.order) {
    return a.order - b.order;
  }
  if (a.name < b.name) return -1;
  if (a.name > b.name) return 1;
  return 0;
}

export class WorkflowHookRegistry implements WorkflowHookRegistryInterface {
  private readonly hooksByName = new Map<string, WorkflowHook>();

  constructor(initialHooks: readonly WorkflowHook[] = []) {
    for (const hook of initialHooks) {
      this.register(hook);
    }
  }

  register(hook: WorkflowHook): void {
    const trimmedName = hook.name?.trim();
    if (!trimmedName) {
      throw new Error('WorkflowHook must define a non-empty name.');
    }
    if (!Number.isFinite(hook.order)) {
      throw new Error(`WorkflowHook "${trimmedName}" must define a finite numeric order.`);
    }
    if (this.hooksByName.has(trimmedName)) {
      throw new Error(`Duplicate WorkflowHook name detected at bootstrap: "${trimmedName}".`);
    }
    this.hooksByName.set(trimmedName, hook);
  }

  getOrderedHooks(): readonly WorkflowHook[] {
    return Array.from(this.hooksByName.values()).sort(compareHooks);
  }
}
