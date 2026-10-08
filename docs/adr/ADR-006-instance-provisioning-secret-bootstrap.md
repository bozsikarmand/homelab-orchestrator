# ADR-006: Instance provisioning and secret bootstrap at product scale

## Status

Proposed

## Context

The orchestrator is moving toward a commercial, multi-tenant product:
reseller model (customers run their own platform instances on our
infrastructure **or** on-prem), plus managed services (APEX and similar)
on VM/container basis. At hundreds-to-thousands of customers, two
assumptions of the current homelab operator flow break:

1. **Manual secret onboarding.** `bws-secrets.sh` + `rotate-secrets.sh`
   treat Bitwarden Secrets Manager as the operator's cold-start layer,
   with hand-created items. That works for two operators; it cannot be a
   per-customer or per-instance step done by clicking.
2. **External secret dependency.** An on-prem customer cannot accept that
   their instance's bootstrap secrets transit the vendor's (our) cloud
   password manager at all.

What already scales and stays unchanged:

- **Per-instance secrets are self-generated.** Every deploy cycle mints a
  fresh OpenBao (root/unseal), DB passwords, JWT/API secrets, per-VM FDE
  recovery keys, CI variables — inside the instance, from
  `ensure_secret`/`random_password`. No operator involvement.
- **Per-tenant secrets are per-org inside the instance** (ADR-003), served
  by the instance's own SecretsBackend (OpenBao today, Infisical as the
  alternative backend — the abstraction exists and is used).
- **Billing/metering keys** are already ordinary platform secrets
  (`STRIPE_*` in `PLATFORM_SECRET_KEYS`).
- The **rotation lifecycle** (preflight old → generate → verify →
  distribute → revoke → post-verify), built for the operator layer in
  `rotate-secrets.sh`, is the canonical pattern to reuse for every new
  secret class.

The unresolved layer is only the **instance-provisioning bootstrap**: how a
brand-new instance's operator-side secrets come into existence, and how the
provisioning workstation receives them.

## Decision

Two provisioning profiles, one boundary rule, one reusable pattern.

**Boundary rule (absolute): instance secrets never leave the instance's
trust boundary.** The operator's BWS holds only operator-layer cold-start
secrets (workstation deploy-config, SSH keys, offsite-backup credentials).
Tenant and instance secrets live only in the instance's own vault.
Any design that routes instance secrets through vendor cloud storage is
rejected by default.

**Backend matrix — support breadth is a feature, not debt.** The
`SECRETS_BACKEND` dispatch (`openbao | infisical | bitwarden`) is a
supported matrix and stays that way: no backend is deprecated, and new
backends can join behind the same `store_secret`/`fetch_secret` contract.
The operator (hosted) or the customer (on-prem) picks whichever backend
fits their trust model — cloud BWS for zero-infra cold start, self-hosted
Infisical or OpenBao for full OSS sovereignty. The homelab's own choice
(BWS + OpenBao) is one point in the matrix, not the default the product
imposes.

**Profile A — hosted instances (our infrastructure).** Provisioning is
programmatic against the chosen operator backend's API: a
`provision-instance.sh <customer>` pipeline creates the per-instance
project/items via the API (the `fde-keys.sh push` path already creates
items programmatically — the pattern exists), generates the instance
bootstrap secrets, seeds the instance, and hands the workstation a scoped
token. Human clicking: zero. Rotation stays operator-side via the existing
rotators, parameterized per project.

**Profile B — on-prem instances (customer infrastructure).** Third-party-
free sealed bootstrap (the customer's chosen backend may be self-hosted or
absent). The instance generates all of its secrets locally at first boot;
the provisioning workstation receives them over a one-time channel that
involves no external party — a per-customer age/sops file, or a first-boot
attested output consumed over the customer's own admin channel. After
bootstrap, the instance's own store is authoritative, and the workstation
keeps only break-glass material.

**Reusable pattern.** Every new secret class (per-instance, per-tenant,
integration) implements the rotate-secrets lifecycle: preflight the old
credential, generate the new, verify it against the real consumer,
distribute, revoke, post-verify. No new ad-hoc secret plumbing.

## Consequences

- **Build list** (separate MRs when each lands): the `provision-instance`
  pipeline (Profile A) — its BWS leg is declarative via the
  `bitwarden/bitwarden-secrets` Terraform provider (per-customer project +
  secrets as resources, offboarding = `terraform destroy`); the
  sealed-bootstrap variant (Profile B), and per-instance parameterization of
  the existing rotators (backend + project as parameters). Per-instance
  FDE-key escrow rides the existing `orchestrator/infra/fde/*` convention,
  namespaced per instance.
- **The homelab operator flow is untouched.** ADR-005's tooling, the
  rotators, and the two-person BWS project remain exactly as they are —
  one supported point in the backend matrix, serving as the reference
  implementation, not the product's imposed default.
- **Compliance posture:** per-instance isolation plus Profile B gives a
  clean answer for data-residency and EU AI Act conversations — the hosted
  profile has a documented boundary, the on-prem profile has zero external
  secret dependency.
- **Open questions to revisit at first real customer:** operational cost of
  running one OpenBao per instance at scale (managed-vault alternative per
  instance?); whether Profile A's per-instance BWS projects or a single
  namespaced project is the better long-term shape; customer-side break-glass
  ergonomics for Profile B.
