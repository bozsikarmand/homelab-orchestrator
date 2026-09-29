# Security follow-ups (2026-09-30 audit + hardening round)

Status snapshot: full security audit passed except items below; CF Access
covers every public admin hostname; Keycloak TOTP is REQUIRED with
brute-force protection ON; GitLab enforces 2FA; SSH is key-only on all 17
VMs; dnf-automatic (security-only) runs on 16/17 VMs.

## 1. Dedicated build runner (isolates the podman socket)

The single gitlab-runner bind-mounts the host's rootless podman socket into
EVERY job container as /var/run/docker.sock — any CI job (e.g. a
compromised dependency install script) is root-equivalent on the runner VM
for the job's duration. Accepted-by-design today; the isolation step is a
second runner VM:

- New workspace mirroring `gitlab-runner/` with tag `build` only.
- Route image-building / cosign / trivy jobs (container-api, container-web,
  verify-provenance, trivy-*) to it via `tags: [homelab, podman, build]`.
- Keep the current runner for pure validate jobs (lint, tests, scans) with
  the socket mount; the build runner keeps the socket only because it must
  push — evaluate rootless-docker-in-docker or kaniko/skopeo-copy-only
  setups to drop the socket there too.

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

## Active bugs (non-security, found by the first real e2e runs)

- **e2e MFA spec: /settings/security renders blank after fresh
  setup + login.** Reproduced locally (repro: fresh postgres + redis +
  proxmox-stub + vite preview + `npx playwright test zz-mfa`). Fixed on
  the way here: setup idempotency (admin-exists tolerance), loud
  welcome/provider steps, the proxmox-stub (provider validates
  connectivity), musl/apt toolchain, and the cookie-consent overlay that
  covered the Sign In button. CURRENT STATE: login succeeds, then
  `/settings/security` is a white page (test-failed-1.png is blank) —
  likely a client-side crash in the security page for a fresh admin
  without MFA. Debug with browser devtools console. e2e-tests stays
  allow_failure:true until this closes; REVERT that flag afterwards.

## Fixed in the 2026-09-30 round (for the record)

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
