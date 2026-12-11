/**
 * Server-side RBAC policy engine evaluating (role, scope, resource, action).
 *
 * [PDF] pp. 2–5, 7–8 (AC-3 no self-approval, AC-4 full IBAN strictly FINANCIAR);
 * [V1] §§4.2, 5; [DECISION] E08, E15; conservative ADMIN default pending #34 (BP-02).
 */

import { Branch, ExpenseStatus, Role } from '@prisma/client';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import { canAccessBranchForRole, resolveRoleScope } from './branch-scope';
import type { AuthenticatedViewer } from './types';

export interface ExpenseAuthTarget {
  readonly id: string;
  readonly authorId: string;
  readonly branch: Branch;
  readonly status: ExpenseStatus;
}

export type WorkflowTransitionAction = 'submit' | 'approve' | 'reject' | 'verify' | 'pay';

/**
 * Determines whether a viewer can view a specific Expense.
 * Out-of-scope resources MUST return 404 RESOURCE_NOT_FOUND to avoid existence leaks (V1 §4.2, E08).
 */
export function canViewExpense(viewer: AuthenticatedViewer, expense: ExpenseAuthTarget): boolean {
  // Author can always view their own expense if they hold VOLUNTAR (or authored it previously)
  if (expense.authorId === viewer.id) {
    return true;
  }

  // Coordinator in branch scope
  if (canAccessBranchForRole(viewer, Role.COORDONATOR_FILIALA, expense.branch)) {
    return true;
  }

  // Finance in branch scope
  if (canAccessBranchForRole(viewer, Role.FINANCIAR, expense.branch)) {
    return true;
  }

  // Conservative ADMIN oversight visibility (WITHOUT full IBAN and WITHOUT workflow bypass, ref #34)
  if (canAccessBranchForRole(viewer, Role.ADMIN, expense.branch)) {
    return true;
  }

  return false;
}

export function assertCanViewExpense(
  viewer: AuthenticatedViewer,
  expense: ExpenseAuthTarget
): void {
  if (!canViewExpense(viewer, expense)) {
    throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
  }
}

/**
 * [PDF] p. 8 (AC-4) & [DECISION] E07:
 * Full IBAN is visible ONLY to an authorized `FINANCIAR` in branch scope.
 * Conservative `ADMIN` default pending #34 (BP-02): `ADMIN` alone NEVER receives full IBAN.
 */
export function canViewFullIban(viewer: AuthenticatedViewer, expense: ExpenseAuthTarget): boolean {
  return canAccessBranchForRole(viewer, Role.FINANCIAR, expense.branch);
}

/**
 * Returns the Prisma-compatible filter scope for listing expenses visible to the viewer.
 */
export function getVisibleExpenseBranches(viewer: AuthenticatedViewer): {
  readonly ownOnly: boolean;
  readonly scopedBranches: readonly Branch[];
} {
  const branches = new Set<Branch>();
  for (const role of [Role.COORDONATOR_FILIALA, Role.FINANCIAR, Role.ADMIN]) {
    const scope = resolveRoleScope(viewer, role);
    for (const b of scope.allowedBranches) {
      branches.add(b);
    }
  }
  return {
    ownOnly: branches.size === 0,
    scopedBranches: [...branches],
  };
}

/**
 * Editing lines, project, IBAN, and attachments is allowed ONLY to the author in DRAFT or REJECTED.
 */
export function assertCanEditExpense(
  viewer: AuthenticatedViewer,
  expense: ExpenseAuthTarget
): void {
  assertCanViewExpense(viewer, expense);

  if (expense.authorId !== viewer.id) {
    throw new AppError(403, ERROR_CODES.FORBIDDEN, 'Doar autorul poate edita acest decont.');
  }

  if (expense.status !== ExpenseStatus.DRAFT && expense.status !== ExpenseStatus.REJECTED) {
    throw new AppError(
      409,
      ERROR_CODES.CONFLICT,
      'Decontul poate fi editat numai în starea DRAFT sau REJECTED.'
    );
  }
}

/**
 * Deleting an expense is allowed ONLY to the author while in DRAFT (E09 §10.1).
 */
export function assertCanDeleteDraftExpense(
  viewer: AuthenticatedViewer,
  expense: ExpenseAuthTarget
): void {
  assertCanViewExpense(viewer, expense);

  if (expense.authorId !== viewer.id) {
    throw new AppError(403, ERROR_CODES.FORBIDDEN, 'Doar autorul poate șterge propriul draft.');
  }

  if (expense.status !== ExpenseStatus.DRAFT) {
    throw new AppError(
      409,
      ERROR_CODES.CONFLICT,
      'Doar deconturile în starea DRAFT pot fi șterse.'
    );
  }
}

/**
 * Enforces workflow transition authorization AND expected state preconditions (defense-in-depth),
 * including strict AC-3 anti-self-approval.
 *
 * Evaluation order:
 * 1. Resource visibility (`404 RESOURCE_NOT_FOUND` for out-of-scope resources).
 * 2. Self-approval prohibition (`403 SELF_APPROVAL_FORBIDDEN`) BEFORE role/state checks on
 *    approve / verify / pay / reject so dual-role or ADMIN authors NEVER bypass AC-3.
 * 3. Role + branch-scope authorization (`403 FORBIDDEN`).
 * 4. Expected state transition precondition (`409 CONFLICT`; `PAID` is strictly terminal).
 */
