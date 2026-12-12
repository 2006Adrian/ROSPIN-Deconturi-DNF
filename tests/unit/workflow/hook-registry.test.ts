import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { WorkflowHookRegistry } from '@/modules/workflow/hook-registry';
import type { WorkflowHook } from '@/shared/contracts/workflow';

describe('G0-04 WorkflowHookRegistry DI & Decoupling (Technical Errata E11)', () => {
  it('defaults to an empty registry in G0', () => {
    const registry = new WorkflowHookRegistry();
    expect(registry.getOrderedHooks()).toEqual([]);
  });

  it('sorts hooks deterministically by ascending numeric order, then ASCII name', () => {
    const hooks: WorkflowHook[] = [
      { name: 'zeta-hook', order: 20 },
      { name: 'beta-hook', order: 10 },
      { name: 'alpha-hook', order: 10 },
      { name: 'early-hook', order: 1 },
    ];

    const registry = new WorkflowHookRegistry(hooks);
    expect(registry.getOrderedHooks().map((h) => `${h.order}:${h.name}`)).toEqual([
      '1:early-hook',
      '10:alpha-hook',
      '10:beta-hook',
      '20:zeta-hook',
    ]);
  });

  it('rejects duplicate hook names and empty names at bootstrap', () => {
    const registry = new WorkflowHookRegistry([{ name: 'budget-hook', order: 10 }]);
    expect(() => registry.register({ name: 'budget-hook', order: 20 })).toThrow(/Duplicate/);
    expect(() => registry.register({ name: '   ', order: 5 })).toThrow(/non-empty/);
  });

  it('has ZERO static imports from G1/G2 modules (budgets, advances, notifications) in src/modules/workflow', () => {
    const workflowDir = resolve(process.cwd(), 'src/modules/workflow');
    const files = readdirSync(workflowDir).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(0);

    const forbiddenImportRe = /modules\/(budgets|advances|notifications)/;
    for (const file of files) {
      const content = readFileSync(join(workflowDir, file), 'utf8');
      expect(forbiddenImportRe.test(content)).toBe(false);
    }
  });
});
