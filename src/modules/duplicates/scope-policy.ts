/**
 * Who may see or resolve a duplicate pair (#22, V2 §5, Technical Errata E15).
 *
 * A pair is visible only when ONE basis covers BOTH expenses:
 * - the viewer authored both; or
 * - COORDONATOR_FILIALA covers both branches; or
 * - FINANCIAR covers both branches.
 * Roles are evaluated separately with the shared E15 helpers and never combined inside a pair: a
 * coordinator in Cluj who is also FINANCIAR in București sees no Cluj-București pair. `ADMIN` is not
 * listed by the issue, so it gets no duplicate signals (conservative default, like the IBAN, ref #34).
 *
 * An inaccessible pair must be indistinguishable from a missing one, including by timing and counts.
 * Filtering results after the search is therefore not enough: build the candidate query from
 * `getDuplicateCandidateScope`, apply LIMITs after it, and never return or log what was excluded.
 */

import { Role, type Branch } from '@prisma/client';
import { canAccessBranchForRole, resolveRoleScope } from '@/modules/auth/branch-scope';
import { assertCanViewExpense, type ExpenseAuthTarget } from '@/modules/auth/rbac';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import {
  evaluateDuplicatePair,
  type ComparableEvaluation,
  type DuplicateDocumentInput,
} from './rule-engine';

const DUPLICATE_REVIEW_ROLES = [Role.COORDONATOR_FILIALA, Role.FINANCIAR] as const;

/** Candidates are the expenses matching EITHER condition: `authorId` equal, or `branch` in the list. */
export interface DuplicateCandidateScope {
  readonly ownAuthorId: string | null;
  readonly branches: readonly Branch[];
}

/**
 * The expenses that may be compared with `subject` for this viewer. Maps directly to
 * `expense: { OR: [{ authorId }, { branch: { in } }] }`. `null` means no access to signals at all.
 */
export function getDuplicateCandidateScope(
  viewer: AuthenticatedViewer,
  subject: ExpenseAuthTarget
): DuplicateCandidateScope | null {
  const ownAuthorId = subject.authorId === viewer.id ? viewer.id : null;
  const branches = new Set<Branch>();
  for (const role of DUPLICATE_REVIEW_ROLES) {
    if (!canAccessBranchForRole(viewer, role, subject.branch)) continue;
    for (const branch of resolveRoleScope(viewer, role).allowedBranches) branches.add(branch);
  }
  if (ownAuthorId === null && branches.size === 0) return null;
  return { ownAuthorId, branches: [...branches] };
}

export function canViewDuplicatePair(
  viewer: AuthenticatedViewer,
  a: ExpenseAuthTarget,
  b: ExpenseAuthTarget
): boolean {
  const scope = getDuplicateCandidateScope(viewer, a);
  return scope !== null && (scope.ownAuthorId === b.authorId || scope.branches.includes(b.branch));
}

/**
 * Guard for listing the signals of one expense: 404 when the expense itself is not visible, 403 when it
 * is visible through a role without access to duplicate signals.
 */
export function requireDuplicateCandidateScope(
  viewer: AuthenticatedViewer,
  subject: ExpenseAuthTarget
): DuplicateCandidateScope {
  assertCanViewExpense(viewer, subject);
  const scope = getDuplicateCandidateScope(viewer, subject);
  if (scope === null) {
    throw new AppError(
      403,
      ERROR_CODES.FORBIDDEN,
      'Rolul tău nu are acces la semnalele de duplicat.'
    );
  }
  return scope;
}

/**
 * Guard for resolving a pair. Order matters: an invisible pair is always 404, so an author never learns
 * that their receipt matches one they cannot see; only then is the author refused (AC-3 applied to
 * EITHER expense, whatever other roles they hold).
 */
export function assertCanResolveDuplicatePair(
  viewer: AuthenticatedViewer,
  a: ExpenseAuthTarget,
  b: ExpenseAuthTarget
): void {
  if (!canViewDuplicatePair(viewer, a, b)) {
    throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
  }
  if (a.authorId === viewer.id || b.authorId === viewer.id) {
    throw new AppError(
      403,
      ERROR_CODES.SELF_APPROVAL_FORBIDDEN,
      'Nu poți decide asupra unui posibil duplicat care implică propriul tău decont.'
    );
  }
  // Visible and not an author: the basis is necessarily COORDONATOR_FILIALA or FINANCIAR over both.
}

export interface ScopedDocument extends DuplicateDocumentInput {
  readonly expense: ExpenseAuthTarget;
}

export interface DuplicateWarning<T extends ScopedDocument = ScopedDocument> {
  readonly candidate: T;
  readonly evaluation: ComparableEvaluation;
}

/**
 * Warnings the viewer may see for `subject`, ordered by candidate attachment id. Re-checks the scope per
 * candidate as defence in depth; the candidates must already come from a query limited by
 * `getDuplicateCandidateScope`. Pairs without a warning are omitted.
 */
export function findVisibleDuplicates<T extends ScopedDocument>(
  viewer: AuthenticatedViewer,
  subject: ScopedDocument,
  candidates: readonly T[]
): Array<DuplicateWarning<T>> {
  const warnings: Array<DuplicateWarning<T>> = [];
  for (const candidate of candidates) {
    if (!canViewDuplicatePair(viewer, subject.expense, candidate.expense)) continue;
    const evaluation = evaluateDuplicatePair(subject, candidate);
    if (evaluation.comparable && evaluation.hasWarning) warnings.push({ candidate, evaluation });
  }
  return warnings.sort((x, y) =>
    x.candidate.attachmentId < y.candidate.attachmentId
      ? -1
      : x.candidate.attachmentId > y.candidate.attachmentId
        ? 1
        : 0
  );
}
