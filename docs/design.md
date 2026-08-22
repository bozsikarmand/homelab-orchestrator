# Homelab Orchestrator - Design Document

## Overview

Homelab Orchestrator is a self-hosted web application that provides a **Hetzner/DigitalOcean-like experience** for managing physical homelab servers. Users can add their own hardware, install and harden Proxmox VE, and deploy services through a visual marketplace interface.

### Goals

1. **Simplify homelab management** - One-click service deployment
2. **Security by default** - Automated Proxmox hardening
3. **Self-service** - Users manage their own infrastructure
4. **Extensible** - Plugin-based service catalog
5. **Product-ready** - Designed for future commercialization

---

## Architecture

### High-Level Overview

```
┌─────────────────────────────────────────────────────────────────────┐
│                      HOMELAB ORCHESTRATOR                            │
│                                                                     │
│  ┌─────────────┐   ┌─────────────┐   ┌─────────────────────────┐   │
│  │   Web UI    │   │   REST API  │   │   Job Engine            │   │
│  │   (React)   │◄─►│  (Express)  │◄─►│   (BullMQ + Redis)      │   │
│  │             │   │             │   │                         │   │
│  │  - Wizard   │   │  - Servers  │   │  - ProxmoxInstallJob    │   │
│  │  - Dashboard│   │  - Services │   │  - HardeningJob         │   │
│  │  - Logs     │   │  - Jobs     │   │  - ServiceDeployJob     │   │
│  │  - Settings │   │  - WebSocket│   │  - ServiceDestroyJob    │   │
│  └─────────────┘   └─────────────┘   └─────────────────────────┘   │
│         │                │                       │                  │
│         └────────────────┼───────────────────────┘                  │
│                          │                                          │
│                    ┌─────▼─────┐                                    │
│                    │ PostgreSQL│  (servers, services, jobs, config) │
│                    └───────────┘                                    │
│                          │                                          │
│                    ┌─────▼─────┐                                    │
│                    │  Service  │  YAML definitions                  │
│                    │  Catalog  │  (terraform modules, ansible roles)│
│                    └───────────┘                                    │
└─────────────────────────────────────────────────────────────────────┘
                          │
          ┌───────────────┼───────────────┐
          ▼               ▼               ▼
    ┌──────────┐   ┌──────────┐   ┌──────────┐
    │ Proxmox  │   │ Proxmox  │   │ Proxmox  │
    │ Server 1 │   │ Server 2 │   │ Server N │
    └──────────┘   └──────────┘   └──────────┘
```

### Component Details

#### 1. Web UI (React + Vite)

**Tech Stack:**

- React 19
- Vite
- TailwindCSS
- React Router v7
- TanStack Query (React Query)
- WebSocket for real-time updates

**Key Pages:**

- `/` - Dashboard (server overview, resource usage)
- `/servers` - Server management
- `/servers/add` - Add server wizard
- `/servers/:id` - Server details + deployed services
- `/marketplace` - Service catalog browser
- `/jobs` - Job history and logs
- `/settings` - Global settings

#### 2. REST API (Express + TypeScript)

**Tech Stack:**

- Express.js
- TypeScript
- Prisma ORM
- Zod (validation)
- JWT authentication

**API Endpoints:**

```
# Servers
GET    /api/servers              # List all servers
POST   /api/servers              # Add new server
GET    /api/servers/:id          # Get server details
PUT    /api/servers/:id          # Update server
DELETE /api/servers/:id          # Remove server
POST   /api/servers/:id/adopt    # Adopt existing Proxmox
POST   /api/servers/:id/harden   # Run hardening playbook
GET    /api/servers/:id/stats    # Get resource stats

# Services
GET    /api/services             # List deployed services
POST   /api/services             # Deploy new service
GET    /api/services/:id         # Get service details
DELETE /api/services/:id         # Destroy service
POST   /api/services/:id/start   # Start service VM
POST   /api/services/:id/stop    # Stop service VM
POST   /api/services/:id/restart # Restart service VM
GET    /api/services/:id/logs    # Get service logs

# Catalog
GET    /api/catalog              # List available services
GET    /api/catalog/:slug        # Get service definition

# Jobs
GET    /api/jobs                 # List jobs
GET    /api/jobs/:id             # Get job details
GET    /api/jobs/:id/logs        # Stream job logs (WebSocket)
POST   /api/jobs/:id/cancel      # Cancel running job

# Settings
GET    /api/settings             # Get global settings
PUT    /api/settings             # Update settings

# Auth
POST   /api/auth/login           # Login
POST   /api/auth/logout          # Logout
GET    /api/auth/me              # Current user
```

