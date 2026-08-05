# APEX Service Expansion — Implementation Plan

## 1. Existing mechanisms to reuse (do NOT rebuild)

- **Jobs**: handlers in `apps/api/src/jobs/handlers/*.ts`, registered in `processor.ts` `handlers` map + `isSystemJob` list; repeatable jobs seeded in `initializeBackupSchedules()`. `JobLogger` writes to `JobLog`. Pattern: route creates `Job` row → `jobQueue.add()` → handler runs.
- **Backups**: `apps/api/src/services/backup.ts` (`BackupService`) — restic-based, types `POSTGRES_DUMP | TF_STATE | OPENBAO_SNAPSHOT | VM_SNAPSHOT | SERVICE_DATA | CONFIG_FILES`; `backup-create.ts`/`backup-restore.ts` handlers switch on type; routes in `routes/backups.ts` (platform-admin); schedules seeded disabled-by-default.
- **Monitoring**: `apps/api/src/services/monitor.ts` (`MonitorService.collectAll()`) — probes from service.yaml `healthCheck`, server stats, queue depth, backup freshness, cert expiry; alert rules (`AlertRule.metric` is a free-form string mapped in `extractMetric`), seeded defaults, `health-check` system job every 60s.
- **Secrets**: OpenBao KV per service (`readServiceSecrets/writeServiceSecrets(slug, id)`); Oracle DB registered with the **OpenBao Database Engine** at deploy (`registerWithDatabaseEngine` in `deploy/secrets.ts`) → dynamic creds + root rotation already exist; `SecretRotationService` + `rotate-credentials` job.
- **SSH**: `buildSshArgs()/sshExec()/resolveProviderKeyPath()` in `apps/api/src/services/deploy/ssh.ts`; key at `/run/secrets/ssh_key`, jump host from provider credentials; rsync available in the api image.
- **SSL/DNS**: Traefik has ACME (`acme_email`); `configureServiceDns()` (deploy/cloudflare.ts) creates CF CNAME + tunnel ingress per service; Traefik gets dynamic config from the orchestrator (`/api/traefik/config`).
- **Keycloak**: deployable service; deploy-engine step 14 stores KC admin creds in system config `auth.keycloak`; orchestrator OIDC auth already works against it.
- **APEX specifics**: SQLcl is installed on the DB VM at `/opt/oracle/sqlcl` (`install-sqlcl.sh`); install scripts are version-parameterized (`install-ords.sh --version`, `install-tomcat.sh`); workspace creation SQL already exists (`create-workspace.sh`, uses `apex_instance_admin` — direct DML on `wwv_flow_*` is forbidden per CLAUDE.md); install scripts land in `/opt/install/scripts` on the VMs; the OpenBao Agent already renders `workspace_password` to `/var/lib/openbao-agent/rendered/workspace-password` on the DB VM.

## 2. Gotchas discovered that shape the plan

1. **`terraform output -json` shape**: `service.outputs` entries are `{value, type}` objects — must unwrap (deploy-engine and `extractVmIds` show both shapes handled).
2. **APEX services have `ipAddress = NULL` today**: deploy-engine step 8 only reads `vm_ip`/`ip_address`/`public_ip` outputs, and apex emits only `db_vm_ip`/`web_vm_ip`. Consequence: the existing monitor **skips apex entirely** and `configureServiceDns` never ran for it. Every new feature must resolve IPs from outputs; a small backfill (set `service.ipAddress = web_vm_ip`) should be included.
3. **No `git` binary** in the api image (apk list: openssh-client, rsync, postgresql16-client, restic, curl, unzip, jq, su-exec, opentofu) — must be added for Git integration (image rebuild; follow the CLAUDE.md `--no-cache` + `--force-recreate` + disk-space gotchas).
4. **No python3** in runtime — VM-side logic must be bash + sqlplus/SQLcl.
5. `packages/services/apex-provisioner/` is an **orphan** (not in catalog.yaml) — do not build on it.
6. JobType/BackupType/MonitorTargetType are Prisma enums → new values need a migration.

## 3. Implementation plan

### Phase 0 — Foundations (do first, blocks everything)

