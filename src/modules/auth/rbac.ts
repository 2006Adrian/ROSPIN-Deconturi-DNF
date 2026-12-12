/**
 * Server-side RBAC policy engine evaluating (role, scope, resource, action).
 *
 * [PDF] pp. 2–5, 7–8 (AC-3 no self-approval, AC-4 full IBAN strictly FINANCIAR);
 * [V1] §§4.2, 5; [DECISION] E08, E15; conservative ADMIN default pending #34 (BP-02).
 */

import { AdvanceStatus, Branch, ExpenseStatus, Role } from '@prisma/client';
import { AppError, ERROR_CODES, G1_ERROR_CODES, P2_ERROR_CODES } from '@/shared/contracts/errors';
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

// ==============================================================================
// P2 Financial Operations Additive RBAC Helpers (#95 / P2-02, ADR-0005)
//
// Preserves all 9 official ROSPIN roles, E15 branch scoping (User.branch NEVER
// grants permissions), AC-3 anti-self-approval, and read-only ADMIN oversight.
// ==============================================================================

export interface AdvanceAuthTarget {
  readonly id: string;
  readonly authorId: string;
  readonly branch: Branch;
  readonly status: AdvanceStatus;
  readonly project?: string;
}

export type AdvanceTransitionAction =
  | 'submit'
  | 'approve'
  | 'reject'
  | 'issue'
  | 'extend_deadline'
  | 'settle'
  | 'full_return';

/**
 * Branches where the viewer may read budget allocations, summaries, and ledger entries (ADR-0005 §3.1).
 * `VOLUNTAR` alone receives an empty list and cannot inspect branch budget registries.
 */
export function getVisibleBudgetBranches(viewer: AuthenticatedViewer): readonly Branch[] {
  const branches = new Set<Branch>();
  for (const role of [Role.FINANCIAR, Role.COORDONATOR_FILIALA, Role.ADMIN]) {
    const scope = resolveRoleScope(viewer, role);
    for (const branch of scope.allowedBranches) {
      branches.add(branch);
    }
  }
  return [...branches];
}

export function canViewBudget(viewer: AuthenticatedViewer, branch: Branch): boolean {
  return (
    canAccessBranchForRole(viewer, Role.FINANCIAR, branch) ||
    canAccessBranchForRole(viewer, Role.COORDONATOR_FILIALA, branch) ||
    canAccessBranchForRole(viewer, Role.ADMIN, branch)
  );
}

/**
 * Authorizes listing/filtering budgets or reading consolidated rollups within viewer scope.
 * Throws `403 FORBIDDEN` for roles without budget read rights (e.g. `VOLUNTAR`), and
 * `403 BRANCH_NOT_ALLOWED` if `requestedBranch` is outside the viewer's E15 branch scope.
 */
export function assertCanListBudgets(
  viewer: AuthenticatedViewer,
  requestedBranch?: Branch | null
): readonly Branch[] {
  const visible = getVisibleBudgetBranches(viewer);
  if (visible.length === 0) {
    throw new AppError(
      403,
      ERROR_CODES.FORBIDDEN,
      'Vizualizarea bugetelor este permisă doar rolurilor FINANCIAR, COORDONATOR_FILIALA sau ADMIN.'
    );
  }
  if (requestedBranch) {
    if (!visible.includes(requestedBranch)) {
      throw new AppError(
        403,
        ERROR_CODES.BRANCH_NOT_ALLOWED,
        'Filiala solicitată nu se află în scope-ul autorizat pentru bugete.'
      );
    }
    return [requestedBranch];
  }
  return visible;
}

/**
 * Authorizes viewing a specific budget or its ledger entries (`GET /api/budgets/:id`, `/entries`).
 * Denies `VOLUNTAR` with `403 FORBIDDEN` and out-of-scope staff with `404 RESOURCE_NOT_FOUND`.
 */
export function assertCanViewBudget(viewer: AuthenticatedViewer, branch: Branch): void {
  const visible = getVisibleBudgetBranches(viewer);
  if (visible.length === 0) {
    throw new AppError(
      403,
      ERROR_CODES.FORBIDDEN,
      'Vizualizarea bugetelor este permisă doar rolurilor FINANCIAR, COORDONATOR_FILIALA sau ADMIN.'
    );
  }
  if (!visible.includes(branch)) {
    throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
  }
}

/**
 * Authorizes creating or modifying `ProjectBudget` allocations (ADR-0005 §3.1).
 * Strictly limited to scoped `FINANCIAR`; `ADMIN`, `COORDONATOR_FILIALA`, and `VOLUNTAR` get `403 FORBIDDEN`.
 */
