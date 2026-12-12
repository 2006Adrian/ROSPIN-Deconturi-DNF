/**
 * Numbered PDF Document Registry Service (Issue #11 / G0-06).
 *
 * Enforces:
 * - [PDF] pp. 3, 7–8 (numbered "Decont de cheltuieli", AC-4 full IBAN strictly FINANCIAR)
 * - [DECISION] E05 (sequence numbering, PRE_PAYMENT/FINAL revisions, VOIDED lifecycle, 409 FINAL_DOCUMENT_NOT_GENERATED)
 * - [DECISION] E07 / E01 (redacted copy masked IBAN, E01 attachment readiness for non-finance)
 * - [DECISION] E10 (PostgreSQL bytea storage only, no StorageProvider)
 * - [DECISION] E14 (render in memory BEFORE tx; re-verify status/version/auth inside tx; atomic AuditLog)
 */

import {
  DocumentGenerationStatus,
  DocumentLifecycleStatus,
  DocumentRevisionKind,
  ExpenseStatus,
  Role,
  type PrismaClient,
} from '@prisma/client';
import { prisma } from '@/infrastructure/db/prisma';
import { auditService, type AuditService } from '@/modules/audit/audit.service';
import { canAccessBranchForRole } from '@/modules/auth/branch-scope';
import { assertCanGeneratePdf, canViewExpense, canViewFullIban } from '@/modules/auth/rbac';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import { EXPENSE_DETAIL_INCLUDE } from '@/modules/expenses/expense.service';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import { isAttachmentReadyForCoordinatorReview } from '@/shared/privacy/attachment-e01';
import {
  formatDocumentNumber,
  renderExpensePdfPair,
  stampVoidedWatermark,
  type RenderExpenseAdvanceReconciliationInput,
  type RenderExpensePdfInput,
  type RenderedPdfPair,
  type VoidedWatermarkOptions,
} from './pdf-renderer';
import { parseGenerateDocumentInput, type DownloadDocumentQuery } from './schemas';

export interface ExpenseDocumentRevisionDto {
  readonly id: string;
  readonly revision: number;
  readonly kind: DocumentRevisionKind;
  readonly statusAtGeneration: DocumentGenerationStatus;
  readonly generatedAt: string;
  readonly templateVersion: string;
}

export interface ExpenseDocumentRegistryDto {
  readonly id: string;
  readonly expenseId: string;
  readonly documentNumber: string;
  readonly expenseContentVersion: number;
  readonly lifecycleStatus: DocumentLifecycleStatus;
  readonly createdAt: string;
  readonly voidedAt: string | null;
  readonly voidReason: string | null;
  readonly revisions: readonly ExpenseDocumentRevisionDto[];
}

export interface GenerateDocumentResult {
  readonly document: ExpenseDocumentRegistryDto;
  readonly created: boolean;
}

export interface DownloadedPdfResult {
  readonly bytes: Uint8Array;
  readonly filename: string;
  readonly contentType: 'application/pdf';
  readonly documentNumber: string;
  readonly revision: number;
  readonly kind: DocumentRevisionKind;
  readonly lifecycleStatus: DocumentLifecycleStatus;
  readonly variant: 'full' | 'redacted';
  readonly sha256: string;
}

export interface PdfDocumentServiceDeps {
  readonly db?: PrismaClient;
  readonly audit?: AuditService;
  readonly renderPair?: (input: RenderExpensePdfInput) => Promise<RenderedPdfPair>;
  readonly stampVoided?: (
    archivedPdfBytes: Uint8Array,
    options: VoidedWatermarkOptions
  ) => Promise<Uint8Array>;
  readonly now?: () => Date;
}

const REVISION_METADATA_SELECT = {
  id: true,
  revision: true,
  kind: true,
  statusAtGeneration: true,
  generatedAt: true,
  templateVersion: true,
} as const;

type DocumentWithRevisions = {
  id: string;
  expenseId: string;
  documentNumber: string;
  expenseContentVersion: number;
  lifecycleStatus: DocumentLifecycleStatus;
  createdAt: Date;
  voidedAt: Date | null;
  voidReason: string | null;
  revisions: Array<{
    id: string;
    revision: number;
    kind: DocumentRevisionKind;
    statusAtGeneration: DocumentGenerationStatus;
    generatedAt: Date;
    templateVersion: string;
  }>;
};

