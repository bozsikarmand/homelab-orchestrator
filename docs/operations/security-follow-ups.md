# Security follow-ups (2026-09-30 audit + hardening round)

Status snapshot: full security audit passed except items below; CF Access
covers every public admin hostname; Keycloak TOTP is REQUIRED with
brute-force protection ON; GitLab enforces 2FA; SSH is key-only on all 18
VMs; dnf-automatic (security-only) runs on 17/18 VMs (the build runner VM
117 awaits its harden-server job, same as any fresh VM).

## 1. Dedicated build runner (isolates the podman socket) — IMPLEMENTED 2026-09-30

The general runner VM (115, tags `homelab,podman,ci`, `run_untagged=true`)
bind-mounts the host's rootless podman socket into every job container. The
jobs that combine that socket with registry push + cosign signing
credentials now run on a dedicated build runner VM (117, tags
`homelab,podman,build`, `run_untagged=false`, workspace
`gitlab-runner-build/` mirroring `gitlab-runner/`):

- `container-api`, `container-web`, `verify-provenance`, `trivy-*` carry
  `tags: [homelab, podman, build]` and can only be picked up by VM 117.
- Every other job carries `tags: [homelab, podman, ci]` (GitLab subset tag
  matching would otherwise let the build runner absorb validate jobs) — so
  VM 115 runs lint/test/scan only, and a compromised dependency-install
  script can no longer poison the podman store that produces the images CI
  pushes and signs.
- Remaining hardening (deferred): the build runner keeps the socket because
  it must push — evaluate rootless-docker-in-docker or kaniko/skopeo-copy-only
  to drop it; and dependency-install scripts on the validate runner are still
  the socket-exposure class to eliminate there (drop the socket mount from
  VM 115 once no validate job needs it).

## 2. Encrypted (TPM/LUKS) VMs on Proxmox

Workstation + email 2FA are done; the Proxmox host is TOTP-protected with
no port forwards. Next step: VM disks are currently plaintext qcow2 on the
host storage. Options to spec:

- TPM-backed full-disk encryption (systemd-cryptenroll with TPM2 PCRs) in
  cloud-init-base / proxmox-vm — VMs bind to the host TPM and unlock
  unattended; protects against disk/theft or host-storage exfiltration.
- Proxmox-native encrypted storage (ZFS with encryption=on on the
  datastore) — simpler, one boundary, but unlock is host-wide.
- Manual LUKS passphrase via QEMU agent at boot — strongest but breaks
  unattended reboots.

Decision needed on the threat model: host-local attacker vs
host-storage-backup exposure.

## 3. OpenBao reader scope split

The scoped userpass reader (`homelab-reader`, used by scripts/vault-read.sh)
can read the ENTIRE `secret/data/orchestrator/*` path — including
infrastructure secrets it has no business touching (step_ca_provisioner
_password, registry_pull_credentials, postgres passwords):

- Split paths: `orchestrator/platform/*` (reader-allowed) vs
  `orchestrator/infra/*` (root/break-glass only).
- Update `ensure_openbao_reader` in deploy-from-bootstrap.sh to attach a
  policy limited to the platform subtree; move infra keys at the same
  commit (get_kv/put_kv callers take the new path).

## 4. Cosign keyless needs self-hosted Fulcio/Rekor

Static-key cosign signing (private key in protected CI vars, public key in
`security/cosign.pub`) is live since 2026-09-30 — images are signed in CI and
verified at deploy. Keyless remains blocked: public Fulcio only trusts
allowlisted OIDC issuers (gitlab.com, …), not this self-hosted GitLab (first
live attempt: `signingCert … "error processing the identity token"`). To
return to keyless: self-host Fulcio + Rekor (and optionally keep Rekor
entries), or get the issuer allowlisted. Note the CF Access apps bypassing
`/.well-known/openid-configuration` + `/oauth/discovery/keys` (created
2026-09-30) must be re-created per cycle if keyless is revived.

## Fixed in the 2026-09-30 round (for the record)

- **e2e MFA spec (6 layers, spec green 10/10 locally):** the auth context
  stored the /auth/me ENVELOPE as the user object (user.id undefined ->
  every userId-gated query disabled, layout email missing) — fixed in
  loginWithTokens, the mount-time session check, and refreshUser; plus
  setup idempotency, loud welcome/provider steps, the proxmox-stub, the
  musl/apt toolchain, cookie-consent overlay dismissal, the OpenBao
  Transit stub, envelope-shaped /me assertions, and a post-verify wait on
  the success toast instead of racy text matches.

- YARA-X CI gate (`malware-scan`), ClamAV weekly on the gitlab VM, Falco
  on k3s; k3s + Infisical CLI installs are checksum-verified (no curl|sh).
- GitLab: job-token allowlist (rails, inbound), 2FA enforced, CI vars
  (HL_INTERNAL_GITLAB / CORE_CLONE_CREDENTIALS / HL_INTERNAL_REGISTRY),
  registry token_realm internal.
- Keycloak realm brute-force protection enabled + codified.
- Real CI flow: images built once in CI, digest-pinned, cosign-verified at
  deploy (item 9/SLSA closed); `--local-build` is the escape hatch.
- Runner clones bypass CF Access via `clone_url`; three CI waves of
  first-real-run fixes (bash/git on alpine, musl toolchain, yaml
  colon-space, e2e setup idempotency).
