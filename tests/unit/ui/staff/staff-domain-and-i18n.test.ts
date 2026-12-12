import { describe, expect, it } from 'vitest';
import {
  buildCsvExportUrl,
  canViewFullIbanInUi,
  evaluateStaffActions,
  formatRonFromMinor,
  getAttachmentUiAccess,
  getDefaultExportMonth,
  hasE01ApprovalBlocker,
  resolveStaffLoadErrorState,
  validateRejectReasonClient,
} from '@/components/expense-detail/staff-domain';
import {
  getStaffMessages,
  normalizeStaffLocale,
  translateStaffError,
} from '@/components/expense-detail/staff-i18n';
import { ERROR_CODES } from '@/shared/contracts/errors';
import type { AttachmentDto, ExpenseDto, ViewerSessionDto } from '@/shared/dto/expense-dto';

const TEST_IBAN = 'RO00TEST0000000000001234';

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

function makeAttachment(overrides: Partial<AttachmentDto> = {}): AttachmentDto {
  return {
    id: 'att-1',
    expenseLineId: 'line-1',
    originalName: 'bon-demo.png',
    mimeType: 'image/png',
    sizeBytes: 2048,
    sensitivityStatus: 'STANDARD',
    classificationSource: 'UPLOADER_ATTESTATION',
    classifiedAt: '2026-12-11T10:00:00.000Z',
    hasVerifiedRedaction: false,
    createdAt: '2026-12-11T10:00:00.000Z',
    downloadUrl: '/api/attachments/att-1',
    ...overrides,
  };
}

function makeExpense(overrides: Partial<ExpenseDto> = {}): ExpenseDto {
  return {
    id: 'exp-staff-1',
    authorId: 'user-vol-1',
    authorName: 'Voluntar Demo',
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
    lines: [
      {
        id: 'line-1',
        expenseId: 'exp-staff-1',
        date: '2026-12-10',
        supplier: 'Papetărie Demo SRL',
        documentType: 'FISCAL_RECEIPT',
        documentNumber: 'BF-001',
        amountMinor: 15000,
        createdAt: '2026-12-11T09:00:00.000Z',
        updatedAt: '2026-12-11T09:00:00.000Z',
        attachments: [makeAttachment()],
      },
    ],
    ...overrides,
  };
}

function collectKeyPaths(obj: Record<string, unknown>, prefix = ''): string[] {
  const keys: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      keys.push(...collectKeyPaths(v as Record<string, unknown>, path));
    } else {
      keys.push(path);
    }
  }
  return keys.sort();
}

