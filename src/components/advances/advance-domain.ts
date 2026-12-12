import { branchesForRoles, containsIban } from '@/components/budgets/budget-domain';
import type { ViewerSessionDto } from '@/lib/client';
import type { Advance, SettlementConfirmation } from '@/lib/client/advances-api';

export type AdvanceTab = 'mine' | 'approval' | 'issuance' | 'register';

/** ADMIN only gets the register: oversight without any workflow action (ADR-0005 §4.1). */
export function advanceTabs(viewer: ViewerSessionDto): readonly AdvanceTab[] {
  const roles = new Set(viewer.roleNames);
  const tabs: AdvanceTab[] = [];
  if (roles.has('VOLUNTAR')) tabs.push('mine');
  if (roles.has('COORDONATOR_FILIALA')) tabs.push('approval');
  if (roles.has('FINANCIAR')) tabs.push('issuance');
  if (roles.has('COORDONATOR_FILIALA') || roles.has('FINANCIAR') || roles.has('ADMIN')) {
    tabs.push('register');
  }
  return tabs;
}

export type AdvanceActionKind = 'approve' | 'reject' | 'issue' | 'extend' | 'fullReturn';

/** Actions offered for the advance state and the viewer's role in that branch. */
export function staffActions(
  advance: Pick<Advance, 'status' | 'branch'>,
  viewer: ViewerSessionDto
): readonly AdvanceActionKind[] {
  const coordinates = branchesForRoles(viewer, ['COORDONATOR_FILIALA']).includes(advance.branch);
  const finances = branchesForRoles(viewer, ['FINANCIAR']).includes(advance.branch);
  if (advance.status === 'SUBMITTED' && coordinates) return ['approve', 'reject'];
  if (advance.status === 'APPROVED' && finances) return ['issue', 'reject'];
  if (advance.status === 'ISSUED' && finances) return ['extend', 'fullReturn'];
  return [];
}

export interface SettlementFigures {
  readonly justifiedMinor: number;
  readonly issuedMinor: number;
  readonly dueToVolunteerMinor: number;
  readonly dueToOrganizationMinor: number;
}

/** Gross expense against the issued advance, in integer bani (ADR-0005 §4.4). */
export function settlementFigures(justifiedMinor: number, issuedMinor: number): SettlementFigures {
  return {
    justifiedMinor,
    issuedMinor,
    dueToVolunteerMinor: Math.max(justifiedMinor - issuedMinor, 0),
    dueToOrganizationMinor: Math.max(issuedMinor - justifiedMinor, 0),
  };
}

export type SettlementScenario = 1 | 2 | 3 | 4;

export function settlementScenario(figures: SettlementFigures): SettlementScenario {
  if (figures.justifiedMinor === 0) return 4;
  if (figures.dueToVolunteerMinor > 0) return 1;
  return figures.dueToOrganizationMinor > 0 ? 3 : 2;
}

export interface SettlementInput {
  readonly transactionDate: string;
  readonly reference: string;
  readonly note: string;
  readonly noTransferConfirmed: boolean;
}

export const EMPTY_SETTLEMENT_INPUT: SettlementInput = {
  transactionDate: '',
  reference: '',
  note: '',
  noTransferConfirmed: false,
};

export type FormError =
  | 'reasonRequired'
  | 'referenceRequired'
  | 'transactionDateRequired'
  | 'dueDateInvalid'
  | 'confirmRequired'
  | 'iban';

/** Calendar day in Bucharest as `YYYY-MM-DD`, so it compares directly with date inputs. */
export function bucharestToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Bucharest',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function transferError(
  input: { readonly transactionDate: string; readonly reference: string; readonly note: string },
  today: string
): FormError | null {
  if (!input.transactionDate || input.transactionDate > today) return 'transactionDateRequired';
  if (!input.reference.trim()) return 'referenceRequired';
  return containsIban(input.reference) || containsIban(input.note) ? 'iban' : null;
}

/** Scenarios 1 and 3 need a real transfer; Scenario 2 needs an explicit "no transfer" tick. */
export function settlementInputError(
  figures: SettlementFigures,
  input: SettlementInput,
  today: string = bucharestToday()
): FormError | null {
  if (settlementScenario(figures) !== 2) return transferError(input, today);
  if (!input.noTransferConfirmed) return 'confirmRequired';
  return containsIban(input.note) ? 'iban' : null;
}

/** Body for `settlementConfirmation`; never invents a transfer for Scenario 2. */
export function toSettlementConfirmation(
  figures: SettlementFigures,
  input: SettlementInput
): SettlementConfirmation {
  const note = input.note.trim();
  return {
    ...(settlementScenario(figures) === 2
      ? {}
      : { transactionDate: input.transactionDate, reference: input.reference.trim() }),
    ...(note ? { note } : {}),
  };
}

export interface ActionInput {
  readonly transactionDate: string;
  readonly newDueDate: string;
  readonly reference: string;
  readonly reason: string;
  readonly note: string;
}

export const EMPTY_ACTION_INPUT: ActionInput = {
  transactionDate: '',
  newDueDate: '',
  reference: '',
  reason: '',
  note: '',
};

/** Checks one staff action before it is sent; the server repeats every rule. */
export function actionError(
  kind: AdvanceActionKind,
  input: ActionInput,
  currentDueDate: string | null,
  today: string
): FormError | null {
  if (kind === 'approve') return null;
  if (kind === 'issue' || kind === 'fullReturn') return transferError(input, today);
  if (
    kind === 'extend' &&
    (input.newDueDate <= today || input.newDueDate <= (currentDueDate ?? '').slice(0, 10))
  ) {
    return 'dueDateInvalid';
  }
  if (!input.reason.trim()) return 'reasonRequired';
  return containsIban(input.reason) ? 'iban' : null;
}