#### 3. Job Engine (BullMQ)

**Job Types:**

| Job Type          | Description                    | Idempotent |
| ----------------- | ------------------------------ | ---------- |
| `ADOPT_SERVER`    | Connect to existing Proxmox    | Yes        |
| `HARDEN_SERVER`   | Run Ansible hardening playbook | Yes        |
| `DEPLOY_SERVICE`  | Create VM + run Terraform      | No         |
| `DESTROY_SERVICE` | Destroy VM + cleanup           | No         |
| `START_SERVICE`   | Start service VM               | Yes        |
| `STOP_SERVICE`    | Stop service VM                | Yes        |
| `UPDATE_SERVICE`  | Update service (rolling)       | No         |

**Job Lifecycle:**

```
PENDING → RUNNING → COMPLETED
                 └→ FAILED
                 └→ CANCELLED
```

#### 4. Service Catalog

Services are defined as YAML files with associated Terraform modules.

**Directory Structure:**

```
packages/services/
├── catalog.yaml           # Service registry
├── openbao/
│   ├── service.yaml       # Service definition
│   └── terraform/         # Terraform module (symlink or copy)
├── traefik/
│   ├── service.yaml
│   └── terraform/
├── keycloak/
│   ├── service.yaml
│   └── terraform/
└── apex-provisioner/
    ├── service.yaml
    └── terraform/
```

---

## Database Schema

```prisma
// prisma/schema.prisma

model Server {
  id              String    @id @default(cuid())
  name            String
  ipAddress       String
  sshUser         String    @default("root")
  sshKeyPath      String?
  proxmoxEndpoint String?
  proxmoxToken    String?   // encrypted
  status          ServerStatus @default(PENDING)
  hardened        Boolean   @default(false)
  hardenedAt      DateTime?

  // Resource info (cached)
  cpuCores        Int?
  memoryMB        Int?
  diskGB          Int?
  cpuUsage        Float?
  memoryUsage     Float?

  createdAt       DateTime  @default(now())
  updatedAt       DateTime  @updatedAt

  services        Service[]
  jobs            Job[]
}

enum ServerStatus {
  PENDING         // Added but not connected
  CONNECTING      // Testing connection
  CONNECTED       // Proxmox accessible
  HARDENING       // Running hardening playbook
  READY           // Hardened and ready
  ERROR           // Connection failed
}

model Service {
  id              String    @id @default(cuid())
  serverId        String
  server          Server    @relation(fields: [serverId], references: [id])

  catalogSlug     String    // Reference to catalog
  name            String    // User-friendly name

  vmId            Int?      // Proxmox VM ID
  ipAddress       String?

  status          ServiceStatus @default(PENDING)
  config          Json      // Service-specific config

  createdAt       DateTime  @default(now())
  updatedAt       DateTime  @updatedAt

  jobs            Job[]
}

enum ServiceStatus {
  PENDING         // Queued for deployment
  DEPLOYING       // Terraform running
  RUNNING         // VM running
  STOPPED         // VM stopped
  ERROR           // Deployment failed
  DESTROYING      // Being destroyed
}

model Job {
  id              String    @id @default(cuid())
  type            JobType
  status          JobStatus @default(PENDING)

  serverId        String?
  server          Server?   @relation(fields: [serverId], references: [id])

  serviceId       String?
  service         Service?  @relation(fields: [serviceId], references: [id])

  payload         Json?     // Job-specific input
  result          Json?     // Job output
  error           String?   // Error message if failed
  logs            String?   // Job logs (or path to log file)

  startedAt       DateTime?
  completedAt     DateTime?
  createdAt       DateTime  @default(now())
}

enum JobType {
  ADOPT_SERVER
  HARDEN_SERVER
  DEPLOY_SERVICE
  DESTROY_SERVICE
  START_SERVICE
  STOP_SERVICE
  UPDATE_SERVICE
}

enum JobStatus {
  PENDING
  RUNNING
  COMPLETED
  FAILED
  CANCELLED
}

model Setting {
  key             String    @id
  value           String    // JSON encoded
  encrypted       Boolean   @default(false)
  updatedAt       DateTime  @updatedAt
}

model User {
  id              String    @id @default(cuid())
  email           String    @unique
  passwordHash    String
  role            UserRole  @default(USER)
  createdAt       DateTime  @default(now())
}

enum UserRole {
  ADMIN
  USER
}
```