1. **Prisma migration** (`apps/api/prisma/migrations/<ts>_apex_expansion/`):
   - `BackupType` += `ORACLE_EXPDB`, `APEX_EXPORT`
   - `JobType` += `APEX_GIT_SYNC`, `APEX_UPDATE`, `APEX_WORKSPACE`
   - New model `ServiceLog { id, serviceId, source, level, message, loggedAt, createdAt }` with index on `(serviceId, source, loggedAt)`.
2. **`apps/api/Dockerfile`**: add `git` to the runtime apk list.
3. **`docker-compose.yml`**: add volume `apex_git:/data/apex-git` (repo cache) mounted into api.
4. **`apps/api/src/services/apex/common.ts`** (new): shared helpers —
   - `resolveApexTargets(service)` → `{ dbIp, webIp, jumpHost, sshArgs }` unwrapping `{value}` outputs, single-VM aware (`deployment_mode === 'single'` → db==web).
   - `runOnDb/runOnWeb(cmd)`, `scpToDb(localPath, remotePath)` wrapping `sshExec`/`buildSshArgs` with the provider key.
   - `stageRuntimeScript(name)` → path under `/app/packages/services/apex/scripts/runtime/`.
   - Lazy backfill: if `service.ipAddress` is null, update it to `web_vm_ip`.
