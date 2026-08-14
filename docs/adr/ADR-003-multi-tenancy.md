# ADR-003: Multi-tenancy

## Status

Accepted

## Context

The platform manages infrastructure, DNS, backups, and secrets for multiple organisations. A shared control plane with a single administrator was sufficient for the original homelab use case but does not satisfy SaaS/multi-tenant requirements. We needed:

- Organisation-scoped data isolation.
- Role-based access control (OWNER/ADMIN/MEMBER/VIEWER).
- Authorisation enforced consistently across routes and job handlers.

## Decision

Adopt a **single-tenant database with row-level org scoping**.

- Every org-scoped table has an `orgId` foreign key.
- Routes use reusable middleware (`requireOrg`, `requireServiceAccess`, `requireServerAccess`) that resolves the caller's active org and role.
- Bulk actions verify that every referenced resource belongs to the active org.
- Platform admins can manage global configuration but access org-scoped data only when their active org matches the resource's org.
- A repository layer centralises Prisma queries so authorisation logic is not duplicated in route handlers.

## Consequences

- Data isolation relies on application-level filters; a missing `orgId` clause in a query can expose cross-tenant data. This is mitigated by middleware, repository helpers, and authorisation tests.
- The shared database simplifies operations but requires strict query review.
- Future scaling options include database-per-tenant or schema-per-tenant if isolation requirements increase.
