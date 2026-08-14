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

## Quick Start

### Prerequisites

- Proxmox VE 8+ with API token (`privsep=0`)
- SSH key for VM provisioning
- (Optional) Cloudflare account with tunnel

### Deploy to Proxmox VM

```bash
git clone git@gitlab.com:bozsikarmand/homelab-orchestrator.git
cd homelab-orchestrator
VM_IP=192.168.100.100 bash scripts/migrate-to-vm.sh
```

Access setup wizard via SSH tunnel:

```bash
ssh -N -L 8080:<VM_IP>:8080 root@<proxmox-host>
# Open http://localhost:8080
```

### Local Development

```bash
cp .env.example .env
# Edit .env with your values
podman compose up -d
# Open http://localhost:8080  (WEB_PORT from .env.example; compose default is 8082)
```

## Documentation

Full documentation: see [homelab-docs](https://github.com/bozsikarmand/homelab-docs) repository.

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

| Layer          | Technology                                              |
| -------------- | ------------------------------------------------------- |
| Runtime        | Node.js 22, TypeScript 6                                |
| Frontend       | React, Vite, Tailwind v4, react-i18next                 |
| Backend        | Express, Prisma 7, BullMQ, Redis                        |
| Infrastructure | OpenTofu, Proxmox API, Cloudflare API                   |
| Auth           | Bootstrap JWT + Keycloak OIDC, httpOnly cookies         |
| CI/CD          | GitLab CI (lint, test, build, container, security scan) |

## License

MIT