5. **`packages/services/apex/scripts/runtime/`** (new dir): runtime scripts live here (separate from terraform provisioner scripts so terraform doesn't upload them; bind mount makes them instantly available).

### Phase 1 — Git integration for APEX app export/import (priority 1)

- **Scripts**: `runtime/apex-export.sh` (SQLcl `apex export` per workspace/app, `-split` for diff-friendly trees; APEXlang export when APEX ≥ 26.1 — verify exact SQLcl flag during implementation) and `runtime/apex-import.sh` (SQLcl import of `f<app>.sql` trees or APEXlang projects). Both source `/etc/profile.d/oracle.sh` and read schema passwords from the OpenBao-Agent-rendered files where possible.
- **Service**: `apps/api/src/services/apex/git.ts` —
  - `exportToGit(serviceId, {workspace?, appIds?, branch, message})`: SSH export → tar to stdout → extract into `/data/apex-git/<serviceId>/repo` (clone cache) → `git add/commit/push` with `GIT_SSH_COMMAND` pointing at the deploy key (from OpenBao field `git_deploy_key`, written to a 0600 temp file).
  - `importFromGit(serviceId, {branch, appIds?})`: fetch/checkout → rsync to DB VM `/tmp/apex-import-<ts>` → run `apex-import.sh`.
  - `gitStatus(serviceId)`: remote, branch, last commit, dirty flag.
- **Job handler**: `apex-git-sync.ts` (payload: `direction: export|import`, branch, message); register in `processor.ts`.
- **Routes**: new `apps/api/src/routes/services/apex.ts` (mounted in `routes/services/index.ts` next to `gameRouter`): `POST /:id/apex/git/export`, `POST /:id/apex/git/import`, `GET /:id/apex/git/status`. RBAC: `requireServiceAccess('ADMIN')` for mutations, `MEMBER` for status; zod bodies; `auditRequest` (reuse `SERVICE_UPDATED`).
- **service.yaml (apex)**: add optional vars `git_repo_url`, `git_branch` (default `main`), `git_deploy_key` (type `password` → auto-routes to OpenBao). No terraform mapping needed — runtime-only config. Deployability unchanged.
- **UI**: `components/service-detail/ApexGitPanel.tsx`; render in `ServiceDetail.tsx` behind an `isApexService()` guard (mirror `isGameServerService`); i18n keys in all 3 locales.

### Phase 2 — Lifecycle management (priority 2)

- **Service**: `apps/api/src/services/apex/lifecycle.ts` —
  - `getInstalledVersions(serviceId)`: APEX via `select version_no from apex_release` (view, read-only — allowed), ORDS via `ords --version`, Tomcat via `version.sh`, Oracle via `rpm -q oracle-database-free*`.
  - `updateComponent(serviceId, component, targetVersion, {preBackup})`: optional pre-snapshot via existing `BackupService.backupVmSnapshots()` (reuse!) → scp the version-parameterized install script from `/app/packages/services/apex/terraform/modules/provisioner-*/scripts` → run with `--version <target>` → re-check versions + HTTP probe. `install-ords.sh`/`install-tomcat.sh` are already re-runnable; **`install-apex.sh` needs an `--upgrade` mode added** (download new APEX zip, `apexins` over existing, re-copy `i/` images to Tomcat, restart). Oracle DB update = `dnf update` of the Free RPM (minor only — be candid in UI copy that major DB versions require redeploy).
  - Workspace ops via new `runtime/manage-workspace.sh`: `create` (generalize the existing `create-workspace.sh` SQL — `apex_instance_admin.add_workspace` + optional dev user), `delete` (`remove_workspace`), `export`/`import` (reuse Phase 1 scripts).
- **Job handlers**: `apex-update.ts` (`{component, targetVersion, preBackup}`), `apex-workspace.ts` (`{action: create|delete|export|import, workspaceName, ...}`); register both.
- **Routes**: `GET /:id/apex/versions`, `POST /:id/apex/update`, `GET /:id/apex/workspaces`, `POST /:id/apex/workspaces`, `DELETE /:id/apex/workspaces/:name`, `POST /:id/apex/workspaces/:name/export`, `POST /:id/apex/workspaces/import`.
- **UI**: `ApexLifecyclePanel.tsx` (version table + per-component update with `ConfirmModal` + target-version select) and `ApexWorkspacesPanel.tsx` (list/create/delete/export/import with job tracking via existing `JobLogs`/`useJobLogs`).

### Phase 3 — Backup/Restore (priority 3)

- **`BackupService` extension** (`backupOracleApex(logger, {serviceId, method, includeApexExport})`):
  - SSH DB VM → `runtime/db-backup-expdp.sh` (creates/uses an Oracle directory, `expdp` the workspace schemas) and Phase 1 `apex-export.sh --all-workspaces` → tar.gz → stream to api → restic `backup --tag oracle-expdp --tag apex-export --tag svc:<id>`.
  - `method: 'expdp' | 'rman'` from `BackupSchedule.config` (JSON field already exists). RMAN variant script `db-backup-rman.sh` (compressed backupset; requires ARCHIVELOG — detect and fail with a clear message; default stays expdp since it needs no DB restart).
- **Handlers**: `backup-create.ts` — add cases `ORACLE_EXPDB`/`APEX_EXPORT` → `backupOracleApex`; `backup-restore.ts` — new case: restic restore → rsync to DB VM → `runtime/db-restore.sh` (impdp + SQLcl APEX import), gated by an explicit `{confirmServiceId, overwrite: true}` payload.
- **Schedules**: seed `apex-export-daily` and `oracle-expdp-weekly` in `initializeBackupSchedules()` (disabled by default, matching existing convention); extend the zod enum in `routes/backups.ts` for manual triggers.
- **UI**: `ApexBackupPanel.tsx` (trigger backup/restore, per-service snapshot list filtered by restic tag); add type labels in `Backups.tsx` label map (verify its current type-label structure when editing).

### Phase 4 — Monitoring/Health + log aggregation (priority 4)

- **Deep checks** in `MonitorService.collectAll()`: new section for `catalogSlug === 'apex'` (using the Phase 0 IP resolution — apex has no `ipAddress` today):
  - DB: SSH `sqlplus -s / as sysdba` `select status from v$instance` + session count + tablespace pct → metadata.
  - Listener: TCP probe 1521 (existing `tcpProbe`).
  - ORDS: existing HTTP probe + SSH `systemctl is-active tomcat` and heap via `systemctl show tomcat -p MemoryCurrent -p MemoryMax`.
  - Store one `HealthCheckResult` (targetType `SERVICE`, existing enum) with `metadata.checks`; extend `extractMetric` with `apex_db_up`, `apex_tomcat_mem_pct`, `apex_ords_up` (AlertRule.metric is a free string — no schema change). Add `seedApexRules()` (idempotent, by name) since `seedDefaultRules()` only runs on an empty table.
- **Log aggregation**: system job `apex-logs-collect` (every 5 min, registered with the other repeatables; add to `isSystemJob`) → SSH `journalctl -u tomcat -u ords --since "-6 min" -o json` + tail of the DB alert log (`$ORACLE_BASE/diag/rdbms/*/trace/alert_*.log`, filter `ORA-`) → insert `ServiceLog` rows (dedupe via max `loggedAt` per source; cap per run).
- **Routes**: `GET /:id/apex/logs?source&level&from&limit` (aggregated) and `GET /:id/apex/logs/live?source&lines` (SSH tail on demand, fallback).
- **EM Express**: `runtime/em-express.sh enable|disable|status` (`DBMS_XDB_CONFIG.sethttpsport(5500)` per PDB + firewalld); route `POST /:id/apex/em-express {enabled}`; UI toggle.
- **UI**: `ApexHealthPanel.tsx` (deep-check cards fed from `/api/monitoring` per-service results) + `ApexLogsPanel.tsx` (filterable table + live-tail mode).

### Phase 5 — Security/Networking (priority 5)

- **SSL**: primary path reuses Traefik ACME + Cloudflare tunnel — fix the gap that apex never got `configureServiceDns` (null `ipAddress`) by routing the web VM IP into it; then set APEX `REQUIRE_HTTPS` via `apex_instance_admin.set_parameter` (script `runtime/apex-https-hardening.sh`, also forces HTTPS redirect in ORDS config). Optional on-VM Tomcat certs via certbot+CF DNS token — mark as optional stretch.
- **Keycloak SSO**: `apps/api/src/services/apex/sso.ts` `configureKeycloakSso(serviceId, {workspace, realm?})`:
  1. Read KC admin creds from system config `auth.keycloak` (stored by deploy-engine step 14).
  2. KC Admin REST: create client `apex-<serviceId>` (standard flow + PKCE, redirect URIs from domain/web URL), store client secret in OpenBao per-service secrets.
  3. SSH `runtime/configure-apex-sso.sh` → SQLcl PL/SQL creating the OpenID Connect auth scheme. **Risk**: the creation API differs across APEX versions — implement with a version check and a documented fallback (import a pre-built auth-scheme component via SQLcl, or ship it as APEXlang `authentications.apx` through the Phase 1 Git pipeline). Revert = set scheme back to APEX Accounts.
  - Routes `POST/DELETE /:id/apex/sso/keycloak`.
- **WAF/rate limiting**: extend the Traefik route generation for apex (wherever `configureServiceDns`/traefik config endpoint emits the apex router — verify exact emission point in `routes/traefik.ts` during implementation) with `rateLimit` + `inFlightReq` + security `headers` middlewares; route `PATCH /:id/apex/waf {enabled, average, burst}` storing to `service.config` and re-pushing Traefik config. Explicitly document that a full ModSecurity WAF is out of scope; Traefik middlewares + optional fail2ban script cover the requirement.
- **UI**: `ApexSecurityPanel.tsx` (SSO status/configure/revert, SSL status, WAF knobs).

### Cross-cutting (applies to every phase)

- Register handlers in `processor.ts`; add UI panels to `ServiceDetail.tsx`; add i18n keys to all three locale files; RBAC + zod + `auditRequest` on every route; unit tests in the existing style for pure helpers (output unwrapping, git arg building, version parsing); update `CLAUDE.md` (git binary in image) and add `packages/services/apex/docs/OPERATIONS.md` documenting the runtime scripts.

## 4. Suggested order

Phase 0 → 1 (Git) → 2 (lifecycle; workspace ops before updates — lower risk) → 3 (backup; `apex-export.sh` already exists from Phase 1) → 4 (monitoring/logs) → 5 (security). Phase 3's pre-update backup hook can initially use the existing `backupVmSnapshots`, with expdp plugged in when Phase 3 lands.

## 5. Risks & dependencies

- **APEX/ORDS upgrade statefulness**: APEX upgrade + ORDS images dir must stay in sync; always offer the pre-backup. Tomcat must stay 9.x (ORDS compat).
- **Oracle DB major versions** cannot be one-clicked — expdp/impdp into a redeploy is the honest path; UI copy should say so.
- **RMAN needs ARCHIVELOG** (DB restart) — default to expdp.
- **Keycloak OIDC scheme creation API varies by APEX version** — build the fallback path (component import / APEXlang) from day one.
- **Image rebuild discipline** per CLAUDE.md (no-cache build, `--force-recreate`, watch disk).
- **SSH reachability** of the VM subnet from the api container is assumed for all deep checks; keep the existing Proxmox-API fallback behavior where sensible.
- The **`apex_workspaces`/`apex_release` views** are safe to read; all mutations must go through `apex_instance_admin`/`apex_util` (CLAUDE.md hard rule).
