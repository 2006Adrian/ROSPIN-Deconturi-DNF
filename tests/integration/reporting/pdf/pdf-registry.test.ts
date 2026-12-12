import { createHash, randomUUID } from 'node:crypto';
import {
  AttachmentClassificationSource,
  AttachmentSensitivityStatus,
  Branch,
  DocumentGenerationStatus,
  DocumentLifecycleStatus,
  DocumentRevisionKind,
  DocumentType,
  ExpenseStatus,
  PrismaClient,
} from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GET as getDocumentDownload } from '@/app/api/documents/[id]/route';
import {
  GET as getExpenseDocuments,
  POST as postGenerateDocument,
} from '@/app/api/expenses/[id]/documents/route';
import { POST as postApprove } from '@/app/api/expenses/[id]/approve/route';
import { POST as postPay } from '@/app/api/expenses/[id]/pay/route';
import { POST as postReject } from '@/app/api/expenses/[id]/reject/route';
import { POST as postSubmit } from '@/app/api/expenses/[id]/submit/route';
import { POST as postVerify } from '@/app/api/expenses/[id]/verify/route';
import type { AuditService } from '@/modules/audit/audit.service';
import { loadViewerById } from '@/modules/auth/session';
import {
  PdfDocumentService,
  renderExpensePdfPair,
  type ExpenseDocumentRegistryDto,
} from '@/modules/reporting/pdf';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import { SEED_IDS, runSeed } from '../../../../prisma/seed';
import { extractPdfText } from '../../../unit/reporting/pdf/pdf-text-extract';
import { loginAs } from '../../expenses/helpers';

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL?.trim());
const describePg = hasDatabaseUrl ? describe : describe.skip;

const DEMO_IBAN = 'RO49TEST0000000000009876';
const MASKED_DEMO_IBAN = 'RO49 **** 9876';

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

