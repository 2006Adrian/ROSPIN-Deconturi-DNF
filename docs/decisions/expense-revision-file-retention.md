# Decision for submitted attachment retention

Status: **Implemented** for #26 / #27 via [`ADR-0002-g2-revisions-notifications.md`](./ADR-0002-g2-revisions-notifications.md)
and additive migration `prisma/migrations/20261212143000_g2_revision_attachment_retention/migration.sql`.

## Implemented mechanism

- `ExpenseRevisionAttachment` stores a private server-side reference keyed by `(expenseRevisionId, sourceAttachmentId)`
  together with `storageKey`, optional `redactedStorageKey`, and non-sensitive metadata (`originalName`, `mimeType`,
  `sizeBytes`, `sha256`, `redactedSha256`, `sensitivityStatus`).
- `revisionWorkflowHook` writes `ExpenseRevision` and all current line `ExpenseRevisionAttachment` rows in the same
  PostgreSQL transaction as the `SUBMITTED` transition. Storage keys never appear in `GET /api/expenses/:id/revisions`.
- Post-commit disk cleanup in `AttachmentService.remove()`, `AttachmentService.uploadRedacted()`, and
  `ExpenseService.remove()` checks `ExpenseRevisionAttachment` inside the database transaction and skips deleting any
  original or redacted storage key still referenced by a historical revision.
- `AttachmentService.reconcileOrphanedStorageFiles()` and offline orphan reconciliation retain the union of current
  `Attachment` keys and historical `ExpenseRevisionAttachment` keys.
- Access to current documents continues to enforce live expense permissions and E01 sensitivity review.