---

## Service Catalog Schema

### service.yaml Format

```yaml
# packages/services/openbao/service.yaml

slug: openbao
name: OpenBao
displayName: 'OpenBao Secrets Manager'
description: 'Self-hosted secrets management solution (HashiCorp Vault fork)'
version: '2.4.4'
icon: 'lock'
category: core

# Documentation
docs:
  url: 'https://openbao.org/docs'
  setup: |
    After deployment, retrieve your credentials:
    1. SSH into the VM
    2. Run: cat ~/.openbao/approle-credentials.json

# Resource requirements
resources:
  minCores: 2
  minMemoryMB: 2048
  minDiskGB: 40
  recommendedCores: 2
  recommendedMemoryMB: 2048
  recommendedDiskGB: 40

# Dependencies (must be deployed first)
dependencies: []

# Services that depend on this (informational)
dependents:
  - keycloak
  - apex-provisioner

# Network ports
ports:
  - port: 8200
    protocol: tcp
    description: 'API & Web UI'
  - port: 8201
    protocol: tcp
    description: 'Cluster communication'

# Configuration variables (shown in UI)
variables:
  - name: enable_tls
    type: boolean
    default: true
    label: 'Enable TLS'
    description: 'Use HTTPS with self-signed certificate'

  - name: enable_ui
    type: boolean
    default: true
    label: 'Enable Web UI'
    description: 'Enable the OpenBao web interface'

  - name: admin_password
    type: password
    required: false
    label: 'Admin Password'
    description: 'Password for admin user (optional)'
    generate: true
    generateLength: 24

# Terraform configuration
terraform:
  # Path to terraform module (relative to service directory)
  module: './terraform'

  # Variable mapping (service var -> terraform var)
  variableMapping:
    enable_tls: openbao_enable_tls
    enable_ui: openbao_enable_ui
    admin_password: openbao_admin_password

  # Outputs to capture
  outputs:
    - name: api_addr
      label: 'API Address'
    - name: vm_ip
      label: 'VM IP Address'

# Health check
healthCheck:
  type: http
  path: '/v1/sys/health'
  port: 8200
  interval: 30
  timeout: 10

# Post-deploy actions
postDeploy:
  - type: ssh
    command: 'cat ~/.openbao/approle-credentials.json'
    saveAs: 'approle_credentials'
```

### catalog.yaml Format

```yaml
# packages/services/catalog.yaml

version: '1.0'

categories:
  - slug: core
    name: 'Core Services'
    description: 'Essential infrastructure services'
    order: 1

  - slug: development
    name: 'Development'
    description: 'Development and deployment tools'
    order: 2

  - slug: monitoring
    name: 'Monitoring'
    description: 'Observability and monitoring'
    order: 3

services:
  - slug: openbao
    path: ./openbao
    featured: true

  - slug: traefik
    path: ./traefik
    featured: true

  - slug: keycloak
    path: ./keycloak
    featured: false

  - slug: apex-provisioner
    path: ./apex-provisioner
    featured: true
```

---

## User Flows

### Flow 1: Add New Server

```
1. User clicks "Add Server"
2. Enter server details:
   - IP Address
   - SSH credentials (user + key)
3. System tests SSH connection
4. User chooses:
   a) "Fresh Install" → PXE boot Proxmox (future)
   b) "Adopt Existing" → Connect to existing Proxmox
5. User provides Proxmox API token
6. System verifies Proxmox connection
7. User enables/disables hardening options
8. System runs hardening playbook (Ansible)
9. Server marked as READY
```

### Flow 2: Deploy Service

```
1. User navigates to Marketplace
2. Browses/searches services
3. Selects service (e.g., OpenBao)
4. Reviews requirements:
   - Resource requirements
   - Dependencies
5. Configures service options
6. Selects target server
7. Confirms deployment
8. Job created → Terraform runs
9. User sees real-time progress
10. Service deployed and accessible
```

### Flow 3: Manage Services

```
1. User opens Dashboard
2. Sees all servers + services
3. Clicks on service
4. Can:
   - Start/Stop/Restart
   - View logs
   - Access service URL
   - Update configuration
   - Destroy service
```

---

## Security Considerations

### Authentication

- Local user accounts with bcrypt passwords
- JWT tokens (15min access, 7d refresh)
- Optional OIDC integration (via Keycloak)

