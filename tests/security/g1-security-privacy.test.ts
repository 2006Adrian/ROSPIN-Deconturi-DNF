import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AttachmentAutoRedactionStatus,
  AttachmentSensitivityStatus,
  PrismaClient,
} from '@prisma/client';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { POST as postExtract } from '@/app/api/attachments/[id]/extract/route';
import { POST as postRedacted } from '@/app/api/attachments/[id]/redacted/route';
import { POST as postResolveDuplicate } from '@/app/api/duplicate-reviews/[id]/resolve/route';
import { POST as postApprove } from '@/app/api/expenses/[id]/approve/route';
import { GET as getDuplicateReviews } from '@/app/api/expenses/[id]/duplicate-reviews/route';
import { POST as postLine } from '@/app/api/expenses/[id]/lines/route';
import { POST as postAttachment } from '@/app/api/expenses/[id]/lines/[lineId]/attachments/route';
import { POST as postSubmit } from '@/app/api/expenses/[id]/submit/route';
import { POST as postExpense } from '@/app/api/expenses/route';
import { AttachmentUploader } from '@/components/volunteer/AttachmentUploader';
import { ExpenseFormView } from '@/components/volunteer/ExpenseFormView';
import type { ClientAttachmentDto, ViewerSessionDto, VolunteerExpenseDto } from '@/lib/client';
import {
  getAttachmentSafeDownloadForVolunteer,
  reviewableAttachments,
} from '@/lib/client/receipt-review';
import type { DuplicateReviewListDto } from '@/modules/duplicates/duplicate-review.service';
import { ERROR_CODES } from '@/shared/contracts/errors';
import { toExpenseDto } from '@/shared/dto/expense-dto';
import type { ExpenseDto } from '@/shared/dto/expense-dto';
import { SEED_IDS, runSeed } from '../../prisma/seed';
import {
  QA_SYNTHETIC_IBAN_SWEEP,
  createSyntheticPdfWithText,
  loadQaReceiptFixture,
  loginQaUser,
} from '../fixtures/qa/synthetic-receipts';

(globalThis as unknown as { React: typeof React }).React = React;

vi.setConfig({ testTimeout: 90_000 });

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL?.trim());
const describePg = hasDatabaseUrl ? describe : describe.skip;