describe('G0-09 Staff Domain Helpers, AC-3/AC-4/E01/E06 & RO/EN i18n', () => {
  it('enforces AC-3 anti-self-approval for dual-role Coordinator/Volunteer authors', () => {
    const dual = makeViewer('user-dual', [
      { role: 'VOLUNTAR', branch: 'CLUJ_NAPOCA' },
      { role: 'COORDONATOR_FILIALA', branch: 'CLUJ_NAPOCA' },
    ]);
    const ownExpense = makeExpense({ authorId: 'user-dual', status: 'SUBMITTED' });
    const otherExpense = makeExpense({ authorId: 'user-vol-1', status: 'SUBMITTED' });

    const ownPerms = evaluateStaffActions(dual, ownExpense);
    expect(ownPerms.isSelfAuthor).toBe(true);
    expect(ownPerms.canApprove).toBe(false);
    expect(ownPerms.canReject).toBe(false);

    const otherPerms = evaluateStaffActions(dual, otherExpense);
    expect(otherPerms.isSelfAuthor).toBe(false);
    expect(otherPerms.canApprove).toBe(true);
    expect(otherPerms.canReject).toBe(true);
  });

  it('enforces unified E01 Coordinator approval gating for STANDARD, UNCLASSIFIED, and RESTRICTED_SENSITIVE', () => {
    const coord = makeViewer('coord-cj', [{ role: 'COORDONATOR_FILIALA', branch: 'CLUJ_NAPOCA' }]);
    const withAttachment = (att: AttachmentDto) =>
      makeExpense({
        lines: [
          {
            id: 'l1',
            expenseId: 'exp-staff-1',
            date: '2026-12-10',
            supplier: 'Transport Demo SA',
            documentType: 'INVOICE',
            documentNumber: 'FAC-1',
            amountMinor: 15000,
            createdAt: '2026-12-11T09:00:00.000Z',
            updatedAt: '2026-12-11T09:00:00.000Z',
            attachments: [att],
          },
        ],
      });

    // Unverified RESTRICTED_SENSITIVE -> blocked
    const restrictedUnverified = withAttachment(
      makeAttachment({ sensitivityStatus: 'RESTRICTED_SENSITIVE', hasVerifiedRedaction: false })
    );
    const permsRestrictedBlocked = evaluateStaffActions(coord, restrictedUnverified);
    expect(permsRestrictedBlocked.hasBlockingAttachmentForApproval).toBe(true);
    expect(permsRestrictedBlocked.canApprove).toBe(false);
    expect(permsRestrictedBlocked.canReject).toBe(true);

    // Verified RESTRICTED_SENSITIVE -> allowed
    const restrictedVerified = withAttachment(
      makeAttachment({ sensitivityStatus: 'RESTRICTED_SENSITIVE', hasVerifiedRedaction: true })
    );
    expect(hasE01ApprovalBlocker(restrictedVerified)).toBe(false);
    expect(evaluateStaffActions(coord, restrictedVerified).canApprove).toBe(true);

    // Unverified UNCLASSIFIED -> blocked
    const unclassifiedUnverified = withAttachment(
      makeAttachment({ sensitivityStatus: 'UNCLASSIFIED', hasVerifiedRedaction: false })
    );
    expect(hasE01ApprovalBlocker(unclassifiedUnverified)).toBe(true);
    expect(evaluateStaffActions(coord, unclassifiedUnverified).canApprove).toBe(false);

    // Verified UNCLASSIFIED -> allowed (E01 §2.4)
    const unclassifiedVerified = withAttachment(
      makeAttachment({ sensitivityStatus: 'UNCLASSIFIED', hasVerifiedRedaction: true })
    );
    expect(hasE01ApprovalBlocker(unclassifiedVerified)).toBe(false);
    expect(evaluateStaffActions(coord, unclassifiedVerified).canApprove).toBe(true);

    // E01 attachment access: Coordinator gets PLACEHOLDER with null downloadUrl
    const coordAccess = getAttachmentUiAccess(
      makeAttachment({ sensitivityStatus: 'RESTRICTED_SENSITIVE', hasVerifiedRedaction: false }),
      false
    );
    expect(coordAccess.mode).toBe('PLACEHOLDER');
    expect(coordAccess.downloadUrl).toBeNull();

    // Coordinator gets verified redacted copy once Finance verifies it (for both UNCLASSIFIED and RESTRICTED_SENSITIVE)
    for (const status of ['UNCLASSIFIED', 'RESTRICTED_SENSITIVE'] as const) {
      const redactedAccess = getAttachmentUiAccess(
        makeAttachment({ sensitivityStatus: status, hasVerifiedRedaction: true }),
        false
      );
      expect(redactedAccess.mode).toBe('VERIFIED_REDACTED');
      expect(redactedAccess.downloadUrl).toBe('/api/attachments/att-1?variant=redacted');
    }

    // Scoped Finance gets original + governance controls
    const finAccess = getAttachmentUiAccess(
      makeAttachment({ sensitivityStatus: 'UNCLASSIFIED', hasVerifiedRedaction: false }),
      true
    );
    expect(finAccess.mode).toBe('ORIGINAL_FINANCE');
    expect(finAccess.downloadUrl).toBe('/api/attachments/att-1');
    expect(finAccess.canFinanceMarkRestricted).toBe(true);
    expect(finAccess.canFinanceUploadRedacted).toBe(false);
    expect(
      getAttachmentUiAccess(makeAttachment({ sensitivityStatus: 'RESTRICTED_SENSITIVE' }), true)
        .canFinanceUploadRedacted
    ).toBe(true);
  });

  it('clears stale loaded staff data on 401/403/404 authorization or resource failures', () => {
    expect(resolveStaffLoadErrorState(401)).toEqual({ clearViewer: true, clearLoadedData: true });
    expect(resolveStaffLoadErrorState(403)).toEqual({ clearViewer: false, clearLoadedData: true });
    expect(resolveStaffLoadErrorState(404)).toEqual({ clearViewer: false, clearLoadedData: true });
    expect(resolveStaffLoadErrorState(409)).toEqual({ clearViewer: false, clearLoadedData: false });
    expect(resolveStaffLoadErrorState(500)).toEqual({ clearViewer: false, clearLoadedData: false });
    expect(resolveStaffLoadErrorState(0)).toEqual({ clearViewer: false, clearLoadedData: false });
    expect(resolveStaffLoadErrorState(null)).toEqual({
      clearViewer: false,
      clearLoadedData: false,
    });
  });

  it('allows full IBAN display ONLY for scoped FINANCIAR when view explicitly permits it (AC-4, E07)', () => {
    const finCluj = makeViewer('fin-cj', [{ role: 'FINANCIAR', branch: 'CLUJ_NAPOCA' }]);
    const finBuc = makeViewer('fin-b', [{ role: 'FINANCIAR', branch: 'BUCURESTI' }]);
    const coordCluj = makeViewer('coord-cj', [
      { role: 'COORDONATOR_FILIALA', branch: 'CLUJ_NAPOCA' },
    ]);
    const expWithIban = makeExpense({ iban: TEST_IBAN, branch: 'CLUJ_NAPOCA' });

    expect(canViewFullIbanInUi(finCluj, expWithIban, true)).toBe(true);
    expect(canViewFullIbanInUi(finCluj, expWithIban, false)).toBe(false);
    expect(canViewFullIbanInUi(finBuc, expWithIban, true)).toBe(false);
    expect(canViewFullIbanInUi(coordCluj, expWithIban, true)).toBe(false);
  });

  it('validates rejection reasons (min 5 chars + E06 IBAN check), formats integer RON, and builds CSV URL', () => {
    expect(validateRejectReasonClient('   ').errorKey).toBe('TOO_SHORT');
    expect(validateRejectReasonClient('abc').errorKey).toBe('TOO_SHORT');
    expect(validateRejectReasonClient(`Foloseste ${TEST_IBAN}`).errorKey).toBe('IBAN_FORBIDDEN');
    expect(validateRejectReasonClient('Lipseste numarul facturii pe linia 1').valid).toBe(true);

    expect(formatRonFromMinor(15000, 'ro')).toBe('150,00 RON');
    expect(formatRonFromMinor(15000, 'en')).toBe('150.00 RON');
    expect(formatRonFromMinor(1234567, 'ro')).toBe('12.345,67 RON');

    expect(buildCsvExportUrl({ project: 'ROSDC', month: '2026-12' })).toBe(
      '/api/reports/export?project=ROSDC&month=2026-12'
    );
    expect(buildCsvExportUrl({ project: '', month: '2026-12' })).toBe(
      '/api/reports/export?month=2026-12'
    );

    // Europe/Bucharest month-end boundary: 2026-12-31T22:30:00Z is already 2027-01-01 00:30 EET
    expect(getDefaultExportMonth(new Date('2026-12-31T21:59:59.000Z'))).toBe('2026-12');
    expect(getDefaultExportMonth(new Date('2026-12-31T22:30:00.000Z'))).toBe('2027-01');
  });

  it('maintains 100% RO/EN key parity and translates every frozen ERROR_CODE', () => {
    expect(normalizeStaffLocale(undefined)).toBe('ro');
    expect(normalizeStaffLocale('ro')).toBe('ro');
    expect(normalizeStaffLocale('en')).toBe('en');

    const roKeys = collectKeyPaths(getStaffMessages('ro') as unknown as Record<string, unknown>);
    const enKeys = collectKeyPaths(getStaffMessages('en') as unknown as Record<string, unknown>);
    expect(enKeys).toEqual(roKeys);

    for (const code of Object.values(ERROR_CODES)) {
      expect(translateStaffError('ro', code).length).toBeGreaterThan(5);
      expect(translateStaffError('en', code).length).toBeGreaterThan(5);
    }
  });
});