function toDocumentRegistryDto(doc: DocumentWithRevisions): ExpenseDocumentRegistryDto {
  return {
    id: doc.id,
    expenseId: doc.expenseId,
    documentNumber: doc.documentNumber,
    expenseContentVersion: doc.expenseContentVersion,
    lifecycleStatus: doc.lifecycleStatus,
    createdAt: doc.createdAt.toISOString(),
    voidedAt: doc.voidedAt ? doc.voidedAt.toISOString() : null,
    voidReason: doc.voidReason,
    revisions: doc.revisions.map((rev) => ({
      id: rev.id,
      revision: rev.revision,
      kind: rev.kind,
      statusAtGeneration: rev.statusAtGeneration,
      generatedAt: rev.generatedAt.toISOString(),
      templateVersion: rev.templateVersion,
    })),
  };
}

function resolveGenerationTargets(status: ExpenseStatus): {
  readonly kind: DocumentRevisionKind;
  readonly statusAtGeneration: DocumentGenerationStatus;
} {
  if (status === ExpenseStatus.VERIFIED) {
    return {
      kind: DocumentRevisionKind.PRE_PAYMENT,
      statusAtGeneration: DocumentGenerationStatus.VERIFIED,
    };
  }
  if (status === ExpenseStatus.PAID) {
    return {
      kind: DocumentRevisionKind.FINAL,
      statusAtGeneration: DocumentGenerationStatus.PAID,
    };
  }
  throw new AppError(
    409,
    ERROR_CODES.CONFLICT,
    'Documentul PDF poate fi generat numai când decontul este în starea VERIFIED sau PAID.'
  );
}

export class PdfDocumentService {
  private readonly db: PrismaClient;
  private readonly audit: AuditService;
  private readonly renderPair: (input: RenderExpensePdfInput) => Promise<RenderedPdfPair>;
  private readonly stampVoided: (
    archivedPdfBytes: Uint8Array,
    options: VoidedWatermarkOptions
  ) => Promise<Uint8Array>;
  private readonly now: () => Date;

  constructor(deps: PdfDocumentServiceDeps = {}) {
    this.db = deps.db ?? prisma;
    this.audit = deps.audit ?? auditService;
    this.renderPair = deps.renderPair ?? renderExpensePdfPair;
    this.stampVoided = deps.stampVoided ?? stampVoidedWatermark;
    this.now = deps.now ?? (() => new Date());
  }