describePg(
  'G1-08 Track 1 Independent Security & Privacy Gate (OCR E01, Auto-Redaction Fail-Closed, Cross-Branch D2 Isolation & IBAN Anti-Leak)',
  () => {
    const client = new PrismaClient();
    const createdExpenseIds: string[] = [];
    const originalStorageDir = process.env.ATTACHMENTS_STORAGE_DIR;
    let qaStorageDir: string | undefined;

    beforeAll(async () => {
      qaStorageDir = mkdtempSync(join(tmpdir(), 'rospin-qa-g1-sec-'));
      process.env.ATTACHMENTS_STORAGE_DIR = qaStorageDir;
      await runSeed(client);
    });

    afterEach(() => {
      vi.unstubAllEnvs();
      if (qaStorageDir) {
        process.env.ATTACHMENTS_STORAGE_DIR = qaStorageDir;
      }
    });

    afterAll(async () => {
      try {
        if (createdExpenseIds.length > 0) {
          const attachments = await client.attachment.findMany({
            where: { expenseLine: { expenseId: { in: createdExpenseIds } } },
            select: { id: true },
          });
          const attIds = attachments.map((a) => a.id);
          const dupReviews =
            attIds.length > 0
              ? await client.duplicateReview.findMany({
                  where: {
                    OR: [
                      { attachmentId: { in: attIds } },
                      { candidateAttachmentId: { in: attIds } },
                    ],
                  },
                  select: { id: true },
                })
              : [];
          const dupIds = dupReviews.map((r) => r.id);

          await client.auditLog.deleteMany({
            where: {
              OR: [
                { entity: 'Expense', entityId: { in: createdExpenseIds } },
                ...(attIds.length > 0 ? [{ entity: 'Attachment', entityId: { in: attIds } }] : []),
                ...(dupIds.length > 0
                  ? [{ entity: 'DuplicateReview', entityId: { in: dupIds } }]
                  : []),
              ],
            },
          });
          await client.expense.deleteMany({
            where: { id: { in: createdExpenseIds } },
          });
        }
      } finally {
        if (originalStorageDir === undefined) {
          delete process.env.ATTACHMENTS_STORAGE_DIR;
        } else {
          process.env.ATTACHMENTS_STORAGE_DIR = originalStorageDir;
        }
        if (qaStorageDir) {
          rmSync(qaStorageDir, { recursive: true, force: true });
        }
        await client.$disconnect();
      }
    });

    it('E01 OCR Privacy + Auto-Redaction Fail-Closed + DB Allowlist Check Constraint (#21, #23, #69)', async () => {
      vi.stubEnv('OCR_ENABLED', 'true');
      vi.stubEnv('PDF_EXTRACTION_ENABLED', 'true');

      const vol = await loginQaUser(SEED_IDS.users.voluntarCluj);
      const coord = await loginQaUser(SEED_IDS.users.coordinatorCluj);
      const fin = await loginQaUser(SEED_IDS.users.financiarCluj);

      const cRes = await postExpense(
        new Request('http://localhost:3000/api/expenses', {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ project: 'ROSDC', iban: QA_SYNTHETIC_IBAN_SWEEP }),
        })
      );
      let expense = ((await cRes.json()) as { expense: ExpenseDto }).expense;
      createdExpenseIds.push(expense.id);

      const lRes = await postLine(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/lines`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({
            version: expense.version,
            date: '2026-12-10',
            supplier: 'Furnizor Securitate SRL',
            documentType: 'INVOICE',
            documentNumber: 'FAC-SEC-01',
            amountMinor: 5000,
          }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expense = ((await lRes.json()) as { expense: ExpenseDto }).expense;
      const secLineId = expense.lines![0]!.id;

      // Upload RESTRICTED_SENSITIVE PDF containing synthetic IBAN
      const sensitivePdf = await createSyntheticPdfWithText([
        'FURNIZOR SECURITATE SRL',
        'FACTURA NR FAC-SEC-01',
        'DATA 10.12.2026',
        `CONT SENSIBIL ${QA_SYNTHETIC_IBAN_SWEEP}`,
        'TOTAL DE PLATA 50,00 LEI',
      ]);
      const restrictedForm = new FormData();
      restrictedForm.append('version', String(expense.version));
      restrictedForm.append('confirmedNoSensitiveData', 'false');
      restrictedForm.append('containsSensitiveData', 'true');
      restrictedForm.append(
        'file',
        new File([new Uint8Array(sensitivePdf)], 'sensitive-iban.pdf', { type: 'application/pdf' })
      );
      const upRestricted = await postAttachment(
        new Request(
          `http://localhost:3000/api/expenses/${expense.id}/lines/${secLineId}/attachments`,
          { method: 'POST', headers: vol.multipartHeaders(), body: restrictedForm }
        ),
        { params: Promise.resolve({ id: expense.id, lineId: secLineId }) }
      );
      expect(upRestricted.status).toBe(201);
      const restrictedJson = (await upRestricted.json()) as {
        expense: ExpenseDto;
        attachment: { id: string };
      };
      expense = restrictedJson.expense;
      const restrictedAttId = restrictedJson.attachment.id;

      // Non-finance OCR on unverified RESTRICTED_SENSITIVE must fail closed with 403 FORBIDDEN
      const blockedExtractRes = await postExtract(
        new Request(`http://localhost:3000/api/attachments/${restrictedAttId}/extract`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
        }),
        { params: Promise.resolve({ id: restrictedAttId }) }
      );
      expect(blockedExtractRes.status).toBe(403);
      expect(((await blockedExtractRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.FORBIDDEN
      );

      // Finance uploads a clean VERIFIED redacted PDF (without the IBAN)
      const cleanRedactedPdf = await createSyntheticPdfWithText([
        'FURNIZOR SECURITATE SRL',
        'FACTURA NR FAC-SEC-01',
        'DATA 10.12.2026',
        'CONT SENSIBIL [REDACTAT]',
        'TOTAL DE PLATA 50,00 LEI',
      ]);
      const redactedForm = new FormData();
      redactedForm.append('verifyRedaction', 'true');
      redactedForm.append(
        'file',
        new File([new Uint8Array(cleanRedactedPdf)], 'clean-redacted.pdf', {
          type: 'application/pdf',
        })
      );
      const redRes = await postRedacted(
        new Request(`http://localhost:3000/api/attachments/${restrictedAttId}/redacted`, {
          method: 'POST',
          headers: fin.multipartHeaders(),
          body: redactedForm,
        }),
        { params: Promise.resolve({ id: restrictedAttId }) }
      );
      expect(redRes.status).toBe(200);

      // Now volunteer OCR reads ONLY the clean verified redacted copy and leaks ZERO IBAN
      const cleanExtractRes = await postExtract(
        new Request(`http://localhost:3000/api/attachments/${restrictedAttId}/extract`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
        }),
        { params: Promise.resolve({ id: restrictedAttId }) }
      );
      expect(cleanExtractRes.status).toBe(200);
      const cleanExtractText = await cleanExtractRes.text();
      expect(cleanExtractText).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);

      const storedExtractions = await client.receiptExtraction.findMany({
        where: { attachmentId: restrictedAttId },
      });
      expect(JSON.stringify(storedExtractions)).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);

      // DB CHECK constraint `Attachment_autoRedactionDetectedKinds_safe` rejects raw PII / invalid tokens
      await expect(
        client.$executeRaw`
          UPDATE "Attachment"
          SET "autoRedactionDetectedKinds" = ${JSON.stringify([QA_SYNTHETIC_IBAN_SWEEP])}::jsonb
          WHERE "id" = ${restrictedAttId}
        `
      ).rejects.toThrow();

      await expect(
        client.$executeRaw`
          UPDATE "Attachment"
          SET "autoRedactionDetectedKinds" = '["IBAN","IBAN"]'::jsonb
          WHERE "id" = ${restrictedAttId}
        `
      ).rejects.toThrow();

      // Valid allowlisted metadata persists cleanly
      await client.$executeRaw`
        UPDATE "Attachment"
        SET "autoRedactionDetectedKinds" = '["IBAN","CNP"]'::jsonb
        WHERE "id" = ${restrictedAttId}
      `;

      // Submit expense, then simulate fail-closed `autoRedactionStatus = FAILED` without verified redaction
      const submitRes = await postSubmit(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/submit`, {
          method: 'POST',
          headers: vol.jsonHeaders(),
          body: JSON.stringify({ version: expense.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(submitRes.status).toBe(200);
      expense = ((await submitRes.json()) as { expense: ExpenseDto }).expense;

      await client.attachment.update({
        where: { id: restrictedAttId },
        data: {
          sensitivityStatus: AttachmentSensitivityStatus.STANDARD,
          redactedStorageKey: null,
          redactionVerifiedAt: null,
          autoRedactionStatus: AttachmentAutoRedactionStatus.FAILED,
        },
      });

      // Coordinator approval MUST fail closed (409 ATTACHMENT_REVIEW_REQUIRED) even though sensitivityStatus=STANDARD
      const failClosedApprove = await postApprove(
        new Request(`http://localhost:3000/api/expenses/${expense.id}/approve`, {
          method: 'POST',
          headers: coord.jsonHeaders(),
          body: JSON.stringify({ version: expense.version }),
        }),
        { params: Promise.resolve({ id: expense.id }) }
      );
      expect(failClosedApprove.status).toBe(409);
      expect(((await failClosedApprove.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.ATTACHMENT_REVIEW_REQUIRED
      );

      // Client helpers must also fail closed for FAILED auto-redaction
      const failedClientDto: ClientAttachmentDto = {
        id: restrictedAttId,
        expenseLineId: secLineId,
        originalName: 'sensitive-iban.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 1024,
        sensitivityStatus: 'STANDARD',
        classificationSource: 'UPLOADER_ATTESTATION',
        classifiedAt: null,
        hasVerifiedRedaction: false,
        autoRedactionStatus: 'FAILED',
        autoRedactionDetectedKinds: ['IBAN'],
        createdAt: '2026-12-12T10:00:00.000Z',
        downloadUrl: `/api/attachments/${restrictedAttId}`,
      };
      expect(reviewableAttachments([failedClientDto], true)).toEqual([]);
      expect(getAttachmentSafeDownloadForVolunteer(failedClientDto)).toBeNull();
    });

    it('Gate D2 Cross-Branch & Cross-Volunteer Privacy Isolation + E06 IBAN Rejection on Duplicate Resolution (#22)', async () => {
      vi.stubEnv('DUPLICATE_REVIEW_ENABLED', 'true');

      const volCluj = await loginQaUser(SEED_IDS.users.voluntarCluj);
      const dualCluj = await loginQaUser(SEED_IDS.users.dualVolunteerCoordinatorCluj);
      const volBuc = await loginQaUser(SEED_IDS.users.voluntarGlobal);
      const coordCluj = await loginQaUser(SEED_IDS.users.coordinatorCluj);
      const admin = await loginQaUser(SEED_IDS.users.admin);

      const identicalPng = loadQaReceiptFixture('valid-receipt.png');

      async function createSubmittedWithIdenticalPng(
        session: Awaited<ReturnType<typeof loginQaUser>>,
        tag: string,
        branch?: 'CLUJ_NAPOCA' | 'BUCURESTI'
      ): Promise<ExpenseDto> {
        const cRes = await postExpense(
          new Request('http://localhost:3000/api/expenses', {
            method: 'POST',
            headers: session.jsonHeaders(),
            body: JSON.stringify({
              project: 'ROSDC',
              iban: QA_SYNTHETIC_IBAN_SWEEP,
              ...(branch ? { branch } : {}),
            }),
          })
        );
        let exp = ((await cRes.json()) as { expense: ExpenseDto }).expense;
        createdExpenseIds.push(exp.id);

        const lRes = await postLine(
          new Request(`http://localhost:3000/api/expenses/${exp.id}/lines`, {
            method: 'POST',
            headers: session.jsonHeaders(),
            body: JSON.stringify({
              version: exp.version,
              date: '2026-12-10',
              supplier: 'Izolare Filială SRL',
              documentType: 'FISCAL_RECEIPT',
              documentNumber: 'BF-ISO-777',
              amountMinor: 3300,
            }),
          }),
          { params: Promise.resolve({ id: exp.id }) }
        );
        exp = ((await lRes.json()) as { expense: ExpenseDto }).expense;
        const isoLineId = exp.lines![0]!.id;

        const form = new FormData();
        form.append('version', String(exp.version));
        form.append('confirmedNoSensitiveData', 'true');
        form.append('containsSensitiveData', 'false');
        form.append(
          'file',
          new File([new Uint8Array(identicalPng)], `secret-${tag}.png`, { type: 'image/png' })
        );
        const aRes = await postAttachment(
          new Request(
            `http://localhost:3000/api/expenses/${exp.id}/lines/${isoLineId}/attachments`,
            { method: 'POST', headers: session.multipartHeaders(), body: form }
          ),
          { params: Promise.resolve({ id: exp.id, lineId: isoLineId }) }
        );
        exp = ((await aRes.json()) as { expense: ExpenseDto }).expense;

        const sRes = await postSubmit(
          new Request(`http://localhost:3000/api/expenses/${exp.id}/submit`, {
            method: 'POST',
            headers: session.jsonHeaders(),
            body: JSON.stringify({ version: exp.version }),
          }),
          { params: Promise.resolve({ id: exp.id }) }
        );
        return ((await sRes.json()) as { expense: ExpenseDto }).expense;
      }

      const clujVolExp = await createSubmittedWithIdenticalPng(volCluj, 'cluj-vol');
      const clujOtherAuthorExp = await createSubmittedWithIdenticalPng(dualCluj, 'cluj-other');
      const bucExp = await createSubmittedWithIdenticalPng(volBuc, 'buc-other', 'BUCURESTI');

      // Volunteer in Cluj MUST NOT learn about either Bucharest volunteer's OR another Cluj volunteer's receipt
      const volDupRes = await getDuplicateReviews(
        new Request(`http://localhost:3000/api/expenses/${clujVolExp.id}/duplicate-reviews`, {
          headers: { cookie: volCluj.cookie },
        }),
        { params: Promise.resolve({ id: clujVolExp.id }) }
      );
      expect(volDupRes.status).toBe(200);
      const volDupRaw = await volDupRes.text();
      expect(volDupRaw).not.toContain(clujOtherAuthorExp.id);
      expect(volDupRaw).not.toContain(bucExp.id);
      expect(volDupRaw).not.toContain('secret-buc-other');
      expect(volDupRaw).not.toContain('secret-cluj-other');
      expect(volDupRaw).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);

      // Coordinator in Cluj sees same-branch Cluj match ONLY — NEVER Bucharest expense
      const coordDupRes = await getDuplicateReviews(
        new Request(`http://localhost:3000/api/expenses/${clujVolExp.id}/duplicate-reviews`, {
          headers: { cookie: coordCluj.cookie },
        }),
        { params: Promise.resolve({ id: clujVolExp.id }) }
      );
      expect(coordDupRes.status).toBe(200);
      const coordDupRaw = await coordDupRes.text();
      expect(coordDupRaw).toContain(clujOtherAuthorExp.id);
      expect(coordDupRaw).not.toContain(bucExp.id);
      expect(coordDupRaw).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);

      const coordDupList = JSON.parse(coordDupRaw) as DuplicateReviewListDto;
      const clujPair = coordDupList.reviews.find(
        (r) =>
          (r.attachment.expenseId === clujVolExp.id &&
            r.candidate.expenseId === clujOtherAuthorExp.id) ||
          (r.attachment.expenseId === clujOtherAuthorExp.id &&
            r.candidate.expenseId === clujVolExp.id)
      );
      expect(clujPair).toBeDefined();

      // E06: IBAN inside duplicate resolution reason is rejected (400 SENSITIVE_DATA_FORBIDDEN_IN_TEXT)
      const ibanReasonRes = await postResolveDuplicate(
        new Request(`http://localhost:3000/api/duplicate-reviews/${clujPair!.id}/resolve`, {
          method: 'POST',
          headers: coordCluj.jsonHeaders(),
          body: JSON.stringify({
            version: clujPair!.version,
            resolution: 'DISMISSED',
            reason: `Verificat cu contul ${QA_SYNTHETIC_IBAN_SWEEP}`,
          }),
        }),
        { params: Promise.resolve({ id: clujPair!.id }) }
      );
      expect(ibanReasonRes.status).toBe(400);
      expect(((await ibanReasonRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.SENSITIVE_DATA_FORBIDDEN_IN_TEXT
      );

      // RBAC, AC-3 anti-self-resolution & resource-existence masking:
      // - Volunteer cannot resolve or probe a pair involving another author (404 RESOURCE_NOT_FOUND)
      // - Read-only Admin cannot resolve duplicate reviews (403/404 denied)
      // - Dual-role Cluj Coordinator who authored one of the paired expenses is blocked by AC-3 (403 SELF_APPROVAL_FORBIDDEN)
      const volResolveRes = await postResolveDuplicate(
        new Request(`http://localhost:3000/api/duplicate-reviews/${clujPair!.id}/resolve`, {
          method: 'POST',
          headers: volCluj.jsonHeaders(),
          body: JSON.stringify({
            version: clujPair!.version,
            resolution: 'DISMISSED',
            reason: 'Încercare voluntar pe duplicat cu alt autor.',
          }),
        }),
        { params: Promise.resolve({ id: clujPair!.id }) }
      );
      expect(volResolveRes.status).toBe(404);

      const adminResolveRes = await postResolveDuplicate(
        new Request(`http://localhost:3000/api/duplicate-reviews/${clujPair!.id}/resolve`, {
          method: 'POST',
          headers: admin.jsonHeaders(),
          body: JSON.stringify({
            version: clujPair!.version,
            resolution: 'DISMISSED',
            reason: 'Încercare admin read-only de rezolvare duplicat.',
          }),
        }),
        { params: Promise.resolve({ id: clujPair!.id }) }
      );
      expect([403, 404]).toContain(adminResolveRes.status);

      const selfResolveRes = await postResolveDuplicate(
        new Request(`http://localhost:3000/api/duplicate-reviews/${clujPair!.id}/resolve`, {
          method: 'POST',
          headers: dualCluj.jsonHeaders(),
          body: JSON.stringify({
            version: clujPair!.version,
            resolution: 'DISMISSED',
            reason: 'Auto-rezolvare interzisă pentru propriul decont.',
          }),
        }),
        { params: Promise.resolve({ id: clujPair!.id }) }
      );
      expect(selfResolveRes.status).toBe(403);
      expect(((await selfResolveRes.json()) as { error: { code: string } }).error.code).toBe(
        ERROR_CODES.SELF_APPROVAL_FORBIDDEN
      );
    });

    it('G1 Full IBAN Anti-Leak Sweep across #69 DTOs and #23 OCR-first Volunteer SSR HTML (E06, E07)', () => {
      const nonFinanceViewer = {
        id: 'vol-cluj-1',
        email: 'vol@example.com',
        name: 'Voluntar Test',
        branch: 'CLUJ_NAPOCA' as const,
        birthDate: null,
        syntheticParentalConsentRecorded: false,
        roles: [{ role: 'VOLUNTAR' as const, branch: 'CLUJ_NAPOCA' as const }],
        roleNames: ['VOLUNTAR' as const],
        volunteerBranches: {
          allowedBranches: ['CLUJ_NAPOCA' as const],
          autoAssignedBranch: 'CLUJ_NAPOCA' as const,
          requiresSelection: false,
        },
      };

      // #69 DTO masking guard on additive line text fields + non-finance IBAN stripping
      const dto = toExpenseDto(
        {
          id: 'exp-dto-mask',
          authorId: nonFinanceViewer.id,
          project: 'ROSPIN_SAT_1',
          branch: 'CLUJ_NAPOCA',
          status: 'DRAFT',
          iban: QA_SYNTHETIC_IBAN_SWEEP,
          totalMinor: 49750,
          version: 1,
          expenseContentVersion: 1,
          rejectionReason: null,
          submittedAt: null,
          approvedAt: null,
          verifiedAt: null,
          paidAt: null,
          createdAt: new Date('2026-12-12T10:00:00.000Z'),
          updatedAt: new Date('2026-12-12T10:00:00.000Z'),
          lines: [
            {
              id: 'line-dto-mask',
              expenseId: 'exp-dto-mask',
              date: new Date('2026-12-10T00:00:00.000Z'),
              supplier: 'Furnizor Demo SRL',
              supplierCui: `CUI ${QA_SYNTHETIC_IBAN_SWEEP}`,
              description: `Descriere cu ${QA_SYNTHETIC_IBAN_SWEEP}`,
              documentType: 'INVOICE',
              documentNumber: 'FAC-1',
              amountMinor: 49750,
              originalCurrency: 'EUR',
              originalAmountMinor: 10000,
              exchangeRateMicros: 4975000,
              exchangeRateDate: new Date('2026-12-10T00:00:00.000Z'),
              exchangeRateSource: `BNR ${QA_SYNTHETIC_IBAN_SWEEP}`,
              exchangeRateVerifiedById: null,
              exchangeRateVerifiedAt: null,
              createdAt: new Date('2026-12-12T10:00:00.000Z'),
              updatedAt: new Date('2026-12-12T10:00:00.000Z'),
              attachments: [],
            },
          ],
        },
        nonFinanceViewer
      );
      const serializedDto = JSON.stringify(dto);
      expect(serializedDto).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);
      expect(dto.iban).toBeUndefined();

      // #23 OCR-first Volunteer SSR HTML leaks zero full IBAN and zero restricted original URLs
      const volViewer: ViewerSessionDto = nonFinanceViewer;
      const autoRedactedAtt: ClientAttachmentDto = {
        id: 'att-sec-auto',
        expenseLineId: 'line-sec-1',
        originalName: 'bon-auto-redacted.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 2048,
        sensitivityStatus: 'RESTRICTED_SENSITIVE',
        classificationSource: 'AUTO_OCR_REDACTION',
        classifiedAt: '2026-12-12T10:00:00.000Z',
        hasVerifiedRedaction: true,
        autoRedactionStatus: 'REDACTED',
        autoRedactionDetectedKinds: ['IBAN', 'CNP'],
        createdAt: '2026-12-12T10:00:00.000Z',
        downloadUrl: '/api/attachments/att-sec-auto',
      };
      const failedAtt: ClientAttachmentDto = {
        id: 'att-sec-fail',
        expenseLineId: 'line-sec-1',
        originalName: 'bon-fail.png',
        mimeType: 'image/png',
        sizeBytes: 1024,
        sensitivityStatus: 'RESTRICTED_SENSITIVE',
        classificationSource: 'UPLOADER_ATTESTATION',
        classifiedAt: null,
        hasVerifiedRedaction: false,
        autoRedactionStatus: 'FAILED',
        autoRedactionDetectedKinds: ['IBAN'],
        createdAt: '2026-12-12T10:00:00.000Z',
        downloadUrl: '/api/attachments/att-sec-fail',
      };

      const formExpense = {
        id: 'exp-ssr-g1',
        authorId: volViewer.id,
        project: 'ROSPIN_SAT_1',
        branch: 'CLUJ_NAPOCA',
        status: 'DRAFT',
        iban: QA_SYNTHETIC_IBAN_SWEEP,
        ibanMasked: 'RO88 **** 8842',
        hasIban: true,
        totalMinor: 4550,
        version: 1,
        expenseContentVersion: 1,
        rejectionReason: null,
        submittedAt: null,
        approvedAt: null,
        verifiedAt: null,
        paidAt: null,
        createdAt: '2026-12-12T10:00:00.000Z',
        updatedAt: '2026-12-12T10:00:00.000Z',
        lines: [
          {
            id: 'line-sec-1',
            expenseId: 'exp-ssr-g1',
            date: '2026-12-10',
            supplier: 'Papetărie Demo SRL',
            documentType: 'FISCAL_RECEIPT',
            documentNumber: 'BF-01',
            amountMinor: 4550,
            createdAt: '2026-12-12T10:00:00.000Z',
            updatedAt: '2026-12-12T10:00:00.000Z',
            attachments: [autoRedactedAtt, failedAtt],
          },
        ],
      } as unknown as VolunteerExpenseDto;

      const formHtml = renderToStaticMarkup(
        React.createElement(ExpenseFormView, {
          locale: 'ro',
          expenseId: formExpense.id,
          initialViewer: volViewer,
          initialExpense: formExpense,
          skipInitialFetch: true,
          receiptFeatures: { ocr: true, pdf: true, duplicates: true },
        })
      );
      expect(formHtml).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);
      expect(formHtml).toContain('RO88 **** 8842');
      expect(formHtml).toContain('href="/api/attachments/att-sec-auto?variant=redacted"');
      expect(formHtml).not.toContain('href="/api/attachments/att-sec-auto"');
      expect(formHtml).not.toContain('href="/api/attachments/att-sec-fail');

      const uploaderHtml = renderToStaticMarkup(
        React.createElement(AttachmentUploader, {
          locale: 'en',
          expenseId: formExpense.id,
          lineId: 'line-sec-1',
          expenseVersion: 1,
          attachments: [autoRedactedAtt, failedAtt],
          editable: true,
          ocrAutoEnabled: true,
          onChanged: () => undefined,
        })
      );
      expect(uploaderHtml).not.toContain(QA_SYNTHETIC_IBAN_SWEEP);
      expect(uploaderHtml).toContain('Auto-redacted (IBAN, CNP)');
      expect(uploaderHtml).not.toContain('href="/api/attachments/att-sec-fail');
    });
  }
);
