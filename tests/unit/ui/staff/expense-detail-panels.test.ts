import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExpenseDetailView } from '@/components/expense-detail/ExpenseDetailView';
import * as StaffShellModule from '@/components/expense-detail/StaffShell';
import { RevisionTimeline } from '@/components/operations/ExpenseReadPanels';
import { OperationsSettings } from '@/components/operations/OperationsSettings';
import { DuplicateReviewPanel } from '@/components/receipt-review/DuplicateReviewPanel';
import { createVolunteerApiClient } from '@/lib/client/api-client';
import { operationsMessages } from '@/lib/client/operations';
import { receiptReviewMessages } from '@/lib/client/receipt-review';
import type { ExpenseDto, ViewerSessionDto } from '@/shared/dto/expense-dto';

// Vitest uses classic JSX transform when tsconfig.json sets jsx: "preserve" for Next.js
(globalThis as unknown as { React: typeof React }).React = React;

function makeViewer(id: string, roles: ViewerSessionDto['roles']): ViewerSessionDto {
  return {
    id,
    email: `${id}@example.com`,
    name: `Demo ${id}`,
    branch: 'CLUJ_NAPOCA',
    roles,
    roleNames: Array.from(new Set(roles.map((r) => r.role))),
    volunteerBranches: {
      allowedBranches: [],
      autoAssignedBranch: null,
      requiresSelection: false,
    },
  };
}

function makeExpense(overrides: Partial<ExpenseDto> = {}): ExpenseDto {
  return {
    id: 'exp-panels-1',
    authorId: 'user-vol-cluj',
    authorName: 'Voluntar Cluj',
    project: 'ROSDC',
    branch: 'CLUJ_NAPOCA',
    status: 'SUBMITTED',
    ibanMasked: 'RO00 **** 1234',
    hasIban: true,
    totalMinor: 15000,
    version: 1,
    expenseContentVersion: 1,
    rejectionReason: null,
    submittedAt: '2026-12-11T10:00:00.000Z',
    approvedAt: null,
    verifiedAt: null,
    paidAt: null,
    createdAt: '2026-12-11T09:00:00.000Z',
    updatedAt: '2026-12-11T10:00:00.000Z',
    lines: [],
    ...overrides,
  };
}

