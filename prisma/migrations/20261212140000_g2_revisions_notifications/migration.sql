CREATE TYPE "NotificationType" AS ENUM (
    'EXPENSE_SUBMITTED', 'EXPENSE_RESUBMITTED', 'EXPENSE_APPROVED',
    'EXPENSE_VERIFIED', 'EXPENSE_PAID', 'EXPENSE_REJECTED'
);

CREATE TABLE "ExpenseRevision" (
    "id" TEXT NOT NULL,
    "expenseId" TEXT NOT NULL,
    "expenseVersion" INTEGER NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL,
    "snapshot" JSONB NOT NULL,
    "actorId" TEXT NOT NULL,
    CONSTRAINT "ExpenseRevision_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ExpenseRevision_positive_expense_version" CHECK ("expenseVersion" > 0),
    CONSTRAINT "ExpenseRevision_snapshot_object" CHECK (jsonb_typeof("snapshot") = 'object')
);

CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "type" "NotificationType" NOT NULL,
    "entity" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "eventKey" TEXT NOT NULL,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ExpenseRevision_expenseId_expenseVersion_key"
    ON "ExpenseRevision"("expenseId", "expenseVersion");
CREATE UNIQUE INDEX "Notification_recipientId_eventKey_key"
    ON "Notification"("recipientId", "eventKey");
CREATE INDEX "Notification_recipientId_readAt_createdAt_idx"
    ON "Notification"("recipientId", "readAt", "createdAt");
CREATE INDEX "Expense_branch_status_createdAt_idx"
    ON "Expense"("branch", "status", "createdAt");

ALTER TABLE "ExpenseRevision"
    ADD CONSTRAINT "ExpenseRevision_expenseId_fkey"
    FOREIGN KEY ("expenseId") REFERENCES "Expense"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ExpenseRevision"
    ADD CONSTRAINT "ExpenseRevision_actorId_fkey"
    FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Notification"
    ADD CONSTRAINT "Notification_recipientId_fkey"
    FOREIGN KEY ("recipientId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