describePg(
  'G0-06 Numbered PDF Documents, Registry, Revisions, VOIDED & Romanian Fonts Integration (real PostgreSQL)',
  () => {
    const client = new PrismaClient();
    const createdExpenseIds: string[] = [];

    async function createReadyExpense(
      options: {
        authorId?: string;
        branch?: Branch;
        status?: ExpenseStatus;
        iban?: string;
        sensitivityStatus?: AttachmentSensitivityStatus;
        redactedStorageKey?: string | null;
        redactionVerifiedAt?: Date | null;
      } = {}
    ) {
      const expenseId = `exp-pdf-${randomUUID()}`;
      const line1Id = `line-pdf-${randomUUID()}`;
      const line2Id = `line-pdf-${randomUUID()}`;
      const status = options.status ?? ExpenseStatus.DRAFT;

      const created = await client.expense.create({
        data: {
          id: expenseId,
          authorId: options.authorId ?? SEED_IDS.users.voluntarCluj,
          project: 'ROSDC',
          branch: options.branch ?? Branch.CLUJ_NAPOCA,
          status,
          iban: options.iban ?? DEMO_IBAN,
          totalMinor: 15000,
          version: 1,
          expenseContentVersion: 1,
          submittedAt: status === ExpenseStatus.DRAFT ? null : new Date('2026-12-11T09:00:00.000Z'),
          approvedAt:
            status === ExpenseStatus.APPROVED ||
            status === ExpenseStatus.VERIFIED ||
            status === ExpenseStatus.PAID
              ? new Date('2026-12-11T10:00:00.000Z')
              : null,
          verifiedAt:
            status === ExpenseStatus.VERIFIED || status === ExpenseStatus.PAID
              ? new Date('2026-12-11T11:00:00.000Z')
              : null,
          paidAt: status === ExpenseStatus.PAID ? new Date('2026-12-11T12:00:00.000Z') : null,
          lines: {
            create: [
              {
                id: line1Id,
                date: new Date(Date.UTC(2026, 11, 10)),
                supplier: 'Papetărie Științifică SRL — Iași',
                documentType: DocumentType.FISCAL_RECEIPT,
                documentNumber: `BF-${randomUUID().slice(0, 6)}`,
                amountMinor: 4550,
                attachments: {
                  create: {
                    id: `att-pdf-${randomUUID()}`,
                    storageKey: `test-pdf-${randomUUID()}.png`,
                    originalName: 'bon-1.png',
                    mimeType: 'image/png',
                    sizeBytes: 1024,
                    sensitivityStatus:
                      options.sensitivityStatus ?? AttachmentSensitivityStatus.STANDARD,
                    classificationSource: AttachmentClassificationSource.UPLOADER_ATTESTATION,
                    redactedStorageKey: options.redactedStorageKey ?? null,
                    redactionVerifiedAt: options.redactionVerifiedAt ?? null,
                  },
                },
              },
              {
                id: line2Id,
                date: new Date(Date.UTC(2026, 11, 10)),
                supplier: 'Țintă Transport Împăratul SA',
                documentType: DocumentType.INVOICE,
                documentNumber: `FAC-${randomUUID().slice(0, 6)}`,
                amountMinor: 10450,
                attachments: {
                  create: {
                    id: `att-pdf-${randomUUID()}`,
                    storageKey: `test-pdf-${randomUUID()}.pdf`,
                    originalName: 'factura-2.pdf',
                    mimeType: 'application/pdf',
                    sizeBytes: 2048,
                    sensitivityStatus: AttachmentSensitivityStatus.STANDARD,
                    classificationSource: AttachmentClassificationSource.UPLOADER_ATTESTATION,
                  },
                },
              },
            ],
          },
        },
      });
      createdExpenseIds.push(created.id);
      return created;
    }

    async function advanceDraftToVerified(expenseId: string): Promise<number> {
      const vol = await loginAs(SEED_IDS.users.voluntarCluj);
      const coord = await loginAs(SEED_IDS.users.coordinatorCluj);
      const fin = await loginAs(SEED_IDS.users.financiarCluj);

      const s = await postSubmit(
        new Request(`http://localhost:3000/api/expenses/${expenseId}/submit`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: 1 }),
        }),
        { params: Promise.resolve({ id: expenseId }) }
      );
      expect(s.status).toBe(200);

      const a = await postApprove(
        new Request(`http://localhost:3000/api/expenses/${expenseId}/approve`, {
          method: 'POST',
          headers: coord.jsonHeaders(),
          body: JSON.stringify({ version: 2 }),
        }),
        { params: Promise.resolve({ id: expenseId }) }
      );
      expect(a.status).toBe(200);

      const v = await postVerify(
        new Request(`http://localhost:3000/api/expenses/${expenseId}/verify`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: 3 }),
        }),
        { params: Promise.resolve({ id: expenseId }) }
      );
      expect(v.status).toBe(200);
      return 4;
    }

    beforeAll(async () => {
      const existingFin = await client.user.findUnique({
        where: { id: SEED_IDS.users.financiarCluj },
        select: { id: true },
      });
      if (!existingFin) {
        await runSeed(client);
      }
    });

    afterAll(async () => {
      if (createdExpenseIds.length > 0) {
        const docs = await client.expenseDocument.findMany({
          where: { expenseId: { in: createdExpenseIds } },
          select: { id: true },
        });
        const docIds = docs.map((d) => d.id);

        if (docIds.length > 0) {
          await client.auditLog.deleteMany({
            where: { entity: 'ExpenseDocument', entityId: { in: docIds } },
          });
          await client.expenseDocumentRevision.deleteMany({
            where: { expenseDocumentId: { in: docIds } },
          });
          await client.expenseDocument.deleteMany({
            where: { id: { in: docIds } },
          });
        }

        await client.auditLog.deleteMany({
          where: { entity: 'Expense', entityId: { in: createdExpenseIds } },
        });
        await client.expense.deleteMany({
          where: { id: { in: createdExpenseIds } },
        });
      }
      await client.$disconnect();
    });

    it('generates PRE_PAYMENT (rev 1) in VERIFIED, FINAL (rev 2) in PAID sharing documentNumber, and direct FINAL (rev 1) in PAID', async () => {
      const fin = await loginAs(SEED_IDS.users.financiarCluj);
      const expense = await createReadyExpense();
      const verifiedVersion = await advanceDraftToVerified(expense.id);

      // 1. Generate PRE_PAYMENT in VERIFIED -> rev 1
      const genPreRes = await postGenerateDocument(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/documents`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: verifiedVersion }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(genPreRes.status).toBe(201);
      expect(genPreRes.headers.get('cache-control')).toContain('no-store');

      const genPreBody = (await genPreRes.json()) as { document: ExpenseDocumentRegistryDto };
      const preDoc = genPreBody.document;
      expect(preDoc.expenseId).toBe(expense.id);
      expect(preDoc.documentNumber).toMatch(/^DEC-\d{4}-\d{6,}$/);
      expect(preDoc.lifecycleStatus).toBe(DocumentLifecycleStatus.ACTIVE);
      expect(preDoc.revisions).toHaveLength(1);
      expect(preDoc.revisions[0]?.revision).toBe(1);
      expect(preDoc.revisions[0]?.kind).toBe(DocumentRevisionKind.PRE_PAYMENT);
      expect(preDoc.revisions[0]?.statusAtGeneration).toBe(DocumentGenerationStatus.VERIFIED);

      // Verify Expense.version was NOT bumped by PDF generation
      const expenseAfterPre = await client.expense.findUniqueOrThrow({
        where: { id: expense.id },
      });
      expect(expenseAfterPre.version).toBe(verifiedVersion);

      // 2. Mark PAID
      const payRes = await postPay(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/pay`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: verifiedVersion }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(payRes.status).toBe(200);
      const paidVersion = verifiedVersion + 1;

      // 3. Before FINAL is generated, current/final requests MUST return 409 FINAL_DOCUMENT_NOT_GENERATED
      const currentDocRes = await getDocumentDownload(
        new Request(`http://localhost:3000/api/documents/${preDoc.id}?variant=full&current=true`, {
          headers: { cookie: fin.cookie },
        }),
        { params: Promise.resolve({ id: preDoc.id }) }
      );
      expect(currentDocRes.status).toBe(409);
      expect(((await currentDocRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.FINAL_DOCUMENT_NOT_GENERATED
      );

      const omittedRevRes = await getDocumentDownload(
        new Request(`http://localhost:3000/api/documents/${preDoc.id}?variant=full`, {
          headers: { cookie: fin.cookie },
        }),
        { params: Promise.resolve({ id: preDoc.id }) }
      );
      expect(omittedRevRes.status).toBe(409);
      expect(((await omittedRevRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.FINAL_DOCUMENT_NOT_GENERATED
      );

      const listCurrentRes = await getExpenseDocuments(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/documents?current=true`, {
          headers: { cookie: fin.cookie },
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(listCurrentRes.status).toBe(409);
      expect(((await listCurrentRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.FINAL_DOCUMENT_NOT_GENERATED
      );

      // Archived PRE_PAYMENT rev 1 remains accessible explicitly by ?revision=1
      const archivedPreRes = await getDocumentDownload(
        new Request(`http://localhost:3000/api/documents/${preDoc.id}?variant=full&revision=1`, {
          headers: { cookie: fin.cookie },
        }),
        { params: Promise.resolve({ id: preDoc.id }) }
      );
      expect(archivedPreRes.status).toBe(200);
      const archivedPreBytes = new Uint8Array(await archivedPreRes.arrayBuffer());

      // 4. Generate FINAL in PAID -> rev 2 sharing the SAME documentNumber and id
      const genFinalRes = await postGenerateDocument(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/documents`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: paidVersion }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(genFinalRes.status).toBe(201);
      const finalDoc = ((await genFinalRes.json()) as { document: ExpenseDocumentRegistryDto })
        .document;
      expect(finalDoc.id).toBe(preDoc.id);
      expect(finalDoc.documentNumber).toBe(preDoc.documentNumber);
      expect(finalDoc.revisions).toHaveLength(2);
      expect(finalDoc.revisions[0]?.kind).toBe(DocumentRevisionKind.PRE_PAYMENT);
      expect(finalDoc.revisions[1]?.revision).toBe(2);
      expect(finalDoc.revisions[1]?.kind).toBe(DocumentRevisionKind.FINAL);
      expect(finalDoc.revisions[1]?.statusAtGeneration).toBe(DocumentGenerationStatus.PAID);

      // Re-downloading returns exact byte-for-byte stored artifact & identical SHA-256 without renumbering
      const rev1RedownloadRes = await getDocumentDownload(
        new Request(`http://localhost:3000/api/documents/${preDoc.id}?variant=full&revision=1`, {
          headers: { cookie: fin.cookie },
        }),
        { params: Promise.resolve({ id: preDoc.id }) }
      );
      expect(rev1RedownloadRes.status).toBe(200);
      expect(rev1RedownloadRes.headers.get('cache-control')).toContain('no-store');
      const rev1RedownloadBytes = new Uint8Array(await rev1RedownloadRes.arrayBuffer());
      expect(rev1RedownloadBytes).toEqual(archivedPreBytes);
      expect(sha256Hex(rev1RedownloadBytes)).toBe(sha256Hex(archivedPreBytes));

      const currentFinalRes = await getDocumentDownload(
        new Request(`http://localhost:3000/api/documents/${preDoc.id}?variant=full&current=true`, {
          headers: { cookie: fin.cookie },
        }),
        { params: Promise.resolve({ id: preDoc.id }) }
      );
      expect(currentFinalRes.status).toBe(200);
      expect(currentFinalRes.headers.get('x-document-revision')).toBe('2');
      expect(currentFinalRes.headers.get('x-document-kind')).toBe('FINAL');

      const dbRevs = await client.expenseDocumentRevision.findMany({
        where: { expenseDocumentId: preDoc.id },
        orderBy: { revision: 'asc' },
      });
      expect(dbRevs[0]?.fullSha256).toBe(sha256Hex(archivedPreBytes));
      expect(sha256Hex(new Uint8Array(await currentFinalRes.arrayBuffer()))).toBe(
        dbRevs[1]?.fullSha256
      );

      // Idempotent second POST at same PAID version does not create extra revision/audit/number
      const repeatGenRes = await postGenerateDocument(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/documents`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: paidVersion }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(repeatGenRes.status).toBe(200);
      const repeatDoc = ((await repeatGenRes.json()) as { document: ExpenseDocumentRegistryDto })
        .document;
      expect(repeatDoc.documentNumber).toBe(preDoc.documentNumber);
      expect(repeatDoc.revisions).toHaveLength(2);

      // 5. Direct generation in PAID without prior VERIFIED generation -> rev 1 FINAL with new number
      const directPaidExp = await createReadyExpense({ status: ExpenseStatus.PAID });
      const directPaidRes = await postGenerateDocument(
        new Request(`http://localhost:3000/api/expenses/${directPaidExp.id}/documents`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: 1 }),
        }),
        { params: Promise.resolve({ id: directPaidExp.id }) }
      );
      expect(directPaidRes.status).toBe(201);
      const directDoc = ((await directPaidRes.json()) as { document: ExpenseDocumentRegistryDto })
        .document;
      expect(directDoc.documentNumber).not.toBe(preDoc.documentNumber);
      expect(directDoc.revisions).toHaveLength(1);
      expect(directDoc.revisions[0]?.revision).toBe(1);
      expect(directDoc.revisions[0]?.kind).toBe(DocumentRevisionKind.FINAL);

      // 6. A PAID expense that never had ANY document must still return 409 (not 200 []) for current=true
      const paidWithoutDocs = await createReadyExpense({ status: ExpenseStatus.PAID });
      const paidWithoutDocsRes = await getExpenseDocuments(
        new Request(
          `http://localhost:3000/api/expenses/${paidWithoutDocs.id}/documents?current=true`,
          { headers: { cookie: fin.cookie } }
        ),
        { params: Promise.resolve({ id: paidWithoutDocs.id }) }
      );
      expect(paidWithoutDocsRes.status).toBe(409);
      expect(((await paidWithoutDocsRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.FINAL_DOCUMENT_NOT_GENERATED
      );

      // 7. `revision` + `current=true` is contradictory -> 400 INVALID_QUERY (never a misleading 409)
      const contradictoryQueryRes = await getDocumentDownload(
        new Request(
          `http://localhost:3000/api/documents/${preDoc.id}?variant=full&revision=1&current=true`,
          { headers: { cookie: fin.cookie } }
        ),
        { params: Promise.resolve({ id: preDoc.id }) }
      );
      expect(contradictoryQueryRes.status).toBe(400);
      expect(((await contradictoryQueryRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.INVALID_QUERY
      );

      // AuditLogs contain decont.pdf_generated and ZERO IBAN / PDF bytes
      const docAudits = await client.auditLog.findMany({
        where: { entity: 'ExpenseDocument', entityId: { in: [preDoc.id, directDoc.id] } },
      });
      expect(docAudits.map((a) => a.action)).toEqual([
        'decont.pdf_generated',
        'decont.pdf_generated',
        'decont.pdf_generated',
      ]);
      expect(JSON.stringify(docAudits)).not.toContain(DEMO_IBAN);
    });

    it('enforces AC-4 IBAN privacy, E12 diacritics extraction, E01 attachment gate, E08 CSRF, and E15 RBAC/scope', async () => {
      const volCluj = await loginAs(SEED_IDS.users.voluntarCluj);
      const coordCluj = await loginAs(SEED_IDS.users.coordinatorCluj);
      const coordBuc = await loginAs(SEED_IDS.users.coordinatorBucuresti);
      const finCluj = await loginAs(SEED_IDS.users.financiarCluj);
      const admin = await loginAs(SEED_IDS.users.admin);

      const exp = await createReadyExpense({ status: ExpenseStatus.VERIFIED });

      // Missing CSRF on POST -> 403 CSRF_INVALID (before RBAC)
      const noCsrfRes = await postGenerateDocument(
        new Request(`http://localhost:3000/api/expenses/${exp.id}/documents`, {
          method: 'POST',
          headers: volCluj.jsonHeaders(false),
          body: JSON.stringify({ version: 1 }),
        }),
        { params: Promise.resolve({ id: exp.id }) }
      );
      expect(noCsrfRes.status).toBe(403);
      expect(((await noCsrfRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.CSRF_INVALID
      );

      // Unauthenticated GET -> 401 UNAUTHENTICATED
      const unauthRes = await getExpenseDocuments(
        new Request(`http://localhost:3000/api/expenses/${exp.id}/documents`),
        { params: Promise.resolve({ id: exp.id }) }
      );
      expect(unauthRes.status).toBe(401);

      // Non-finance roles cannot generate PDF -> 403 FORBIDDEN (or 404 out-of-scope)
      for (const actor of [volCluj, coordCluj, admin]) {
        const res = await postGenerateDocument(
          new Request(`http://localhost:3000/api/expenses/${exp.id}/documents`, {
            method: 'POST',
            headers: actor.jsonHeaders(),
            body: JSON.stringify({ version: 1 }),
          }),
          { params: Promise.resolve({ id: exp.id }) }
        );
        expect(res.status).toBe(403);
        expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
          ERROR_CODES.FORBIDDEN
        );
      }

      // Cross-branch actor -> 404 RESOURCE_NOT_FOUND
      const crossBranchGen = await postGenerateDocument(
        new Request(`http://localhost:3000/api/expenses/${exp.id}/documents`, {
          method: 'POST',
          headers: coordBuc.jsonHeaders(),
          body: JSON.stringify({ version: 1 }),
        }),
        { params: Promise.resolve({ id: exp.id }) }
      );
      expect(crossBranchGen.status).toBe(404);

      // Scoped FINANCIAR generates PDF
      const genRes = await postGenerateDocument(
        new Request(`http://localhost:3000/api/expenses/${exp.id}/documents`, {
          method: 'POST',
          headers: finCluj.jsonHeaders(),
          body: JSON.stringify({ version: 1 }),
        }),
        { params: Promise.resolve({ id: exp.id }) }
      );
      expect(genRes.status).toBe(201);
      const doc = ((await genRes.json()) as { document: ExpenseDocumentRegistryDto }).document;

      // Full PDF allowed ONLY for scoped FINANCIAR; forbidden for author, coordinator, admin
      for (const actor of [volCluj, coordCluj, admin]) {
        const fullDenied = await getDocumentDownload(
          new Request(`http://localhost:3000/api/documents/${doc.id}?variant=full&revision=1`, {
            headers: { cookie: actor.cookie },
          }),
          { params: Promise.resolve({ id: doc.id }) }
        );
        expect(fullDenied.status).toBe(403);
      }

      // Out-of-scope actor cannot probe document existence -> 404
      const crossBranchDownload = await getDocumentDownload(
        new Request(`http://localhost:3000/api/documents/${doc.id}?variant=redacted&revision=1`, {
          headers: { cookie: coordBuc.cookie },
        }),
        { params: Promise.resolve({ id: doc.id }) }
      );
      expect(crossBranchDownload.status).toBe(404);

      // Author & Coordinator CAN download redacted PDF; extract text to verify E12 + AC-4
      const fullRes = await getDocumentDownload(
        new Request(`http://localhost:3000/api/documents/${doc.id}?variant=full&revision=1`, {
          headers: { cookie: finCluj.cookie },
        }),
        { params: Promise.resolve({ id: doc.id }) }
      );
      expect(fullRes.status).toBe(200);
      const fullBytes = new Uint8Array(await fullRes.arrayBuffer());
      const fullText = await extractPdfText(fullBytes);
      expect(fullText.text).toContain(DEMO_IBAN);

      const redactedRes = await getDocumentDownload(
        new Request(`http://localhost:3000/api/documents/${doc.id}?variant=redacted&revision=1`, {
          headers: { cookie: coordCluj.cookie },
        }),
        { params: Promise.resolve({ id: doc.id }) }
      );
      expect(redactedRes.status).toBe(200);
      expect(redactedRes.headers.get('cache-control')).toContain('no-store');
      const redactedBytes = new Uint8Array(await redactedRes.arrayBuffer());
      const redactedText = await extractPdfText(redactedBytes);

      for (const ch of ['ă', 'â', 'î', 'ș', 'ț', 'Ș', 'Ț']) {
        expect(redactedText.text).toContain(ch);
      }
      expect(redactedText.text).toContain(MASKED_DEMO_IBAN);
      expect(redactedText.text).not.toContain(DEMO_IBAN);
      expect(Buffer.from(redactedBytes).toString('latin1')).not.toContain(DEMO_IBAN);

      // E01 gate: if an attachment is RESTRICTED_SENSITIVE without verified redaction,
      // non-finance redacted PDF download returns 409 ATTACHMENT_REVIEW_REQUIRED
      const restrictedExp = await createReadyExpense({
        status: ExpenseStatus.VERIFIED,
        sensitivityStatus: AttachmentSensitivityStatus.RESTRICTED_SENSITIVE,
      });
      const restrictedGenRes = await postGenerateDocument(
        new Request(`http://localhost:3000/api/expenses/${restrictedExp.id}/documents`, {
          method: 'POST',
          headers: finCluj.jsonHeaders(),
          body: JSON.stringify({ version: 1 }),
        }),
        { params: Promise.resolve({ id: restrictedExp.id }) }
      );
      expect(restrictedGenRes.status).toBe(201);
      const restrictedDoc = (
        (await restrictedGenRes.json()) as { document: ExpenseDocumentRegistryDto }
      ).document;

      const blockedRedacted = await getDocumentDownload(
        new Request(
          `http://localhost:3000/api/documents/${restrictedDoc.id}?variant=redacted&revision=1`,
          { headers: { cookie: coordCluj.cookie } }
        ),
        { params: Promise.resolve({ id: restrictedDoc.id }) }
      );
      expect(blockedRedacted.status).toBe(409);
      expect(((await blockedRedacted.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.ATTACHMENT_REVIEW_REQUIRED
      );

      // Scoped FINANCIAR can still download when attachment is unredacted RESTRICTED_SENSITIVE
      const finDownload = await getDocumentDownload(
        new Request(
          `http://localhost:3000/api/documents/${restrictedDoc.id}?variant=full&revision=1`,
          { headers: { cookie: finCluj.cookie } }
        ),
        { params: Promise.resolve({ id: restrictedDoc.id }) }
      );
      expect(finDownload.status).toBe(200);

      // Once verified redaction is present on RESTRICTED_SENSITIVE, Coordinator CAN download ?variant=redacted
      const verifiedRedactedExp = await createReadyExpense({
        status: ExpenseStatus.VERIFIED,
        sensitivityStatus: AttachmentSensitivityStatus.RESTRICTED_SENSITIVE,
        redactedStorageKey: `redacted-pdf-${randomUUID()}.png`,
        redactionVerifiedAt: new Date('2026-12-11T10:30:00.000Z'),
      });
      const verifiedRedactedGen = await postGenerateDocument(
        new Request(`http://localhost:3000/api/expenses/${verifiedRedactedExp.id}/documents`, {
          method: 'POST',
          headers: finCluj.jsonHeaders(),
          body: JSON.stringify({ version: 1 }),
        }),
        { params: Promise.resolve({ id: verifiedRedactedExp.id }) }
      );
      expect(verifiedRedactedGen.status).toBe(201);
      const verifiedRedactedDoc = (
        (await verifiedRedactedGen.json()) as { document: ExpenseDocumentRegistryDto }
      ).document;

      const allowedRedactedAfterVerify = await getDocumentDownload(
        new Request(
          `http://localhost:3000/api/documents/${verifiedRedactedDoc.id}?variant=redacted&revision=1`,
          { headers: { cookie: coordCluj.cookie } }
        ),
        { params: Promise.resolve({ id: verifiedRedactedDoc.id }) }
      );
      expect(allowedRedactedAfterVerify.status).toBe(200);

      // Out-of-scope FINANCIAR (Cluj) accessing BUCURESTI expense/document -> 404 RESOURCE_NOT_FOUND
      const bucFinGlobal = await loginAs(SEED_IDS.users.financiarGlobal);
      const bucExp = await createReadyExpense({
        authorId: SEED_IDS.users.voluntarGlobal,
        branch: Branch.BUCURESTI,
        status: ExpenseStatus.VERIFIED,
      });
      const bucGen = await postGenerateDocument(
        new Request(`http://localhost:3000/api/expenses/${bucExp.id}/documents`, {
          method: 'POST',
          headers: bucFinGlobal.jsonHeaders(),
          body: JSON.stringify({ version: 1 }),
        }),
        { params: Promise.resolve({ id: bucExp.id }) }
      );
      expect(bucGen.status).toBe(201);
      const bucDoc = ((await bucGen.json()) as { document: ExpenseDocumentRegistryDto }).document;

      const outOfScopeFinGen = await postGenerateDocument(
        new Request(`http://localhost:3000/api/expenses/${bucExp.id}/documents`, {
          method: 'POST',
          headers: finCluj.jsonHeaders(),
          body: JSON.stringify({ version: 1 }),
        }),
        { params: Promise.resolve({ id: bucExp.id }) }
      );
      expect(outOfScopeFinGen.status).toBe(404);

      const outOfScopeFinDl = await getDocumentDownload(
        new Request(`http://localhost:3000/api/documents/${bucDoc.id}?variant=full&revision=1`, {
          headers: { cookie: finCluj.cookie },
        }),
        { params: Promise.resolve({ id: bucDoc.id }) }
      );
      expect(outOfScopeFinDl.status).toBe(404);

      // Disallowed Expense statuses -> 409 CONFLICT on POST generate
      for (const badStatus of [
        ExpenseStatus.DRAFT,
        ExpenseStatus.SUBMITTED,
        ExpenseStatus.APPROVED,
        ExpenseStatus.REJECTED,
      ]) {
        const badExp = await createReadyExpense({ status: badStatus });
        const badGen = await postGenerateDocument(
          new Request(`http://localhost:3000/api/expenses/${badExp.id}/documents`, {
            method: 'POST',
            headers: finCluj.jsonHeaders(),
            body: JSON.stringify({ version: 1 }),
          }),
          { params: Promise.resolve({ id: badExp.id }) }
        );
        expect(badGen.status).toBe(409);
        expect(((await badGen.json()) as { error: { code: string } }).error.code).toBe(
          ERROR_CODES.CONFLICT
        );
      }
    });

    it('handles VERIFIED -> REJECTED VOIDED lifecycle (bytes retained, watermarked FINANCIAR-only, new number on re-verify)', async () => {
      const vol = await loginAs(SEED_IDS.users.voluntarCluj);
      const coord = await loginAs(SEED_IDS.users.coordinatorCluj);
      const fin = await loginAs(SEED_IDS.users.financiarCluj);

      const exp = await createReadyExpense();
      const verifiedVersion = await advanceDraftToVerified(exp.id);

      // Generate first PDF (N1) in VERIFIED
      const gen1Res = await postGenerateDocument(
        new Request(`http://localhost:3000/api/expenses/${exp.id}/documents`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: verifiedVersion }),
        }),
        { params: Promise.resolve({ id: exp.id }) }
      );
      expect(gen1Res.status).toBe(201);
      const doc1 = ((await gen1Res.json()) as { document: ExpenseDocumentRegistryDto }).document;
      const rev1RowBeforeVoid = await client.expenseDocumentRevision.findFirstOrThrow({
        where: { expenseDocumentId: doc1.id, revision: 1 },
      });

      // Reject from VERIFIED -> marks doc1 VOIDED keeping bytes
      const rejectRes = await postReject(
        new Request(`http://localhost:3000/api/expenses/${exp.id}/reject`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: verifiedVersion, reason: 'Corectează bonul fiscal 1' }),
        }),
        { params: Promise.resolve({ id: exp.id }) }
      );
      expect(rejectRes.status).toBe(200);

      const rev1RowAfterVoid = await client.expenseDocumentRevision.findFirstOrThrow({
        where: { expenseDocumentId: doc1.id, revision: 1 },
      });
      expect(rev1RowAfterVoid.fullSha256).toBe(rev1RowBeforeVoid.fullSha256);
      expect(Buffer.from(rev1RowAfterVoid.fullPdfBytes)).toEqual(
        Buffer.from(rev1RowBeforeVoid.fullPdfBytes)
      );

      // Non-finance cannot see VOIDED in list or download VOIDED archive
      const coordListRes = await getExpenseDocuments(
        new Request(`http://localhost:3000/api/expenses/${exp.id}/documents`, {
          headers: { cookie: coord.cookie },
        }),
        { params: Promise.resolve({ id: exp.id }) }
      );
      expect(coordListRes.status).toBe(200);
      expect(
        ((await coordListRes.json()) as { documents: ExpenseDocumentRegistryDto[] }).documents
      ).toHaveLength(0);

      const volVoidedDenied = await getDocumentDownload(
        new Request(`http://localhost:3000/api/documents/${doc1.id}?variant=redacted&revision=1`, {
          headers: { cookie: vol.cookie },
        }),
        { params: Promise.resolve({ id: doc1.id }) }
      );
      expect(volVoidedDenied.status).toBe(403);

      // Finance cannot request VOIDED as current=true -> 409 CONFLICT
      const finVoidedCurrentDenied = await getDocumentDownload(
        new Request(`http://localhost:3000/api/documents/${doc1.id}?variant=full&current=true`, {
          headers: { cookie: fin.cookie },
        }),
        { params: Promise.resolve({ id: doc1.id }) }
      );
      expect(finVoidedCurrentDenied.status).toBe(409);

      // Finance CAN download VOIDED archive by revision and receives visible VOIDED watermark
      const finVoidedRes = await getDocumentDownload(
        new Request(`http://localhost:3000/api/documents/${doc1.id}?variant=full&revision=1`, {
          headers: { cookie: fin.cookie },
        }),
        { params: Promise.resolve({ id: doc1.id }) }
      );
      expect(finVoidedRes.status).toBe(200);
      expect(finVoidedRes.headers.get('x-document-lifecycle')).toBe('VOIDED');
      const voidedPdfText = await extractPdfText(new Uint8Array(await finVoidedRes.arrayBuffer()));
      expect(voidedPdfText.text).toContain('VOIDED');
      expect(voidedPdfText.text).toContain('DOCUMENT ANULAT');

      // Resubmit -> Approve -> Re-Verify -> Generate allocates NEW documentNumber (N2 !== N1)
      const resubmitRes = await postSubmit(
        new Request(`http://localhost:3000/api/expenses/${exp.id}/submit`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: verifiedVersion + 1 }),
        }),
        { params: Promise.resolve({ id: exp.id }) }
      );
      expect(resubmitRes.status).toBe(200);

      const reApproveRes = await postApprove(
        new Request(`http://localhost:3000/api/expenses/${exp.id}/approve`, {
          method: 'POST',
          headers: coord.jsonHeaders(),
          body: JSON.stringify({ version: verifiedVersion + 2 }),
        }),
        { params: Promise.resolve({ id: exp.id }) }
      );
      expect(reApproveRes.status).toBe(200);

      const reVerifyRes = await postVerify(
        new Request(`http://localhost:3000/api/expenses/${exp.id}/verify`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: verifiedVersion + 3 }),
        }),
        { params: Promise.resolve({ id: exp.id }) }
      );
      expect(reVerifyRes.status).toBe(200);

      const gen2Res = await postGenerateDocument(
        new Request(`http://localhost:3000/api/expenses/${exp.id}/documents`, {
          method: 'POST',
          headers: fin.jsonHeaders(),
          body: JSON.stringify({ version: verifiedVersion + 4 }),
        }),
        { params: Promise.resolve({ id: exp.id }) }
      );
      expect(gen2Res.status).toBe(201);
      const doc2 = ((await gen2Res.json()) as { document: ExpenseDocumentRegistryDto }).document;
      expect(doc2.id).not.toBe(doc1.id);
      expect(doc2.documentNumber).not.toBe(doc1.documentNumber);
      expect(doc2.lifecycleStatus).toBe(DocumentLifecycleStatus.ACTIVE);
      expect(doc2.expenseContentVersion).toBe(2);

      // Finance registry lists both VOIDED and new ACTIVE document; Coordinator sees ONLY new ACTIVE document
      const finAllList = await getExpenseDocuments(
        new Request(`http://localhost:3000/api/expenses/${exp.id}/documents`, {
          headers: { cookie: fin.cookie },
        }),
        { params: Promise.resolve({ id: exp.id }) }
      );
      const finDocs = ((await finAllList.json()) as { documents: ExpenseDocumentRegistryDto[] })
        .documents;
      expect(finDocs.map((d) => d.lifecycleStatus)).toEqual(['VOIDED', 'ACTIVE']);

      const coordActiveOnly = await getExpenseDocuments(
        new Request(`http://localhost:3000/api/expenses/${exp.id}/documents`, {
          headers: { cookie: coord.cookie },
        }),
        { params: Promise.resolve({ id: exp.id }) }
      );
      const coordDocs = (
        (await coordActiveOnly.json()) as { documents: ExpenseDocumentRegistryDto[] }
      ).documents;
      expect(coordDocs).toHaveLength(1);
      expect(coordDocs[0]?.id).toBe(doc2.id);
    });

    it('aborts with 409 leaving zero DB rows on version change during render, deduplicates concurrent POSTs, and rolls back on AuditLog failure (E14)', async () => {
      const finViewer = await loadViewerById(SEED_IDS.users.financiarCluj, client);
      expect(finViewer).not.toBeNull();

      // 1. Version change DURING in-memory PDF render -> 409 CONFLICT, ZERO DB rows created
      const expStaleDuringRender = await createReadyExpense({ status: ExpenseStatus.VERIFIED });
      const racingService = new PdfDocumentService({
        db: client,
        renderPair: async (input) => {
          // Simulate concurrent modification (e.g. pay or reject) while PDF renders in memory
          await client.expense.update({
            where: { id: expStaleDuringRender.id },
            data: { version: { increment: 1 }, status: ExpenseStatus.PAID },
          });
          return renderExpensePdfPair(input);
        },
      });

      await expect(
        racingService.generateForExpense(finViewer!, expStaleDuringRender.id, { version: 1 })
      ).rejects.toMatchObject({
        status: 409,
        code: ERROR_CODES.CONFLICT,
      } satisfies Partial<AppError>);

      const zeroDocs = await client.expenseDocument.findMany({
        where: { expenseId: expStaleDuringRender.id },
      });
      expect(zeroDocs).toHaveLength(0);

      // 2. Concurrent POST /documents calls produce strictly ONE ExpenseDocument, ONE revision, ONE AuditLog
      const fin = await loginAs(SEED_IDS.users.financiarCluj);
      const expConcurrent = await createReadyExpense({ status: ExpenseStatus.VERIFIED });

      const [resA, resB] = await Promise.all([
        postGenerateDocument(
          new Request(`http://localhost:3000/api/expenses/${expConcurrent.id}/documents`, {
            method: 'POST',
            headers: fin.jsonHeaders(),
            body: JSON.stringify({ version: 1 }),
          }),
          { params: Promise.resolve({ id: expConcurrent.id }) }
        ),
        postGenerateDocument(
          new Request(`http://localhost:3000/api/expenses/${expConcurrent.id}/documents`, {
            method: 'POST',
            headers: fin.jsonHeaders(),
            body: JSON.stringify({ version: 1 }),
          }),
          { params: Promise.resolve({ id: expConcurrent.id }) }
        ),
      ]);

      expect([resA.status, resB.status].sort((a, b) => a - b)).toEqual([200, 201]);
      const concurrentDocs = await client.expenseDocument.findMany({
        where: { expenseId: expConcurrent.id },
        include: { revisions: true },
      });
      expect(concurrentDocs).toHaveLength(1);
      expect(concurrentDocs[0]?.revisions).toHaveLength(1);

      const concurrentAudits = await client.auditLog.findMany({
        where: {
          entity: 'ExpenseDocument',
          entityId: concurrentDocs[0]!.id,
          action: 'decont.pdf_generated',
        },
      });
      expect(concurrentAudits).toHaveLength(1);

      // 3. AuditLog failure rolls back ExpenseDocument & ExpenseDocumentRevision completely
      const expRollback = await createReadyExpense({ status: ExpenseStatus.VERIFIED });
      const failingAudit: AuditService = {
        async log() {
          throw new Error('INJECTED_PDF_AUDIT_FAILURE');
        },
      };
      const faultyService = new PdfDocumentService({ db: client, audit: failingAudit });

      await expect(
        faultyService.generateForExpense(finViewer!, expRollback.id, { version: 1 })
      ).rejects.toThrow('INJECTED_PDF_AUDIT_FAILURE');

      const rolledBackDocs = await client.expenseDocument.findMany({
        where: { expenseId: expRollback.id },
        include: { revisions: true },
      });
      expect(rolledBackDocs).toHaveLength(0);
    });

    it('persists v1-rospin-hackathon PDF with legal identity, additive form/currency fields, and preserves historical v0 revisions immutably (E05, BP-01, BP-06)', async () => {
      const finCluj = await loginAs(SEED_IDS.users.financiarCluj);
      const coordCluj = await loginAs(SEED_IDS.users.coordinatorCluj);

      const expenseId = `exp-pdf-g1-${randomUUID()}`;
      await client.expense.create({
        data: {
          id: expenseId,
          authorId: SEED_IDS.users.voluntarCluj,
          project: 'ROSPIN_SAT_1',
          branch: Branch.CLUJ_NAPOCA,
          status: ExpenseStatus.VERIFIED,
          iban: DEMO_IBAN,
          totalMinor: 59750,
          version: 1,
          expenseContentVersion: 1,
          submittedAt: new Date('2026-12-10T09:00:00.000Z'),
          approvedAt: new Date('2026-12-10T10:00:00.000Z'),
          verifiedAt: new Date('2026-12-10T11:00:00.000Z'),
          lines: {
            create: [
              {
                id: `line-pdf-g1-${randomUUID()}`,
                date: new Date(Date.UTC(2026, 11, 10)),
                supplier: 'ESA Store GmbH',
                supplierCui: 'DE123456789',
                description: 'Senzori telemetrie ROSPIN-SAT-1 — București',
                documentType: DocumentType.INVOICE,
                documentNumber: `INV-${randomUUID().slice(0, 6)}`,
                amountMinor: 49750,
                originalCurrency: 'EUR',
                originalAmountMinor: 10000,
                exchangeRateMicros: 4_975_000,
                exchangeRateDate: new Date(Date.UTC(2026, 11, 10)),
                exchangeRateSource: 'BNR',
                attachments: {
                  create: {
                    id: `att-pdf-g1-${randomUUID()}`,
                    storageKey: `test-pdf-g1-${randomUUID()}.pdf`,
                    originalName: 'esa-invoice.pdf',
                    mimeType: 'application/pdf',
                    sizeBytes: 1024,
                    sensitivityStatus: AttachmentSensitivityStatus.STANDARD,
                    classificationSource: AttachmentClassificationSource.UPLOADER_ATTESTATION,
                  },
                },
              },
              {
                id: `line-pdf-g1-${randomUUID()}`,
                date: new Date(Date.UTC(2026, 11, 11)),
                supplier: 'Papetărie Științifică SRL',
                supplierCui: 'RO12345678',
                description: 'Dosare și etichete arhivă',
                documentType: DocumentType.FISCAL_RECEIPT,
                documentNumber: `BF-${randomUUID().slice(0, 6)}`,
                amountMinor: 10000,
                attachments: {
                  create: {
                    id: `att-pdf-g1-${randomUUID()}`,
                    storageKey: `test-pdf-g1-${randomUUID()}.png`,
                    originalName: 'bon-arhiva.png',
                    mimeType: 'image/png',
                    sizeBytes: 512,
                    sensitivityStatus: AttachmentSensitivityStatus.STANDARD,
                    classificationSource: AttachmentClassificationSource.UPLOADER_ATTESTATION,
                  },
                },
              },
            ],
          },
        },
      });
      createdExpenseIds.push(expenseId);

      const genRes = await postGenerateDocument(
        new Request(`http://localhost:3000/api/expenses/${expenseId}/documents`, {
          method: 'POST',
          headers: finCluj.jsonHeaders(),
          body: JSON.stringify({ version: 1 }),
        }),
        { params: Promise.resolve({ id: expenseId }) }
      );
      expect(genRes.status).toBe(201);
      const generatedDoc = ((await genRes.json()) as { document: ExpenseDocumentRegistryDto })
        .document;
      expect(generatedDoc.revisions[0]?.templateVersion).toBe('v1-rospin-hackathon');

      const audit = await client.auditLog.findFirstOrThrow({
        where: {
          entity: 'ExpenseDocument',
          entityId: generatedDoc.id,
          action: 'decont.pdf_generated',
        },
      });
      expect((audit.details as Record<string, unknown>).templateVersion).toBe(
        'v1-rospin-hackathon'
      );
      expect(JSON.stringify(audit.details)).not.toContain(DEMO_IBAN);

      const fullRes = await getDocumentDownload(
        new Request(
          `http://localhost:3000/api/documents/${generatedDoc.id}?variant=full&revision=1`,
          {
            headers: { cookie: finCluj.cookie },
          }
        ),
        { params: Promise.resolve({ id: generatedDoc.id }) }
      );
      expect(fullRes.status).toBe(200);
      const fullCompact = (
        await extractPdfText(new Uint8Array(await fullRes.arrayBuffer()))
      ).text.replace(/\s+/g, ' ');

      const redactedRes = await getDocumentDownload(
        new Request(
          `http://localhost:3000/api/documents/${generatedDoc.id}?variant=redacted&revision=1`,
          { headers: { cookie: coordCluj.cookie } }
        ),
        { params: Promise.resolve({ id: generatedDoc.id }) }
      );
      expect(redactedRes.status).toBe(200);
      const redactedBytes = new Uint8Array(await redactedRes.arrayBuffer());
      const redactedCompact = (await extractPdfText(redactedBytes)).text.replace(/\s+/g, ' ');

      for (const compact of [fullCompact, redactedCompact]) {
        expect(compact).toContain('Asociația Romanian Space Initiative · CIF/CUI 45667935');
        expect(compact).toContain('ROSPIN-SAT-1 (ROSPIN_SAT_1)');
        expect(compact).toContain('CUI/CIF: DE123456789');
        expect(compact).toContain('CUI/CIF: RO12345678');
        expect(compact).toContain('Descriere: Senzori telemetrie ROSPIN-SAT-1 — București');
        expect(compact).toContain('Sumă valută: 100.00 EUR');
        expect(compact).toContain('Curs: 4.9750 RON/EUR');
        expect(compact).toContain('Data curs: 2026-12-10');
        expect(compact).toContain('Sursă: BNR');
        expect(compact).toContain('497.50 RON');
        expect(compact).toContain('597.50 RON');
        expect(compact).toContain('v1-rospin-hackathon');
        expect(compact).not.toContain('ȘABLON PROVIZORIU');
        expect(compact).not.toContain('v0-provisional-bp01');
      }

      expect(fullCompact).toContain(DEMO_IBAN);
      expect(redactedCompact).toContain(MASKED_DEMO_IBAN);
      expect(redactedCompact).not.toContain(DEMO_IBAN);
      expect(Buffer.from(redactedBytes).toString('latin1')).not.toContain(DEMO_IBAN);

      // Historical v0 revision remains immutable on registry listing and byte-for-byte re-download (E05)
      const legacyExpense = await createReadyExpense({ status: ExpenseStatus.VERIFIED });
      const legacyNumber = `DEC-2026-${randomUUID().slice(0, 6)}`;
      const archivedFull = Buffer.from('%PDF-1.4\n%legacy-full-v0\n%%EOF\n', 'utf8');
      const archivedRedacted = Buffer.from('%PDF-1.4\n%legacy-redacted-v0\n%%EOF\n', 'utf8');
      const legacyDoc = await client.expenseDocument.create({
        data: {
          id: `doc-legacy-${randomUUID()}`,
          expenseId: legacyExpense.id,
          documentNumber: legacyNumber,
          expenseContentVersion: 1,
          lifecycleStatus: DocumentLifecycleStatus.ACTIVE,
          revisions: {
            create: {
              id: `rev-legacy-${randomUUID()}`,
              revision: 1,
              kind: DocumentRevisionKind.PRE_PAYMENT,
              statusAtGeneration: DocumentGenerationStatus.VERIFIED,
              expenseRowVersionAtGeneration: 1,
              templateVersion: 'v0-provisional-bp01',
              generatedById: SEED_IDS.users.financiarCluj,
              fullPdfBytes: archivedFull,
              redactedPdfBytes: archivedRedacted,
              fullSha256: sha256Hex(archivedFull),
              redactedSha256: sha256Hex(archivedRedacted),
            },
          },
        },
      });

      const listRes = await getExpenseDocuments(
        new Request(`http://localhost:3000/api/expenses/${legacyExpense.id}/documents`, {
          headers: { cookie: finCluj.cookie },
        }),
        { params: Promise.resolve({ id: legacyExpense.id }) }
      );
      expect(listRes.status).toBe(200);
      const listedDocs = ((await listRes.json()) as { documents: ExpenseDocumentRegistryDto[] })
        .documents;
      expect(listedDocs[0]?.revisions[0]?.templateVersion).toBe('v0-provisional-bp01');

      const legacyDlRes = await getDocumentDownload(
        new Request(
          `http://localhost:3000/api/documents/${legacyDoc.id}?variant=redacted&revision=1`,
          {
            headers: { cookie: coordCluj.cookie },
          }
        ),
        { params: Promise.resolve({ id: legacyDoc.id }) }
      );
      expect(legacyDlRes.status).toBe(200);
      expect(Buffer.from(await legacyDlRes.arrayBuffer())).toEqual(archivedRedacted);
    });
  }
);
