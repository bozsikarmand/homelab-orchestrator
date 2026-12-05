# Homelab Orchestrator

Self-hosted infrastructure orchestration platform. Deploy and manage VMs, services, and secrets through a web UI.

## Features

- **Marketplace** — Deploy OpenBao, Traefik, Keycloak, Prometheus, Game Servers from a catalog
- **Proxmox Integration** — VM lifecycle management via OpenTofu/Terraform
- **Cloudflare** — Automatic DNS, tunnel, and Access token management
- **Secrets** — OpenBao Transit encryption, auto-rotation
- **Monitoring** — Health checks, alerts, Prometheus metrics
- **Backups** — Scheduled, encrypted backups (PostgreSQL, TF state, OpenBao, VM snapshots)
- **i18n** — English, Hungarian (formal/informal)
- **Security** — Keycloak OIDC, MFA, HIBP password check, httpOnly cookies

## Reviewer quick start

Everything in this section runs on a laptop. It needs **no** Proxmox,
OpenBao, Keycloak, Cloudflare or homelab network, and no secrets.

Prerequisites: Git, **Node.js 22** with Corepack (provides **pnpm 9**), and
**Docker with Compose v2** for the demo stack. Tested with Docker Compose;
the demo image relies on BuildKit's per-Dockerfile ignore file.

```bash
git clone https://github.com/bozsikarmand/homelab-orchestrator.git
cd homelab-orchestrator
corepack enable            # provides pnpm 9.15 from package.json
pnpm install --frozen-lockfile
```

### 1. Tests and static checks (no containers)

```bash
pnpm test:unit     # all Vitest suites: shared, api, web, cli (~1,650 tests)
pnpm typecheck     # tsc --noEmit for api and web
pnpm --filter @homelab/api lint && pnpm --filter @homelab/web lint
scripts/check-deploy-chain.sh   # deploy chain structure + DRY_RUN with every remote call stubbed
```

`pnpm test:unit` generates the Prisma client first; API tests mock the
database, so no Postgres is needed.

### 2. Demo stack (Docker)

`docker-compose.demo.yml` builds the API and web UI from this checkout and
starts them with Postgres, Redis and the **Proxmox and OpenBao stubs** used
by the e2e suite (`apps/web/e2e/*-stub.mjs`). A seed step completes the
setup wizard and creates a demo admin. All values in the file are
demo-only placeholders.

```bash
pnpm demo:up       # = docker compose -f docker-compose.demo.yml up -d --build (first build: a few minutes)
docker compose -f docker-compose.demo.yml logs -f orchestrator   # wait for "demo-seed: setup complete"

curl -s http://127.0.0.1:13001/health/live          # API health -> 200
curl -s http://127.0.0.1:18080/api/setup/status     # {"isComplete":true,...}
```

Open <http://localhost:18080> and sign in as `demo@example.com` /
`demo-reviewer-only-2026`. The dashboard, **Marketplace** (349 service
definitions), settings, members, audit log and jobs pages work. **Deploying
a service requires real infrastructure** (Proxmox, OpenTofu, SSH, DNS) and
fails in the demo.

- Click through the setup wizard yourself instead: `DEMO_SEED=false pnpm demo:up`
  (after `pnpm demo:down`); on the provider step use endpoint
  `http://127.0.0.1:18006` with any token values.
- Ports taken? Set `DEMO_WEB_PORT` / `DEMO_API_PORT` (defaults 18080 / 13001,
  bound to 127.0.0.1).
- Tear down, including volumes: `pnpm demo:down`.

### 3. Optional checks

**Migration parity** (what the `migration-test` CI job does), against a
throwaway Postgres:

```bash
docker run -d --name hlo-migtest -p 127.0.0.1:15432:5432 \
  -e POSTGRES_USER=orchestrator -e POSTGRES_PASSWORD=testpassword -e POSTGRES_DB=homelab_test \
  postgres:16-alpine
sleep 5
export DATABASE_URL=postgresql://orchestrator:testpassword@localhost:15432/homelab_test
pnpm --filter @homelab/api exec prisma migrate deploy
pnpm --filter @homelab/api exec prisma migrate diff --from-config-datasource \
  --to-schema prisma/schema.prisma --exit-code   # exit 0 = schema and migrations agree
docker rm -f hlo-migtest
```