  /**
   * Lists PDF documents & revision metadata for an authorized expense.
   * Non-FINANCIAR viewers never see VOIDED archive entries (`E05` §6.3).
   */
  async listForExpense(
    viewer: AuthenticatedViewer,
    expenseId: string,
    options: { current?: boolean } = {}
  ): Promise<ExpenseDocumentRegistryDto[]> {
    const expense = await this.db.expense.findUnique({
      where: { id: expenseId },
      select: {
        id: true,
        authorId: true,
        branch: true,
        status: true,
      },
    });

    if (!expense || !canViewExpense(viewer, expense)) {
      throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
    }

    const isScopedFinance = canAccessBranchForRole(viewer, Role.FINANCIAR, expense.branch);
    const activeOnly = options.current || !isScopedFinance;

    const docs = await this.db.expenseDocument.findMany({
      where: {
        expenseId,
        ...(activeOnly ? { lifecycleStatus: DocumentLifecycleStatus.ACTIVE } : {}),
      },
      include: {
        revisions: {
          select: REVISION_METADATA_SELECT,
          orderBy: { revision: 'asc' },
        },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });

    if (options.current && expense.status === ExpenseStatus.PAID) {
      const activeDoc = docs.find((d) => d.lifecycleStatus === DocumentLifecycleStatus.ACTIVE);
      if (!activeDoc || !activeDoc.revisions.some((r) => r.kind === DocumentRevisionKind.FINAL)) {
        throw new AppError(
          409,
          ERROR_CODES.FINAL_DOCUMENT_NOT_GENERATED,
          'Documentul FINAL pentru acest decont plătit nu a fost generat încă.'
        );
      }
    }

    return docs.map(toDocumentRegistryDto);
  }

  /**
   * Explicitly generates a numbered `PRE_PAYMENT` (VERIFIED) or `FINAL` (PAID) PDF revision
   * stored in PostgreSQL `bytea`, rendering in memory BEFORE the atomic DB transaction (`E05`, `E14`).
   */
  async generateForExpense(
    viewer: AuthenticatedViewer,
    expenseId: string,
    rawBody: unknown
  ): Promise<GenerateDocumentResult> {
    const { version: expectedVersion } = parseGenerateDocumentInput(rawBody);

    // 1. Pre-render read & strict domain authorization
    const expense = await this.db.expense.findUnique({
      where: { id: expenseId },
      include: EXPENSE_DETAIL_INCLUDE,
    });

    if (!expense || !canViewExpense(viewer, expense)) {
      throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
    }

    assertCanGeneratePdf(viewer, expense);

    const { kind: targetKind, statusAtGeneration: targetStatus } = resolveGenerationTargets(
      expense.status
    );

    if (expense.version !== expectedVersion) {
      throw new AppError(
        409,
        ERROR_CODES.CONFLICT,
        'Versiunea decontului nu mai este actuală. Reîncarcă datele.'
      );
    }

    const preActiveDoc = await this.db.expenseDocument.findFirst({
      where: {
        expenseId,
        lifecycleStatus: DocumentLifecycleStatus.ACTIVE,
      },
      include: {
        revisions: {
          select: REVISION_METADATA_SELECT,
          orderBy: { revision: 'asc' },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (preActiveDoc) {
      if (preActiveDoc.expenseContentVersion !== expense.expenseContentVersion) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Documentul activ aparține unei versiuni anterioare a decontului.'
        );
      }
      if (preActiveDoc.revisions.some((r) => r.kind === targetKind)) {
        return {
          document: toDocumentRegistryDto(preActiveDoc),
          created: false,
        };
      }
    }

    const generatedAt = this.now();
    const existingDocumentId = preActiveDoc ? preActiveDoc.id : null;
    const nextRevision = preActiveDoc
      ? (preActiveDoc.revisions[preActiveDoc.revisions.length - 1]?.revision ?? 0) + 1
      : 1;

    let documentNumber: string;
    if (preActiveDoc) {
      documentNumber = preActiveDoc.documentNumber;
    } else {
      const seqRows = await this.db.$queryRaw<Array<{ nextval: bigint }>>`
        SELECT nextval('expense_document_number_seq')
      `;
      const seqVal = seqRows[0]?.nextval;
      if (seqVal === undefined || seqVal === null) {
        throw new AppError(
          500,
          ERROR_CODES.INTERNAL_ERROR,
          'Nu s-a putut aloca numărul unic de document.'
        );
      }
      documentNumber = formatDocumentNumber(seqVal, generatedAt);
    }

    // Load optional active/settled linked advance for P2 reconciliation breakdown (ADR-0005 §6).
    // Remains undefined for ordinary G0/G2 expenses with no linked advance.
    const activeSettlement = await this.db.advanceSettlement.findFirst({
      where: {
        expenseId: expense.id,
        unlinkedAt: null,
      },
      select: {
        advanceId: true,
        issuedMinor: true,
        justifiedMinor: true,
        dueToVolunteerMinor: true,
        dueToOrganizationMinor: true,
        settledAt: true,
        reconciliationTransactionDate: true,
        reconciliationReference: true,
        advance: {
          select: {
            issuedMinor: true,
            issuedTransactionDate: true,
            issuedReference: true,
          },
        },
      },
    });

    let advanceReconciliation: RenderExpenseAdvanceReconciliationInput | undefined;
    const resolvedIssuedMinor =
      activeSettlement?.issuedMinor ?? activeSettlement?.advance.issuedMinor ?? null;
    if (activeSettlement && resolvedIssuedMinor !== null) {
      const isSettled = activeSettlement.settledAt !== null;
      const grossExpenseMinor =
        isSettled && activeSettlement.justifiedMinor !== null
          ? activeSettlement.justifiedMinor
          : expense.totalMinor;
      const dueToVolunteerMinor =
        isSettled && activeSettlement.dueToVolunteerMinor !== null
          ? activeSettlement.dueToVolunteerMinor
          : Math.max(grossExpenseMinor - resolvedIssuedMinor, 0);
      const dueToOrganizationMinor =
        isSettled && activeSettlement.dueToOrganizationMinor !== null
          ? activeSettlement.dueToOrganizationMinor
          : Math.max(resolvedIssuedMinor - grossExpenseMinor, 0);

      advanceReconciliation = {
        advanceId: activeSettlement.advanceId,
        issuedMinor: resolvedIssuedMinor,
        issuedTransactionDate: activeSettlement.advance.issuedTransactionDate,
        issuedReference: activeSettlement.advance.issuedReference,
        grossExpenseMinor,
        dueToVolunteerMinor,
        dueToOrganizationMinor,
        isSettled,
        settledAt: activeSettlement.settledAt,
        reconciliationTransactionDate: activeSettlement.reconciliationTransactionDate,
        reconciliationReference: activeSettlement.reconciliationReference,
      };
    }

    // 2. Render both full and redacted PDFs in memory BEFORE opening the DB transaction (E05 §6.4)
    const rendered = await this.renderPair({
      expenseId: expense.id,
      documentNumber,
      revision: nextRevision,
      kind: targetKind,
      statusAtGeneration: targetStatus,
      expenseRowVersion: expense.version,
      expenseContentVersion: expense.expenseContentVersion,
      branch: expense.branch,
      project: expense.project,
      authorId: expense.authorId,
      authorName: expense.author.name,
      iban: expense.iban,
      totalMinor: expense.totalMinor,
      submittedAt: expense.submittedAt,
      approvedAt: expense.approvedAt,
      verifiedAt: expense.verifiedAt,
      paidAt: expense.paidAt,
      generatedAt,
      generatedByName: viewer.name,
      lines: expense.lines.map((line) => ({
        date: line.date,
        supplier: line.supplier,
        supplierCui: line.supplierCui,
        description: line.description,
        documentType: line.documentType,
        documentNumber: line.documentNumber,
        amountMinor: line.amountMinor,
        originalCurrency: line.originalCurrency,
        originalAmountMinor: line.originalAmountMinor,
        exchangeRateMicros: line.exchangeRateMicros,
        exchangeRateDate: line.exchangeRateDate,
        exchangeRateSource: line.exchangeRateSource,
      })),
      ...(advanceReconciliation ? { advanceReconciliation } : {}),
    });

    // 3. Atomic DB persistence + AuditLog with row lock & re-verification (E05 §6.4, E14)
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Expense" WHERE "id" = ${expenseId} FOR UPDATE`;

      const lockedExpense = await tx.expense.findUnique({
        where: { id: expenseId },
        select: {
          id: true,
          authorId: true,
          branch: true,
          status: true,
          version: true,
          expenseContentVersion: true,
        },
      });

      if (!lockedExpense || !canViewExpense(viewer, lockedExpense)) {
        throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
      }

      assertCanGeneratePdf(viewer, lockedExpense);

      if (
        lockedExpense.version !== expectedVersion ||
        lockedExpense.status !== expense.status ||
        lockedExpense.expenseContentVersion !== expense.expenseContentVersion
      ) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Decontul a fost modificat concurent în timpul generării PDF. Reîncarcă datele.'
        );
      }

      const lockedActiveDoc = await tx.expenseDocument.findFirst({
        where: {
          expenseId,
          lifecycleStatus: DocumentLifecycleStatus.ACTIVE,
        },
        include: {
          revisions: {
            select: REVISION_METADATA_SELECT,
            orderBy: { revision: 'asc' },
          },
        },
        orderBy: { createdAt: 'desc' },
      });

      let savedDoc: DocumentWithRevisions;

      if (existingDocumentId === null) {
        if (lockedActiveDoc) {
          if (
            lockedActiveDoc.expenseContentVersion === lockedExpense.expenseContentVersion &&
            lockedActiveDoc.revisions.some((r) => r.kind === targetKind)
          ) {
            return {
              document: toDocumentRegistryDto(lockedActiveDoc),
              created: false,
            };
          }
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Starea registrului de documente s-a modificat concurent. Reîncarcă datele.'
          );
        }

        savedDoc = await tx.expenseDocument.create({
          data: {
            expenseId,
            documentNumber,
            expenseContentVersion: lockedExpense.expenseContentVersion,
            lifecycleStatus: DocumentLifecycleStatus.ACTIVE,
            revisions: {
              create: {
                revision: nextRevision,
                kind: targetKind,
                statusAtGeneration: targetStatus,
                expenseRowVersionAtGeneration: lockedExpense.version,
                templateVersion: rendered.templateVersion,
                generatedById: viewer.id,
                generatedAt,
                fullPdfBytes: new Uint8Array(rendered.fullPdfBytes),
                redactedPdfBytes: new Uint8Array(rendered.redactedPdfBytes),
                fullSha256: rendered.fullSha256,
                redactedSha256: rendered.redactedSha256,
              },
            },
          },
          include: {
            revisions: {
              select: REVISION_METADATA_SELECT,
              orderBy: { revision: 'asc' },
            },
          },
        });
      } else {
        if (
          !lockedActiveDoc ||
          lockedActiveDoc.id !== existingDocumentId ||
          lockedActiveDoc.expenseContentVersion !== lockedExpense.expenseContentVersion
        ) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Documentul activ s-a modificat concurent. Reîncarcă datele.'
          );
        }