### Secrets Management

- Sensitive config encrypted at rest via OpenBao Transit
- Platform secrets sourced from the configured SecretsBackend at container startup
- Proxmox tokens stored encrypted

### Network Security

- API only listens on localhost by default
- Reverse proxy (Traefik) for external access
- All service VMs on private network

### Proxmox Security (Hardening Playbook)

Based on [Proxmox Hardening Guide](https://github.com/HomeSecExplorer/Proxmox-Hardening-Guide):

- Disable root password SSH
- Configure firewall
- Enable 2FA for web UI
- Audit logging
- Update management

---

## Technology Stack Summary

| Layer          | Technology                                                |
| -------------- | --------------------------------------------------------- |
| Frontend       | React 19, Vite, TailwindCSS, React Router, TanStack Query |
| Backend        | Express.js 5, TypeScript 6, Node.js 22+                   |
| Database       | PostgreSQL 16                                             |
| ORM            | Prisma                                                    |
| Job Queue      | BullMQ + Redis                                            |
| Infrastructure | Terraform/OpenTofu                                        |
| Configuration  | Ansible                                                   |
| Monorepo       | Turborepo (pnpm workspaces)                               |

---

## Project Structure

```
homelab-orchestrator/
├── apps/
│   ├── web/                    # React frontend
│   │   ├── src/
│   │   │   ├── components/
│   │   │   ├── pages/
│   │   │   ├── hooks/
│   │   │   ├── lib/
│   │   │   └── main.tsx
│   │   ├── package.json
│   │   └── vite.config.ts
│   │
│   └── api/                    # Express backend
│       ├── src/
│       │   ├── routes/
│       │   ├── services/
│       │   ├── jobs/
│       │   ├── middleware/
│       │   └── index.ts
│       ├── prisma/
│       │   └── schema.prisma
│       └── package.json
│
├── packages/
│   ├── services/               # Service catalog
│   │   ├── catalog.yaml
│   │   ├── openbao/
│   │   ├── traefik/
│   │   ├── keycloak/
│   │   └── apex-provisioner/
│   │
│   ├── shared/                 # Shared types/utils
│   │   ├── src/
│   │   └── package.json
│   │
│   ├── applications/           # Application catalog
│   │   ├── catalog.yaml
│   │   └── nexus-apex-apps/
│   │
│   └── cli/                    # Internal CLI tooling
│       ├── bin/
│       ├── src/
│       └── package.json
│
├── infrastructure/
│   ├── ansible/                # Hardening playbooks
│   │   ├── playbooks/
│   │   │   └── harden-proxmox.yaml
│   │   └── roles/
│   │
│   └── terraform/              # Shared Terraform modules
│       └── modules/
│
├── docs/
│   └── design.md               # This document
│
├── package.json                # Root package.json
├── pnpm-workspace.yaml
├── turbo.json
└── README.md
```

---

## MVP Scope

### Phase 1: Core Infrastructure

- [ ] Project scaffolding (monorepo)
- [ ] Basic API with auth
- [ ] PostgreSQL + Prisma setup
- [ ] Add server (adopt existing Proxmox)
- [ ] Basic dashboard

### Phase 2: Service Deployment

- [ ] Service catalog loader
- [ ] OpenBao service definition
- [ ] Traefik service definition
- [ ] Job engine (BullMQ)
- [ ] Terraform integration
- [ ] Deploy service flow

### Phase 3: Hardening

- [ ] Ansible integration
- [ ] Proxmox hardening playbook
- [ ] Hardening UI options

### Phase 4: Additional Services

- [ ] Keycloak service
- [ ] APEX Provisioner service
- [ ] Service dependencies

### Future

- [ ] PXE boot Proxmox installation
- [ ] Multi-node Proxmox clusters
- [ ] Backup/restore
- [ ] Monitoring integration
- [ ] Mobile app

---

## Open Questions

1. **PXE Boot**: Build our own or use existing solution (e.g., Netboot.xyz)?
2. **Multi-tenancy**: Single user or multi-user from start?
3. **Licensing**: Open source or commercial?
4. **Branding**: Final product name?

---

## References

- [Proxmox Hardening Guide](https://github.com/HomeSecExplorer/Proxmox-Hardening-Guide/blob/main/docs/pve9-hardening-guide.md)
- [apex-provisioner-platform](../../../apex-provisioner-platform) - Reference implementation
- [homelab-core](../../../homelab-core) - Existing Terraform modules