**OpenTofu validate** (fmt + `validate` with `-backend=false`; no state or
credentials). The workspaces use modules from
[homelab-core](https://github.com/bozsikarmand/homelab-core), cloned next to
this repository:

```bash
git clone https://github.com/bozsikarmand/homelab-core.git ../homelab-core
scripts/tofu-validate.sh       # needs OpenTofu (or TOFU=terraform)
```

**Playwright e2e** against the stubs. The specs expect a fresh install, so
start the demo without the seed step, then run Playwright (here in its
official container, which avoids installing browsers on the host):

```bash
pnpm demo:down; DEMO_SEED=false pnpm demo:up
# wait until the log shows "DEMO_SEED=false"
docker run --rm --network host --user "$(id -u):$(id -g)" -e HOME=/tmp \
  -v "$PWD:/work" -w /work/apps/web -e CI=true \
  -e E2E_BASE_URL=http://localhost:18080 -e E2E_API_URL=http://localhost:13001 \
  mcr.microsoft.com/playwright:v1.55.1-noble ./node_modules/.bin/playwright test
pnpm demo:down
```

Expected: 10 passed, 2 skipped (the login tests skip while the wizard is
open; the MFA spec completes setup itself). The `e2e` job in
[`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs the same specs
without Docker, like the GitLab `e2e-tests` job.

### What requires real infrastructure

| Area                                                                                       | Needs                                                |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| Deploying, updating or destroying services                                                 | Proxmox VE API token, OpenTofu, SSH to the VMs       |
| Secrets in production (KV, Transit, rotation)                                              | a real OpenBao (the demo uses a Transit stub)        |
| SSO                                                                                        | Keycloak (OIDC)                                      |
| DNS, tunnels, Access                                                                       | Cloudflare account and API token                     |
| Production stack (`docker-compose.yml`), `scripts/deploy-*.sh`, `scripts/migrate-to-vm.sh` | a Proxmox VM, `./secrets/*`, a homelab-core checkout |
| Container build, signing, scans in `.gitlab-ci.yml`                                        | the author's self-hosted GitLab runners              |

## Production deployment (requires real infrastructure)

Prerequisites: Proxmox VE 8+ with an API token (`privsep=0`), an SSH key for
VM provisioning, optionally a Cloudflare account with a tunnel.

```bash
git clone https://github.com/bozsikarmand/homelab-orchestrator.git
cd homelab-orchestrator
VM_IP=192.0.2.10 bash scripts/migrate-to-vm.sh
```

Access the setup wizard via an SSH tunnel:

```bash
ssh -N -L 8080:<VM_IP>:8080 root@<proxmox-host>
# Open http://localhost:8080
```

## Local development

`pnpm dev:setup` checks prerequisites, creates `.env.dev` from
`.env.dev.example` and installs dependencies; `pnpm dev:compose` then starts
Postgres, Redis, the API and the web dev server from the live source tree
(`docker-compose.dev.yml`). Without OpenBao the API uses the dev-only
fallback values in `.env.dev`.

## Documentation

- User and operations guide: [homelab-docs](https://github.com/bozsikarmand/homelab-docs)
- Architecture overview and decision log: [homelab-architecture](https://github.com/bozsikarmand/homelab-architecture)
- Shared OpenTofu modules and provisioners: [homelab-core](https://github.com/bozsikarmand/homelab-core)

## Architecture

```
apps/
  api/          Express API (TypeScript)
  web/          React frontend (Vite + Tailwind)
packages/
  shared/       Shared types and conditional rendering helpers
  services/     Service catalog (YAML + Terraform/OpenTofu modules)
  applications/ Application catalog (e.g., APEX apps) for one-click deploy
  cli/          Internal CLI helpers and admin scripts
```

## Tech Stack

| Layer          | Technology                                                                                   |
| -------------- | -------------------------------------------------------------------------------------------- |
| Runtime        | Node.js 22, TypeScript 6                                                                     |
| Frontend       | React, Vite, Tailwind v4, react-i18next                                                      |
| Backend        | Express, Prisma 7, BullMQ, Redis                                                             |
| Infrastructure | OpenTofu, Proxmox API, Cloudflare API                                                        |
| Auth           | Bootstrap JWT + Keycloak OIDC, httpOnly cookies                                              |
| CI/CD          | GitLab CI (lint, test, build, container, security scan); GitHub Actions on the public mirror |

## License

MIT
