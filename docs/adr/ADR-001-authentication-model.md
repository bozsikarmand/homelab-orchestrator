# ADR-001: Authentication model

## Status

Accepted

## Context

The orchestrator must support both local bootstrap administration and enterprise single sign-on (SSO). The initial MVP only supported local email/password, but enterprise readiness requires OIDC via Keycloak. We needed a model that:

- Keeps the bootstrap admin available even when OIDC is misconfigured.
- Avoids storing long-lived passwords for OIDC users.
- Supports multi-factor authentication (TOTP) for local accounts.
- Issues short-lived access tokens and rotating refresh tokens.

## Decision

Use a dual-mode authentication system:

1. **Bootstrap mode** — local email/password with argon2 hashing, optional TOTP, JWT access tokens in httpOnly cookies, and hashed refresh tokens in PostgreSQL.
2. **Keycloak/OIDC mode** — Keycloak validates the id_token/access_token, the backend creates or links a local user by `oidcSubject`, and issues the same cookie-based session tokens.

MFA is enforced as a second step after password verification by issuing a restricted MFA token that can only reach `/auth/mfa-verify`. After TOTP verification a full session token is issued.

## Consequences

- Local credentials remain a small but necessary attack surface; they are protected by rate limiting, breached-password checks, and mandatory MFA for orgs that opt in.
- OIDC auto-provision links by verified email, which requires the IdP to enforce email integrity.
- Token leakage to logs/history is reduced by using httpOnly cookies instead of URL query strings.
