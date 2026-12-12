import { Branch, DocumentType, ExpenseStatus, Role } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { ALL_BRANCHES } from '@/modules/auth/branch-scope';
import type { ExpenseAuthTarget } from '@/modules/auth/rbac';
import type { AuthenticatedViewer, ViewerRoleGrant } from '@/modules/auth/types';
import {
  assertCanResolveDuplicatePair,
  canViewDuplicatePair,
  findVisibleDuplicates,
  getDuplicateCandidateScope,
  requireDuplicateCandidateScope,
  type ScopedDocument,
} from '@/modules/duplicates';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';

const { CLUJ_NAPOCA, BUCURESTI, TIMISOARA } = Branch;

type Grant = readonly [Role, Branch | null];

function viewer(id: string, ...roles: Grant[]): AuthenticatedViewer {
  return {
    id,
    email: `${id}@example.com`,
    name: `Demo ${id}`,
    birthDate: null,
    // A profile branch must never grant anything (E15).
    branch: CLUJ_NAPOCA,
    syntheticParentalConsentRecorded: false,
    roles: roles.map(([role, branch]): ViewerRoleGrant => ({ role, branch })),
  };
}

function expense(authorId: string, branch: Branch): ExpenseAuthTarget {
  return { id: `exp-${authorId}-${branch}`, authorId, branch, status: ExpenseStatus.SUBMITTED };
}

function errorOf(fn: () => unknown): { status: number; code: string; message: string } | null {
  try {
    fn();
    return null;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const { status, code, message } = error as AppError;
    return { status, code, message };
  }
}

const anaCluj = expense('ana', CLUJ_NAPOCA);
const anaBucuresti = expense('ana', BUCURESTI);
const danCluj = expense('dan', CLUJ_NAPOCA);
const mihaiCluj = expense('mihai', CLUJ_NAPOCA);
const danBucuresti = expense('dan', BUCURESTI);
const danTimisoara = expense('dan', TIMISOARA);

const NOT_FOUND = { status: 404, code: ERROR_CODES.RESOURCE_NOT_FOUND };
const SELF = { status: 403, code: ERROR_CODES.SELF_APPROVAL_FORBIDDEN };

describe('VOLUNTAR', () => {
  const ana = viewer('ana', [Role.VOLUNTAR, null]);

  it('sees pairs only among their own expenses, in any branch', () => {
    expect(getDuplicateCandidateScope(ana, anaCluj)).toEqual({ ownAuthorId: 'ana', branches: [] });
    expect(canViewDuplicatePair(ana, anaCluj, anaBucuresti)).toBe(true);
    expect(canViewDuplicatePair(ana, anaCluj, danCluj)).toBe(false);
    expect(canViewDuplicatePair(ana, danCluj, mihaiCluj)).toBe(false);
  });

  it('gets 404 for the signals of somebody else', () => {
    expect(getDuplicateCandidateScope(ana, danCluj)).toBeNull();
    expect(errorOf(() => requireDuplicateCandidateScope(ana, danCluj))).toMatchObject(NOT_FOUND);
  });

  it('cannot resolve, and cannot tell a match with a foreign expense from a missing review', () => {
    expect(errorOf(() => assertCanResolveDuplicatePair(ana, anaCluj, anaBucuresti))).toMatchObject(
      SELF
    );
    const ownWithForeign = errorOf(() => assertCanResolveDuplicatePair(ana, anaCluj, danCluj));
    expect(ownWithForeign).toMatchObject(NOT_FOUND);
    expect(errorOf(() => assertCanResolveDuplicatePair(ana, danCluj, mihaiCluj))).toEqual(
      ownWithForeign
    );
  });
});

