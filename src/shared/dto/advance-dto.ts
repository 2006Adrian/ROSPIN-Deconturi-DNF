/**
 * Frozen serialization boundary for Advance, Settlement, FinancialMovement,
 * AdvanceDocument registry, and OutstandingAdvance DTOs (#95 / P2-02, ADR-0005).
 *
 * Enforces:
 * - Zero raw Prisma models or PDF bytea buffers ever cross the client boundary.
 * - Zero IBANs exposed anywhere; E06 defensive scrubbing on all free-text fields.
 * - Derived `isOverdue`, `daysUntilDue`, and `daysOverdue` calculated against `Europe/Bucharest`
 *   calendar day without adding `OVERDUE` as an enum state.
 */

import type {
  AdvanceDocumentKind,
  AdvanceSettlementMode,
  AdvanceStatus,
  Branch,
  DocumentLifecycleStatus,
  ExpenseStatus,
  FinancialMovementType,
} from '@prisma/client';
import { diffCalendarDaysIso, type P2SettlementScenario } from '@/shared/contracts/p2-contracts';
import { detectForbiddenIbanInText } from '@/shared/privacy/iban-detector';

export interface AdvanceDeadlineExtensionSource {
  readonly id: string;
  readonly advanceId: string;
  readonly previousDueDate: Date;
  readonly newDueDate: Date;
  readonly reason: string;
  readonly actorId: string;
  readonly createdAt: Date;
  readonly actor?: { readonly id: string; readonly name: string };
}

export interface AdvanceDeadlineExtensionDto {
  readonly id: string;
  readonly advanceId: string;
  readonly previousDueDate: string;
  readonly newDueDate: string;
  readonly reason: string;
  readonly actorId: string;
  readonly actorName?: string;
  readonly createdAt: string;
}

export interface AdvanceSettlementSource {
  readonly id: string;
  readonly advanceId: string;
  readonly expenseId: string | null;
  readonly mode: AdvanceSettlementMode;
  readonly linkedAt: Date;
  readonly unlinkedAt: Date | null;
  readonly expenseVersion: number | null;
  readonly issuedMinor: number | null;
  readonly justifiedMinor: number | null;
  readonly dueToVolunteerMinor: number | null;
  readonly dueToOrganizationMinor: number | null;
  readonly returnRecordedAt: Date | null;
  readonly settledAt: Date | null;
  readonly reconciliationConfirmedById?: string | null;
  readonly reconciliationTransactionDate?: Date | null;
  readonly reconciliationReference?: string | null;
  readonly reconciliationNote?: string | null;
}

export interface AdvanceSettlementDto {
  readonly id: string;
  readonly advanceId: string;
  readonly expenseId: string | null;
  readonly mode: AdvanceSettlementMode;
  readonly linkedAt: string;
  readonly unlinkedAt: string | null;
  readonly expenseVersion: number | null;
  readonly issuedMinor: number | null;
  readonly justifiedMinor: number | null;
  readonly dueToVolunteerMinor: number | null;
  readonly dueToOrganizationMinor: number | null;
  readonly returnRecordedAt: string | null;
  readonly settledAt: string | null;
  readonly reconciliationConfirmedById: string | null;
  readonly reconciliationTransactionDate: string | null;
  readonly reconciliationReference: string | null;
  readonly reconciliationNote: string | null;
  readonly scenario: P2SettlementScenario | null;
}

export interface FinancialMovementSource {
  readonly id: string;
  readonly movementType: FinancialMovementType;
  readonly advanceId: string;
  readonly expenseId: string | null;
  readonly settlementId: string | null;
  readonly branch: Branch;
  readonly project: string;
  readonly amountMinor: number;
  readonly transactionDate: Date;
  readonly recordedAt: Date;
  readonly reference: string;
  readonly confirmedById: string;
  readonly confirmedBy?: { readonly id: string; readonly name: string };
}

