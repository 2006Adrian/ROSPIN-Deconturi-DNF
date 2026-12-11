import { Branch, ExpenseStatus, Role } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import {
  ALL_BRANCHES,
  canAccessBranchForRole,
  resolveVolunteerBranches,
  validateCreateBranch,
} from '@/modules/auth/branch-scope';
import {
  assertCanDeleteDraftExpense,
  assertCanEditExpense,
  assertCanExportReports,
  assertCanGeneratePdf,
  assertCanTransitionExpense,
  assertCanViewExpense,
  canViewFullIban,
  type ExpenseAuthTarget,
} from '@/modules/auth/rbac';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';

function makeViewer(
  id: string,
  roles: Array<{ role: Role; branch: Branch | null }>,
  profileBranch: Branch | null = null
): AuthenticatedViewer {
  return {
    id,
    email: `${id}@example.com`,
    name: `Demo ${id}`,
    birthDate: null,
    branch: profileBranch,
    syntheticParentalConsentRecorded: false,
    roles,
  };
}

function expectAppError(fn: () => unknown, status: number, code: string): void {
  try {
    fn();
    expect.fail(`Expected AppError ${status} ${code}`);
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).status).toBe(status);
    expect((err as AppError).code).toBe(code);
  }
}

describe('G0-02 Branch Scope Algorithm (Technical Errata E15)', () => {
  it('auto-assigns single VOLUNTAR branch server-side and rejects unauthorized requested branch', () => {
    const single = makeViewer('vol-cj', [{ role: Role.VOLUNTAR, branch: Branch.CLUJ_NAPOCA }]);
    const res = resolveVolunteerBranches(single);
    expect(res.allowedBranches).toEqual([Branch.CLUJ_NAPOCA]);
    expect(res.autoAssignedBranch).toBe(Branch.CLUJ_NAPOCA);
    expect(res.requiresSelection).toBe(false);

    expect(validateCreateBranch(single)).toBe(Branch.CLUJ_NAPOCA);
    expect(validateCreateBranch(single, Branch.CLUJ_NAPOCA)).toBe(Branch.CLUJ_NAPOCA);
    expectAppError(
      () => validateCreateBranch(single, Branch.BUCURESTI),
      403,
      ERROR_CODES.BRANCH_NOT_ALLOWED
    );
  });

  it('requires explicit validated choice for multi-branch and global VOLUNTAR roles', () => {
    const multi = makeViewer('vol-multi', [
      { role: Role.VOLUNTAR, branch: Branch.TIMISOARA },
      { role: Role.VOLUNTAR, branch: Branch.CLUJ_NAPOCA },
    ]);
    expect(resolveVolunteerBranches(multi).requiresSelection).toBe(true);
    expect(validateCreateBranch(multi, Branch.TIMISOARA)).toBe(Branch.TIMISOARA);
    expectAppError(() => validateCreateBranch(multi), 400, ERROR_CODES.VALIDATION_ERROR);
    expectAppError(
      () => validateCreateBranch(multi, Branch.BUZAU),
      403,
      ERROR_CODES.BRANCH_NOT_ALLOWED
    );

    const globalVol = makeViewer('vol-global', [{ role: Role.VOLUNTAR, branch: null }]);
    expect(resolveVolunteerBranches(globalVol).allowedBranches).toEqual(ALL_BRANCHES);
    expect(resolveVolunteerBranches(globalVol).requiresSelection).toBe(true);
    expect(validateCreateBranch(globalVol, Branch.PITESTI)).toBe(Branch.PITESTI);
    expectAppError(() => validateCreateBranch(globalVol), 400, ERROR_CODES.VALIDATION_ERROR);
  });

  it('never grants VOLUNTAR permissions from User.branch or unrelated global roles', () => {
    const nonVolunteerWithProfileBranch = makeViewer(
      'coord-only',
      [
        { role: Role.COORDONATOR_FILIALA, branch: Branch.CLUJ_NAPOCA },
        { role: Role.EDITOR_CURS, branch: null },
      ],
      Branch.CLUJ_NAPOCA
    );
    expectAppError(
      () => validateCreateBranch(nonVolunteerWithProfileBranch, Branch.CLUJ_NAPOCA),
      403,
      ERROR_CODES.BRANCH_NOT_ALLOWED
    );
    // Global EDITOR_CURS does NOT widen local COORDONATOR_FILIALA to BUCURESTI
    expect(
      canAccessBranchForRole(
        nonVolunteerWithProfileBranch,
        Role.COORDONATOR_FILIALA,
        Branch.BUCURESTI
      )
    ).toBe(false);
  });
});

