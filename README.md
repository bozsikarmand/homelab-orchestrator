# Homelab Orchestrator

Self-hosted homelab orchestration platform - a Hetzner/DigitalOcean-like experience for your own hardware.

## Features

- **Server Management** - Add and manage Proxmox VE servers
- **Security Hardening** - Automated Proxmox security hardening
- **Service Marketplace** - Browse and deploy services with one click
- **Job Queue** - Async deployment with real-time progress
- **Dashboard** - Monitor all servers and services

## Quick Start

```bash
# Install dependencies
pnpm install

# Setup database
cp apps/api/.env.example apps/api/.env
# Edit .env with your database credentials

# Generate Prisma client
pnpm db:generate

# Push database schema
pnpm db:push

# Start development servers
pnpm dev
```

## Project Structure

```
homelab-orchestrator/
├── apps/
│   ├── web/          # React frontend (Vite + TailwindCSS)
│   └── api/          # Express backend (TypeScript + Prisma)
├── packages/
│   ├── services/     # Service catalog definitions
│   └── shared/       # Shared types and utilities
├── infrastructure/
│   ├── ansible/      # Hardening playbooks
│   └── terraform/    # Terraform modules
└── docs/
    └── design.md     # Architecture documentation
```

## Available Services

- **OpenBao** - Secrets management (Vault fork)
- **Traefik** - Reverse proxy with automatic SSL
- **Keycloak** - Identity and access management
- **APEX Provisioner** - Oracle APEX deployment platform

## Tech Stack

- **Frontend**: React 19, Vite, TailwindCSS, TanStack Query
- **Backend**: Express.js, TypeScript, Prisma
- **Database**: PostgreSQL
- **Queue**: BullMQ + Redis
- **Infrastructure**: Terraform/OpenTofu, Ansible

## Development

```bash
# Run API only
pnpm --filter @homelab/api dev

# Run frontend only
pnpm --filter @homelab/web dev

# Open Prisma Studio
pnpm db:studio
```

## License

MIT
