-- ==============================================================================
-- ROSPIN Platform — Module 3: Deconturi
-- Migration: 20261213000000_p2_financial_operations (#95 / P2-02, ADR-0005)
--
-- Strictly additive migration (prisma migrate deploy ONLY; NEVER prisma db push):
--   1. ProjectBudget governance columns (authorizationRef, createdById) + BudgetAllocationEvent
--   2. Expense nullable budgetId + budgetOverspendJustification (G0 rows stay NULL)
--   3. Advance deadline/issuance/anti-self-approval columns + CHECKs + AdvanceDeadlineExtension
--   4. AdvanceSettlement Scenario 4 (AdvanceSettlementMode = EXPENSE_RECONCILIATION |
--      FULL_RETURN_WITHOUT_EXPENSE, conditional expenseId nullability, refined E03 partial unique
--      indexes, and dual-mode AdvanceSettlement_settled_snapshot CHECK)
--   5. FinancialMovement append-only external cash/bank movement ledger
--   6. AdvanceDocument & AdvanceDocumentRevision (bytea) + advance_document_number_seq
--   7. Additive NotificationType values for Advances and Budget threshold alerts
-- ==============================================================================

-- 1. New enums & additive NotificationType values
CREATE TYPE "AdvanceSettlementMode" AS ENUM ('EXPENSE_RECONCILIATION', 'FULL_RETURN_WITHOUT_EXPENSE');

CREATE TYPE "FinancialMovementType" AS ENUM (
    'ADVANCE_ISSUED',
    'ADVANCE_ADDITIONAL_REIMBURSEMENT',
    'ADVANCE_SURPLUS_RETURN',
    'ADVANCE_FULL_RETURN'
);

CREATE TYPE "AdvanceDocumentKind" AS ENUM (
    'ADVANCE_REQUEST',
    'ADVANCE_ISSUANCE',
    'ADVANCE_SETTLEMENT'
);

ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'ADVANCE_SUBMITTED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'ADVANCE_RESUBMITTED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'ADVANCE_APPROVED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'ADVANCE_REJECTED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'ADVANCE_ISSUED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'ADVANCE_SETTLED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'ADVANCE_DEADLINE_UPCOMING';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'ADVANCE_DEADLINE_DUE';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'ADVANCE_OVERDUE';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'BUDGET_THRESHOLD_WARNING';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'BUDGET_OVERSPEND_ALERT';

-- 2. ProjectBudget additive columns & BudgetAllocationEvent
ALTER TABLE "ProjectBudget"
    ADD COLUMN "authorizationRef" TEXT,
    ADD COLUMN "createdById" TEXT;

ALTER TABLE "ProjectBudget"
    ADD CONSTRAINT "ProjectBudget_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "User"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ProjectBudget"
    ADD CONSTRAINT "ProjectBudget_authorizationRef_non_empty"
    CHECK ("authorizationRef" IS NULL OR btrim("authorizationRef") <> '');

CREATE TABLE "BudgetAllocationEvent" (
    "id" TEXT NOT NULL,
    "budgetId" TEXT NOT NULL,
    "previousLimitMinor" INTEGER,
    "newLimitMinor" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "authorizationRef" TEXT,
    "actorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BudgetAllocationEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "BudgetAllocationEvent_budgetId_createdAt_idx"
    ON "BudgetAllocationEvent"("budgetId", "createdAt");

ALTER TABLE "BudgetAllocationEvent"
    ADD CONSTRAINT "BudgetAllocationEvent_budgetId_fkey"
    FOREIGN KEY ("budgetId") REFERENCES "ProjectBudget"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "BudgetAllocationEvent"
    ADD CONSTRAINT "BudgetAllocationEvent_actorId_fkey"
    FOREIGN KEY ("actorId") REFERENCES "User"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "BudgetAllocationEvent"
    ADD CONSTRAINT "BudgetAllocationEvent_reason_non_empty"
    CHECK (btrim("reason") <> '');

ALTER TABLE "BudgetAllocationEvent"
    ADD CONSTRAINT "BudgetAllocationEvent_limits_non_negative"
    CHECK (("previousLimitMinor" IS NULL OR "previousLimitMinor" >= 0) AND "newLimitMinor" >= 0);

ALTER TABLE "BudgetAllocationEvent"
    ADD CONSTRAINT "BudgetAllocationEvent_authorizationRef_non_empty"
    CHECK ("authorizationRef" IS NULL OR btrim("authorizationRef") <> '');

-- 3. Expense additive nullable budgetId & budgetOverspendJustification (G0 rows stay NULL)
ALTER TABLE "Expense"
    ADD COLUMN "budgetId" TEXT,
    ADD COLUMN "budgetOverspendJustification" TEXT;

CREATE INDEX "Expense_budgetId_idx" ON "Expense"("budgetId");

ALTER TABLE "Expense"
    ADD CONSTRAINT "Expense_budgetId_fkey"
    FOREIGN KEY ("budgetId") REFERENCES "ProjectBudget"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Expense"
    ADD CONSTRAINT "Expense_budgetOverspendJustification_non_empty"
    CHECK ("budgetOverspendJustification" IS NULL OR btrim("budgetOverspendJustification") <> '');

-- 4. Advance additive columns, CHECK constraints & AdvanceDeadlineExtension
ALTER TABLE "Advance"
    ADD COLUMN "settlementDueDate" DATE,
    ADD COLUMN "issuedTransactionDate" DATE,
    ADD COLUMN "issuedReference" TEXT,
    ADD COLUMN "issuedById" TEXT,
    ADD COLUMN "approvedById" TEXT,
    ADD COLUMN "budgetOverspendJustification" TEXT;

CREATE INDEX "Advance_status_settlementDueDate_idx"
    ON "Advance"("status", "settlementDueDate");

ALTER TABLE "Advance"
    ADD CONSTRAINT "Advance_issuedById_fkey"
    FOREIGN KEY ("issuedById") REFERENCES "User"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Advance"
    ADD CONSTRAINT "Advance_approvedById_fkey"
    FOREIGN KEY ("approvedById") REFERENCES "User"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Advance"
    ADD CONSTRAINT "Advance_issuedMinor_matches_requested"
    CHECK ("issuedMinor" IS NULL OR "issuedMinor" = "requestedMinor");

ALTER TABLE "Advance"
    ADD CONSTRAINT "Advance_issuedBy_not_author"
    CHECK ("issuedById" IS NULL OR "issuedById" <> "authorId");

ALTER TABLE "Advance"
    ADD CONSTRAINT "Advance_approvedBy_not_author"
    CHECK ("approvedById" IS NULL OR "approvedById" <> "authorId");

ALTER TABLE "Advance"
    ADD CONSTRAINT "Advance_issuedReference_non_empty"
    CHECK ("issuedReference" IS NULL OR btrim("issuedReference") <> '');

ALTER TABLE "Advance"
    ADD CONSTRAINT "Advance_budgetOverspendJustification_non_empty"
    CHECK ("budgetOverspendJustification" IS NULL OR btrim("budgetOverspendJustification") <> '');

ALTER TABLE "Advance" DROP CONSTRAINT "Advance_issued_consistent";
ALTER TABLE "Advance" ADD CONSTRAINT "Advance_issued_consistent" CHECK (
    ("status" IN ('ISSUED', 'SETTLED')) = (
        "issuedMinor" IS NOT NULL
        AND "issuedAt" IS NOT NULL
        AND "issuedTransactionDate" IS NOT NULL
        AND "issuedReference" IS NOT NULL
        AND "issuedById" IS NOT NULL
        AND "settlementDueDate" IS NOT NULL
    )
    AND ("issuedMinor" IS NULL) = ("issuedAt" IS NULL)
    AND ("issuedMinor" IS NULL) = ("issuedTransactionDate" IS NULL)
    AND ("issuedMinor" IS NULL) = ("issuedReference" IS NULL)
    AND ("issuedMinor" IS NULL) = ("issuedById" IS NULL)
    AND ("issuedMinor" IS NULL) = ("settlementDueDate" IS NULL)
);

CREATE TABLE "AdvanceDeadlineExtension" (
    "id" TEXT NOT NULL,
    "advanceId" TEXT NOT NULL,
    "previousDueDate" DATE NOT NULL,
    "newDueDate" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdvanceDeadlineExtension_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AdvanceDeadlineExtension_advanceId_createdAt_idx"
    ON "AdvanceDeadlineExtension"("advanceId", "createdAt");

ALTER TABLE "AdvanceDeadlineExtension"
    ADD CONSTRAINT "AdvanceDeadlineExtension_advanceId_fkey"
    FOREIGN KEY ("advanceId") REFERENCES "Advance"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "AdvanceDeadlineExtension"
    ADD CONSTRAINT "AdvanceDeadlineExtension_actorId_fkey"
    FOREIGN KEY ("actorId") REFERENCES "User"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "AdvanceDeadlineExtension"
    ADD CONSTRAINT "AdvanceDeadlineExtension_newDueDate_after_previous"
    CHECK ("newDueDate" > "previousDueDate");

ALTER TABLE "AdvanceDeadlineExtension"
    ADD CONSTRAINT "AdvanceDeadlineExtension_reason_non_empty"
    CHECK (btrim("reason") <> '');

-- 5. AdvanceSettlement Scenario 4 safe design (conditional nullability + refined E03 + dual-mode CHECK)
ALTER TABLE "AdvanceSettlement"
    ALTER COLUMN "expenseId" DROP NOT NULL,
    ADD COLUMN "mode" "AdvanceSettlementMode" NOT NULL DEFAULT 'EXPENSE_RECONCILIATION',
    ADD COLUMN "reconciliationConfirmedById" TEXT,
    ADD COLUMN "reconciliationTransactionDate" DATE,
    ADD COLUMN "reconciliationReference" TEXT,
    ADD COLUMN "reconciliationNote" TEXT;

ALTER TABLE "AdvanceSettlement"
    ADD CONSTRAINT "AdvanceSettlement_reconciliationConfirmedById_fkey"
    FOREIGN KEY ("reconciliationConfirmedById") REFERENCES "User"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "AdvanceSettlement"
    ADD CONSTRAINT "AdvanceSettlement_mode_expense_coherent"
    CHECK (
        ("mode" = 'EXPENSE_RECONCILIATION' AND "expenseId" IS NOT NULL)
        OR ("mode" = 'FULL_RETURN_WITHOUT_EXPENSE' AND "expenseId" IS NULL AND "unlinkedAt" IS NULL)
    );

ALTER TABLE "AdvanceSettlement"
    ADD CONSTRAINT "AdvanceSettlement_reconciliationReference_non_empty"
    CHECK ("reconciliationReference" IS NULL OR btrim("reconciliationReference") <> '');

ALTER TABLE "AdvanceSettlement"
    ADD CONSTRAINT "AdvanceSettlement_reconciliationNote_non_empty"
    CHECK ("reconciliationNote" IS NULL OR btrim("reconciliationNote") <> '');

-- Refine E03 partial unique index for expenseId while preserving AdvanceSettlement_one_active_per_advance
DROP INDEX "AdvanceSettlement_one_active_per_expense";
CREATE UNIQUE INDEX "AdvanceSettlement_one_active_per_expense"
    ON "AdvanceSettlement" ("expenseId")
    WHERE "unlinkedAt" IS NULL AND "expenseId" IS NOT NULL;

-- Replace settled snapshot CHECK to enforce coherent arithmetic in BOTH modes (Scenarios 1-3 & Scenario 4)
ALTER TABLE "AdvanceSettlement" DROP CONSTRAINT "AdvanceSettlement_settled_snapshot";
ALTER TABLE "AdvanceSettlement" ADD CONSTRAINT "AdvanceSettlement_settled_snapshot" CHECK (
    (
        "settledAt" IS NULL
        AND "mode" = 'EXPENSE_RECONCILIATION'
    )
    OR (
        "settledAt" IS NOT NULL
        AND "mode" = 'EXPENSE_RECONCILIATION'
        AND "expenseVersion" IS NOT NULL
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
    OR (
        "settledAt" IS NOT NULL
        AND "mode" = 'FULL_RETURN_WITHOUT_EXPENSE'
        AND "expenseId" IS NULL
        AND "expenseVersion" IS NULL
        AND "issuedMinor" IS NOT NULL
        AND "issuedMinor" > 0
        AND "justifiedMinor" = 0
        AND "dueToVolunteerMinor" = 0
        AND "dueToOrganizationMinor" = "issuedMinor"
        AND "returnRecordedAt" IS NOT NULL
        AND "reconciliationConfirmedById" IS NOT NULL
        AND "reconciliationTransactionDate" IS NOT NULL
        AND "reconciliationReference" IS NOT NULL
        AND btrim("reconciliationReference") <> ''
    )
);

-- 6. FinancialMovement append-only external movement record (zero rows for Scenario 2 E == A)
CREATE TABLE "FinancialMovement" (
    "id" TEXT NOT NULL,
    "movementType" "FinancialMovementType" NOT NULL,
    "advanceId" TEXT NOT NULL,
    "expenseId" TEXT,
    "settlementId" TEXT,
    "branch" "Branch" NOT NULL,
    "project" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "transactionDate" DATE NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reference" TEXT NOT NULL,
    "confirmedById" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,

    CONSTRAINT "FinancialMovement_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "FinancialMovement_idempotencyKey_key"
    ON "FinancialMovement"("idempotencyKey");

CREATE INDEX "FinancialMovement_branch_transactionDate_idx"
    ON "FinancialMovement"("branch", "transactionDate");

CREATE INDEX "FinancialMovement_project_transactionDate_idx"
    ON "FinancialMovement"("project", "transactionDate");

CREATE INDEX "FinancialMovement_advanceId_recordedAt_idx"
    ON "FinancialMovement"("advanceId", "recordedAt");

CREATE INDEX "FinancialMovement_settlementId_idx"
    ON "FinancialMovement"("settlementId");

ALTER TABLE "FinancialMovement"
    ADD CONSTRAINT "FinancialMovement_advanceId_fkey"
    FOREIGN KEY ("advanceId") REFERENCES "Advance"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "FinancialMovement"
    ADD CONSTRAINT "FinancialMovement_expenseId_fkey"
    FOREIGN KEY ("expenseId") REFERENCES "Expense"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "FinancialMovement"
    ADD CONSTRAINT "FinancialMovement_settlementId_fkey"
    FOREIGN KEY ("settlementId") REFERENCES "AdvanceSettlement"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "FinancialMovement"
    ADD CONSTRAINT "FinancialMovement_confirmedById_fkey"
    FOREIGN KEY ("confirmedById") REFERENCES "User"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "FinancialMovement"
    ADD CONSTRAINT "FinancialMovement_amountMinor_positive"
    CHECK ("amountMinor" > 0);

ALTER TABLE "FinancialMovement"
    ADD CONSTRAINT "FinancialMovement_reference_non_empty"
    CHECK (btrim("reference") <> '');

-- 7. AdvanceDocument & AdvanceDocumentRevision (PostgreSQL bytea + ADV-YYYY-NNNNNN sequence)
CREATE SEQUENCE IF NOT EXISTS "advance_document_number_seq"
    START WITH 1 INCREMENT BY 1 NO MINVALUE NO MAXVALUE CACHE 1;

CREATE TABLE "AdvanceDocument" (
    "id" TEXT NOT NULL,
    "advanceId" TEXT NOT NULL,
    "kind" "AdvanceDocumentKind" NOT NULL,
    "documentNumber" TEXT NOT NULL,
    "lifecycleStatus" "DocumentLifecycleStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidedAt" TIMESTAMP(3),
    "voidReason" TEXT,

    CONSTRAINT "AdvanceDocument_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AdvanceDocument_documentNumber_key"
    ON "AdvanceDocument"("documentNumber");

CREATE INDEX "AdvanceDocument_advanceId_idx"
    ON "AdvanceDocument"("advanceId");

CREATE INDEX "AdvanceDocument_advanceId_kind_lifecycleStatus_idx"
    ON "AdvanceDocument"("advanceId", "kind", "lifecycleStatus");

ALTER TABLE "AdvanceDocument"
    ADD CONSTRAINT "AdvanceDocument_advanceId_fkey"
    FOREIGN KEY ("advanceId") REFERENCES "Advance"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "AdvanceDocumentRevision" (
    "id" TEXT NOT NULL,
    "advanceDocumentId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "advanceRowVersionAtGeneration" INTEGER NOT NULL,
    "templateVersion" TEXT NOT NULL,
    "generatedById" TEXT NOT NULL,
    "generatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fullPdfBytes" BYTEA NOT NULL,
    "redactedPdfBytes" BYTEA NOT NULL,
    "fullSha256" TEXT NOT NULL,
    "redactedSha256" TEXT NOT NULL,

    CONSTRAINT "AdvanceDocumentRevision_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AdvanceDocumentRevision_advanceDocumentId_revision_key"
    ON "AdvanceDocumentRevision"("advanceDocumentId", "revision");

CREATE INDEX "AdvanceDocumentRevision_advanceDocumentId_idx"
    ON "AdvanceDocumentRevision"("advanceDocumentId");

ALTER TABLE "AdvanceDocumentRevision"
    ADD CONSTRAINT "AdvanceDocumentRevision_advanceDocumentId_fkey"
    FOREIGN KEY ("advanceDocumentId") REFERENCES "AdvanceDocument"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "AdvanceDocumentRevision"
    ADD CONSTRAINT "AdvanceDocumentRevision_generatedById_fkey"
    FOREIGN KEY ("generatedById") REFERENCES "User"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "AdvanceDocumentRevision"
    ADD CONSTRAINT "AdvanceDocumentRevision_revision_positive"
    CHECK ("revision" >= 1);

ALTER TABLE "AdvanceDocumentRevision"
    ADD CONSTRAINT "AdvanceDocumentRevision_rowVersion_positive"
    CHECK ("advanceRowVersionAtGeneration" >= 1);

ALTER TABLE "AdvanceDocumentRevision"
    ADD CONSTRAINT "AdvanceDocumentRevision_sha256_format"
    CHECK ("fullSha256" ~ '^[0-9a-f]{64}$' AND "redactedSha256" ~ '^[0-9a-f]{64}$');