describe('G0-02 RBAC Matrix, AC-3 Self-Approval & AC-4 IBAN Boundaries', () => {
  const clujSubmitted: ExpenseAuthTarget = {
    id: 'exp-1',
    authorId: 'vol-cj',
    branch: Branch.CLUJ_NAPOCA,
    status: ExpenseStatus.SUBMITTED,
  };

  it('enforces AC-3 self-approval prohibition for dual-role coordinators and ADMIN authors', () => {
    const dualAuthor = makeViewer('dual-cj', [
      { role: Role.VOLUNTAR, branch: Branch.CLUJ_NAPOCA },
      { role: Role.COORDONATOR_FILIALA, branch: Branch.CLUJ_NAPOCA },
      { role: Role.FINANCIAR, branch: null },
      { role: Role.ADMIN, branch: null },
    ]);

    const ownSubmitted: ExpenseAuthTarget = {
      id: 'exp-own',
      authorId: 'dual-cj',
      branch: Branch.CLUJ_NAPOCA,
      status: ExpenseStatus.SUBMITTED,
    };

    expectAppError(
      () => assertCanTransitionExpense(dualAuthor, ownSubmitted, 'approve'),
      403,
      ERROR_CODES.SELF_APPROVAL_FORBIDDEN
    );
    expectAppError(
      () => assertCanTransitionExpense(dualAuthor, ownSubmitted, 'verify'),
      403,
      ERROR_CODES.SELF_APPROVAL_FORBIDDEN
    );
    expectAppError(
      () => assertCanTransitionExpense(dualAuthor, ownSubmitted, 'pay'),
      403,
      ERROR_CODES.SELF_APPROVAL_FORBIDDEN
    );
    expectAppError(
      () => assertCanTransitionExpense(dualAuthor, ownSubmitted, 'reject'),
      403,
      ERROR_CODES.SELF_APPROVAL_FORBIDDEN
    );
  });

  it('enforces AC-4 full IBAN strictly for in-scope FINANCIAR (conservative ADMIN default)', () => {
    const allOtherRoles: Role[] = [
      Role.ADMIN,
      Role.COORDONATOR_FILIALA,
      Role.RESPONSABIL_VOLUNTARI,
      Role.EDITOR_CURS,
      Role.EDITOR_STIRI,
      Role.STAFF_EVENIMENT,
      Role.VOLUNTAR,
      Role.PARTICIPANT,
    ];

    for (const role of allOtherRoles) {
      const viewer = makeViewer(`u-${role}`, [{ role, branch: null }]);
      expect(canViewFullIban(viewer, clujSubmitted)).toBe(false);
    }

    const finCluj = makeViewer('fin-cj', [{ role: Role.FINANCIAR, branch: Branch.CLUJ_NAPOCA }]);
    const finBucuresti = makeViewer('fin-b', [{ role: Role.FINANCIAR, branch: Branch.BUCURESTI }]);
    const finGlobal = makeViewer('fin-all', [{ role: Role.FINANCIAR, branch: null }]);

    expect(canViewFullIban(finCluj, clujSubmitted)).toBe(true);
    expect(canViewFullIban(finGlobal, clujSubmitted)).toBe(true);
    expect(canViewFullIban(finBucuresti, clujSubmitted)).toBe(false);
  });

  it('masks out-of-scope resources as 404 RESOURCE_NOT_FOUND and blocks unauthorized transitions', () => {
    const coordBuc = makeViewer('coord-b', [
      { role: Role.COORDONATOR_FILIALA, branch: Branch.BUCURESTI },
    ]);
    const coordCluj = makeViewer('coord-cj', [
      { role: Role.COORDONATOR_FILIALA, branch: Branch.CLUJ_NAPOCA },
    ]);
    const finCluj = makeViewer('fin-cj', [{ role: Role.FINANCIAR, branch: Branch.CLUJ_NAPOCA }]);
    const volCluj = makeViewer('vol-cj', [{ role: Role.VOLUNTAR, branch: Branch.CLUJ_NAPOCA }]);

    // Cross-branch coordinator gets 404
    expectAppError(
      () => assertCanViewExpense(coordBuc, clujSubmitted),
      404,
      ERROR_CODES.RESOURCE_NOT_FOUND
    );
    expectAppError(
      () => assertCanTransitionExpense(coordBuc, clujSubmitted, 'approve'),
      404,
      ERROR_CODES.RESOURCE_NOT_FOUND
    );

    // Scoped coordinator approves SUBMITTED, cannot verify/pay/export/generate PDF
    expect(() => assertCanTransitionExpense(coordCluj, clujSubmitted, 'approve')).not.toThrow();
    expectAppError(
      () => assertCanTransitionExpense(coordCluj, clujSubmitted, 'verify'),
      403,
      ERROR_CODES.FORBIDDEN
    );
    expectAppError(() => assertCanExportReports(coordCluj), 403, ERROR_CODES.FORBIDDEN);
    expectAppError(
      () => assertCanGeneratePdf(coordCluj, clujSubmitted),
      403,
      ERROR_CODES.FORBIDDEN
    );

    // Finance verifies APPROVED, pays VERIFIED, exports & generates PDF
    const clujApproved: ExpenseAuthTarget = { ...clujSubmitted, status: ExpenseStatus.APPROVED };
    const clujVerified: ExpenseAuthTarget = { ...clujSubmitted, status: ExpenseStatus.VERIFIED };
    expect(() => assertCanTransitionExpense(finCluj, clujApproved, 'verify')).not.toThrow();
    expect(() => assertCanTransitionExpense(finCluj, clujVerified, 'pay')).not.toThrow();
    expect(() => assertCanGeneratePdf(finCluj, clujVerified)).not.toThrow();
    expect(assertCanExportReports(finCluj)).toEqual([Branch.CLUJ_NAPOCA]);
    expectAppError(
      () => assertCanExportReports(finCluj, Branch.BUCURESTI),
      403,
      ERROR_CODES.BRANCH_NOT_ALLOWED
    );

    // Edit/delete boundaries
    const clujDraft: ExpenseAuthTarget = { ...clujSubmitted, status: ExpenseStatus.DRAFT };
    const clujRejected: ExpenseAuthTarget = { ...clujSubmitted, status: ExpenseStatus.REJECTED };
    const clujPaid: ExpenseAuthTarget = { ...clujSubmitted, status: ExpenseStatus.PAID };
    expect(() => assertCanEditExpense(volCluj, clujDraft)).not.toThrow();
    expect(() => assertCanDeleteDraftExpense(volCluj, clujDraft)).not.toThrow();
    expectAppError(() => assertCanEditExpense(volCluj, clujSubmitted), 409, ERROR_CODES.CONFLICT);
    expectAppError(
      () => assertCanDeleteDraftExpense(volCluj, clujSubmitted),
      409,
      ERROR_CODES.CONFLICT
    );
    expectAppError(() => assertCanEditExpense(coordCluj, clujDraft), 403, ERROR_CODES.FORBIDDEN);

    // State preconditions (defense-in-depth) and PAID terminality
    expect(() => assertCanTransitionExpense(volCluj, clujDraft, 'submit')).not.toThrow();
    expect(() => assertCanTransitionExpense(volCluj, clujRejected, 'submit')).not.toThrow();
    expectAppError(
      () => assertCanTransitionExpense(volCluj, clujSubmitted, 'submit'),
      409,
      ERROR_CODES.CONFLICT
    );
    expectAppError(
      () => assertCanTransitionExpense(coordCluj, clujDraft, 'approve'),
      409,
      ERROR_CODES.CONFLICT
    );
    expectAppError(
      () => assertCanTransitionExpense(finCluj, clujSubmitted, 'verify'),
      409,
      ERROR_CODES.CONFLICT
    );
    expectAppError(
      () => assertCanTransitionExpense(finCluj, clujApproved, 'pay'),
      409,
      ERROR_CODES.CONFLICT
    );
    // PAID is strictly terminal for every actor and action
    expectAppError(
      () => assertCanTransitionExpense(volCluj, clujPaid, 'submit'),
      409,
      ERROR_CODES.CONFLICT
    );
    expectAppError(
      () => assertCanTransitionExpense(coordCluj, clujPaid, 'approve'),
      409,
      ERROR_CODES.CONFLICT
    );
    expectAppError(
      () => assertCanTransitionExpense(finCluj, clujPaid, 'verify'),
      409,
      ERROR_CODES.CONFLICT
    );
    expectAppError(
      () => assertCanTransitionExpense(finCluj, clujPaid, 'pay'),
      409,
      ERROR_CODES.CONFLICT
    );
    expectAppError(
      () => assertCanTransitionExpense(finCluj, clujPaid, 'reject'),
      409,
      ERROR_CODES.CONFLICT
    );
  });
});