export function assertCanManageBudget(
  viewer: AuthenticatedViewer,
  branch: Branch,
  options: { readonly isExistingResource?: boolean } = {}
): void {
  const scope = resolveRoleScope(viewer, Role.FINANCIAR);
  if (!scope.hasRole || scope.allowedBranches.length === 0) {
    throw new AppError(
      403,
      ERROR_CODES.FORBIDDEN,
      'Crearea sau modificarea bugetelor este permisă exclusiv pentru rolul FINANCIAR în scope.'
    );
  }
  if (!scope.allowedBranches.includes(branch)) {
    if (options.isExistingResource) {
      throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
    }
    throw new AppError(
      403,
      ERROR_CODES.BRANCH_NOT_ALLOWED,
      'Filiala solicitată nu este autorizată pentru rolul FINANCIAR.'
    );
  }
}

/**
 * Determines whether a viewer can view a specific Advance (author or scoped staff/ADMIN).
 */
export function canViewAdvance(viewer: AuthenticatedViewer, advance: AdvanceAuthTarget): boolean {
  if (advance.authorId === viewer.id) {
    return true;
  }
  if (canAccessBranchForRole(viewer, Role.COORDONATOR_FILIALA, advance.branch)) {
    return true;
  }
  if (canAccessBranchForRole(viewer, Role.FINANCIAR, advance.branch)) {
    return true;
  }
  if (canAccessBranchForRole(viewer, Role.ADMIN, advance.branch)) {
    return true;
  }
  return false;
}

export function assertCanViewAdvance(
  viewer: AuthenticatedViewer,
  advance: AdvanceAuthTarget
): void {
  if (!canViewAdvance(viewer, advance)) {
    throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
  }
}

export function getVisibleAdvanceBranches(viewer: AuthenticatedViewer): {
  readonly ownOnly: boolean;
  readonly scopedBranches: readonly Branch[];
} {
  return getVisibleExpenseBranches(viewer);
}

/**
 * Editing an Advance is allowed ONLY to its author while in DRAFT or REJECTED.
 */
export function assertCanEditAdvance(
  viewer: AuthenticatedViewer,
  advance: AdvanceAuthTarget
): void {
  assertCanViewAdvance(viewer, advance);

  if (advance.authorId !== viewer.id) {
    throw new AppError(403, ERROR_CODES.FORBIDDEN, 'Doar autorul poate edita acest avans.');
  }

  if (advance.status !== AdvanceStatus.DRAFT && advance.status !== AdvanceStatus.REJECTED) {
    throw new AppError(
      409,
      ERROR_CODES.CONFLICT,
      'Avansul poate fi editat numai în starea DRAFT sau REJECTED.'
    );
  }
}

/**
 * Enforces Advance lifecycle authorization & strict AC-3 anti-self-approval (ADR-0005 §4.1):
 * 1. Resource visibility (`404 RESOURCE_NOT_FOUND`).
 * 2. Self-approval prohibition (`403 SELF_APPROVAL_FORBIDDEN`) BEFORE role/state checks on
 *    `approve`, `reject`, `issue`, `extend_deadline`, `settle`, and `full_return`.
 * 3. Role + branch scope (`403 FORBIDDEN`; `ADMIN` stays strictly read-only).
 * 4. State precondition (`409 CONFLICT` / `409 ADVANCE_ALREADY_SETTLED`).
 */
