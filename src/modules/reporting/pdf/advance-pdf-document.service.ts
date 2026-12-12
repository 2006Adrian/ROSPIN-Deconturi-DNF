/**
 * Operational Advance & Settlement PDF Document Registry Service (#100 / P2-10, ADR-0005 §6).
 *
 * Enforces:
 * - Feature flag guard: `assertFeatureEnabled('ADVANCES_ENABLED')` -> `403 FEATURE_DISABLED`.
 * - Numbering: allocates `ADV-YYYY-NNNNNN` from PostgreSQL sequence `advance_document_number_seq`
 *   (never `count() + 1`).
 * - Transaction safety (`AGENTS.md` §8.3): PDF rendering ALWAYS runs OUTSIDE any Prisma transaction.
 * - Atomic persistence: persists `AdvanceDocument` + `AdvanceDocumentRevision` (`bytea` + SHA-256)
 *   + `AuditLog` (`advance.document_generated`) in ONE Prisma transaction; failure rolls back cleanly.
 * - Byte-exact immutable re-downloads without renumbering or regenerating.
 * - Strict RBAC & `AC-4`: generation & `variant=full` download require scoped `FINANCIAR` (`403 FORBIDDEN`);
 *   out-of-scope resources return `404 RESOURCE_NOT_FOUND`.
 */

import {
  AdvanceDocumentKind,
  AdvanceStatus,
  DocumentLifecycleStatus,
  Role,
  type PrismaClient,
} from '@prisma/client';
import { z } from 'zod';
import { prisma } from '@/infrastructure/db/prisma';
import { auditService, type AuditService } from '@/modules/audit/audit.service';
import { canAccessBranchForRole } from '@/modules/auth/branch-scope';
import { assertCanGenerateAdvancePdf, assertCanViewAdvance } from '@/modules/auth/rbac';
import type { AuthenticatedViewer } from '@/modules/auth/types';
import { AppError, ERROR_CODES, P2_ERROR_CODES } from '@/shared/contracts/errors';
import { assertFeatureEnabled } from '@/shared/contracts/feature-flags';
import {
  toAdvanceDocumentRegistryDto,
  type AdvanceDocumentRegistryDto,
  type AdvanceDocumentSource,
} from '@/shared/dto/advance-dto';
import {
  GenerateAdvanceDocumentInputSchema,
  type GenerateAdvanceDocumentInput,
} from '@/shared/validation/p2-advance-schemas';
import {
  formatAdvancePdfDocumentNumber,
  renderAdvancePdfPair,
  type RenderAdvancePdfInput,
} from './advance-pdf-renderer';
import {
  stampVoidedWatermark,
  type RenderedPdfPair,
  type VoidedWatermarkOptions,
} from './pdf-renderer';

const PositiveRevisionStringSchema = z
  .string()
  .regex(/^[1-9]\d{0,8}$/, 'Revizia trebuie să fie un întreg strict pozitiv.');

export const DownloadAdvanceDocumentQuerySchema = z
  .object({
    variant: z.enum(['full', 'redacted']).optional().default('redacted'),
    revision: PositiveRevisionStringSchema.optional(),
  })
  .strict();

export interface DownloadAdvanceDocumentQuery {
  readonly variant: 'full' | 'redacted';
  readonly revision?: number;
}

export interface GenerateAdvanceDocumentResult {
  readonly document: AdvanceDocumentRegistryDto;
  readonly created: boolean;
}

export interface DownloadedAdvancePdfResult {
  readonly bytes: Uint8Array;
  readonly filename: string;
  readonly contentType: 'application/pdf';
  readonly documentNumber: string;
  readonly revision: number;
  readonly kind: AdvanceDocumentKind;
  readonly lifecycleStatus: DocumentLifecycleStatus;
  readonly variant: 'full' | 'redacted';
  readonly sha256: string;
}

export interface AdvancePdfDocumentServiceDeps {
  readonly db?: PrismaClient;
  readonly audit?: AuditService;
  readonly renderPair?: (input: RenderAdvancePdfInput) => Promise<RenderedPdfPair>;
  readonly stampVoided?: (
    archivedPdfBytes: Uint8Array,
    options: VoidedWatermarkOptions
  ) => Promise<Uint8Array>;
  readonly now?: () => Date;
}

const REVISION_METADATA_SELECT = {
  id: true,
  revision: true,
  advanceRowVersionAtGeneration: true,
  templateVersion: true,
  generatedById: true,
  generatedAt: true,
  fullSha256: true,
  redactedSha256: true,
} as const;

