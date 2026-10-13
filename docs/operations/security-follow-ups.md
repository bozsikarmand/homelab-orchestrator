# Security follow-ups (2026-09-30 audit + hardening round)

Status snapshot: full security audit passed except items below; CF Access
covers every public admin hostname; Keycloak TOTP is REQUIRED with
brute-force protection ON; GitLab enforces 2FA; SSH is key-only on all 18
VMs; dnf-automatic (security-only) runs on all 18 VMs (the build runner VM
117 received its harden-server run 2026-09-30).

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

## 2. Encrypted (TPM/LUKS) VMs on Proxmox — IMPLEMENTED (install-time model) 2026-10-02

Threat model decided with the operator: defend against **both** a host-local
attacker and host-storage/backup exposure, with unattended reboots as a hard
requirement (manual-passphrase FDE is excluded — it would break CI runners
and overnight recovery).

Host-layer facts (measured on PVE 9.2.11): no hardware TPM, no ZFS (LVM-thin
VG 99.9 % allocated) → host-wide encryption would need a manual passphrase at
every host boot. **Deferred** until a hardware TPM is installed (BIOS);
tracked here so it is not lost.

Implemented in homelab-core (see orchestrator ADR-005):

- `proxmox-vm` module: `fde_enabled` + `fde_disk_size` +
  `tpm_state_datastore` — provisions a second boot disk and a vTPM 2.0.
- New `provisioner-fde` module: converts the running VM to a TPM-bound
  LUKS2 root (ESP + unencrypted `/boot` + LUKS root; rsync; dracut with
  `crypt`/`tpm2-tss` + `/etc/crypttab` in the initramfs; enrolls the vTPM),
  flips the Proxmox boot order, requires **two verified unattended reboots**,
  then detaches and frees the plaintext cloud-image disk.
- Verified end-to-end on a throwaway pilot VM (2026-10-01): fresh deploy →
  conversion → two unattended TPM unlocks → plaintext disk wiped. Pilot
  destroyed.
- Recovery passphrase: generated per VM by the caller, escrowed to OpenBao
  at `orchestrator/infra/fde/<vm>` by provisioner-fde's store step (after
  the first verified encrypted boot), mirrored to BWS as `homelab-fde-<vm>`
  via `scripts/fde-keys.sh` (operator break-glass). Rotation without reboot:
  `provisioner-fde/scripts/rotate-recovery-key.sh` on the VM, then
  `fde-keys.sh push` + `scripts/vault-write.sh` (runbook FDE section).

Measured platform traps still honoured by the new model (details in
ADR-005): OVMF measures boot-entry state into PCR 7 (hence the explicitly
empty `--tpm2-pcrs=`), `systemd-cryptenroll` defaults to PCR 7 when the flag
is omitted (it is passed explicitly in the kickstart %post), and OVMF
garbage-collects EFI entries for disks not in the PVE boot order (the
finalize step owns the boot order).

Residual gap (accepted, documented in ADR-005): the vTPM state volume is
co-located with the encrypted disk on host storage — an attacker stealing
both can emulate the vTPM and unlock. Disk-only copies, moved volumes and
disk-level backups without the tpmstate stay protected. Closed by the
deferred host layer (hw TPM → unattended host FDE) or by storing tpmstate
separately.

Fleet adoption: FDE is wired into ALL infra workspaces
(`infrastructure/terraform/workspaces/*`, argocd first as wave-0 validation)
— the next full-chain destroy+deploy encrypts every fleet VM as part of the
pipeline. The `packages/services/` catalog services opt in the same way when
they get dedicated VMs. Stateful-workspace caveats for the chain run are
documented in the runbook FDE section (OpenBao reseed from BWS, GitLab
restic restore, PostgreSQL PITR, Step-CA root rotation).

## 3. OpenBao reader scope split — IMPLEMENTED 2026-10-04

The scoped userpass reader (`homelab-reader`, used by scripts/vault-read.sh)
could read the ENTIRE `secret/data/orchestrator/*` path — including
infrastructure secrets it has no business touching. Implemented:

- `orchestrator/platform/*` (reader-allowed) vs `orchestrator/infra/*`
  (root/break-glass only).
- `ensure_openbao_reader` in deploy-from-bootstrap.sh now attaches a policy
  limited to the platform subtree.
- All infra-class keys moved: DB/service passwords, step-ca credentials,
  gitlab/runner/cosign/registry credentials, VPN secrets, provider tokens
  (`ensure_secret_infra`/`store_secret_infra`/`fetch_secret_infra`/
  `get_kv_infra`; callers updated across deploy-from-bootstrap,
  post-deploy, setup-orchestrator).
- Bonus find while here: the orchestrator's AppRole policy granted CRUD on
  the ENTIRE `secret/*` tree — pinned to `orchestrator/platform/*` in
  provisioner-openbao's configure-openbao.sh (the app only touches the
  platform subtree; docker-entrypoint + external rotation verified).
- Infra READS go through the new scripts/vault-read-root.sh (root token
  over ssh); fde-keys.sh migrated. scripts/vault-read.sh keeps its contract
  (platform default, `infra` subtree arg retained for break-glass use with
  the root token).

Live verification is part of the next deploy (the vault rebuilds every
cycle; keys land directly at their new paths): check
`vault-read.sh grafana_admin_password` (reader OK) and that
`vault-read.sh fde/argocd infra` 403s for the reader.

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

## 5. Mirror read credential on the runner VM — IMPLEMENTED (GitLab side) 2026-10-12

`scripts/mirror-sync.sh` runs from cron on a runner VM (untrusted CI jobs
share that host class) and reads the PRIMARY GitLab over SSH. It must use a
dedicated READ-ONLY deploy key (`homelab-mirror`) on the internal GitLab —
not a write key, never the operator's.

Done 2026-10-12: dedicated `homelab-mirror` ed25519 keypair generated,
registered as a `read_repository` deploy key (`can_push=false`) on
`homelab/homelab-core` + `homelab/homelab-orchestrator`, installed on the
general runner VM (115) at `/home/deploy/.ssh/homelab-mirror` with an ssh
`Host gitlab-mirror` alias, cron every 15 min as the deploy user
(`REPOS_FILE=/home/deploy/mirror/mirror-repos.conf`,
`MIRROR_ROOT=/home/deploy/repo-mirrors`). The private key is in the BWS
round-trip (`homelab-ssh-homelab-mirror` in `scripts/bws-secrets.sh`).
Verified: GitLab auth answers "Server accepts key".

Pending operator step (GitHub side, not a security gap): the
`github-mirror-deploy` WRITE deploy key is no longer registered on the
GitHub repos, so the push leg fails until the public key is re-added to
`bozsikarmand/homelab-core` and `bozsikarmand/homelab-orchestrator`
(Settings → Deploy keys, allow write access). The current public key is at
`~/.ssh/github-mirror-deploy.pub` on the workstation (open the file to copy
it — never paste key material from chat history; the pair was rotated on
2026-10-12 after the previous public half landed in the transcript). The
cron self-heals on the next tick once the key lands.
