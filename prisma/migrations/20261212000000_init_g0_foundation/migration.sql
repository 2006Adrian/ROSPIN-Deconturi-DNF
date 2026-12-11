-- CreateEnum
CREATE TYPE "Branch" AS ENUM ('BUCURESTI', 'CLUJ_NAPOCA', 'TIMISOARA', 'PITESTI', 'BUZAU');

-- CreateEnum
CREATE TYPE "Role" AS ENUM ('ADMIN', 'COORDONATOR_FILIALA', 'RESPONSABIL_VOLUNTARI', 'FINANCIAR', 'EDITOR_CURS', 'EDITOR_STIRI', 'STAFF_EVENIMENT', 'VOLUNTAR', 'PARTICIPANT');

-- CreateEnum
CREATE TYPE "ExpenseStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'VERIFIED', 'PAID', 'REJECTED');

-- CreateEnum
CREATE TYPE "DocumentType" AS ENUM ('FISCAL_RECEIPT', 'INVOICE', 'RECEIPT');

-- CreateEnum
CREATE TYPE "AttachmentSensitivityStatus" AS ENUM ('STANDARD', 'RESTRICTED_SENSITIVE', 'UNCLASSIFIED');

-- CreateEnum
CREATE TYPE "AttachmentClassificationSource" AS ENUM ('UPLOADER_ATTESTATION', 'FINANCE_REVIEW', 'DEMO_FIXTURE');

-- CreateEnum
CREATE TYPE "DocumentLifecycleStatus" AS ENUM ('ACTIVE', 'VOIDED');

-- CreateEnum
CREATE TYPE "DocumentRevisionKind" AS ENUM ('PRE_PAYMENT', 'FINAL');