describe('COORDONATOR_FILIALA', () => {
  const coordinator = viewer('coord', [Role.COORDONATOR_FILIALA, CLUJ_NAPOCA]);

  it('sees and resolves only pairs entirely inside the branch', () => {
    expect(requireDuplicateCandidateScope(coordinator, danCluj)).toEqual({
      ownAuthorId: null,
      branches: [CLUJ_NAPOCA],
    });
    expect(errorOf(() => assertCanResolveDuplicatePair(coordinator, anaCluj, danCluj))).toBeNull();
    for (const [a, b] of [
      [anaCluj, danBucuresti],
      [danBucuresti, anaCluj],
      [anaBucuresti, danBucuresti],
    ] as const) {
      expect(canViewDuplicatePair(coordinator, a, b)).toBe(false);
      expect(errorOf(() => assertCanResolveDuplicatePair(coordinator, a, b))).toMatchObject(
        NOT_FOUND
      );
    }
  });

  it('follows E15 for global and multi-branch grants', () => {
    const global = viewer('coord', [Role.COORDONATOR_FILIALA, null]);
    expect(getDuplicateCandidateScope(global, danCluj)?.branches).toEqual(ALL_BRANCHES);
    const two = viewer(
      'coord',
      [Role.COORDONATOR_FILIALA, CLUJ_NAPOCA],
      [Role.COORDONATOR_FILIALA, BUCURESTI]
    );
    expect(canViewDuplicatePair(two, anaCluj, danBucuresti)).toBe(true);
    expect(canViewDuplicatePair(two, anaCluj, danTimisoara)).toBe(false);
  });
});

describe('FINANCIAR', () => {
  it('is limited to the granted branches', () => {
    const global = viewer('fin', [Role.FINANCIAR, null]);
    const local = viewer('fin', [Role.FINANCIAR, BUCURESTI]);
    expect(errorOf(() => assertCanResolveDuplicatePair(global, anaCluj, danBucuresti))).toBeNull();
    expect(
      errorOf(() => assertCanResolveDuplicatePair(local, anaCluj, danBucuresti))
    ).toMatchObject(NOT_FOUND);
  });
});

