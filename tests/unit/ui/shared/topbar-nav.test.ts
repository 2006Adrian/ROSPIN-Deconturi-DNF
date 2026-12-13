import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { UnifiedTopBar } from '@/components/shared/UnifiedTopBar';
import type { BranchCode, RoleCode, ViewerSessionDto } from '@/lib/client';

(globalThis as unknown as { React: typeof React }).React = React;

function viewer(...grants: [RoleCode, BranchCode | null][]): ViewerSessionDto {
  return {
    id: 'viewer-1',
    email: 'demo@example.com',
    name: 'Demo',
    branch: null,
    roles: grants.map(([role, branch]) => ({ role, branch })),
    roleNames: grants.map(([role]) => role),
    volunteerBranches: {
      allowedBranches: ['CLUJ_NAPOCA'],
      autoAssignedBranch: null,
      requiresSelection: false,
    },
  };
}

function navLinks(current: ViewerSessionDto | null): string[] {
  const html = renderToStaticMarkup(
    createElement(UnifiedTopBar, {
      locale: 'ro',
      activeNav: 'login',
      currentPathSuffix: '/login',
      skipTargetHref: '#main-content',
      viewer: current,
      onLogout: async () => undefined,
      loggingOut: false,
    })
  );
  const nav = html.slice(html.indexOf('<nav'), html.indexOf('</nav>'));
  return [...nav.matchAll(/href="\/ro([^"]*)"/g)].map((match) => match[1] ?? '');
}

describe('top bar links follow the signed-in roles', () => {
  it('shows only the login page before signing in', () => {
    expect(navLinks(null)).toEqual(['/login']);
  });

  it('gives each role its own pages plus the demo role switcher', () => {
    expect(navLinks(viewer(['VOLUNTAR', null]))).toEqual([
      '/volunteer',
      '/volunteer/expenses/new',
      '/admin',
    ]);
    expect(navLinks(viewer(['COORDONATOR_FILIALA', 'CLUJ_NAPOCA']))).toEqual([
      '/coordinator',
      '/admin',
    ]);
    expect(navLinks(viewer(['FINANCIAR', 'CLUJ_NAPOCA']))).toEqual(['/finance', '/admin']);
    expect(navLinks(viewer(['ADMIN', null]))).toEqual(['/coordinator', '/finance', '/admin']);
    expect(navLinks(viewer(['VOLUNTAR', null], ['COORDONATOR_FILIALA', 'CLUJ_NAPOCA']))).toEqual([
      '/volunteer',
      '/volunteer/expenses/new',
      '/coordinator',
      '/admin',
    ]);
  });
});
