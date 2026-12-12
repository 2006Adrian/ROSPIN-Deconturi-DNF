-- [G1-01] (#18) Additive G1 schema: Project, ProjectBudget, BudgetEntry, Advance, AdvanceSettlement,
-- ReceiptExtraction, DuplicateReview. No G0 table, column, index or row is altered.
-- ADR: docs/decisions/ADR-0001-g1-additive-schema.md

-- [DECISION] E02: required by the ProjectBudget exclusion constraint below. If the extension is not
-- available the migration MUST fail here; it is never replaced by a TypeScript-only check.
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- CreateEnum
CREATE TYPE "BudgetEntrySourceType" AS ENUM ('EXPENSE', 'ADVANCE', 'ADVANCE_SETTLEMENT');

-- CreateEnum
CREATE TYPE "BudgetEntryKind" AS ENUM ('RESERVE', 'RELEASE', 'SPEND', 'ADVANCE_ISSUE', 'ADVANCE_SETTLE', 'CORRECTION');

-- CreateEnum
CREATE TYPE "AdvanceStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'ISSUED', 'SETTLED');

-- CreateEnum
CREATE TYPE "ReceiptExtractionStatus" AS ENUM ('PENDING', 'SUCCEEDED', 'FAILED', 'TIMED_OUT');

-- CreateEnum
CREATE TYPE "DuplicateResolution" AS ENUM ('NEEDS_REVIEW', 'DISMISSED', 'CONFIRMED_DUPLICATE');

-- CreateTable
CREATE TABLE "Project" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Project_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectBudget" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "branch" "Branch" NOT NULL,
    "periodStart" DATE NOT NULL,
    "periodEnd" DATE NOT NULL,
    "limitMinor" INTEGER NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectBudget_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BudgetEntry" (
    "id" TEXT NOT NULL,
    "budgetId" TEXT NOT NULL,
    "sourceType" "BudgetEntrySourceType" NOT NULL,
    "sourceId" TEXT NOT NULL,
    "sourceVersion" INTEGER NOT NULL,
    "kind" "BudgetEntryKind" NOT NULL,
    "reservedDeltaMinor" INTEGER NOT NULL DEFAULT 0,
    "spentDeltaMinor" INTEGER NOT NULL DEFAULT 0,
    "advanceDeltaMinor" INTEGER NOT NULL DEFAULT 0,
    "idempotencyKey" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BudgetEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Advance" (
    "id" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "project" TEXT NOT NULL,
    "branch" "Branch" NOT NULL,
    "budgetId" TEXT,
    "requestedMinor" INTEGER NOT NULL,
    "issuedMinor" INTEGER,
    "purpose" TEXT NOT NULL,
    "status" "AdvanceStatus" NOT NULL DEFAULT 'DRAFT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "rejectionReason" TEXT,
    "submittedAt" TIMESTAMP(3),
    "approvedAt" TIMESTAMP(3),
    "issuedAt" TIMESTAMP(3),
    "settledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Advance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdvanceSettlement" (
    "id" TEXT NOT NULL,
    "advanceId" TEXT NOT NULL,
    "expenseId" TEXT NOT NULL,
    "linkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "unlinkedAt" TIMESTAMP(3),
    "expenseVersion" INTEGER,
    "issuedMinor" INTEGER,
    "justifiedMinor" INTEGER,
    "dueToVolunteerMinor" INTEGER,
    "dueToOrganizationMinor" INTEGER,
    "returnRecordedAt" TIMESTAMP(3),
    "settledAt" TIMESTAMP(3),

    CONSTRAINT "AdvanceSettlement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReceiptExtraction" (
    "id" TEXT NOT NULL,
    "attachmentId" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "engineVersion" TEXT NOT NULL,
    "parserVersion" TEXT NOT NULL,
    "status" "ReceiptExtractionStatus" NOT NULL DEFAULT 'PENDING',
    "suggestions" JSONB,
    "errorCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "reviewedAt" TIMESTAMP(3),

    CONSTRAINT "ReceiptExtraction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DuplicateReview" (
    "id" TEXT NOT NULL,
    "attachmentId" TEXT NOT NULL,
    "candidateAttachmentId" TEXT NOT NULL,
    "signals" JSONB NOT NULL,
    "ruleVersion" TEXT NOT NULL,
    "inputFingerprint" TEXT NOT NULL,
    "resolution" "DuplicateResolution" NOT NULL DEFAULT 'NEEDS_REVIEW',
    "reason" TEXT,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "supersededAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DuplicateReview_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Project_code_key" ON "Project"("code");

-- CreateIndex
CREATE INDEX "ProjectBudget_projectId_branch_periodStart_idx" ON "ProjectBudget"("projectId", "branch", "periodStart");

-- CreateIndex
CREATE UNIQUE INDEX "BudgetEntry_idempotencyKey_key" ON "BudgetEntry"("idempotencyKey");

-- CreateIndex
CREATE INDEX "BudgetEntry_budgetId_createdAt_idx" ON "BudgetEntry"("budgetId", "createdAt");

-- CreateIndex
CREATE INDEX "BudgetEntry_sourceType_sourceId_idx" ON "BudgetEntry"("sourceType", "sourceId");

-- CreateIndex
CREATE INDEX "Advance_authorId_status_idx" ON "Advance"("authorId", "status");

-- CreateIndex
CREATE INDEX "Advance_branch_status_createdAt_idx" ON "Advance"("branch", "status", "createdAt");

-- CreateIndex
CREATE INDEX "Advance_budgetId_idx" ON "Advance"("budgetId");

-- CreateIndex
CREATE INDEX "AdvanceSettlement_advanceId_linkedAt_idx" ON "AdvanceSettlement"("advanceId", "linkedAt");

-- CreateIndex
CREATE INDEX "AdvanceSettlement_expenseId_linkedAt_idx" ON "AdvanceSettlement"("expenseId", "linkedAt");

-- CreateIndex
CREATE INDEX "ReceiptExtraction_attachmentId_createdAt_idx" ON "ReceiptExtraction"("attachmentId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ReceiptExtraction_attachmentId_contentHash_engineVersion_pa_key" ON "ReceiptExtraction"("attachmentId", "contentHash", "engineVersion", "parserVersion");

-- CreateIndex
CREATE INDEX "DuplicateReview_attachmentId_supersededAt_idx" ON "DuplicateReview"("attachmentId", "supersededAt");

-- CreateIndex
CREATE INDEX "DuplicateReview_candidateAttachmentId_supersededAt_idx" ON "DuplicateReview"("candidateAttachmentId", "supersededAt");

-- AddForeignKey
ALTER TABLE "ProjectBudget" ADD CONSTRAINT "ProjectBudget_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BudgetEntry" ADD CONSTRAINT "BudgetEntry_budgetId_fkey" FOREIGN KEY ("budgetId") REFERENCES "ProjectBudget"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BudgetEntry" ADD CONSTRAINT "BudgetEntry_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Advance" ADD CONSTRAINT "Advance_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Advance" ADD CONSTRAINT "Advance_project_fkey" FOREIGN KEY ("project") REFERENCES "Project"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Advance" ADD CONSTRAINT "Advance_budgetId_fkey" FOREIGN KEY ("budgetId") REFERENCES "ProjectBudget"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdvanceSettlement" ADD CONSTRAINT "AdvanceSettlement_advanceId_fkey" FOREIGN KEY ("advanceId") REFERENCES "Advance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdvanceSettlement" ADD CONSTRAINT "AdvanceSettlement_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "Expense"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReceiptExtraction" ADD CONSTRAINT "ReceiptExtraction_attachmentId_fkey" FOREIGN KEY ("attachmentId") REFERENCES "Attachment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DuplicateReview" ADD CONSTRAINT "DuplicateReview_attachmentId_fkey" FOREIGN KEY ("attachmentId") REFERENCES "Attachment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DuplicateReview" ADD CONSTRAINT "DuplicateReview_candidateAttachmentId_fkey" FOREIGN KEY ("candidateAttachmentId") REFERENCES "Attachment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DuplicateReview" ADD CONSTRAINT "DuplicateReview_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ==============================================================================
-- Manual PostgreSQL constraints (NOT expressible in schema.prisma)
-- ==============================================================================

-- [DECISION] E02: inclusive budget periods never overlap for the same (projectId, branch).
-- The Errata sketch compares ("branch"::text); PostgreSQL rejects that cast in an index expression
-- (enum output is STABLE, not IMMUTABLE). btree_gist has a native enum operator class, so the enum
-- column is compared directly with identical semantics.
ALTER TABLE "ProjectBudget" ADD CONSTRAINT "ProjectBudget_period_valid" CHECK ("periodStart" <= "periodEnd");
ALTER TABLE "ProjectBudget" ADD CONSTRAINT "ProjectBudget_no_overlapping_periods" EXCLUDE USING gist (
  "projectId" WITH =,
  "branch" WITH =,
  daterange("periodStart", "periodEnd", '[]') WITH &&
);
ALTER TABLE "ProjectBudget" ADD CONSTRAINT "ProjectBudget_limitMinor_non_negative" CHECK ("limitMinor" >= 0);
ALTER TABLE "ProjectBudget" ADD CONSTRAINT "ProjectBudget_version_positive" CHECK ("version" >= 1);

ALTER TABLE "BudgetEntry" ADD CONSTRAINT "BudgetEntry_sourceVersion_positive" CHECK ("sourceVersion" >= 1);

ALTER TABLE "Advance" ADD CONSTRAINT "Advance_requestedMinor_positive" CHECK ("requestedMinor" > 0);
ALTER TABLE "Advance" ADD CONSTRAINT "Advance_issuedMinor_positive" CHECK ("issuedMinor" IS NULL OR "issuedMinor" > 0);
ALTER TABLE "Advance" ADD CONSTRAINT "Advance_version_positive" CHECK ("version" >= 1);
-- Money is recorded as issued if and only if the advance reached ISSUED.
ALTER TABLE "Advance" ADD CONSTRAINT "Advance_issued_consistent" CHECK (
  ("status" IN ('ISSUED', 'SETTLED')) = ("issuedMinor" IS NOT NULL AND "issuedAt" IS NOT NULL)
  AND ("issuedMinor" IS NULL) = ("issuedAt" IS NULL)
);

-- [DECISION] E03: one active link per advance and per expense; unlinked rows stay as history.
CREATE UNIQUE INDEX "AdvanceSettlement_one_active_per_advance" ON "AdvanceSettlement" ("advanceId") WHERE "unlinkedAt" IS NULL;
CREATE UNIQUE INDEX "AdvanceSettlement_one_active_per_expense" ON "AdvanceSettlement" ("expenseId") WHERE "unlinkedAt" IS NULL;
ALTER TABLE "AdvanceSettlement" ADD CONSTRAINT "AdvanceSettlement_unlinked_not_settled" CHECK ("unlinkedAt" IS NULL OR "settledAt" IS NULL);
-- [V2 §7.2]: a settled row always carries the complete snapshot and the exact difference in bani.
ALTER TABLE "AdvanceSettlement" ADD CONSTRAINT "AdvanceSettlement_settled_snapshot" CHECK (
  "settledAt" IS NULL
  OR (
    "expenseVersion" IS NOT NULL
    AND "issuedMinor" IS NOT NULL
    AND "justifiedMinor" IS NOT NULL
    AND "dueToVolunteerMinor" IS NOT NULL
    AND "dueToOrganizationMinor" IS NOT NULL
    AND "expenseVersion" >= 1
    AND "issuedMinor" > 0
    AND "justifiedMinor" > 0
    AND "dueToVolunteerMinor" = GREATEST("justifiedMinor" - "issuedMinor", 0)
    AND "dueToOrganizationMinor" = GREATEST("issuedMinor" - "justifiedMinor", 0)
  )
);

-- [V2 §4] ReceiptExtraction: advisory suggestions only, never raw OCR text and never an IBAN.
ALTER TABLE "ReceiptExtraction" ADD CONSTRAINT "ReceiptExtraction_contentHash_format" CHECK ("contentHash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "ReceiptExtraction" ADD CONSTRAINT "ReceiptExtraction_errorCode_format" CHECK ("errorCode" IS NULL OR "errorCode" ~ '^[A-Z][A-Z0-9_]{0,63}$');
ALTER TABLE "ReceiptExtraction" ADD CONSTRAINT "ReceiptExtraction_state_consistent" CHECK (
  ("status" = 'SUCCEEDED') = ("suggestions" IS NOT NULL)
  AND ("status" IN ('FAILED', 'TIMED_OUT')) = ("errorCode" IS NOT NULL)
  AND ("reviewedAt" IS NULL OR "status" = 'SUCCEEDED')
);
-- Only the keys of the frozen ReceiptExtractionV2 contract, so a raw text field cannot be stored.
ALTER TABLE "ReceiptExtraction" ADD CONSTRAINT "ReceiptExtraction_suggestions_shape" CHECK (
  "suggestions" IS NULL
  OR CASE
    WHEN jsonb_typeof("suggestions") = 'object' THEN
      ("suggestions" - ARRAY[
        'supplier', 'documentDate', 'documentType', 'documentNumber', 'amountMinor', 'beneficiaryCui',
        'warnings', 'evidence', 'engineVersion', 'parserVersion'
      ]) = '{}'::jsonb
      AND octet_length("suggestions"::text) <= 16384
    ELSE false
  END
);
-- Defence in depth for the Romanian structure of E06, compact or in printed groups of four. The complete
-- detector (all countries, checksum) is the application schema in src/shared/validation/g1-schemas.ts.
-- JSON escapes such as \n are turned into a space first, otherwise "\nRO.." would hide the word boundary.
ALTER TABLE "ReceiptExtraction" ADD CONSTRAINT "ReceiptExtraction_suggestions_no_iban" CHECK (
  "suggestions" IS NULL
  OR regexp_replace("suggestions"::text, '\\[nrtbf]', ' ', 'g') !~* '\mRO[0-9]{2}[ -]?[A-Z]{4}[ -]?[A-Z0-9]{4}[ -]?[A-Z0-9]{4}[ -]?[A-Z0-9]{4}[ -]?[A-Z0-9]{4}\M'
);

-- [V2 §5] DuplicateReview: one current row per UNORDERED pair; superseded rows stay as history.
CREATE UNIQUE INDEX "DuplicateReview_one_current_per_pair" ON "DuplicateReview" (
  LEAST("attachmentId", "candidateAttachmentId"),
  GREATEST("attachmentId", "candidateAttachmentId")
) WHERE "supersededAt" IS NULL;
ALTER TABLE "DuplicateReview" ADD CONSTRAINT "DuplicateReview_distinct_attachments" CHECK ("attachmentId" <> "candidateAttachmentId");
ALTER TABLE "DuplicateReview" ADD CONSTRAINT "DuplicateReview_signals_non_empty_array" CHECK (
  jsonb_typeof("signals") = 'array' AND "signals" <> '[]'::jsonb
);
ALTER TABLE "DuplicateReview" ADD CONSTRAINT "DuplicateReview_inputFingerprint_format" CHECK ("inputFingerprint" ~ '^[0-9a-f]{64}$');
ALTER TABLE "DuplicateReview" ADD CONSTRAINT "DuplicateReview_version_positive" CHECK ("version" >= 1);
-- Either nobody reviewed the pair yet, or actor, time and a non-empty reason are all recorded.
ALTER TABLE "DuplicateReview" ADD CONSTRAINT "DuplicateReview_review_consistent" CHECK (
  ("reviewedAt" IS NULL AND "reviewedById" IS NULL AND "reason" IS NULL AND "resolution" = 'NEEDS_REVIEW')
  OR ("reviewedAt" IS NOT NULL AND "reviewedById" IS NOT NULL AND "reason" IS NOT NULL AND btrim("reason") <> '')
);
