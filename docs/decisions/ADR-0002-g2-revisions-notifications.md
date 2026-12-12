# ADR-0002 — Additive G2 revisions, historical attachment retention, and notifications

- **Issue:** `#26` / `G2-01` (`CONTRACT_CHANGE`)
- **Date:** 2026-12-12
- **Status:** Accepted (independent review + maintainer approval in `#58`)
- **Sources:** V2 §§2.1, 3, 8–11; Technical Errata `E07`, `E11`, `E14`, `E17`; `AGENTS.md` §§5–6, 8

## Decision

Two additive migrations extend the schema without modifying any existing G0 or G1 table, column, or row:

1. `20261212140000_g2_revisions_notifications` adds `ExpenseRevision`, `Notification`, `NotificationType`, and the operational queue index `Expense(branch, status, createdAt)`.
2. `20261212143000_g2_revision_attachment_retention` adds `ExpenseRevisionAttachment` to preserve private server-side storage references (`storageKey`, `redactedStorageKey`) for attachments present at submission time.

## Key Design Choices

- **Sanitized snapshots (`E07`):** `ExpenseRevisionSnapshotSchema` is an explicit allowlist of submitted project, branch, integer `totalMinor`, and line metadata (`date`, `supplier`, `documentType`, `documentNumber`, `amountMinor`, `attachmentCount`). IBANs, raw OCR text, and storage paths are strictly rejected.
- **Historical attachment binary retention (`V2 §9`):** `ExpenseRevisionAttachment` records immutable references to submitted original and redacted storage keys without a foreign key back to `Attachment`, so authors can edit or replace current attachments on a `REJECTED` expense while storage deletion and offline orphan reconciliation retain any key still referenced by a submitted revision. Storage keys are never serialized to clients.
- **Deduplicated notifications (`NOT-01`):** `Notification` enforces `@@unique([recipientId, eventKey])` in PostgreSQL so retried workflow events cannot produce duplicate notifications, stores typed metadata only (never IBAN or raw document content), and requires live expense visibility checks on read and mark-read.
- **Deterministic hook ordering (`E11`):** `G2_WORKFLOW_HOOK_ORDER` fixes `expenseRevision` (`200`) before `notification` (`210`) inside the same PostgreSQL transaction as the workflow transition.
- **Safe defaults:** `XLSX_EXPORT_ENABLED` and `NOTIFICATIONS_ENABLED` remain `false` by default; `GET /api/reports/export` keeps CSV as the default format.