export function parseGenerateAdvanceDocumentInput(raw: unknown): GenerateAdvanceDocumentInput {
  const parsed = GenerateAdvanceDocumentInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Date invalide pentru generarea documentului PDF de avans.',
      { issues: parsed.error.issues }
    );
  }
  return parsed.data;
}

export function parseDownloadAdvanceDocumentQuery(
  searchParams: URLSearchParams
): DownloadAdvanceDocumentQuery {
  const raw: Record<string, string> = {};
  for (const [key, value] of searchParams.entries()) {
    if (Object.prototype.hasOwnProperty.call(raw, key)) {
      throw new AppError(
        400,
        ERROR_CODES.INVALID_QUERY,
        `Parametrul query "${key}" nu poate fi duplicat.`
      );
    }
    raw[key] = value;
  }

  const parsed = DownloadAdvanceDocumentQuerySchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(
      400,
      ERROR_CODES.INVALID_QUERY,
      'Parametri query invalizi pentru descărcarea PDF-ului de avans.',
      { issues: parsed.error.issues }
    );
  }

  return {
    variant: parsed.data.variant,
    ...(parsed.data.revision !== undefined ? { revision: Number(parsed.data.revision) } : {}),
  };
}

function assertAdvanceStateMatchesDocumentKind(
  kind: AdvanceDocumentKind,
  advance: {
    readonly status: AdvanceStatus;
    readonly issuedMinor: number | null;
    readonly hasSettledSettlement: boolean;
  }
): void {
  switch (kind) {
    case AdvanceDocumentKind.ADVANCE_REQUEST: {
      if (advance.status === AdvanceStatus.DRAFT || advance.status === AdvanceStatus.REJECTED) {
        throw new AppError(
          409,
          P2_ERROR_CODES.ADVANCE_INVALID_STATUS,
          'PDF-ul de cerere de avans poate fi generat doar după depunerea avansului (SUBMITTED, APPROVED, ISSUED sau SETTLED).'
        );
      }
      return;
    }
    case AdvanceDocumentKind.ADVANCE_ISSUANCE: {
      if (
        (advance.status !== AdvanceStatus.ISSUED && advance.status !== AdvanceStatus.SETTLED) ||
        advance.issuedMinor === null
      ) {
        throw new AppError(
          409,
          P2_ERROR_CODES.ADVANCE_NOT_ISSUED,
          'PDF-ul de confirmare a acordării poate fi generat doar pentru avansuri aflate în starea ISSUED sau SETTLED.'
        );
      }
      return;
    }
    case AdvanceDocumentKind.ADVANCE_SETTLEMENT: {
      if (advance.status !== AdvanceStatus.SETTLED || !advance.hasSettledSettlement) {
        throw new AppError(
          409,
          P2_ERROR_CODES.ADVANCE_INVALID_STATUS,
          'PDF-ul final de decontare a avansului poate fi generat doar după finalizarea reconcilierii (SETTLED).'
        );
      }
      return;
    }
  }
}

export class AdvancePdfDocumentService {
  private readonly db: PrismaClient;
  private readonly audit: AuditService;
  private readonly renderPair: (input: RenderAdvancePdfInput) => Promise<RenderedPdfPair>;
  private readonly stampVoided: (
    archivedPdfBytes: Uint8Array,
    options: VoidedWatermarkOptions
  ) => Promise<Uint8Array>;
  private readonly now: () => Date;

  constructor(deps: AdvancePdfDocumentServiceDeps = {}) {
    this.db = deps.db ?? prisma;
    this.audit = deps.audit ?? auditService;
    this.renderPair = deps.renderPair ?? renderAdvancePdfPair;
    this.stampVoided = deps.stampVoided ?? stampVoidedWatermark;
    this.now = deps.now ?? (() => new Date());
  }