export interface FinancialMovementDto {
  readonly id: string;
  readonly movementType: FinancialMovementType;
  readonly advanceId: string;
  readonly expenseId: string | null;
  readonly settlementId: string | null;
  readonly branch: Branch;
  readonly project: string;
  readonly amountMinor: number;
  readonly transactionDate: string;
  readonly recordedAt: string;
  readonly reference: string;
  readonly confirmedById: string;
  readonly confirmedByName?: string;
}

export interface AdvanceDocumentRevisionSource {
  readonly id: string;
  readonly revision: number;
  readonly advanceRowVersionAtGeneration: number;
  readonly templateVersion: string;
  readonly generatedById: string;
  readonly generatedAt: Date;
  readonly fullSha256: string;
  readonly redactedSha256: string;
}

export interface AdvanceDocumentSource {
  readonly id: string;
  readonly advanceId: string;
  readonly kind: AdvanceDocumentKind;
  readonly documentNumber: string;
  readonly lifecycleStatus: DocumentLifecycleStatus;
  readonly createdAt: Date;
  readonly voidedAt: Date | null;
  readonly voidReason: string | null;
  readonly revisions?: readonly AdvanceDocumentRevisionSource[];
}

export interface AdvanceDocumentRevisionDto {
  readonly id: string;
  readonly revision: number;
  readonly advanceRowVersionAtGeneration: number;
  readonly templateVersion: string;
  readonly generatedById: string;
  readonly generatedAt: string;
  readonly fullSha256: string;
  readonly redactedSha256: string;
  readonly downloadUrl: string;
}

export interface AdvanceDocumentRegistryDto {
  readonly id: string;
  readonly advanceId: string;
  readonly kind: AdvanceDocumentKind;
  readonly documentNumber: string;
  readonly lifecycleStatus: DocumentLifecycleStatus;
  readonly createdAt: string;
  readonly voidedAt: string | null;
  readonly voidReason: string | null;
  readonly latestRevision?: AdvanceDocumentRevisionDto;
}

export interface AdvanceSource {
  readonly id: string;
  readonly authorId: string;
  readonly project: string;
  readonly branch: Branch;
  readonly budgetId: string | null;
  readonly requestedMinor: number;
  readonly issuedMinor: number | null;
  readonly purpose: string;
  readonly status: AdvanceStatus;
  readonly version: number;
  readonly rejectionReason: string | null;
  readonly settlementDueDate?: Date | null;
  readonly issuedTransactionDate?: Date | null;
  readonly issuedReference?: string | null;
  readonly issuedById?: string | null;
  readonly approvedById?: string | null;
  readonly budgetOverspendJustification?: string | null;
  readonly submittedAt: Date | null;
  readonly approvedAt: Date | null;
  readonly issuedAt: Date | null;
  readonly settledAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly author?: { readonly id: string; readonly name: string };
  readonly projectCatalog?: { readonly code: string; readonly name: string };
  readonly settlements?: readonly AdvanceSettlementSource[];
  readonly deadlineExtensions?: readonly AdvanceDeadlineExtensionSource[];
  readonly financialMovements?: readonly FinancialMovementSource[];
  readonly documents?: readonly AdvanceDocumentSource[];
}

export interface AdvanceDto {
  readonly id: string;
  readonly authorId: string;
  readonly authorName?: string;
  readonly project: string;
  readonly projectName?: string;
  readonly branch: Branch;
  readonly budgetId: string | null;
  readonly requestedMinor: number;
  readonly issuedMinor: number | null;
  readonly purpose: string;
  readonly status: AdvanceStatus;
  readonly version: number;
  readonly rejectionReason: string | null;
  readonly budgetOverspendJustification: string | null;
  readonly submittedAt: string | null;
  readonly approvedAt: string | null;
  readonly approvedById: string | null;
  readonly issuedAt: string | null;
  readonly issuedTransactionDate: string | null;
  readonly issuedReference: string | null;
  readonly issuedById: string | null;
  readonly settlementDueDate: string | null;
  readonly settledAt: string | null;
  /** Dynamically derived (`status === 'ISSUED' && currentBucharestDate > settlementDueDate`). */
  readonly isOverdue: boolean;
  readonly daysUntilDue: number | null;
  readonly daysOverdue: number | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly activeSettlement?: AdvanceSettlementDto | null;
  readonly settlements?: readonly AdvanceSettlementDto[];
  readonly deadlineExtensions?: readonly AdvanceDeadlineExtensionDto[];
  readonly financialMovements?: readonly FinancialMovementDto[];
  readonly documents?: readonly AdvanceDocumentRegistryDto[];
}

