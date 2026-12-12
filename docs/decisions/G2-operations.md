# Local Compose backup and readiness

Run the commands from the repository root with Node.js and Docker Compose.
The backup briefly stops the Compose application's only writer while PostgreSQL and
the private attachment volume are copied. The application resumes after the snapshot.
Use a private backup path. The archive contains all demo files, including restricted attachments.

```sh
docker compose -p rospin-demo up -d --build
node scripts/backup.mjs rospin-demo ../private-backups/rospin-demo
node scripts/restore.mjs ../private-backups/rospin-demo rospin-restore-check
node scripts/backup-reconcile.mjs rospin-demo
```

Create the parent backup directory before running the command. Restore requires a new
Compose project and leaves PostgreSQL running for inspection. Stop the original application
before starting the restored application's port mapping. The restore compares SHA-256 hashes of both artifacts, per-file storage proofs, expense,
attachment, revision, and revision-attachment row counts, and the audit digest, and rejects
archives containing symlinks, special files, or traversal paths before extraction. It discards
the new project's resources if verification fails.
The reconciliation command stops the application's writer, checks both current `Attachment`
and historical `ExpenseRevisionAttachment` references (`ADR-0002`), recovers referenced staging
files, and removes unreferenced storage objects. Take a backup first if you need to keep
unreferenced files.

`GET /api/health` verifies that the application process can answer. `GET /api/ready`
also checks the migrated database and access to the private storage directory.
The logs and responses identify the failed check without serializing errors or input data.
