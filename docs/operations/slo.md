# Service Level Objectives, RPO and RTO

This document defines the operational targets for the Homelab Orchestrator platform. These numbers are the basis for backup scheduling, monitoring alerts, incident response priorities, and customer SLA discussions.

## Definitions

| Term                               | Meaning                                                     | Current target        |
| ---------------------------------- | ----------------------------------------------------------- | --------------------- |
| **RPO** (Recovery Point Objective) | Maximum acceptable data loss measured in time.              | 24 hours              |
| **RTO** (Recovery Time Objective)  | Maximum acceptable time to restore service after a failure. | 4 hours               |
| **SLO** (Service Level Objective)  | Target availability or performance over a rolling window.   | 99.5 % monthly uptime |
| **Error budget**                   | Allowed unavailability within the SLO window.               | ~3.6 hours / month    |

## How the targets are enforced

- **RPO** — the most frequent production backup schedule is daily (`postgres-daily`, `tfstate-daily`, `openbao-daily`). Daily backups plus point-in-time recovery (PITR) where enabled keep potential data loss within the 24-hour RPO.
- **RTO** — the disaster-recovery runbooks in `docs/operations/pitr.md` and `docs/operations/ha-deployment.md` define the restore steps. The RTO is validated at least quarterly by a documented restore drill.
- **SLO / error budget** — measured by the public health endpoints (`/health/live`, `/health/ready`) and synthetic probes. Monthly error-budget consumption is reviewed in the operations retrospective.

## Alert rules

Example Prometheus alert rules are maintained in `infrastructure/monitoring/alert-rules.yml`. Key alerts:

- `HomelabBackupTooOld` — fires when the newest successful backup for a schedule is older than the schedule interval plus a 1-hour grace period.
- `HomelabDependencyDown` — fires when Postgres, Redis, or OpenBao is unreachable from the orchestrator for more than 2 minutes.
- `HomelabHighErrorRate` — fires when the API 5xx rate exceeds 1 % over a 5-minute window.

## Review cadence

These objectives are reviewed quarterly or after any significant architecture change. Changes are recorded as an ADR when they affect the deployment model or backup strategy.