-- CreateEnum
CREATE TYPE "DocumentGenerationStatus" AS ENUM ('VERIFIED', 'PAID');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "birthDate" DATE,
    "branch" "Branch",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "syntheticParentalConsentRecorded" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserRole" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" "Role" NOT NULL,
    "branch" "Branch",

    CONSTRAINT "UserRole_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "details" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PointTransaction" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "points" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PointTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Expense" (
    "id" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "project" TEXT,
    "branch" "Branch" NOT NULL,
    "status" "ExpenseStatus" NOT NULL DEFAULT 'DRAFT',
    "iban" TEXT,
    "totalMinor" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "expenseContentVersion" INTEGER NOT NULL DEFAULT 1,
    "rejectionReason" TEXT,
    "submittedAt" TIMESTAMP(3),
    "approvedAt" TIMESTAMP(3),
    "verifiedAt" TIMESTAMP(3),
    "paidAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Expense_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExpenseLine" (
    "id" TEXT NOT NULL,
    "expenseId" TEXT NOT NULL,
    "date" DATE,
    "supplier" TEXT,
    "documentType" "DocumentType",
    "documentNumber" TEXT,
    "amountMinor" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExpenseLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Attachment" (
    "id" TEXT NOT NULL,
    "expenseLineId" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "originalName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" TEXT,
    "sensitivityStatus" "AttachmentSensitivityStatus" NOT NULL DEFAULT 'UNCLASSIFIED',
    "classificationSource" "AttachmentClassificationSource" NOT NULL DEFAULT 'UPLOADER_ATTESTATION',
    "classifiedById" TEXT,
    "classifiedAt" TIMESTAMP(3),
    "redactedStorageKey" TEXT,
    "redactedSha256" TEXT,
    "redactionVerifiedById" TEXT,
    "redactionVerifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Attachment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExpenseDocument" (
    "id" TEXT NOT NULL,
    "expenseId" TEXT NOT NULL,
    "documentNumber" TEXT NOT NULL,
    "expenseContentVersion" INTEGER NOT NULL,
    "lifecycleStatus" "DocumentLifecycleStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidedAt" TIMESTAMP(3),
    "voidReason" TEXT,

    CONSTRAINT "ExpenseDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExpenseDocumentRevision" (
    "id" TEXT NOT NULL,
    "expenseDocumentId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "kind" "DocumentRevisionKind" NOT NULL,
    "statusAtGeneration" "DocumentGenerationStatus" NOT NULL,
    "expenseRowVersionAtGeneration" INTEGER NOT NULL,
    "templateVersion" TEXT NOT NULL,
    "generatedById" TEXT NOT NULL,
    "generatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fullPdfBytes" BYTEA NOT NULL,
    "redactedPdfBytes" BYTEA NOT NULL,
    "fullSha256" TEXT NOT NULL,
    "redactedSha256" TEXT NOT NULL,

    CONSTRAINT "ExpenseDocumentRevision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE INDEX "UserRole_userId_idx" ON "UserRole"("userId");

-- CreateIndex
CREATE INDEX "UserRole_role_branch_idx" ON "UserRole"("role", "branch");

-- CreateIndex
CREATE UNIQUE INDEX "UserRole_userId_role_branch_key" ON "UserRole"("userId", "role", "branch");

-- CreateIndex
CREATE INDEX "AuditLog_entity_entityId_idx" ON "AuditLog"("entity", "entityId");

-- CreateIndex
CREATE INDEX "AuditLog_actorId_createdAt_idx" ON "AuditLog"("actorId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PointTransaction_idempotencyKey_key" ON "PointTransaction"("idempotencyKey");

-- CreateIndex
CREATE INDEX "PointTransaction_userId_createdAt_idx" ON "PointTransaction"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "Expense_authorId_idx" ON "Expense"("authorId");

-- CreateIndex
CREATE INDEX "Expense_branch_status_idx" ON "Expense"("branch", "status");

-- CreateIndex
CREATE INDEX "Expense_project_paidAt_idx" ON "Expense"("project", "paidAt");

-- CreateIndex
CREATE INDEX "ExpenseLine_expenseId_idx" ON "ExpenseLine"("expenseId");

-- CreateIndex
CREATE UNIQUE INDEX "Attachment_storageKey_key" ON "Attachment"("storageKey");

-- CreateIndex
CREATE UNIQUE INDEX "Attachment_redactedStorageKey_key" ON "Attachment"("redactedStorageKey");

-- CreateIndex
CREATE INDEX "Attachment_expenseLineId_idx" ON "Attachment"("expenseLineId");

-- CreateIndex
CREATE INDEX "Attachment_sha256_idx" ON "Attachment"("sha256");

-- CreateIndex
CREATE UNIQUE INDEX "ExpenseDocument_documentNumber_key" ON "ExpenseDocument"("documentNumber");

-- CreateIndex
CREATE INDEX "ExpenseDocument_expenseId_idx" ON "ExpenseDocument"("expenseId");

-- CreateIndex
CREATE INDEX "ExpenseDocument_expenseId_lifecycleStatus_idx" ON "ExpenseDocument"("expenseId", "lifecycleStatus");

-- CreateIndex
CREATE INDEX "ExpenseDocumentRevision_expenseDocumentId_idx" ON "ExpenseDocumentRevision"("expenseDocumentId");

-- CreateIndex
CREATE UNIQUE INDEX "ExpenseDocumentRevision_expenseDocumentId_revision_key" ON "ExpenseDocumentRevision"("expenseDocumentId", "revision");

-- AddForeignKey
ALTER TABLE "UserRole" ADD CONSTRAINT "UserRole_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PointTransaction" ADD CONSTRAINT "PointTransaction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExpenseLine" ADD CONSTRAINT "ExpenseLine_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "Expense"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_expenseLineId_fkey" FOREIGN KEY ("expenseLineId") REFERENCES "ExpenseLine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_classifiedById_fkey" FOREIGN KEY ("classifiedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_redactionVerifiedById_fkey" FOREIGN KEY ("redactionVerifiedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExpenseDocument" ADD CONSTRAINT "ExpenseDocument_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "Expense"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExpenseDocumentRevision" ADD CONSTRAINT "ExpenseDocumentRevision_expenseDocumentId_fkey" FOREIGN KEY ("expenseDocumentId") REFERENCES "ExpenseDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExpenseDocumentRevision" ADD CONSTRAINT "ExpenseDocumentRevision_generatedById_fkey" FOREIGN KEY ("generatedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- [DECISION] E05: PostgreSQL sequence for unique ExpenseDocument numbering (never count()+1)
CREATE SEQUENCE IF NOT EXISTS "expense_document_number_seq" START WITH 1 INCREMENT BY 1 NO MINVALUE NO MAXVALUE CACHE 1;

-- [V1 §3.3 / DECISION E09]: Database-level integrity CHECK constraints
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_totalMinor_non_negative" CHECK ("totalMinor" >= 0);
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_versions_positive" CHECK ("version" >= 1 AND "expenseContentVersion" >= 1);
ALTER TABLE "ExpenseLine" ADD CONSTRAINT "ExpenseLine_amountMinor_positive" CHECK ("amountMinor" IS NULL OR "amountMinor" > 0);
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_sizeBytes_positive" CHECK ("sizeBytes" > 0);
ALTER TABLE "ExpenseDocumentRevision" ADD CONSTRAINT "ExpenseDocumentRevision_revision_positive" CHECK ("revision" >= 1);