export function assertCanTransitionExpense(
  viewer: AuthenticatedViewer,
  expense: ExpenseAuthTarget,
  action: WorkflowTransitionAction
): void {
  assertCanViewExpense(viewer, expense);

  if (action === 'submit') {
    if (expense.authorId !== viewer.id) {
      throw new AppError(403, ERROR_CODES.FORBIDDEN, 'Doar autorul poate depune acest decont.');
    }
    if (!canAccessBranchForRole(viewer, Role.VOLUNTAR, expense.branch)) {
      throw new AppError(
        403,
        ERROR_CODES.FORBIDDEN,
        'Este necesar rolul VOLUNTAR în filiala decontului pentru depunere.'
      );
    }
    if (expense.status !== ExpenseStatus.DRAFT && expense.status !== ExpenseStatus.REJECTED) {
      throw new AppError(
        409,
        ERROR_CODES.CONFLICT,
        'Decontul poate fi depus sau retrimis numai din starea DRAFT sau REJECTED.'
      );
    }
    return;
  }

  // [PDF] p. 8 AC-3 & [V1] §5 — No self-approval / self-verification / self-payment / self-rejection
  if (expense.authorId === viewer.id) {
    throw new AppError(
      403,
      ERROR_CODES.SELF_APPROVAL_FORBIDDEN,
      'Nu poți aproba, verifica, plăti sau respinge propriul tău decont.'
    );
  }

  if (action === 'approve') {
    if (!canAccessBranchForRole(viewer, Role.COORDONATOR_FILIALA, expense.branch)) {
      throw new AppError(
        403,
        ERROR_CODES.FORBIDDEN,
        'Este necesar rolul COORDONATOR_FILIALA în filiala decontului pentru aprobare.'
      );
    }
    if (expense.status !== ExpenseStatus.SUBMITTED) {
      throw new AppError(
        409,
        ERROR_CODES.CONFLICT,
        'Decontul poate fi aprobat numai din starea SUBMITTED.'
      );
    }
    return;
  }

  if (action === 'verify') {
    if (!canAccessBranchForRole(viewer, Role.FINANCIAR, expense.branch)) {
      throw new AppError(
        403,
        ERROR_CODES.FORBIDDEN,
        'Este necesar rolul FINANCIAR în filiala decontului pentru verificare.'
      );
    }
    if (expense.status !== ExpenseStatus.APPROVED) {
      throw new AppError(
        409,
        ERROR_CODES.CONFLICT,
        'Decontul poate fi verificat numai din starea APPROVED.'
      );
    }
    return;
  }

  if (action === 'pay') {
    if (!canAccessBranchForRole(viewer, Role.FINANCIAR, expense.branch)) {
      throw new AppError(
        403,
        ERROR_CODES.FORBIDDEN,
        'Este necesar rolul FINANCIAR în filiala decontului pentru marcarea ca plătit.'
      );
    }
    if (expense.status !== ExpenseStatus.VERIFIED) {
      throw new AppError(
        409,
        ERROR_CODES.CONFLICT,
        'Decontul poate fi marcat ca plătit numai din starea VERIFIED.'
      );
    }
    return;
  }

  if (action === 'reject') {
    if (expense.status === ExpenseStatus.SUBMITTED) {
      if (!canAccessBranchForRole(viewer, Role.COORDONATOR_FILIALA, expense.branch)) {
        throw new AppError(
          403,
          ERROR_CODES.FORBIDDEN,
          'Respingerea din starea SUBMITTED necesită rolul COORDONATOR_FILIALA în filială.'
        );
      }
      return;
    }

    if (expense.status === ExpenseStatus.APPROVED || expense.status === ExpenseStatus.VERIFIED) {
      if (!canAccessBranchForRole(viewer, Role.FINANCIAR, expense.branch)) {
        throw new AppError(
          403,
          ERROR_CODES.FORBIDDEN,
          'Respingerea din starea APPROVED sau VERIFIED necesită rolul FINANCIAR în filială.'
        );
      }
      return;
    }

    throw new AppError(
      409,
      ERROR_CODES.CONFLICT,
      'Decontul nu poate fi respins din starea curentă.'
    );
  }
}

/**
 * Accounting report exports (CSV/XLSX) are strictly restricted to FINANCIAR in authorized branch scope.
 */
export function assertCanExportReports(
  viewer: AuthenticatedViewer,
  requestedBranch?: Branch | null
): readonly Branch[] {
  const scope = resolveRoleScope(viewer, Role.FINANCIAR);
  if (!scope.hasRole || scope.allowedBranches.length === 0) {
    throw new AppError(
      403,
      ERROR_CODES.FORBIDDEN,
      'Exportul contabil este disponibil exclusiv pentru rolul FINANCIAR.'
    );
  }

  if (requestedBranch) {
    if (!scope.allowedBranches.includes(requestedBranch)) {
      throw new AppError(
        403,
        ERROR_CODES.BRANCH_NOT_ALLOWED,
        'Filiala solicitată nu este în scope-ul rolului FINANCIAR.'
      );
    }
    return [requestedBranch];
  }

  return scope.allowedBranches;
}

/**
 * Explicit PDF document generation is restricted to scoped FINANCIAR ([V1] §8, [DECISION] E05).
 */
export function assertCanGeneratePdf(
  viewer: AuthenticatedViewer,
  expense: ExpenseAuthTarget
): void {
  assertCanViewExpense(viewer, expense);
  if (!canAccessBranchForRole(viewer, Role.FINANCIAR, expense.branch)) {
    throw new AppError(
      403,
      ERROR_CODES.FORBIDDEN,
      'Generarea PDF-ului oficial este permisă exclusiv pentru rolul FINANCIAR în scope.'
    );
  }
}