export interface OutstandingAdvanceDto {
  readonly id: string;
  readonly authorId: string;
  readonly authorName?: string;
  readonly project: string;
  readonly projectName?: string;
  readonly branch: Branch;
  readonly issuedMinor: number;
  readonly issuedTransactionDate: string;
  readonly settlementDueDate: string;
  readonly isOverdue: boolean;
  readonly daysUntilDue: number | null;
  readonly daysOverdue: number | null;
  readonly linkedExpenseId: string | null;
  readonly linkedExpenseStatus: ExpenseStatus | null;
  readonly purpose: string;
}

function scrubFreeTextIban(value: string | null | undefined): string | null {
  if (value == null) return null;
  return detectForbiddenIbanInText(value).detected ? '•••' : value;
}

function toIsoDateOnly(date: Date | null | undefined): string | null {
  if (!date) return null;
  return date.toISOString().slice(0, 10);
}

/**
 * Formats the current calendar date (`YYYY-MM-DD`) in `Europe/Bucharest`.
 */
export function getCurrentBucharestIsoDate(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Bucharest',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const year = parts.find((p) => p.type === 'year')?.value ?? '1970';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

/**
 * Dynamically derives `isOverdue`, `daysUntilDue`, and `daysOverdue` from `Advance.status` and
 * persisted `settlementDueDate` against the `Europe/Bucharest` reference date (ADR-0005 §4.2).
 */
export function computeAdvanceDueMetrics(
  status: AdvanceStatus,
  settlementDueDate: Date | string | null | undefined,
  referenceDateIso: string = getCurrentBucharestIsoDate()
): {
  readonly isOverdue: boolean;
  readonly daysUntilDue: number | null;
  readonly daysOverdue: number | null;
} {
  if (status !== 'ISSUED' || !settlementDueDate) {
    return { isOverdue: false, daysUntilDue: null, daysOverdue: null };
  }
  const dueIso =
    typeof settlementDueDate === 'string' ? settlementDueDate : toIsoDateOnly(settlementDueDate);
  if (!dueIso) {
    return { isOverdue: false, daysUntilDue: null, daysOverdue: null };
  }
  const deltaDays = diffCalendarDaysIso(dueIso, referenceDateIso);
  if (deltaDays < 0) {
    return { isOverdue: true, daysUntilDue: 0, daysOverdue: -deltaDays };
  }
  return { isOverdue: false, daysUntilDue: deltaDays, daysOverdue: 0 };
}

export function deriveSettlementScenario(
  settlement: Pick<
    AdvanceSettlementSource,
    'mode' | 'settledAt' | 'dueToVolunteerMinor' | 'dueToOrganizationMinor'
  >
): P2SettlementScenario | null {
  if (!settlement.settledAt) {
    return null;
  }
  if (settlement.mode === 'FULL_RETURN_WITHOUT_EXPENSE') {
    return 'FULL_RETURN_WITHOUT_EXPENSE';
  }
  if ((settlement.dueToVolunteerMinor ?? 0) > 0) {
    return 'REIMBURSE_VOLUNTEER';
  }
  if ((settlement.dueToOrganizationMinor ?? 0) > 0) {
    return 'RETURN_SURPLUS';
  }
  return 'ZERO_DIFFERENCE';
}

export function toAdvanceDeadlineExtensionDto(
  ext: AdvanceDeadlineExtensionSource
): AdvanceDeadlineExtensionDto {
  return {
    id: ext.id,
    advanceId: ext.advanceId,
    previousDueDate: ext.previousDueDate.toISOString().slice(0, 10),
    newDueDate: ext.newDueDate.toISOString().slice(0, 10),
    reason: scrubFreeTextIban(ext.reason) ?? '•••',
    actorId: ext.actorId,
    ...(ext.actor ? { actorName: ext.actor.name } : {}),
    createdAt: ext.createdAt.toISOString(),
  };
}

export function toAdvanceSettlementDto(settlement: AdvanceSettlementSource): AdvanceSettlementDto {
  return {
    id: settlement.id,
    advanceId: settlement.advanceId,
    expenseId: settlement.expenseId,
    mode: settlement.mode,
    linkedAt: settlement.linkedAt.toISOString(),
    unlinkedAt: settlement.unlinkedAt ? settlement.unlinkedAt.toISOString() : null,
    expenseVersion: settlement.expenseVersion,
    issuedMinor: settlement.issuedMinor,
    justifiedMinor: settlement.justifiedMinor,
    dueToVolunteerMinor: settlement.dueToVolunteerMinor,
    dueToOrganizationMinor: settlement.dueToOrganizationMinor,
    returnRecordedAt: settlement.returnRecordedAt
      ? settlement.returnRecordedAt.toISOString()
      : null,
    settledAt: settlement.settledAt ? settlement.settledAt.toISOString() : null,
    reconciliationConfirmedById: settlement.reconciliationConfirmedById ?? null,
    reconciliationTransactionDate: toIsoDateOnly(settlement.reconciliationTransactionDate),
    reconciliationReference: scrubFreeTextIban(settlement.reconciliationReference),
    reconciliationNote: scrubFreeTextIban(settlement.reconciliationNote),
    scenario: deriveSettlementScenario(settlement),
  };
}

export function toFinancialMovementDto(movement: FinancialMovementSource): FinancialMovementDto {
  return {
    id: movement.id,
    movementType: movement.movementType,
    advanceId: movement.advanceId,
    expenseId: movement.expenseId,
    settlementId: movement.settlementId,
    branch: movement.branch,
    project: movement.project,
    amountMinor: movement.amountMinor,
    transactionDate: movement.transactionDate.toISOString().slice(0, 10),
    recordedAt: movement.recordedAt.toISOString(),
    reference: scrubFreeTextIban(movement.reference) ?? '•••',
    confirmedById: movement.confirmedById,
    ...(movement.confirmedBy ? { confirmedByName: movement.confirmedBy.name } : {}),
  };
}

export function toAdvanceDocumentRegistryDto(
  doc: AdvanceDocumentSource
): AdvanceDocumentRegistryDto {
  const sortedRevs = doc.revisions
    ? [...doc.revisions].sort((a, b) => b.revision - a.revision)
    : undefined;
  const latest = sortedRevs?.[0];

  return {
    id: doc.id,
    advanceId: doc.advanceId,
    kind: doc.kind,
    documentNumber: doc.documentNumber,
    lifecycleStatus: doc.lifecycleStatus,
    createdAt: doc.createdAt.toISOString(),
    voidedAt: doc.voidedAt ? doc.voidedAt.toISOString() : null,
    voidReason: scrubFreeTextIban(doc.voidReason),
    ...(latest
      ? {
          latestRevision: {
            id: latest.id,
            revision: latest.revision,
            advanceRowVersionAtGeneration: latest.advanceRowVersionAtGeneration,
            templateVersion: latest.templateVersion,
            generatedById: latest.generatedById,
            generatedAt: latest.generatedAt.toISOString(),
            fullSha256: latest.fullSha256,
            redactedSha256: latest.redactedSha256,
            downloadUrl: `/api/advance-documents/${encodeURIComponent(doc.id)}`,
          },
        }
      : {}),
  };
}

export function toAdvanceDto(
  advance: AdvanceSource,
  options: { readonly referenceDateIso?: string } = {}
): AdvanceDto {
  const due = computeAdvanceDueMetrics(
    advance.status,
    advance.settlementDueDate,
    options.referenceDateIso
  );
  const mappedSettlements = advance.settlements?.map(toAdvanceSettlementDto);
  const activeSettlement = mappedSettlements
    ? (mappedSettlements.find((s) => s.unlinkedAt === null) ?? null)
    : undefined;

  return {
    id: advance.id,
    authorId: advance.authorId,
    ...(advance.author ? { authorName: advance.author.name } : {}),
    project: advance.project,
    ...(advance.projectCatalog ? { projectName: advance.projectCatalog.name } : {}),
    branch: advance.branch,
    budgetId: advance.budgetId,
    requestedMinor: advance.requestedMinor,
    issuedMinor: advance.issuedMinor,
    purpose: scrubFreeTextIban(advance.purpose) ?? '•••',
    status: advance.status,
    version: advance.version,
    rejectionReason: scrubFreeTextIban(advance.rejectionReason),
    budgetOverspendJustification: scrubFreeTextIban(advance.budgetOverspendJustification),
    submittedAt: advance.submittedAt ? advance.submittedAt.toISOString() : null,
    approvedAt: advance.approvedAt ? advance.approvedAt.toISOString() : null,
    approvedById: advance.approvedById ?? null,
    issuedAt: advance.issuedAt ? advance.issuedAt.toISOString() : null,
    issuedTransactionDate: toIsoDateOnly(advance.issuedTransactionDate),
    issuedReference: scrubFreeTextIban(advance.issuedReference),
    issuedById: advance.issuedById ?? null,
    settlementDueDate: toIsoDateOnly(advance.settlementDueDate),
    settledAt: advance.settledAt ? advance.settledAt.toISOString() : null,
    isOverdue: due.isOverdue,
    daysUntilDue: due.daysUntilDue,
    daysOverdue: due.daysOverdue,
    createdAt: advance.createdAt.toISOString(),
    updatedAt: advance.updatedAt.toISOString(),
    ...(activeSettlement !== undefined ? { activeSettlement } : {}),
    ...(mappedSettlements !== undefined ? { settlements: mappedSettlements } : {}),
    ...(advance.deadlineExtensions !== undefined
      ? { deadlineExtensions: advance.deadlineExtensions.map(toAdvanceDeadlineExtensionDto) }
      : {}),
    ...(advance.financialMovements !== undefined
      ? { financialMovements: advance.financialMovements.map(toFinancialMovementDto) }
      : {}),
    ...(advance.documents !== undefined
      ? { documents: advance.documents.map(toAdvanceDocumentRegistryDto) }
      : {}),
  };
}

export function toOutstandingAdvanceDto(
  advance: {
    readonly id: string;
    readonly authorId: string;
    readonly project: string;
    readonly branch: Branch;
    readonly issuedMinor: number;
    readonly issuedTransactionDate: Date;
    readonly settlementDueDate: Date;
    readonly purpose: string;
    readonly author?: { readonly id: string; readonly name: string };
    readonly projectCatalog?: { readonly code: string; readonly name: string };
    readonly linkedExpense?: { readonly id: string; readonly status: ExpenseStatus } | null;
  },
  referenceDateIso: string = getCurrentBucharestIsoDate()
): OutstandingAdvanceDto {
  const due = computeAdvanceDueMetrics('ISSUED', advance.settlementDueDate, referenceDateIso);
  return {
    id: advance.id,
    authorId: advance.authorId,
    ...(advance.author ? { authorName: advance.author.name } : {}),
    project: advance.project,
    ...(advance.projectCatalog ? { projectName: advance.projectCatalog.name } : {}),
    branch: advance.branch,
    issuedMinor: advance.issuedMinor,
    issuedTransactionDate: advance.issuedTransactionDate.toISOString().slice(0, 10),
    settlementDueDate: advance.settlementDueDate.toISOString().slice(0, 10),
    isOverdue: due.isOverdue,
    daysUntilDue: due.daysUntilDue,
    daysOverdue: due.daysOverdue,
    linkedExpenseId: advance.linkedExpense?.id ?? null,
    linkedExpenseStatus: advance.linkedExpense?.status ?? null,
    purpose: scrubFreeTextIban(advance.purpose) ?? '•••',
  };
}
