# ADR-002: Secret storage

## Status

Accepted

## Context

The orchestrator handles database passwords, API tokens, TLS keys, and cloud credentials. Storing these in plaintext `.env` files or in the database without encryption creates a single-compromise total-loss scenario. We needed a secrets backend that:

- Encrypts secrets at rest.
- Supports scoped access so a compromised service cannot read every other secret.
- Is self-hostable in a homelab environment without cloud dependencies.

## Decision

Store runtime secrets in **OpenBao KV v2**.

- Service-specific secrets live at `secret/data/services/<slug>/<id>`.
- The panel holds a long-lived orchestrator-scoped token, never the OpenBao root token. On first use a dedicated `homelab-orchestrator` policy is created and the token is downscoped automatically.
- VM agents receive per-service AppRole tokens that can only read their own secret path.
- Sensitive `SystemConfig` values are encrypted via OpenBao Transit. The `secrets.openbao` config itself is stored plaintext to avoid the recursive decryption deadlock; the token it holds is always the orchestrator-scoped token, never the root token.

## Consequences

- OpenBao unavailability blocks secret reads/writes; the readiness probe checks OpenBao health.
- `CONFIG_ENCRYPTION_KEY` has been removed entirely. It is no longer used for `SystemConfig` encryption (OpenBao Transit handles that) or as a fallback for restic / API key hashing. `RESTIC_PASSWORD` and `API_KEY_HASH_SECRET` are required as Docker secrets.
- Secret rotation and access logging are delegated to OpenBao policies and audit devices.