        if (lockedActiveDoc.revisions.some((r) => r.kind === targetKind)) {
          return {
            document: toDocumentRegistryDto(lockedActiveDoc),
            created: false,
          };
        }

        const expectedNextRev =
          (lockedActiveDoc.revisions[lockedActiveDoc.revisions.length - 1]?.revision ?? 0) + 1;
        if (expectedNextRev !== nextRevision) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Numărul de revizie s-a modificat concurent. Reîncarcă datele.'
          );
        }

        await tx.expenseDocumentRevision.create({
          data: {
            expenseDocumentId: lockedActiveDoc.id,
            revision: nextRevision,
            kind: targetKind,
            statusAtGeneration: targetStatus,
            expenseRowVersionAtGeneration: lockedExpense.version,
            templateVersion: rendered.templateVersion,
            generatedById: viewer.id,
            generatedAt,
            fullPdfBytes: new Uint8Array(rendered.fullPdfBytes),
            redactedPdfBytes: new Uint8Array(rendered.redactedPdfBytes),
            fullSha256: rendered.fullSha256,
            redactedSha256: rendered.redactedSha256,
          },
        });

        savedDoc = await tx.expenseDocument.findUniqueOrThrow({
          where: { id: lockedActiveDoc.id },
          include: {
            revisions: {
              select: REVISION_METADATA_SELECT,
              orderBy: { revision: 'asc' },
            },
          },
        });
      }

      await this.audit.log(tx, {
        actorId: viewer.id,
        action: 'decont.pdf_generated',
        entity: 'ExpenseDocument',
        entityId: savedDoc.id,
        details: {
          expenseId,
          documentNumber: savedDoc.documentNumber,
          revision: nextRevision,
          kind: targetKind,
          statusAtGeneration: targetStatus,
          expenseRowVersionAtGeneration: lockedExpense.version,
          expenseContentVersion: lockedExpense.expenseContentVersion,
          templateVersion: rendered.templateVersion,
          fullSha256: rendered.fullSha256,
          redactedSha256: rendered.redactedSha256,
        },
      });

      return {
        document: toDocumentRegistryDto(savedDoc),
        created: true,
      };
    });
  }

  /**
   * Downloads an archived PDF revision (`full` strictly for scoped FINANCIAR; `redacted` for
   * authorized viewers when E01 allows; `VOIDED` strictly for scoped FINANCIAR with watermark).
   */
  async downloadById(
    viewer: AuthenticatedViewer,
    documentId: string,
    query: DownloadDocumentQuery
  ): Promise<DownloadedPdfResult> {
    const doc = await this.db.expenseDocument.findUnique({
      where: { id: documentId },
      include: {
        expense: {
          select: {
            id: true,
            authorId: true,
            branch: true,
            status: true,
            lines: {
              select: {
                attachments: {
                  select: {
                    sensitivityStatus: true,
                    redactedStorageKey: true,
                    redactionVerifiedAt: true,
                    autoRedactionStatus: true,
                  },
                },
              },
            },
          },
        },
        revisions: {
          select: {
            id: true,
            revision: true,
            kind: true,
            statusAtGeneration: true,
            fullSha256: true,
            redactedSha256: true,
          },
          orderBy: { revision: 'asc' },
        },
      },
    });

    if (!doc || !canViewExpense(viewer, doc.expense)) {
      throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
    }

    const isScopedFinance = canViewFullIban(viewer, doc.expense);

    if (doc.lifecycleStatus === DocumentLifecycleStatus.VOIDED) {
      if (!isScopedFinance) {
        throw new AppError(
          403,
          ERROR_CODES.FORBIDDEN,
          'Documentul anulat (VOIDED) este accesibil exclusiv rolului FINANCIAR autorizat.'
        );
      }
      if (query.current) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Documentul anulat (VOIDED) nu poate fi prezentat ca document curent.'
        );
      }
    }

    if (query.variant === 'full' && !isScopedFinance) {
      throw new AppError(
        403,
        ERROR_CODES.FORBIDDEN,
        'Varianta completă (cu IBAN integral) este permisă exclusiv rolului FINANCIAR în scope.'
      );
    }

    if (query.variant === 'redacted' && !isScopedFinance) {
      const e01Ready = doc.expense.lines.every((line) =>
        line.attachments.every((att) => isAttachmentReadyForCoordinatorReview(att))
      );
      if (!e01Ready) {
        throw new AppError(
          409,
          ERROR_CODES.ATTACHMENT_REVIEW_REQUIRED,
          'Accesul necesită clasificarea atașamentelor sau verificarea copiei redactate (E01).'
        );
      }
    }

    let selectedRevision: (typeof doc.revisions)[number] | undefined;

    if (query.revision !== undefined) {
      selectedRevision = doc.revisions.find((r) => r.revision === query.revision);
      if (!selectedRevision) {
        throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Revizia solicitată nu există.');
      }
      if (
        query.current &&
        doc.expense.status === ExpenseStatus.PAID &&
        selectedRevision.kind !== DocumentRevisionKind.FINAL
      ) {
        throw new AppError(
          409,
          ERROR_CODES.FINAL_DOCUMENT_NOT_GENERATED,
          'Documentul FINAL pentru acest decont plătit nu a fost generat încă.'
        );
      }
    } else if (
      doc.lifecycleStatus === DocumentLifecycleStatus.ACTIVE &&
      doc.expense.status === ExpenseStatus.PAID
    ) {
      selectedRevision = doc.revisions.find((r) => r.kind === DocumentRevisionKind.FINAL);
      if (!selectedRevision) {
        throw new AppError(
          409,
          ERROR_CODES.FINAL_DOCUMENT_NOT_GENERATED,
          'Documentul FINAL pentru acest decont plătit nu a fost generat încă.'
        );
      }
    } else {
      selectedRevision = doc.revisions[doc.revisions.length - 1];
      if (!selectedRevision) {
        throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Documentul nu conține revizii.');
      }
    }

    const byteRow =
      query.variant === 'full'
        ? await this.db.expenseDocumentRevision.findUnique({
            where: { id: selectedRevision.id },
            select: { fullPdfBytes: true },
          })
        : await this.db.expenseDocumentRevision.findUnique({
            where: { id: selectedRevision.id },
            select: { redactedPdfBytes: true },
          });

    if (!byteRow) {
      throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Revizia solicitată nu există.');
    }

    const archivedBytes = new Uint8Array(
      'fullPdfBytes' in byteRow ? byteRow.fullPdfBytes : byteRow.redactedPdfBytes
    );

    const outputBytes =
      doc.lifecycleStatus === DocumentLifecycleStatus.VOIDED
        ? await this.stampVoided(archivedBytes, {
            documentNumber: doc.documentNumber,
            voidedAt: doc.voidedAt,
            voidReason: doc.voidReason,
          })
        : archivedBytes;

    const safeNumber = doc.documentNumber.replace(/[^A-Za-z0-9._-]/g, '_');
    const voidSuffix = doc.lifecycleStatus === DocumentLifecycleStatus.VOIDED ? '-VOIDED' : '';
    const filename = `${safeNumber}-v${selectedRevision.revision}-${query.variant}${voidSuffix}.pdf`;

    return {
      bytes: outputBytes,
      filename,
      contentType: 'application/pdf',
      documentNumber: doc.documentNumber,
      revision: selectedRevision.revision,
      kind: selectedRevision.kind,
      lifecycleStatus: doc.lifecycleStatus,
      variant: query.variant,
      sha256:
        query.variant === 'full' ? selectedRevision.fullSha256 : selectedRevision.redactedSha256,
    };
  }
}

export const pdfDocumentService = new PdfDocumentService();
