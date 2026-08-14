# ADR-004: Deployment architecture

## Status

Accepted

## Context

The orchestrator started as a single-VM podman compose stack for personal homelab use. To support production deployments and eventual high availability, we needed a documented and reproducible architecture.

## Decision

Keep the **single-VM compose stack as the supported production baseline** while documenting a target HA architecture.

- Current baseline: one API container, one web container, single PostgreSQL and Redis containers, local Terraform workspaces, and OpenBao for secrets.
- Target HA architecture: replicated PostgreSQL, Redis Sentinel/Cluster, multiple stateless API instances behind a load balancer, shared state in Redis, and remote Terraform backend with locking.
- Container images are pinned by digest and built with checksum-verified OpenTofu binaries.
- GitLab CI runs lint, typecheck, unit tests, SBOM generation, container builds, and security scans as blocking stages.

## Consequences

- Operators can deploy today on a single VM while knowing the HA migration path.
- In-memory state (e.g. OIDC pending states) must be moved to Redis before horizontal scaling is possible.
- Local Terraform state is acceptable for the baseline but must be migrated to a remote backend for team deployments.
