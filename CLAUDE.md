# Homelab Orchestrator

A pnpm + Turbo monorepo that provisions and manages homelab services (APEX, OpenBao, Traefik, etc.) on a Proxmox cluster from a single web UI. The orchestrator itself runs as a podman compose stack on a dedicated VM; `apps/api` (Express + BullMQ) is the brain, `apps/web` is the React frontend.

## Build Commands

- `pnpm install` — install dependencies across the monorepo.
- `pnpm build` — build all workspaces (respects Turbo pipeline).
- `pnpm --filter @homelab/api build` — build API only (`prisma generate && tsc`).
- `pnpm --filter @homelab/web build` — build web only (`tsc -b && vite build`).
- `pnpm lint` — run linters across the monorepo.
- `pnpm test` — run the test suite (Turbo, watch mode); `pnpm test:unit` runs every Vitest suite once, as CI does.
- `pnpm --filter @homelab/api test` — run API tests (Vitest).
- `pnpm db:generate` — regenerate Prisma client.
- `pnpm db:push` — push schema changes to the dev database.
- `pnpm db:migrate` — create/run Prisma migrations.
- `pnpm db:studio` — open Prisma Studio.

## Testing Strategy

**Current state:** about 1,650 Vitest cases (shared, api, web, cli; `pnpm test:unit`), two Playwright specs against the Proxmox/OpenBao stubs, plus migration-parity and deploy-chain DRY_RUN checks in CI. Coverage is still uneven, so before any non-trivial refactor of an untested area, add characterization tests that document the current behavior rather than the desired behavior.

- Run `pnpm --filter @homelab/api test` to verify the API baseline.
- Run `pnpm --filter @homelab/web test` to verify the web baseline.
- When changing a module, write focused characterization tests first if coverage is missing.
- After every refactor, run the relevant tests. If they pass, behavior is preserved. If they fail, stop and investigate before moving on.
- For production-critical paths (deploy engine, SSH helpers, container deployer, job handlers), prefer behavior-preserving incremental changes with tests over big rewrites.

## Architecture Overview

- **Node 22, TypeScript 6, Express, Prisma, BullMQ + Redis.**
- **Monorepo layout:**
  - `apps/api` — Express API, job workers, providers, deploy engine.
  - `apps/web` — React + Vite frontend.
  - `packages/shared` — shared TypeScript types/utilities.
  - `packages/services/<name>/` — service definitions (`service.yaml` + optional `terraform/` module).
  - `packages/applications/<name>/` — application deploy metadata.
  - `packages/cli/` — internal CLI tooling.
  - `infrastructure/ansible/playbooks/` — Ansible playbooks used by job handlers (e.g. harden).
- **Service definitions:** `packages/services/<name>/service.yaml` declares variables and deploy metadata; `packages/services/<name>/terraform/` provisions the actual resource.
- **Frontend rendering:** `apps/web/src/pages/Marketplace.tsx` renders deploy forms from `service.yaml` schemas. `type: password` variables route secrets to OpenBao.
- **Local tools:** `pnpm` at `~/.var/app/com.visualstudio.code/data/pnpm/.tools/pnpm/9.15.0/bin/pnpm`, Node via `source ~/.nvm/nvm.sh`.

## Refactoring Guidelines

- **Characterization tests first.** When touching legacy code, start by capturing current behavior in tests before refactoring.
- **Incremental changes only.** Break refactors into small, specific tasks. Commit working code _before_ each refactoring step.
- **Preserve behavior.** Refactoring should not change observable behavior. If it does, it is a feature change and needs explicit approval + tests.
- **Preserve signatures as wrappers.** When extracting methods from existing handlers, keep the original function signatures as thin wrappers initially to avoid breaking callers.
- **Run affected tests after every step.** Do not batch large rewrites without verification.
- **Build before declaring done.** TypeScript errors are common after moves/renames; run `pnpm build` for affected packages.
- **Document behavior changes in commit messages.** Use English commit messages and keep refactor commits separate from feature commits.

## Hard Rules

- **DO NOT modify already-applied Prisma migrations.** Create new migrations instead.
- **DO NOT change the Prisma schema (`apps/api/prisma/schema.prisma`) without checking downstream generated client usage.**
- **DO NOT change `apps/api/src/services/deploy/ssh.ts` signatures** without updating every caller and verifying SSH still works end-to-end.
- **DO NOT change `packages/services/*/service.yaml` variable schemas** without updating `apps/web/src/pages/Marketplace.tsx` and any catalog consumers.
- **DO NOT modify APEX system tables directly** — always use `apex_instance_admin` APIs.
- **DO NOT remove or rename existing API route paths** without verifying frontend and external consumers.
- **Always run tests for affected packages before reporting a task complete.**
- **Always force a clean rebuild of the API image after source changes** before declaring a deploy done (see Container build / deploy gotchas).

