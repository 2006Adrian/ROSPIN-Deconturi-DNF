# Proposed decision for submitted attachment retention

Status: pending maintainer review for #27. The current G2 draft keeps submitted line metadata and
attachment counts. A rejected expense can already replace or remove a current attachment. The
previously submitted file needs its own retention reference so that current editing continues to work.

Add a private revision-to-file reference, keyed by revision, attachment ID and storage key. Create the
reference in the same PostgreSQL transaction as the submitted revision. Keep both the original and the
redacted object keys when either existed at submission. The revision response can use an opaque
attachment reference. Storage keys and raw document text stay on the server.

When an attachment is removed or a redaction replaced, delete the current metadata through the
existing workflow. The post-commit storage cleanup must retain any key referenced by a revision.
The offline orphan reconciliation uses the union of current and historical storage references.
Access to historical documents must use current expense permissions and document sensitivity review.

This touches Foundation-owned migrations and Documents-owned storage lifecycle paths. Review the
additive migration and test the original and redacted versions across submit, reject, replacement,
cleanup and backup/restore before enabling the release profile.