export function assertCanTransitionAdvance(
  viewer: AuthenticatedViewer,
  advance: AdvanceAuthTarget,
  action: AdvanceTransitionAction
): void {
  assertCanViewAdvance(viewer, advance);

  if (action === 'submit') {
    if (advance.authorId !== viewer.id) {
      throw new AppError(403, ERROR_CODES.FORBIDDEN, 'Doar autorul poate depune acest avans.');
    }
    if (!canAccessBranchForRole(viewer, Role.VOLUNTAR, advance.branch)) {
      throw new AppError(
        403,
        ERROR_CODES.FORBIDDEN,
        'Este necesar rolul VOLUNTAR în filiala avansului pentru depunere.'
      );
    }
    if (advance.status !== AdvanceStatus.DRAFT && advance.status !== AdvanceStatus.REJECTED) {
      throw new AppError(
        409,
        ERROR_CODES.CONFLICT,
        'Avansul poate fi depus sau retrimis numai din starea DRAFT sau REJECTED.'
      );
    }
    return;
  }

  // [PDF] p. 8 AC-3 & [ADR-0005 §4.1] — Strict anti-self-approval across all staff advance actions
  if (advance.authorId === viewer.id) {
    throw new AppError(
      403,
      ERROR_CODES.SELF_APPROVAL_FORBIDDEN,
      'Nu poți aproba, respinge, emite, prelungi sau deconta propriul tău avans.'
    );
  }

  if (action === 'approve') {
    if (!canAccessBranchForRole(viewer, Role.COORDONATOR_FILIALA, advance.branch)) {
      throw new AppError(
        403,
        ERROR_CODES.FORBIDDEN,
        'Este necesar rolul COORDONATOR_FILIALA în filiala avansului pentru aprobare.'
      );
    }
    if (advance.status !== AdvanceStatus.SUBMITTED) {
      throw new AppError(
        409,
        ERROR_CODES.CONFLICT,
        'Avansul poate fi aprobat numai din starea SUBMITTED.'
      );
    }
    return;
  }

  if (action === 'reject') {
    if (advance.status === AdvanceStatus.SUBMITTED) {
      if (!canAccessBranchForRole(viewer, Role.COORDONATOR_FILIALA, advance.branch)) {
        throw new AppError(
          403,
          ERROR_CODES.FORBIDDEN,
          'Respingerea din starea SUBMITTED necesită rolul COORDONATOR_FILIALA în filială.'
        );
      }
      return;
    }
    if (advance.status === AdvanceStatus.APPROVED) {
      if (!canAccessBranchForRole(viewer, Role.FINANCIAR, advance.branch)) {
        throw new AppError(
          403,
          ERROR_CODES.FORBIDDEN,
          'Respingerea din starea APPROVED necesită rolul FINANCIAR în filială.'
        );
      }
      return;
    }
    throw new AppError(
      409,
      ERROR_CODES.CONFLICT,
      'Avansul poate fi respins numai înainte de emitere (SUBMITTED sau APPROVED).'
    );
  }

  if (action === 'issue') {
    if (!canAccessBranchForRole(viewer, Role.FINANCIAR, advance.branch)) {
      throw new AppError(
        403,
        ERROR_CODES.FORBIDDEN,
        'Emiterea avansului necesită rolul FINANCIAR în filială.'
      );
    }
    if (advance.status !== AdvanceStatus.APPROVED) {
      throw new AppError(
        409,
        ERROR_CODES.CONFLICT,
        'Avansul poate fi emis numai din starea APPROVED.'
      );
    }
    return;
  }

  // extend_deadline, settle, full_return — all require scoped FINANCIAR on an ISSUED advance
  if (!canAccessBranchForRole(viewer, Role.FINANCIAR, advance.branch)) {
    throw new AppError(
      403,
      ERROR_CODES.FORBIDDEN,
      'Această operațiune asupra avansului necesită rolul FINANCIAR în filială.'
    );
  }
  if (advance.status === AdvanceStatus.SETTLED) {
    throw new AppError(
      409,
      P2_ERROR_CODES.ADVANCE_ALREADY_SETTLED,
      'Avansul a fost deja decontat definitiv.'
    );
  }
  if (advance.status !== AdvanceStatus.ISSUED) {
    throw new AppError(
      409,
      P2_ERROR_CODES.ADVANCE_NOT_ISSUED,
      'Operațiunea este permisă numai pentru avansuri aflate în starea ISSUED.'
    );
  }
}

/**
 * Authorizes generating operational Advance PDFs (scoped FINANCIAR; read-only ADMIN forbidden).
 */
export function assertCanGenerateAdvancePdf(
  viewer: AuthenticatedViewer,
  advance: AdvanceAuthTarget
): void {
  assertCanViewAdvance(viewer, advance);
  if (!canAccessBranchForRole(viewer, Role.FINANCIAR, advance.branch)) {
    throw new AppError(
      403,
      ERROR_CODES.FORBIDDEN,
      'Generarea PDF-urilor operaționale de avans este permisă exclusiv pentru rolul FINANCIAR în scope.'
    );
  }
}

/**
 * Authorizes linking an ISSUED advance to an editable (DRAFT/REJECTED) expense by its author (E03).
 */
export function assertCanLinkAdvanceToExpense(
  viewer: AuthenticatedViewer,
  advance: AdvanceAuthTarget & { readonly project: string },
  expense: ExpenseAuthTarget & { readonly project: string | null }
): void {
  assertCanEditExpense(viewer, expense);
  assertCanViewAdvance(viewer, advance);

  if (
    advance.authorId !== expense.authorId ||
    advance.branch !== expense.branch ||
    expense.project === null ||
    advance.project !== expense.project
  ) {
    throw new AppError(
      409,
      G1_ERROR_CODES.SCOPE_MISMATCH,
      'Avansul și decontul trebuie să aparțină aceluiași autor, aceluiași proiect și aceleiași filiale.'
    );
  }

  if (advance.status === AdvanceStatus.SETTLED) {
    throw new AppError(
      409,
      P2_ERROR_CODES.ADVANCE_ALREADY_SETTLED,
      'Avansul este deja decontat și nu mai poate fi asociat.'
    );
  }

  if (advance.status !== AdvanceStatus.ISSUED) {
    throw new AppError(
      409,
      P2_ERROR_CODES.ADVANCE_NOT_ISSUED,
      'Doar avansurile în starea ISSUED pot fi asociate unui decont.'
    );
  }
}
