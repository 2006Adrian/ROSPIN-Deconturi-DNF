# ROSPIN Deconturi technical handover

The delivery candidate uses the G0 profile. Run the [five-minute demo](demo-guide.md) on fictional data
and use the [README](../README.md) for a clean start and the four official acceptance checks.
The [G0 release sign-off](decisions/G0-release-signoff.md) and [G0 gate report](qa-reports/G0-gate-report.md)
record the sign-off and verification evidence. Record the final commit, reviewer, and date with each
subsequent gate report.

## Fifteen-minute technical handover

| Minutes | Show | Handover reference |
|---|---|---|
| 0–3 | Start Docker Compose. Show Romanian and English login, the seed roles, and isolated volumes. | [Startup and seed](../README.md#single-command-clean-machine-startup) |
| 3–6 | Trace the volunteer, coordinator and finance flow from an expense route to the workflow service and PostgreSQL. | [API contract](api-contract.md), [domain contracts](domain-contracts/README.md) |
| 6–9 | Show scoped permissions, masked IBAN, private attachments, numbered PDFs, and the change plus audit written together. | [Technical Errata](ROSPIN_Deconturi_Technical_Errata.md), [acceptance checks](../README.md#step-by-step-acceptance-walkthrough-ac-1ac-4) |
| 9–12 | Show Prisma migration order, persistent storage, the license inventory, and the QA evidence. | [Local development and verification](../README.md#local-development-without-running-app-in-docker), [licenses](licenses.md) |
| 12–15 | Confirm the delivery commit, open policy decisions, demo defaults, and who will review the next release profile. | [Limitations](limitations.md), [README](../README.md) |

## Delivery profiles

| Area | G0 delivery | Follow-up |
|---|---|---|
| Expense workflow | Active. Manual receipt entry, approval, verification, payment marking, PDF registry and monthly CSV. | Keep `AC-1`–`AC-4` green when evaluating extensions. |
| Local receipt intelligence | Server-side OCR and duplicate review are available in the repository. The default profile keeps their flags off. | Review the human confirmation interface, repeat the offline OCR smoke test and obtain independent G1 acceptance. The benchmark uses fictional documents. |
| Budgets and advances | Flags remain off. | Await the two accounting decisions documented in #36 and #37 before evaluating financial behavior. |
| XLSX, revisions and notifications | Flags remain off in G0. | Review each G2 change and run the integrated release matrix before activating it in a delivery profile. |

## Release record

- The working public MIT repository is [2006Adrian/ROSPIN-Deconturi-DNF](https://github.com/2006Adrian/ROSPIN-Deconturi-DNF).
- The mentor records the clean-machine acceptance result and the exact delivered commit. Confirm the
  official ROSPIN organization repository separately as part of handover.
- Keep backups of the demo PostgreSQL and attachment volumes private. The README describes persistence,
  restart behavior, and the explicit demo reset. Adopt and demonstrate the backup/restore procedure
  once the operations PR has passed review and has been integrated.
- Record independent G1 and G2 QA links when those profiles are signed off. The G0 report applies to G0.

## Developer regression checkpoint

At commit `671f677`, the existing acceptance and privacy suites passed against PostgreSQL in five
profiles, with six tests per profile. The profiles were G0, image OCR, OCR plus PDF extraction,
duplicates, and the combined receipt intelligence profile. Budget and advance flags were off in each.

```sh
npm run prisma:generate
npm run check:licenses
npx vitest run tests/acceptance tests/security --no-file-parallelism
```

These runs provide regression evidence for #25. The reviewer still records independent acceptance for
the selected release profile and confirms the extension-specific gates.
