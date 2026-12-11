/**
 * Deterministic branch-scope resolution algorithm (Technical Errata E15, AGENTS.md §13).
 *
 * Invariants:
 * - `User.branch` NEVER grants permissions.
 * - `UserRole.branch === null` authorizes all 5 official ROSPIN `Branch` enum values.
 * - Multiple roles are evaluated strictly within the role used for the action (an unrelated global role
 *   never widens a local role).
 * - `Expense.branch` is ALWAYS non-null.
 */

import { Branch, Role } from '@prisma/client';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import type { AuthenticatedViewer } from './types';

export const ALL_BRANCHES: readonly Branch[] = [
  Branch.BUCURESTI,
  Branch.CLUJ_NAPOCA,
  Branch.TIMISOARA,
  Branch.PITESTI,
  Branch.BUZAU,
] as const;

export interface RoleScopeResult {
  readonly hasRole: boolean;
  readonly isGlobal: boolean;
  readonly allowedBranches: readonly Branch[];
}

export interface VolunteerBranchResolution {
  readonly allowedBranches: readonly Branch[];
  readonly autoAssignedBranch: Branch | null;
  readonly requiresSelection: boolean;
}

export function resolveRoleScope(viewer: AuthenticatedViewer, role: Role): RoleScopeResult {
  const matching = viewer.roles.filter((r) => r.role === role);
  if (matching.length === 0) {
    return {
      hasRole: false,
      isGlobal: false,
      allowedBranches: [],
    };
  }

  if (matching.some((r) => r.branch === null)) {
    return {
      hasRole: true,
      isGlobal: true,
      allowedBranches: ALL_BRANCHES,
    };
  }

  const branchSet = new Set<Branch>();
  for (const grant of matching) {
    if (grant.branch !== null) {
      branchSet.add(grant.branch);
    }
  }

  const ordered = ALL_BRANCHES.filter((b) => branchSet.has(b));
  return {
    hasRole: true,
    isGlobal: false,
    allowedBranches: ordered,
  };
}

export function canAccessBranchForRole(
  viewer: AuthenticatedViewer,
  role: Role,
  branch: Branch
): boolean {
  const scope = resolveRoleScope(viewer, role);
  return scope.hasRole && scope.allowedBranches.includes(branch);
}

/**
 * Computes allowed branches for creating an Expense (E15 §16).
 */
export function resolveVolunteerBranches(viewer: AuthenticatedViewer): VolunteerBranchResolution {
  const scope = resolveRoleScope(viewer, Role.VOLUNTAR);
  if (!scope.hasRole || scope.allowedBranches.length === 0) {
    return {
      allowedBranches: [],
      autoAssignedBranch: null,
      requiresSelection: false,
    };
  }

  if (scope.allowedBranches.length === 1) {
    return {
      allowedBranches: scope.allowedBranches,
      autoAssignedBranch: scope.allowedBranches[0] ?? null,
      requiresSelection: false,
    };
  }

  return {
    allowedBranches: scope.allowedBranches,
    autoAssignedBranch: null,
    requiresSelection: true,
  };
}

/**
 * Resolves and validates the non-null `Expense.branch` assigned server-side at Expense creation (E15).
 */
export function validateCreateBranch(
  viewer: AuthenticatedViewer,
  requestedBranch?: Branch | null
): Branch {
  const resolution = resolveVolunteerBranches(viewer);
  if (resolution.allowedBranches.length === 0) {
    throw new AppError(
      403,
      ERROR_CODES.BRANCH_NOT_ALLOWED,
      'Utilizatorul nu deține rolul VOLUNTAR cu o filială autorizată.'
    );
  }

  if (requestedBranch !== undefined && requestedBranch !== null) {
    if (!resolution.allowedBranches.includes(requestedBranch)) {
      throw new AppError(
        403,
        ERROR_CODES.BRANCH_NOT_ALLOWED,
        'Filiala solicitată nu este autorizată pentru rolul VOLUNTAR.'
      );
    }
    return requestedBranch;
  }

  if (resolution.autoAssignedBranch !== null) {
    return resolution.autoAssignedBranch;
  }

  throw new AppError(
    400,
    ERROR_CODES.VALIDATION_ERROR,
    'Utilizatorul are mai multe filiale autorizate; selectarea explicită a filialei este obligatorie.',
    { allowedBranches: resolution.allowedBranches }
  );
}