describe('multiple roles', () => {
  it('an author who is also coordinator sees the branch pair but cannot resolve it', () => {
    const dual = viewer(
      'ana',
      [Role.VOLUNTAR, CLUJ_NAPOCA],
      [Role.COORDONATOR_FILIALA, CLUJ_NAPOCA]
    );
    expect(getDuplicateCandidateScope(dual, anaCluj)).toEqual({
      ownAuthorId: 'ana',
      branches: [CLUJ_NAPOCA],
    });
    for (const [a, b] of [
      [anaCluj, danCluj],
      [danCluj, anaCluj],
    ] as const) {
      expect(canViewDuplicatePair(dual, a, b)).toBe(true);
      expect(errorOf(() => assertCanResolveDuplicatePair(dual, a, b))).toMatchObject(SELF);
    }
    expect(errorOf(() => assertCanResolveDuplicatePair(dual, danCluj, mihaiCluj))).toBeNull();
  });

  it('does not combine authorship in one branch with a staff role in another', () => {
    const dual = viewer('ana', [Role.VOLUNTAR, null], [Role.COORDONATOR_FILIALA, BUCURESTI]);
    expect(canViewDuplicatePair(dual, anaCluj, danBucuresti)).toBe(false);
    expect(errorOf(() => assertCanResolveDuplicatePair(dual, anaCluj, danBucuresti))).toMatchObject(
      NOT_FOUND
    );
  });

  it('does not combine two staff roles with different branches', () => {
    const mixed = viewer(
      'staff',
      [Role.COORDONATOR_FILIALA, CLUJ_NAPOCA],
      [Role.FINANCIAR, BUCURESTI]
    );
    expect(canViewDuplicatePair(mixed, anaCluj, danBucuresti)).toBe(false);
    expect(canViewDuplicatePair(mixed, anaCluj, danCluj)).toBe(true);
    expect(canViewDuplicatePair(mixed, anaBucuresti, danBucuresti)).toBe(true);
  });

  it('a global role unrelated to duplicates widens nothing', () => {
    const local = viewer('x', [Role.COORDONATOR_FILIALA, CLUJ_NAPOCA], [Role.VOLUNTAR, null]);
    expect(canViewDuplicatePair(local, anaCluj, danBucuresti)).toBe(false);
  });

  it('ADMIN alone can open the expense but gets no duplicate signals', () => {
    const admin = viewer('admin', [Role.ADMIN, null]);
    expect(canViewDuplicatePair(admin, anaCluj, danCluj)).toBe(false);
    expect(errorOf(() => requireDuplicateCandidateScope(admin, anaCluj))).toMatchObject({
      status: 403,
      code: ERROR_CODES.FORBIDDEN,
    });
  });

  it('needs one basis covering both expenses, for every combination of grants', () => {
    const grants: Grant[] = [
      [Role.VOLUNTAR, null],
      [Role.ADMIN, null],
      [Role.COORDONATOR_FILIALA, CLUJ_NAPOCA],
      [Role.COORDONATOR_FILIALA, null],
      [Role.FINANCIAR, BUCURESTI],
      [Role.FINANCIAR, null],
    ];
    const expenses = ['ana', 'dan'].flatMap((author) =>
      ALL_BRANCHES.map((branch) => expense(author, branch))
    );
    for (let mask = 0; mask < 2 ** grants.length; mask++) {
      const roles = grants.filter((_, i) => (mask >> i) & 1);
      const person = viewer('ana', ...roles);
      const covers = (role: Role, ...branches: Branch[]): boolean =>
        branches.every((b) => roles.some(([r, scope]) => r === role && (scope ?? b) === b));
      for (const a of expenses) {
        for (const b of expenses) {
          const expected =
            (a.authorId === 'ana' && b.authorId === 'ana') ||
            covers(Role.COORDONATOR_FILIALA, a.branch, b.branch) ||
            covers(Role.FINANCIAR, a.branch, b.branch);
          if (canViewDuplicatePair(person, a, b) !== expected) {
            expect.fail(`${JSON.stringify(roles)}: ${a.id} / ${b.id} should be ${expected}`);
          }
        }
      }
    }
  });
});

describe('findVisibleDuplicates', () => {
  function document(id: string, owner: ExpenseAuthTarget, sha = 'a'): ScopedDocument {
    return {
      attachmentId: id,
      expenseLineId: `line-${id}`,
      sha256: sha.repeat(64),
      pageHashes: [],
      metadata: {
        supplier: 'Papetărie Demo SRL',
        date: '2026-03-14',
        documentType: DocumentType.INVOICE,
        documentNumber: id,
        amountMinor: 100,
      },
      expense: owner,
    };
  }
  const subject = document('m', anaCluj);
  const own = document('z', anaBucuresti);
  const foreign = [document('c', danCluj), document('d', danBucuresti)];

  it('gives a volunteer exactly the same result whether or not foreign copies exist', () => {
    const ana = viewer('ana', [Role.VOLUNTAR, CLUJ_NAPOCA]);
    const withForeign = findVisibleDuplicates(ana, subject, [...foreign, own]);
    expect(withForeign).toEqual(findVisibleDuplicates(ana, subject, [own]));
    expect(withForeign.map((w) => w.candidate.attachmentId)).toEqual(['z']);
    expect(findVisibleDuplicates(ana, subject, foreign)).toEqual([]);
  });

  it('returns in-scope warnings in a stable order and omits pairs without a warning', () => {
    const finance = viewer('fin', [Role.FINANCIAR, null]);
    const unrelated = document('e', danCluj, 'b');
    const result = findVisibleDuplicates(finance, subject, [own, unrelated, subject, ...foreign]);
    expect(result.map((w) => w.candidate.attachmentId)).toEqual(['c', 'd', 'z']);
    expect(result.every((w) => w.evaluation.signals[0]?.code === 'IDENTICAL_FILE')).toBe(true);
  });
});
