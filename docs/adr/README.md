# Architecture Decision Records (ADRs)

This directory records significant architectural decisions made in the Homelab Orchestrator project. Each ADR explains the context, decision, and consequences of a major design choice.

## Decision log

| ID      | Title                                  | Status   | Date       | Superseded by |
| ------- | -------------------------------------- | -------- | ---------- | ------------- |
| ADR-001 | Authentication model                   | Accepted | 2026-08-15 | —             |
| ADR-002 | Secret storage                         | Accepted | 2026-08-15 | —             |
| ADR-003 | Multi-tenancy                          | Accepted | 2026-08-15 | —             |
| ADR-004 | Deployment architecture                | Accepted | 2026-08-15 | —             |
| ADR-005 | Per-VM disk encryption                 | Accepted | 2026-09-30 | —             |
| ADR-006 | Instance provisioning secret bootstrap | Proposed | 2026-10-04 | —             |

## How to add a new ADR

1. Copy the structure of an existing ADR file.
2. Use the next sequential ID (`ADR-005-<short-title>.md`).
3. Include the required sections: Status, Context, Decision, Consequences.
4. If an earlier ADR is superseded, update its status to "Superseded" and set the "Superseded by" column above.
5. Update the decision log table in this README.

## Status definitions

- **Proposed** — Under discussion, not yet accepted.
- **Accepted** — Decision accepted and implemented (or being implemented).
- **Deprecated** — Decision no longer applies, but was not directly replaced.
- **Superseded** — Replaced by a newer ADR; link to the successor.
