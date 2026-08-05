# APEX Runtime Operations

Operational reference for the scripts in `packages/services/apex/scripts/runtime/`.

These scripts run **on the APEX VMs** (DB or Web), not inside the orchestrator
API container. The API copies them on demand via `uploadRuntimeScript()`
(`apps/api/src/services/apex/common.ts`), executes them over SSH as the
`deploy` user, and they escalate internally (`sudo -u oracle` for database
work, `sudo` for firewalld). The directory is bind-mounted into the API
container at `/app/packages/services/apex/scripts/runtime`, so changes take
effect without an image rebuild.

Conventions shared by all scripts:

- SQLcl lives at `/opt/oracle/sqlcl/bin/sql` (override via `SQLCL`).
- Database connections use `/ as sysdba` after sourcing
  `/etc/profile.d/oracle.sh`.
- `PDB_NAME` defaults to `FREEPDB1`, `ORACLE_SID` to `FREE`.
- APEX metadata is only ever touched through supported APIs
  (`apex_instance_admin`, `apex_util`) or read-only views (`apex_workspaces`,
  `apex_release`). Direct DML on `wwv_flow_*` is forbidden.

## Git export/import (Phase 1)

### `apex-export.sh [app_id ...]`

Exports APEX applications from the workspace schema in split (directory)
format via SQLcl — diff-friendly for Git. Reads the workspace schema password
from the OpenBao-Agent-rendered file when available.

- Env: `WORKSPACE` (default `CENTRAL`)
- Used by: `apex-git-sync` job (`services/apex/git.ts` → `exportToGit`)

### `apex-import.sh <staging_dir> [app_id ...]`

Imports split-format export trees (`f<app_id>/`) back into the workspace
schema via SQLcl.

- Env: `WORKSPACE` (default `CENTRAL`)
- Used by: `apex-git-sync` job (`importFromGit`)

## Lifecycle (Phase 2)

### `manage-workspace.sh create|delete <workspace> [dev_user] [dev_pass] [dev_email]`

Creates/drops APEX workspaces via `apex_instance_admin.add_workspace` /
`remove_workspace`, optionally with a developer user.

- Env: `PDB_NAME`, `SQLCL`
- Used by: `apex-workspace` job (`services/apex/lifecycle.ts`)

## Backup / restore (Phase 3)

### `db-backup-expdp.sh <backup_dir> [schema ...]`

Data Pump export of the workspace schemas into `<backup_dir>` (creates/uses an
Oracle directory object). Default backup method — requires no DB restart.

- Env: `PDB_NAME`, `ORACLE_SID`
- Used by: `backup-create` job, type `ORACLE_EXPDB` (`backupOracleApex`)

### `db-backup-rman.sh <backup_dir>`

RMAN compressed backupset. **Requires ARCHIVELOG mode** — the script detects
and fails with a clear message if the database is in NOARCHIVELOG.

- Env: `ORACLE_SID`
- Used by: `backup-create` job when `method: 'rman'`

### `db-restore.sh <backup_dir> [schema ...]`

Restores a Data Pump backup (`impdp`) and re-imports the APEX export. Gated
by an explicit `{confirmServiceId, overwrite: true}` payload on the API side.

- Env: `PDB_NAME`
- Used by: `backup-restore` job, type `ORACLE_EXPDB`

### `db-restore-drill.sh <backup_dir> [schema ...]`

Restore **drill**: imports each dump file into a throwaway `<schema>_DRILL`
user, verifies the object count, then drops the user. Proves a backup is
restorable without touching production schemas. Prints per-schema
`DRILL PASS/FAIL` lines and finishes with `DRILL RESULT: PASS|FAIL`
(exit code matches).

- Env: `PDB_NAME`, `KEEP_DRILL=1` keeps the drill schemas for inspection
- Used by: `apex-backup-drill` job (`POST /services/:id/apex/backup/drill`)

## Monitoring (Phase 4)

### `em-express.sh enable|disable|status`

Enables/disables EM Express (`DBMS_XDB_CONFIG.sethttpsport`, default port
5500) for the CDB and PDB, and opens/closes the port in firewalld to match.
`status` prints `CDB https port:` / `PDB https port:` lines.

- Env: `PDB_NAME`, `SQLCL`, `EM_PORT` (default `5500`)
- Used by: `GET|POST /services/:id/apex/em-express`

## Security (Phase 5)

### `apex-https-hardening.sh enable|status`

`enable` sets `REQUIRE_HTTPS = Y` via `apex_instance_admin.set_parameter`
(APEX then generates https URLs and secure cookies — TLS is terminated
upstream at Traefik/Cloudflare). `status` prints `REQUIRE_HTTPS=<value>`.

- Env: `SQLCL`
- Used by: `GET /services/:id/apex/security`, `POST /services/:id/apex/ssl/harden`

### `configure-apex-sso.sh enable|disable <workspace>`

APEX-side part of Keycloak SSO. APEX has **no supported PL/SQL API for
creating OIDC authentication schemes**, so `enable` validates the APEX
version (≥ 22.1) and workspace, then writes exact builder values to
`/tmp/apex-sso-<workspace>.txt` (mode 600 — contains the client secret) and
prints step-by-step instructions, finishing with the marker line
`SSO_MANUAL_STEPS_REQUIRED`. `disable` prints the revert steps (make APEX
Accounts current again) and removes the file.

- Env: `SSO_CLIENT_ID`, `SSO_CLIENT_SECRET`, `SSO_DISCOVERY_URL` (required for
  `enable`), `SQLCL`
- Used by: `POST|DELETE /services/:id/apex/sso/keycloak`
  (`services/apex/sso.ts` — the Keycloak client itself is created/deleted via
  the KC Admin REST API from the API container)

## Troubleshooting

- **Empty Oracle alert-log collection / `ORACLE_BASE` unbound**: scripts must
  source `/etc/profile.d/oracle.sh` inside the `sudo -u oracle bash -c "…"`
  wrapper — a non-login shell has no Oracle environment.
- **SQLcl not found**: install/verify `/opt/oracle/sqlcl` on the DB VM
  (`install-sqlcl.sh` in the provisioner scripts) or set `SQLCL`.
- **SSH failures from the API**: the API container reaches the VM subnet with
  the provider key (`/run/secrets/ssh_key`) as `deploy@<vm-ip>`; check
  `resolveApexTargets()` output (`db_vm_ip`/`web_vm_ip` service outputs) first.
- **Script changes not picked up**: the runtime directory is bind-mounted, so
  no rebuild is needed — but scripts already copied to `/tmp` on a VM are
  re-uploaded on every call, so stale copies are not a concern.