  /**
   * Lists Advance PDF registry metadata (ZERO PDF bytes) for an authorized viewer.
   * Non-FINANCIAR viewers see ONLY `ACTIVE` entries (`E05`).
   */
  async listForAdvance(
    viewer: AuthenticatedViewer,
    advanceId: string
  ): Promise<AdvanceDocumentRegistryDto[]> {
    assertFeatureEnabled('ADVANCES_ENABLED');

    const advance = await this.db.advance.findUnique({
      where: { id: advanceId },
      select: {
        id: true,
        authorId: true,
        branch: true,
        status: true,
      },
    });

    if (!advance) {
      throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
    }

    assertCanViewAdvance(viewer, advance);

    const isScopedFinance = canAccessBranchForRole(viewer, Role.FINANCIAR, advance.branch);

    const docs = await this.db.advanceDocument.findMany({
      where: {
        advanceId,
        ...(!isScopedFinance ? { lifecycleStatus: DocumentLifecycleStatus.ACTIVE } : {}),
      },
      include: {
        revisions: {
          select: REVISION_METADATA_SELECT,
          orderBy: { revision: 'asc' },
        },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });

    return docs.map((doc) => toAdvanceDocumentRegistryDto(doc as AdvanceDocumentSource));
  }

  /**
   * Generates & archives an operational Advance PDF (`ADVANCE_REQUEST`, `ADVANCE_ISSUANCE`, or
   * `ADVANCE_SETTLEMENT`) in PostgreSQL `bytea`.
   *
   * Sequence allocation runs in PostgreSQL (`advance_document_number_seq`); PDF rendering runs
   * strictly OUTSIDE any database transaction (`AGENTS.md` §8.3); persistence + `AuditLog`
   * execute atomically inside one transaction with `Advance FOR UPDATE`.
   */
  async generateForAdvance(
    viewer: AuthenticatedViewer,
    advanceId: string,
    rawBody: unknown
  ): Promise<GenerateAdvanceDocumentResult> {
    assertFeatureEnabled('ADVANCES_ENABLED');
    const { kind } = parseGenerateAdvanceDocumentInput(rawBody);

    // 1. Pre-render read & strict RBAC / state verification
    const advance = await this.db.advance.findUnique({
      where: { id: advanceId },
      include: {
        author: { select: { id: true, name: true } },
        projectCatalog: { select: { code: true, name: true } },
        approvedBy: { select: { id: true, name: true } },
        issuedBy: { select: { id: true, name: true } },
        deadlineExtensions: {
          include: { actor: { select: { id: true, name: true } } },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
        financialMovements: {
          include: { confirmedBy: { select: { id: true, name: true } } },
          orderBy: [{ transactionDate: 'asc' }, { recordedAt: 'asc' }, { id: 'asc' }],
        },
        settlements: {
          where: { unlinkedAt: null },
          include: {
            reconciliationConfirmedBy: { select: { id: true, name: true } },
            expense: { select: { id: true, iban: true } },
          },
          orderBy: { linkedAt: 'desc' },
          take: 1,
        },
      },
    });

    if (!advance) {
      throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
    }

    assertCanGenerateAdvancePdf(viewer, advance);

    const activeSettlement = advance.settlements[0] ?? null;
    assertAdvanceStateMatchesDocumentKind(kind, {
      status: advance.status,
      issuedMinor: advance.issuedMinor,
      hasSettledSettlement: Boolean(activeSettlement?.settledAt),
    });

    const preActiveDoc = await this.db.advanceDocument.findFirst({
      where: {
        advanceId,
        kind,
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

    const latestPreRevision = preActiveDoc?.revisions[preActiveDoc.revisions.length - 1];
    if (
      preActiveDoc &&
      latestPreRevision &&
      latestPreRevision.advanceRowVersionAtGeneration === advance.version
    ) {
      return {
        document: toAdvanceDocumentRegistryDto(preActiveDoc as AdvanceDocumentSource),
        created: false,
      };
    }

    const generatedAt = this.now();
    const existingDocumentId = preActiveDoc ? preActiveDoc.id : null;
    const nextRevision = latestPreRevision ? latestPreRevision.revision + 1 : 1;

    // 2. Allocate monotonic ADV-YYYY-NNNNNN number from PostgreSQL sequence before rendering
    let documentNumber: string;
    if (preActiveDoc) {
      documentNumber = preActiveDoc.documentNumber;
    } else {
      const seqVal = await this.db.$transaction(async (tx) => {
        const seqRows = await tx.$queryRaw<Array<{ nextval: bigint }>>`
          SELECT nextval('advance_document_number_seq')
        `;
        return seqRows[0]?.nextval;
      });
      if (seqVal === undefined || seqVal === null) {
        throw new AppError(
          500,
          ERROR_CODES.INTERNAL_ERROR,
          'Nu s-a putut aloca numărul unic pentru documentul de avans.'
        );
      }
      documentNumber = formatAdvancePdfDocumentNumber(seqVal, generatedAt);
    }

    // 3. Render both full and redacted PDFs in memory strictly OUTSIDE any DB transaction (AGENTS.md §8.3)
    const rendered = await this.renderPair({
      advanceId: advance.id,
      documentNumber,
      revision: nextRevision,
      kind,
      advanceRowVersion: advance.version,
      branch: advance.branch,
      project: advance.project,
      projectName: advance.projectCatalog?.name ?? null,
      authorId: advance.authorId,
      authorName: advance.author.name,
      beneficiaryIban: activeSettlement?.expense?.iban ?? null,
      purpose: advance.purpose,
      status: advance.status,
      requestedMinor: advance.requestedMinor,
      issuedMinor: advance.issuedMinor,
      submittedAt: advance.submittedAt,
      approvedAt: advance.approvedAt,
      approvedByName: advance.approvedBy?.name ?? null,
      issuedAt: advance.issuedAt,
      issuedByName: advance.issuedBy?.name ?? null,
      issuedTransactionDate: advance.issuedTransactionDate,
      issuedReference: advance.issuedReference,
      settlementDueDate: advance.settlementDueDate,
      settledAt: advance.settledAt,
      budgetOverspendJustification: advance.budgetOverspendJustification,
      settlement: activeSettlement
        ? {
            id: activeSettlement.id,
            expenseId: activeSettlement.expenseId,
            mode: activeSettlement.mode,
            issuedMinor: activeSettlement.issuedMinor,
            justifiedMinor: activeSettlement.justifiedMinor,
            dueToVolunteerMinor: activeSettlement.dueToVolunteerMinor,
            dueToOrganizationMinor: activeSettlement.dueToOrganizationMinor,
            settledAt: activeSettlement.settledAt,
            returnRecordedAt: activeSettlement.returnRecordedAt,
            reconciliationTransactionDate: activeSettlement.reconciliationTransactionDate,
            reconciliationReference: activeSettlement.reconciliationReference,
            reconciliationNote: activeSettlement.reconciliationNote,
            confirmedByName: activeSettlement.reconciliationConfirmedBy?.name ?? null,
          }
        : null,
      deadlineExtensions: advance.deadlineExtensions.map((ext) => ({
        previousDueDate: ext.previousDueDate,
        newDueDate: ext.newDueDate,
        reason: ext.reason,
        actorName: ext.actor.name,
        createdAt: ext.createdAt,
      })),
      financialMovements: advance.financialMovements.map((mov) => ({
        movementType: mov.movementType,
        amountMinor: mov.amountMinor,
        transactionDate: mov.transactionDate,
        reference: mov.reference,
        confirmedByName: mov.confirmedBy.name,
      })),
      generatedAt,
      generatedByName: viewer.name,
    });

    // 4. Atomic persistence of AdvanceDocument + AdvanceDocumentRevision + AuditLog
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Advance" WHERE "id" = ${advanceId} FOR UPDATE`;

      const lockedAdvance = await tx.advance.findUnique({
        where: { id: advanceId },
        select: {
          id: true,
          authorId: true,
          branch: true,
          status: true,
          version: true,
          issuedMinor: true,
        },
      });

      if (!lockedAdvance) {
        throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
      }

      assertCanGenerateAdvancePdf(viewer, lockedAdvance);

      if (
        lockedAdvance.version !== advance.version ||
        lockedAdvance.status !== advance.status ||
        lockedAdvance.issuedMinor !== advance.issuedMinor
      ) {
        throw new AppError(
          409,
          ERROR_CODES.CONFLICT,
          'Avansul a fost modificat concurent în timpul generării PDF. Reîncarcă datele.'
        );
      }

      const lockedActiveDoc = await tx.advanceDocument.findFirst({
        where: {
          advanceId,
          kind,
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

      let savedDoc: AdvanceDocumentSource;

      if (existingDocumentId === null) {
        if (lockedActiveDoc) {
          const lockedLatest = lockedActiveDoc.revisions[lockedActiveDoc.revisions.length - 1];
          if (
            lockedLatest &&
            lockedLatest.advanceRowVersionAtGeneration === lockedAdvance.version
          ) {
            return {
              document: toAdvanceDocumentRegistryDto(lockedActiveDoc as AdvanceDocumentSource),
              created: false,
            };
          }
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Registrul de documente al avansului s-a modificat concurent. Reîncarcă datele.'
          );
        }

        savedDoc = (await tx.advanceDocument.create({
          data: {
            advanceId,
            kind,
            documentNumber,
            lifecycleStatus: DocumentLifecycleStatus.ACTIVE,
            revisions: {
              create: {
                revision: nextRevision,
                advanceRowVersionAtGeneration: lockedAdvance.version,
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
        })) as AdvanceDocumentSource;
      } else {
        if (!lockedActiveDoc || lockedActiveDoc.id !== existingDocumentId) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Documentul activ al avansului s-a modificat concurent. Reîncarcă datele.'
          );
        }

        const lockedLatest = lockedActiveDoc.revisions[lockedActiveDoc.revisions.length - 1];
        if (lockedLatest && lockedLatest.advanceRowVersionAtGeneration === lockedAdvance.version) {
          return {
            document: toAdvanceDocumentRegistryDto(lockedActiveDoc as AdvanceDocumentSource),
            created: false,
          };
        }

        const expectedNextRev = (lockedLatest?.revision ?? 0) + 1;
        if (expectedNextRev !== nextRevision) {
          throw new AppError(
            409,
            ERROR_CODES.CONFLICT,
            'Numărul de revizie al documentului s-a modificat concurent. Reîncarcă datele.'
          );
        }

        await tx.advanceDocumentRevision.create({
          data: {
            advanceDocumentId: lockedActiveDoc.id,
            revision: nextRevision,
            advanceRowVersionAtGeneration: lockedAdvance.version,
            templateVersion: rendered.templateVersion,
            generatedById: viewer.id,
            generatedAt,
            fullPdfBytes: new Uint8Array(rendered.fullPdfBytes),
            redactedPdfBytes: new Uint8Array(rendered.redactedPdfBytes),
            fullSha256: rendered.fullSha256,
            redactedSha256: rendered.redactedSha256,
          },
        });

        savedDoc = (await tx.advanceDocument.findUniqueOrThrow({
          where: { id: lockedActiveDoc.id },
          include: {
            revisions: {
              select: REVISION_METADATA_SELECT,
              orderBy: { revision: 'asc' },
            },
          },
        })) as AdvanceDocumentSource;
      }

      await this.audit.log(tx, {
        actorId: viewer.id,
        action: 'advance.document_generated',
        entity: 'AdvanceDocument',
        entityId: savedDoc.id,
        details: {
          advanceId,
          kind,
          documentNumber: savedDoc.documentNumber,
          revision: nextRevision,
          advanceRowVersionAtGeneration: lockedAdvance.version,
          templateVersion: rendered.templateVersion,
          fullSha256: rendered.fullSha256,
          redactedSha256: rendered.redactedSha256,
        },
      });

      return {
        document: toAdvanceDocumentRegistryDto(savedDoc),
        created: true,
      };
    });
  }

  /**
   * Streams archived PDF bytes directly from PostgreSQL `bytea` without regenerating or renumbering.
   * Enforces `FINANCIAR`-only access for `variant=full` (`AC-4`) and `VOIDED` archives.
   */
  async downloadById(
    viewer: AuthenticatedViewer,
    documentId: string,
    query: DownloadAdvanceDocumentQuery
  ): Promise<DownloadedAdvancePdfResult> {
    assertFeatureEnabled('ADVANCES_ENABLED');

    const doc = await this.db.advanceDocument.findUnique({
      where: { id: documentId },
      include: {
        advance: {
          select: {
            id: true,
            authorId: true,
            branch: true,
            status: true,
          },
        },
        revisions: {
          select: {
            id: true,
            revision: true,
            fullSha256: true,
            redactedSha256: true,
          },
          orderBy: { revision: 'asc' },
        },
      },
    });

    if (!doc) {
      throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
    }

    assertCanViewAdvance(viewer, doc.advance);

    const isScopedFinance = canAccessBranchForRole(viewer, Role.FINANCIAR, doc.advance.branch);

    if (doc.lifecycleStatus === DocumentLifecycleStatus.VOIDED && !isScopedFinance) {
      throw new AppError(
        403,
        ERROR_CODES.FORBIDDEN,
        'Documentul anulat (VOIDED) este accesibil exclusiv rolului FINANCIAR autorizat.'
      );
    }

    if (query.variant === 'full' && !isScopedFinance) {
      throw new AppError(
        403,
        ERROR_CODES.FORBIDDEN,
        'Varianta completă a PDF-ului de avans este permisă exclusiv rolului FINANCIAR în scope.'
      );
    }

    const selectedRevision =
      query.revision !== undefined
        ? doc.revisions.find((r) => r.revision === query.revision)
        : doc.revisions[doc.revisions.length - 1];

    if (!selectedRevision) {
      throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Revizia solicitată nu există.');
    }

    const byteRow =
      query.variant === 'full'
        ? await this.db.advanceDocumentRevision.findUnique({
            where: { id: selectedRevision.id },
            select: { fullPdfBytes: true },
          })
        : await this.db.advanceDocumentRevision.findUnique({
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
      kind: doc.kind,
      lifecycleStatus: doc.lifecycleStatus,
      variant: query.variant,
      sha256:
        query.variant === 'full' ? selectedRevision.fullSha256 : selectedRevision.redactedSha256,
    };
  }
}

export const advancePdfDocumentService = new AdvancePdfDocumentService();
