# Incident Response Runbooks

This document defines the incident response process and concrete runbooks for the Homelab Orchestrator. All RTO/RPO targets assume the production podman-compose stack on `192.168.100.100` with PostgreSQL and Redis running as containers.

## Response objectives

| Metric | Target     | Notes                                                                    |
| ------ | ---------- | ------------------------------------------------------------------------ |
| RPO    | 15 minutes | Achieved via WAL archiving and continuous PostgreSQL backups.            |
| RTO    | 1 hour     | Restoring from a base backup + WAL replay on a replacement VM.           |
| MTTD   | 5 minutes  | Health checks and monitoring alerts route to the on-call channel.        |
| MTTR   | 30 minutes | For single-service failures (API restart, Redis restart, migration fix). |

## Severity levels

- **SEV-1** — Complete orchestrator unavailability or data-loss risk (e.g. database corruption, total VM loss, compromised admin credentials).
- **SEV-2** — Major feature degradation (e.g. backups failing, deploy engine stuck, OpenBao sealed).
- **SEV-3** — Minor degradation or security investigation (e.g. suspicious login, one provider unreachable).

## General incident flow

1. **Detect** via `/health/ready`, Prometheus alerts, or user report.
2. **Triage** using the runbooks below; assign a severity.
3. **Communicate** in the incident channel: summary, severity, customer impact, ETA.
4. **Mitigate** first, then investigate root cause.
5. **Resolve** and schedule a post-mortem for SEV-1/SEV-2 within 48 hours.

## Runbook: database corruption / PITR

1. Stop the API container to prevent further writes.
2. Identify the last known good timestamp.
3. Follow `docs/operations/pitr.md` to restore PostgreSQL from a base backup + WAL archive.
4. Verify schema with `pnpm db:migrate:status`.
5. Start API and run smoke tests against `/health/ready`.

## Runbook: total orchestrator loss

1. Provision a replacement VM with the same podman-compose prerequisites.
2. Restore SSH deploy key and `/opt/orchestrator/.env` (contains database connection config and SecretsBackend credentials).
3. Restore PostgreSQL data from the latest base backup + WAL archive (see PITR runbook).
4. Clone the repository and run `podman compose up -d --build`.
5. The entrypoint applies pending migrations and loads platform secrets from the configured SecretsBackend.
6. Verify TLS certificates, DNS records, and Cloudflare tunnels.
7. Run end-to-end smoke tests (login, list servers, list services).

## Runbook: OpenBao unseal failure

1. Check OpenBao container status and logs.
2. If the pod restarted, unseal with the unseal keys stored in the password manager.
3. Verify the transit engine and KV path are reachable from the API.
4. If unseal keys are lost, restore OpenBao Raft snapshot from backup.
5. Rotate any secrets that may have been exposed during the outage.

## Runbook: compromised admin account

1. Disable the compromised user account in the database:
   ```sql
   UPDATE "User" SET "isActive" = false WHERE email = 'attacker@example.com';
   ```
2. Terminate all sessions for the user.
3. Rotate the `JWT_SECRET` and restart the API (forces re-authentication).
4. Audit recent actions via the `AuditLog` table.
5. Force password reset and MFA re-enrollment for the user.
6. Review org membership and API keys created by the account.

## Runbook: failed migration

1. Check migration logs and `prisma migrate status`.
2. If the migration is partially applied and cannot be repaired, put the API in maintenance mode.
3. Follow the rollback procedure in `docs/operations/database-migrations.md`.
4. Restore the previous container image.
5. Verify schema consistency and run smoke tests.

## Runbook: suspicious API activity

1. Query recent audit logs:
   ```sql
   SELECT * FROM "AuditLog" WHERE "createdAt" > now() - interval '1 hour' ORDER BY "createdAt" DESC;
   ```
2. Look for unexpected `LOGIN` failures, `ORG_UPDATED`, or `PASSWORD_CHANGED` events.
3. If a pattern is found, rotate relevant credentials and disable affected users.
4. Capture logs and preserve evidence for review.

## Contacts and escalation

- Primary on-call: `#incidents`
- Escalation: platform/SRE lead
- Security incidents: follow the compromised-admin runbook and rotate all platform secrets.

## Validation

Run a tabletop drill or staging exercise at least quarterly for:

- Database point-in-time restore
- Total orchestrator rebuild from backup
- OpenBao unseal

Update this document after each drill or real incident.
