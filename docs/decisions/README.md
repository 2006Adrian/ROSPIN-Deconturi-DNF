# Architecture & Mentor Policy Decisions (`docs/decisions/`)

Use this directory to record:

1. Written ROSPIN mentor clarifications resolving `BLOCKED_POLICY` issues (`#33`–`#39`), including: date, mentor name/role, question, decision, source, and impact (`Technical Errata` §21).
2. Post-freeze `CONTRACT_CHANGE` ADRs modifying `prisma/schema.prisma`, `prisma/migrations/**`, `docs/api-contract.md`, or `docs/domain-contracts/**` (`Technical Errata` §19, `AGENTS.md` §5).

## Index

- [G0 Release Sign-Off](G0-release-signoff.md) — Formal G0 Core MVP release gate sign-off (`#2`)
- [ADR-0001](ADR-0001-g1-additive-schema.md) — Additive G1 schema and PostgreSQL integrity constraints (`#18`)
- [ADR-0002](ADR-0002-g2-revisions-notifications.md) — Additive G2 revisions, historical attachment retention, and notifications (`#26`)
- [Submitted Attachment Retention](expense-revision-file-retention.md) — Historical revision file retention mechanism (`#26`, `#27`)
- [G2 Operations Runbook](G2-operations.md) — Local Compose backup, restore, storage reconciliation, and readiness probes (`#30`)
- [Mentor Feedback & Product Direction (2026-12-12)](2026-12-12-mentor-feedback-product-direction.md) — Written Dec 12 ROSPIN mentor clarifications, official Google Form & CUI (`45667935`), and disposition of `#33`–`#39`
- [ADR-0003](ADR-0003-roadmap-reconciliation-post-mentor-feedback.md) — Post-mentor-feedback governance, superseded V1/V2/Errata passages, priority tiers, dependency graph, and developer execution plan (`#69`–`#73`)
- [ADR-0004](ADR-0004-mentor-feedback-contracts-schema.md) — Official ROSPIN project catalog, additive Google Form / foreign-currency fields, and automatic OCR-redaction schema & API contracts (`#69`)