## Container build / deploy gotchas

- **`podman compose up -d --build api` reuses cached layers.** Source changes to `apps/api/src/*` may NOT appear in the running container even though "build succeeded". Always force a clean rebuild:
  ```bash
  podman rmi -f localhost/orchestrator_api:latest
  podman build --no-cache -f apps/api/Dockerfile -t localhost/orchestrator_api:latest .
  podman stop homelab-web homelab-api && podman rm -f homelab-web homelab-api
  podman compose up -d --force-recreate api web
  ```
  Verify image AND dist: `podman ps --format "{{.Names}} {{.ImageID}}"` (must match latest), then `podman exec homelab-api grep -c <token> /app/apps/api/dist/<file>.js`.
- **`podman compose up -d` after a fresh build can keep running the OLD image** if a container with that name still exists. `--force-recreate` is needed even after `podman rm -f` to make compose actually re-evaluate the image tag. (Burnt by this once: stop+rm+up made a new container that re-used the previous image ID; only `--force-recreate` pinned it to the freshly-tagged `:latest`.)
- **Disk pressure**: `/home/deploy/.local/share/containers/storage` fills up after ~10 builds. `podman image prune -af` reports `0B reclaimed` even with 19GB+ reclaimable in `podman system df`. Workaround: `podman system reset` (nuclear) or stop containers, manually remove `<none>` images one-by-one, then re-up. Watch `df -h /` before any `--no-cache` rebuild.
- **`web` depends on `api`'s network alias** — must remove both before recreating, otherwise dependency error.
- **Env-only changes** (no source edit): `podman compose up -d --force-recreate api` (no rebuild needed).
- **Runtime image tooling**: `openssh-client`, `rsync`, `postgresql16-client`, `restic`, `curl`, `unzip`, `jq`, `git` (APEX git sync), `opentofu`. NO `python3` in runtime — only in the deps stage for native module builds. Don't shell out to python from a job handler.

## APEX provisioning rules

- **Never modify APEX system tables directly** from Terraform provisioners or SQL scripts (e.g., `wwv_flow_platform_prefs`, any `wwv_flow_*` table). Always use the official `apex_instance_admin` API (`apex_instance_admin.set_parameter`, `apex_instance_admin.set_workspace_parameter`, etc.). Direct DML bypasses encryption and causes `ORA-06502: hex to raw conversion error` or other runtime failures. The API handles encryption transparently; DML does not.

## Where things live

- **BullMQ scheduled jobs**: `apps/api/src/jobs/processor.ts` `initializeBackupSchedules()`. System jobs (no DB `Job` row) are listed in `isSystemJob`.
- **Job handlers**: `apps/api/src/jobs/handlers/*.ts`. Pattern: receive `Job`, instantiate service, call. JobLogger only for tracked jobs.
- **Service deploy form**: schema in `packages/services/<name>/service.yaml` `variables[]`, rendered by `apps/web/src/pages/Marketplace.tsx`. `type: password` fields auto-route to OpenBao.
- **OpenBao**: `services/openbao.ts` `getOpenBaoClient()`. Per-service secrets at `secret/services/<slug>/<service-id>` via `readServiceSecrets(slug, id)` / `writeServiceSecrets(slug, id, secrets)`.
- **SSH from inside the api container**: `buildSshArgs()` from `services/deploy/ssh.ts`. Key at `/run/secrets/ssh_key` (mounted from `SSH_KEY_PATH` env, default `~/.ssh/terraform-deploy`).
- **Workspace tfvars**: `/data/tf-workspaces/<orgId>/<svcId>/terraform.tfvars` inside the api container.

## SSH from dev machine

```bash
ssh -i ~/.ssh/terraform-deploy -o IdentitiesOnly=yes \
    -o ProxyJump=root@<bastion-host> deploy@<orchestrator-vm>
```

`IdentitiesOnly=yes` is mandatory — the user's agent holds 11+ keys and `MaxAuthTries` trips otherwise. Same for any orchestrator-side bash helpers that ssh out.

## Repo conventions

- English commit messages, **no `Co-Authored-By` line**.
- Two remotes: `origin` (GitHub `bozsikarmand/homelab-orchestrator`) + `gitlab` (`homelab3964716/homelab-orchestrator`). Push to both.
- **GitLab Runner does NOT auto-deploy this repo** despite the group being CI-enabled — always SSH to the VM and rebuild manually.

## Tested OK on

Oracle Linux 9 VMs (`wget` not installed by default — use `curl -fSL`). Cloud images need ≥40G disk. `cloudflared service install` hangs — create the systemd unit by hand instead.
