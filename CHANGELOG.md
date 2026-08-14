# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0] - 2026-08-14

### Security
- Removed arbitrary-path OpenBao proxy and per-service script token (F-P2d-001).
- Replaced OpenBao root token with scoped orchestrator policy token (F-P2d-003).
- Enforced MFA scoping: pre-MFA tokens can only reach `/auth/mfa-verify` (F-P2a-005).
- Moved OIDC token delivery to HTTP-only cookies (F-P2a-002).
- Added uniform auth failure responses to prevent user enumeration (F-P2a-001).
- Validated Terraform/cloud-init variable rendering against HCL/YAML injection (F-P2c-001).
- Rewrote internal CLI to use API key + REST instead of direct DB/Redis (F-P2b-002).
- Enforced OIDC nonce validation, TOTP replay protection, and signed password-reset links (F-P2a-003, F-P2a-004, F-P2a-010).
- Added metrics endpoint authentication (F-P2b-004).
- Validated Ansible hardening inventory and VM snapshot cleanup (F-P2c-004, F-P2c-005).

### Infrastructure
- Configured GitLab-managed Terraform remote backend with state locking (F-HC-P2d-001, F-HC-P6-001).
- Pinned cloud images and container images by URL/digest with checksum verification (F-HC-P4-002, F-HC-P2c-006).
- Hardened Terraform provisioners and OpenBao scripts against injection (F-HC-P2c-001/003/004).
- Added Terraform module validation pipeline (F-HC-P5-001).

### Added
- Privacy policy page and API endpoint (F-P3-001).
- `DELETE /api/users/me` and `DELETE /api/orgs/:orgId` endpoints for GDPR right to erasure, including OpenBao secret cleanup (F-P3-002).
- Authorization tests for `requireOrg`, `requireServerAccess`, `requireServiceAccess`, and mutating routes per resource type (F-P5-001).
- Centralized structured Pino logger with correlation IDs, replacing `console.log/error/warn` in the API (F-P6-003).
- CycloneDX SBOM generation (`pnpm run sbom`) and GitLab CI job triggered on `pnpm-lock.yaml` changes (F-P4-002).
- Repository layer (`src/repositories/`) introduced; all direct `prisma.<model>` calls migrated from routes, services, and job handlers to repository accessors (F-P1-004).
- ESLint configuration and lint-blocking CI stage (F-P5-003, F-P1-002).
- Liveness/readiness health probe endpoints (F-P6-001).
- Exit strategy documentation (F-P8-005).

### Changed
- Pinned Docker base images and CI images to digests (F-P4-004).
- Verified OpenTofu binary checksum during API image build (F-P4-005).
- Bumped all workspace versions from `0.1.0` to `0.2.0` (F-P5-005).

## [0.1.0] - 2026-08-06

### Added
- Initial enterprise-readiness audit and remediation baseline.
