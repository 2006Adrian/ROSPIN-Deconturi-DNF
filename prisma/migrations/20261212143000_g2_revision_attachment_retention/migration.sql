-- Additive historical attachment retention for ExpenseRevision (#26, #27, ADR-0002).
-- Keeps original and redacted storage keys referenced by submitted revisions so editing/replacing
-- current attachments on a REJECTED expense never deletes historically submitted files.

CREATE TABLE "ExpenseRevisionAttachment" (
    "id" TEXT NOT NULL,
    "expenseRevisionId" TEXT NOT NULL,
    "sourceAttachmentId" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "redactedStorageKey" TEXT,
    "originalName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" TEXT,
    "redactedSha256" TEXT,
    "sensitivityStatus" "AttachmentSensitivityStatus" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExpenseRevisionAttachment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ExpenseRevisionAttachment_sizeBytes_positive" CHECK ("sizeBytes" > 0)
);

CREATE UNIQUE INDEX "ExpenseRevisionAttachment_expenseRevisionId_sourceAttachmen_key"
    ON "ExpenseRevisionAttachment"("expenseRevisionId", "sourceAttachmentId");
CREATE INDEX "ExpenseRevisionAttachment_storageKey_idx"
    ON "ExpenseRevisionAttachment"("storageKey");
CREATE INDEX "ExpenseRevisionAttachment_redactedStorageKey_idx"
    ON "ExpenseRevisionAttachment"("redactedStorageKey");

ALTER TABLE "ExpenseRevisionAttachment"
    ADD CONSTRAINT "ExpenseRevisionAttachment_expenseRevisionId_fkey"
    FOREIGN KEY ("expenseRevisionId") REFERENCES "ExpenseRevision"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