function inspectSiblingKeys(node: React.ReactNode): {
  duplicateKeys: string[];
  revisionKeys: string[];
  siblingKeyGroups: string[][];
} {
  const duplicateKeys: string[] = [];
  const revisionKeys: string[] = [];
  const siblingKeyGroups: string[][] = [];

  function walk(current: React.ReactNode): void {
    if (Array.isArray(current)) {
      const directKeys: string[] = [];
      for (const child of current) {
        if (React.isValidElement(child) && child.key !== null) {
          directKeys.push(String(child.key));
        }
        walk(child);
      }
      if (directKeys.length > 1) {
        siblingKeyGroups.push(directKeys);
      }
      return;
    }

    if (!React.isValidElement(current)) return;

    if (current.type === DuplicateReviewPanel && current.key !== null) {
      duplicateKeys.push(String(current.key));
    }
    if (current.type === RevisionTimeline && current.key !== null) {
      revisionKeys.push(String(current.key));
    }

    const props = current.props as { children?: React.ReactNode };
    if (props.children !== undefined) {
      walk(props.children);
    }
  }

  walk(node);
  return { duplicateKeys, revisionKeys, siblingKeyGroups };
}

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe('ExpenseDetailView panel keys, rendering, and duplicate review abort handling (#29)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('produces unique sibling React keys and renders each panel exactly once across expense.version transitions and viewer switches', () => {
    const capturedChildren: React.ReactNode[] = [];
    const realStaffShell = StaffShellModule.StaffShell;
    vi.spyOn(StaffShellModule, 'StaffShell').mockImplementation((props) => {
      capturedChildren.push(props.children);
      return realStaffShell(props);
    });

    const SettingsProvider = OperationsSettings as React.ComponentType<{
      readonly enabled: boolean;
      readonly xlsx: boolean;
      readonly children?: React.ReactNode;
    }>;

    const coord = makeViewer('user-coord-cluj', [
      { role: 'COORDONATOR_FILIALA', branch: 'CLUJ_NAPOCA' },
    ]);
    const fin = makeViewer('user-fin-cluj', [{ role: 'FINANCIAR', branch: 'CLUJ_NAPOCA' }]);

    const transitions: Array<{
      viewer: ViewerSessionDto;
      status: ExpenseDto['status'];
      version: number;
    }> = [
      { viewer: coord, status: 'SUBMITTED', version: 1 },
      { viewer: fin, status: 'APPROVED', version: 2 },
      { viewer: fin, status: 'VERIFIED', version: 3 },
      { viewer: fin, status: 'PAID', version: 4 },
    ];

    const seenKeys = new Set<string>();

    for (const step of transitions) {
      const expense = makeExpense({ status: step.status, version: step.version });
      const html = renderToStaticMarkup(
        React.createElement(
          SettingsProvider,
          { enabled: true, xlsx: false },
          React.createElement(ExpenseDetailView, {
            locale: 'ro',
            expenseId: expense.id,
            initialViewer: step.viewer,
            initialExpense: expense,
            initialDocuments: [],
            duplicateReviewsEnabled: true,
          })
        )
      );

      // Exactly one duplicate review panel and one revision timeline in the rendered markup.
      expect(countOccurrences(html, receiptReviewMessages('ro').duplicates)).toBe(1);
      expect(countOccurrences(html, operationsMessages('ro').history)).toBe(1);
      // Shared rospin-* button and card classes are present inside StaffShell.
      expect(html).toContain('rospin-btn rospin-btn-secondary');
      expect(html).toContain('rospin-card');

      const childrenTree = capturedChildren.at(-1);
      const { duplicateKeys, revisionKeys, siblingKeyGroups } = inspectSiblingKeys(childrenTree);

      const expectedDupKey = `duplicates:${step.viewer.id}:${expense.id}:${step.version}`;
      const expectedRevKey = `revisions:${step.viewer.id}:${expense.id}:${step.version}`;

      expect(duplicateKeys).toEqual([expectedDupKey]);
      expect(revisionKeys).toEqual([expectedRevKey]);
      expect(expectedDupKey).not.toBe(expectedRevKey);

      // Every sibling group in the rendered React tree must have 100% unique keys.
      expect(siblingKeyGroups.length).toBeGreaterThanOrEqual(1);
      for (const group of siblingKeyGroups) {
        expect(new Set(group).size).toBe(group.length);
      }

      // Keys must rotate on every version or viewer transition so stale panels unmount cleanly.
      expect(seenKeys.has(expectedDupKey)).toBe(false);
      expect(seenKeys.has(expectedRevKey)).toBe(false);
      seenKeys.add(expectedDupKey);
      seenKeys.add(expectedRevKey);
    }
  });

  it('hides DuplicateReviewPanel for ADMIN-only viewers and when duplicateReviewsEnabled is false', () => {
    const SettingsProvider = OperationsSettings as React.ComponentType<{
      readonly enabled: boolean;
      readonly xlsx: boolean;
      readonly children?: React.ReactNode;
    }>;

    const admin = makeViewer('user-admin', [{ role: 'ADMIN', branch: null }]);
    const fin = makeViewer('user-fin-cluj', [{ role: 'FINANCIAR', branch: 'CLUJ_NAPOCA' }]);
    const expense = makeExpense({ status: 'APPROVED', version: 2 });

    const adminHtml = renderToStaticMarkup(
      React.createElement(
        SettingsProvider,
        { enabled: true, xlsx: false },
        React.createElement(ExpenseDetailView, {
          locale: 'ro',
          expenseId: expense.id,
          initialViewer: admin,
          initialExpense: expense,
          initialDocuments: [],
          duplicateReviewsEnabled: true,
        })
      )
    );
    expect(countOccurrences(adminHtml, receiptReviewMessages('ro').duplicates)).toBe(0);
    expect(countOccurrences(adminHtml, operationsMessages('ro').history)).toBe(1);

    const flagOffHtml = renderToStaticMarkup(
      React.createElement(
        SettingsProvider,
        { enabled: true, xlsx: false },
        React.createElement(ExpenseDetailView, {
          locale: 'en',
          expenseId: expense.id,
          initialViewer: fin,
          initialExpense: expense,
          initialDocuments: [],
          duplicateReviewsEnabled: false,
        })
      )
    );
    expect(countOccurrences(flagOffHtml, receiptReviewMessages('en').duplicates)).toBe(0);
    expect(countOccurrences(flagOffHtml, operationsMessages('en').history)).toBe(1);
  });

  it('forwards optional AbortSignal in listDuplicateReviews and omits it when not provided', async () => {
    const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      fetchCalls.push({ url: String(input), init });
      return new Response(
        JSON.stringify({
          reviews: [],
          visualComparison: 'COMPLETE',
          truncated: false,
          insufficientMetadata: [],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };

    const client = createVolunteerApiClient({ fetchImpl });
    const controller = new AbortController();

    await client.listDuplicateReviews('exp-1', { signal: controller.signal });
    await client.listDuplicateReviews('exp-2');

    expect(fetchCalls).toHaveLength(2);
    expect(fetchCalls[0]?.url).toBe('/api/expenses/exp-1/duplicate-reviews');
    expect(fetchCalls[0]?.init?.signal).toBe(controller.signal);
    expect(fetchCalls[1]?.url).toBe('/api/expenses/exp-2/duplicate-reviews');
    expect('signal' in (fetchCalls[1]?.init ?? {})).toBe(false);
  });
});
