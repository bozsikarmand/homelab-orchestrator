# Homelab Operations Runbook

Baseline operations guide for the Proxmox-based homelab stack deployed by
`scripts/deploy-homelab.sh`. Applies to the reference deployment at
`armands.dev` and to client deployments with per-client values.

## Architecture

```
                        Internet
                            |
                    Cloudflare (Access + MFA)
                            |  tunnel (no open ports)
          +-----------------+------------------+
          |                 |                  |
   orchestrator.       auth.             argocd. / grafana. / rgw.
   armands.dev        armands.dev        armands.dev (Access + TOTP)
          |                 |                  |
          +-----------------+------------------+
                            |
                    Edge VM (cloudflared, 104)
                            |
        -------------------------------------------------
        |        |        |        |        |           |
     OpenBao  Keycloak Traefik  PgSQL HA  Redis    Orchestrator
      (101)    (102)   (103)    (105)   (106-108)   (150)
        |                                   |
   WireGuard   Monitoring(109)  Step-CA(110)  PowerDNS(111)
     (112)      ArgoCD(113)    Ceph RGW(114)
```

- **Public exposure (HTTP only)**: orchestrator, auth, argocd, grafana, rgw —
  all behind Cloudflare Access with mandatory TOTP MFA and 24h sessions.
- **Internal only**: OpenBao, databases, Redis, PowerDNS, Step-CA, SSH, S3 API.
  Reachable via WireGuard VPN or SSH through the Proxmox jump host.
- **No inbound ports** are opened on the router/firewall; all public traffic
  arrives over the Cloudflare Tunnel.

## Service inventory

| VM      | Service             | Internal addr                | Public              | Notes                                                                                                 |
| ------- | ------------------- | ---------------------------- | ------------------- | ----------------------------------------------------------------------------------------------------- |
| 101     | OpenBao             | https://192.168.100.101:8200 | no                  | Shamir-unsealed, auto-unseal on boot                                                                  |
| 102     | Keycloak            | http://192.168.100.102:8080  | auth.domain         | mgmt port 9000                                                                                        |
| 103     | Traefik             | 192.168.100.103              | no                  | dashboard via SSH tunnel only                                                                         |
| 104     | Edge (tunnel)       | 192.168.100.104              | n/a                 | cloudflared systemd service                                                                           |
| 105     | PostgreSQL HA       | 192.168.100.105:5433         | no                  | Patroni; 5433 primary, 5434 read                                                                      |
| 106-108 | Redis Cluster       | .106-.108:6379               | no                  | auth required                                                                                         |
| 109     | Monitoring          | http://192.168.100.109:3000  | grafana.domain      | Grafana admin pw in OpenBao                                                                           |
| 110     | Step-CA             | https://192.168.100.110:9000 | no                  | root CA at /opt/step-ca/certs                                                                         |
| 111     | PowerDNS            | http://192.168.100.111:8081  | no                  | API key in OpenBao                                                                                    |
| 112     | WireGuard           | 192.168.100.112:51820        | no                  | wg-easy UI password in OpenBao                                                                        |
| 113     | ArgoCD              | http://192.168.100.113:30080 | argocd.domain       | RHCK kernel (UEK lacks k3s iptables matches)                                                          |
| 114     | Ceph RGW (demo)     | http://192.168.100.114:8080  | rgw.domain          | demo S3; 8GB RAM required                                                                             |
| 115     | GitLab Runner       | 192.168.100.115 (SSH only)   | no                  | CI runner (validate jobs); deploys when a runner token is resolvable                                  |
| 116     | GitLab CE           | http://192.168.100.116:8080  | gitlab.domain       | source-of-truth git server; SSH git on :2222 (VPN-only); registry on :5050 (VPN-only); 8GB RAM        |
| 117     | GitLab Build Runner | 192.168.100.117 (SSH only)   | no                  | dedicated build runner (tags homelab,podman,build); image build / cosign / trivy jobs only            |
| 101*    | Infisical (opt)     | http://192.168.100.101:8080  | no (add manually)   | OPTIONAL alternative to OpenBao (never both) — takes the OpenBao slot; deploy with `--with-infisical` |
| 150     | Orchestrator        | http://192.168.100.150:3003  | orchestrator.domain | API + web (8082)                                                                                      |
| 199     | bootstrap           | 192.168.100.199              | n/a                 | temporary; destroyed after deploy                                                                     |

## Access model

1. **Cloudflare Access** (public web UIs): e-mail OTP + TOTP MFA, 24h session.
   Managed per app under Zero Trust → Access → Applications.
   Two extra path-scoped apps on `gitlab.<domain>` bypass Access for
   `/.well-known/openid-configuration` and `/oauth/discovery/keys` (public
   OIDC metadata — required for cosign keyless discovery; harmless while
   static-key signing is in use, but do NOT delete them: re-creating them is
   easy to forget when keyless is revived — see security-follow-ups #4).
2. **WireGuard VPN** (everything else): `wg-easy` on 112, peers configured at
   deploy (laptop, phone). Gives full internal reachability.
3. **SSH**: key-only. From the admin workstation always go through the Proxmox
   jump host (`root@<pve>`) — VMs have no public SSH.
4. **Proxmox**: https://192.168.1.156:8006, API token `deploy@pve!TerraformDeploy`.

## Deploy / redeploy

```bash
# full deploy (creates bootstrap VM, deploys everything, destroys bootstrap)
scripts/deploy-homelab.sh --config ~/.config/homelab/deploy-config.json

# destroy everything (keeps media LXC 100)
scripts/deploy-homelab.sh --destroy --config ~/.config/homelab/deploy-config.json
```

- Script syncs the **local** `homelab-core` and `homelab-orchestrator` repos
  (current `main` checkout) to the bootstrap VM — always `git pull` first.
- Runtime: ~60–90 minutes. Run under `tmux`/`setsid nohup` if the workstation
  might sleep. Log: `tee` output or `tail -f /tmp/opencode/deploy-*.log`.
- Terraform workspace states are backed up to
  `infrastructure/terraform/workspaces-state-backup/` before the bootstrap VM
  is destroyed.
- Retries are built in: terraform init (5x), ArgoCD apply (RHCK reboot drops
  the first provisioner connection — second apply passes).
- Optional Infisical VM: `deploy-from-bootstrap.sh --with-infisical` (VM 101,
  192.168.100.101 — it REPLACES OpenBao as the secrets backend; the two are
  alternatives and never coexist). Default stack uses OpenBao; Infisical is
  for clients who want a self-hosted secrets manager. DNS/tunnel/Access for
  `infisical.<domain>` is a manual step after deploy.

### Deploy config

`~/.config/homelab/deploy-config.json` (chmod 600) holds: domain, Cloudflare
API token (scoped: Tunnel:Edit, Access:Apps Write, DNS:Edit), Proxmox API
token, storage pools, secrets backend, clone source. Secrets are never printed.

Optional `gitlab_runner` keys (`token`, `url`, `tags`, `description`,
`api_token`, `group_id`, `project_id`): when a runner token is resolvable, the
bootstrap also provisions the GitLab Runner VM (115) and registers it against
the given GitLab instance. Token precedence: `gitlab_runner.token` in this
config → token file → `gitlab_runner_token` in the secrets backend →
**automatic provisioning via the GitLab API**. For the API path prefer
`group_id` (the namespace, e.g. the personal namespace holding all homelab
repos): the runner becomes a **group runner shared by every repo in the
namespace** — homelab-core, -orchestrator, -docs and any future repo — which
matches how the hand-made runner works today. `project_id` (numeric or
`namespace/project`) creates a runner bound to that single repo instead. The
`api_token` needs `api` scope + maintainer on the chosen scope; a **group
access token** (namespace Settings → Access Tokens) is scoped to the group —
unlike a personal access token, which would reach the whole account — and is
the safest fit here. The freshly minted `glrt-` token is stored in the secrets
backend, so a full destroy+deploy needs no hand-made UI token as long as an
access token is in the config. Since the runner
is part of the `--destroy` list, a redeploy rebuilds it from scratch and
re-registers with the reused token; on the self-hosted instance fresh tokens
are minted every cycle and the previous cycle's runner entries are deleted
automatically (matched by their old tokens).

**Dedicated build runner (2026-09-30+, security-follow-ups #1):** the
bootstrap also provisions a second runner VM (117,
`homelab-gitlab-runner-build`, workspace `gitlab-runner-build/` mirroring
`gitlab-runner/`), registered with tags `homelab,podman,build` and
`run_untagged=false`. CI routes the podman-socket + credential-bearing jobs
(`container-api`, `container-web`, `verify-provenance`, `trivy-*`) to it via
`tags: [homelab, podman, build]`. GitLab matches job tags as a SUBSET of the
runner's tags, so the build runner would also accept plain
`[homelab, podman]` jobs — every OTHER job therefore carries a third tag,
`ci` (`tags: [homelab, podman, ci]`), and the general runner (115) registers
`homelab,podman,ci`. That keeps validate jobs off the build VM for good: a
compromised dependency-install script must not reach the podman store that
later produces the images CI pushes and signs. Token precedence mirrors the
general runner: `gitlab_runner_build.token`
in the deploy config → `gitlab-runner-build-token` file →
`gitlab_runner_build_token` in the secrets backend; on the self-hosted
instance the bootstrap mints it alongside the general runner token (the
config token is ignored with a warning). Full cycles rebuild both VMs
and mint fresh tokens; the stale runner entries of the previous cycle are
deleted automatically (matched by old token), so no manual UI cleanup is
needed.

**Self-hosted instance (2026-09-26+):** when `gitlab_runner.url` points at
the self-hosted GitLab (anything but gitlab.com — e.g.
`http://192.168.100.116:8080`), the deploy **self-mints the whole machinery**
from the GitLab admin password (`gitlab_ce_admin_password` in the vault):
partial default-branch protection (the GitLab 16+ "fully protected" default
rejected the first push to a fresh project until 2026-09-26), the `homelab`
group, the `abozsik` admin user (password stored in the vault, override the
username/email via `GITLAB_USER_USERNAME` / `GITLAB_USER_EMAIL`, the group
via `GITLAB_GROUP_NAME`), owner membership, a fresh `ci-runner` group token
(previous revoked first, also stored as `gitlab_runner_group_token`) and TWO
group runner authentication tokens: the general runner
(`gitlab_runner_token`, tags `homelab,podman,ci`) and the dedicated build runner
(`gitlab_runner_build_token`, tags `homelab,podman,build`). No config token /
api_token is needed;
a stale gitlab.com token in the config is ignored with a warning. The
group/user still need their **SSH keys and the repo pushes by hand once per
cycle** (the projects live in git, not on the instance).
The registry TLS cert (step-ca, `issue_registry_cert`) carries SANs for BOTH
`registry.gitlab.<domain>` AND the internal IP: CI jobs push/pull as
`192.168.100.116:5050` (the public name resolves only to the CF Access
edge), and Go registry clients fail TLS on an IP without an IP SAN. The
step-ca root reaches job containers via the `REGISTRY_CA_CRT` FILE variable
(append to the CA bundle — job images have no sudo) and the runner/orchestrator
hosts via `distribute_registry_ca` (system trust store + /etc/hosts).
(default https://gitlab.com). Create the token in GitLab under
Settings → CI/CD → Runners → New project runner with tags `homelab,podman`.
The token is stored in the secrets backend (`gitlab_runner_token`) — a config
token is stored on first deploy; re-deploys without a config token reuse the
stored one, keeping the same runner registration.

## GitLab CE data protection (destroy gate)

The GitLab CE (116) is **destroyed and rebuilt on every full cycle** like
every other VM — no exceptions (immutable infrastructure: fresh OS, pinned
image, rotated secrets). The data survives through **backups, not through
VM survival**:

- **Nightly backup**: the installer configures a 02:00 cron on the VM
  (`/opt/gitlab-ce/backup-gitlab.sh`) that runs `gitlab-backup create`,
  archives `gitlab.rb`/`gitlab-secrets.json`, and syncs everything to a
  restic repository when one is configured.
- **Config**: set `gitlab_ce.restic_repository`, `gitlab_ce.restic_password`
  and (for s3:) `gitlab_ce.restic_aws_access_key_id` /
  `gitlab_ce.restic_aws_secret_access_key` in the deploy config. The 14a
  workspace forwards them to the VM.
- **Destroy gate**: `--destroy` refuses to run unless the newest restic
  snapshot is younger than 26 hours (freshness check runs on the
  workstation; restic must be installed). `--destroy-force` skips the gate
  and accepts unrecoverable GitLab data loss.
- **Restore** (deliberate, manual): provision the fresh GitLab, then on the
  VM — `restic restore <snapshot>:/opt/gitlab-ce/backups/archive/latest`
  into `/opt/gitlab-ce/data/backups/`, copy the archived `gitlab.rb` and
  `gitlab-secrets.json` back into `/opt/gitlab-ce/config/`, then
  `podman exec gitlab-ce gitlab-backup restore BACKUP=dump` and reconfigure.
  Until the repos are migrated in, gitlab.com/GitHub remain the offsite
  copies of the source code itself.

### Rotating the offsite backup (R2) credentials

The R2 keys and the restic repository password are **not** in the deploy
config — the config holds only `gitlab_ce.restic_repository`. The
credentials live in `$SECRETS_DIR` (`/tmp/opencode/` by default):
`r2-access-key-id`, `r2-secret-access-key`, `gitlab-ce-restic-password`.
`deploy-homelab.sh` loads them from there and the 14a workspace forwards
them to the VM's nightly backup cron.

1. Cloudflare dashboard → R2 → **Manage R2 API Tokens** → create a new token
   (Object Read & Write, scoped to the backup bucket). Create before
   deleting the old one, so repo access is never lost.
2. Write the new values into the two files (exact bytes, no trailing
   newline, `chmod 600`): `/tmp/opencode/r2-access-key-id` (32 chars),
   `/tmp/opencode/r2-secret-access-key` (64 chars).
3. Verify from the workstation:
   `RESTIC_PASSWORD=$(cat /tmp/opencode/gitlab-ce-restic-password) AWS_ACCESS_KEY_ID=$(cat /tmp/opencode/r2-access-key-id) AWS_SECRET_ACCESS_KEY=$(cat /tmp/opencode/r2-secret-access-key) restic -r <repo> snapshots`
   must list the existing snapshots.
4. Distribute to the live GitLab VM: re-run the deploy (idempotent) or
   update the restic env on the VM (the cron's next run picks it up).
5. Revoke the old token in the dashboard.
6. Confirm the next nightly backup lands (`restic snapshots` shows a new
   entry the following day).

For the restic **repository password** (`gitlab-ce-restic-password`) the
same flow applies, but use `restic key add` / `restic key remove` on the
repository instead of the dashboard steps.

## Post-deploy checklist (per environment)

Steps 1, 2 and 4 below are **automated**: `deploy-from-bootstrap.sh` runs
`scripts/post-deploy.sh` (idempotent, no prompts) when
`AUTO_CONFIGURE_ORCHESTRATOR=1` and the secrets backend is OpenBao. It runs
the setup wizard on the orchestrator VM (loopback API URL), inserts the
`secrets.openbao` SystemConfig (reusing the stored AppRole token while it is
valid), creates the Keycloak realm admin and links `oidcSubject`. The manual
procedures are kept below for reference and for non-OpenBao backends.

Non-interactive deploy from scratch (two commands, no prompts except SSH key
passphrases):

```bash
bash scripts/deploy-homelab.sh --config ~/.config/homelab/deploy-config.json --destroy
bash scripts/deploy-homelab.sh --config ~/.config/homelab/deploy-config.json
```

(Run inside `tmux` with `systemd-inhibit` so a laptop sleep cannot kill it.)

1. **Orchestrator setup** (automated): `scripts/post-deploy.sh` calls
   `scripts/setup-orchestrator.sh --from-backend` on the orchestrator VM
   (creates admin, org, wires Proxmox, stores the global SSH deploy key).
2. **Secrets manager** (automated): post-deploy inserts the AppRole token as
   `secrets.openbao` and verifies `/health/ready` is 200. Manual procedure:
   ```bash
   # mint an AppRole token (role_id/secret_id: /home/deploy/.openbao/approle-credentials.json on the openbao VM)
   TOK=$(curl -sk -X POST -d "{\"role_id\":\"$RID\",\"secret_id\":\"$SID\"}" \
     https://192.168.100.101:8200/v1/auth/approle/login | jq -r .auth.client_token)
   # the DB password lives in OpenBao at secret/data/orchestrator/platform/orchestrator_db_password
   # (read it with the root token from /home/deploy/.openbao/init-output.json);
   # run psql inside the API container (it ships psql; the VM host does not):
   PGPASSWORD="$DBPW" psql -h 192.168.100.105 -p 5433 -U orchestrator -d orchestrator
   # system_config requires a generated id:
   INSERT INTO system_config (id, key, value, "updatedAt")
   VALUES (gen_random_uuid(), 'secrets.openbao',
     '{"url":"https://192.168.100.101:8200","token":"<TOK>"}'::jsonb, now())
   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = now();
   # then verify: /health/ready must return 200
   ```
3. **Enroll MFA** (manual, per user): if the org enforces MFA (`requireMfa`), the UI now guides
   users without a verified method through a TOTP enrollment wizard on first
   login (MfaEnrollmentGate) — no manual DB toggle is needed anymore. The
   Keycloak realm admin created by post-deploy logs in with the password from
   OpenBao key `keycloak_realm_admin_password` (forces a change at first login).
4. **Keycloak SSO** (automated by post-deploy.sh; manual steps for reference):
   - Access for `auth.<domain>` is scoped to `/admin*` by the deploy script —
     OIDC endpoints stay public, the admin console is Access-protected.
   - Settings → Auth: issuer `https://auth.<domain>/realms/homelab`,
     client `homelab-orchestrator`, realm `homelab`, enabled → Save.
   - The bootstrap admin must be linked to a Keycloak user or the first SSO
     login provisions a new, rights-less user. Create
     `admin@<domain>` in the realm (role `admin`), then set the user's
     `oidcSubject` in the orchestrator DB to the Keycloak `sub` UUID.
   - Realm users need a password (set a temporary one via `kcadm set-password`
     if the admin console is unreachable; Keycloak forces a change at first
     login).
5. **SMTP**: set `smtp.host/port/user/from` (Resend: `smtp.resend.com:465`),
   then put the API key into OpenBao at
   `secret/data/orchestrator/platform/smtp_pass`. Restart the API container.
6. **Backups**: enable schedules in the UI. For restic on Ceph RGW:
   - create bucket `homelab-backups` (S3 API, e.g. boto3),
   - store keys at `aws_access_key_id` / `aws_secret_access_key` in OpenBao,
   - set `RESTIC_REPOSITORY=s3:http://192.168.100.114:8080/homelab-backups`
     in the orchestrator `.env`, `restic init` once from the API container.

## Secrets reference (OpenBao KV v2, mount `secret`, path `orchestrator/platform`)

| Key                                                    | Used by                                |
| ------------------------------------------------------ | -------------------------------------- |
| `proxmox_token_id` / `proxmox_token_secret`            | orchestrator PVE provider              |
| `cloudflare_api_token`                                 | orchestrator CF integration            |
| `jwt_secret`, `api_key_hash_secret`, `license_secret`  | API runtime                            |
| `postgres_password`, `redis_password`                  | bootstrap + services                   |
| `postgresql_ha_*_password`                             | Patroni                                |
| `keycloak_db_password`, `orchestrator_db_password`     | app DBs                                |
| `grafana_admin_password`                               | Grafana                                |
| `argocd_admin_password`                                | ArgoCD                                 |
| `ceph_rgw_password`                                    | S3 demo user (sed-safe, no `/` or `+`) |
| `smtp_pass`                                            | Resend API key                         |
| `aws_access_key_id` / `aws_secret_access_key`          | restic S3                              |
| `vpn_wstunnel_prefix`, `vpn_wg_easy_ui_password`       | VPN                                    |
| `orchestrator_admin_password` / `_email` / `_org_name` | setup                                  |
| AppRole `role_id`/`secret_id`                          | orchestrator → OpenBao auth            |

Root token + unseal keys: `/home/deploy/.openbao/init-output.json` on VM 101.
Treat as break-glass; the orchestrator runs on a scoped token.

## Troubleshooting

| Symptom                                                                                                                              | Cause / fix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deploy fails at first apply: SSH auth to Proxmox                                                                                     | deploy key authorization happens at the start of `deploy-from-bootstrap.sh`; re-run the script                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `terraform init` connection resets                                                                                                   | HashiCorp downloads are flaky from the VM — the script retries 5x; pre-seed `~/.terraform.d/plugin-cache` to skip downloads                                                                                                                                                                                                                                                                                                                                                                                                   |
| ArgoCD apply dies mid-run                                                                                                            | expected: RHCK reboot kills the remote-exec; the script re-applies automatically                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Ceph demo crash-loops with "remove the content of /var/lib/ceph"                                                                     | demo refuses to restart over existing data, or the secret contained `/`/`+` breaking its sed calls (fixed: sed-safe generation). Wipe `/opt/ceph-rgw/data/*` and restart the unit                                                                                                                                                                                                                                                                                                                                             |
| Ceph demo dies during first init                                                                                                     | VM needs 8GB RAM (workspace sets it)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Orchestrator API 503 "no secrets manager"                                                                                            | `secrets.openbao` SystemConfig missing — set it in Settings or insert scoped token via setup                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `setup-orchestrator.sh` fails with `PROXMOX_CONNECTION_FAILED` at the provider step                                                  | Run it with `--pve-insecure false` and `--api-url http://127.0.0.1:3003` **on the orchestrator VM** (the API binds loopback only). The `insecureTls: true` path is dev-only (the production guard forces it off because `NODE_ENV=production`) and the bundled `undici` package is incomplete in the production image — the plain fetch path works because the deploy imports the PVE CA into the system trust store.                                                                                                         |
| CF Access one-time PIN email never arrives (any mailbox, empty Access log, no error)                                                 | A policy `require: {auth_method: totp}` demands an Access-MFA enrolment on the first login — Cloudflare then silently skips sending the code. Remove the require (the email code already proves mailbox possession); enrol users into Access MFA first if it is ever re-required.                                                                                                                                                                                                                                             |
| kcadm login fails with `Invalid user credentials` on a freshly deployed Keycloak                                                     | The keycloak workspace regenerates the random admin password on re-apply; when the container is not recreated the running admin password stays the old value while `keycloak_admin_password` in OpenBao holds the new one. Read the live value from the container (`podman inspect keycloak --format "{{range .Config.Env}}{{println .}}{{end}}"                                                                                                                                                                              | grep ^KEYCLOAK_ADMIN_PASSWORD=`) and update the OpenBao secret. |
| gitlab-ce step fails: `Invalid client or Invalid client credentials [unauthorized_client]` at the `homelab-deploy-admin` kcadm login | Root cause (fixed 2026-09-24): the SA secret contained `+` (plain base64) and **kcadm 26 does not form-encode `--secret`** on the client-credentials grant — Keycloak decodes the raw `+` as a space and rejects it (curl `--data-urlencode` with the same secret returns 200). The generator now emits URL-safe base64 (`tr '+/' '-_'`). On any recurrence the deploy logs read-only `DIAG:` probes first (client missing? secret matches vault?) — fix at the layer the probe identifies, never by hand-editing the client. |
| `terraform init` re-downloads providers / `registry.opentofu.org` appears in `.terraform.lock.hcl`                                   | State files (and module-level lock files) recorded tofu registry addresses. Rewrite `registry.opentofu.org/` to `registry.terraform.io/` in `terraform.tfstate*` and delete any `.terraform.lock.hcl` inside module directories — HashiCorp terraform requires every provider address in state and merges module locks at init.                                                                                                                                                                                               |
| Keycloak "podman not installed" as deploy user                                                                                       | `/home/deploy/.config` ownership — install script chowns it; fix: `chown -R deploy:deploy /home/deploy/.config`                                                                                                                                                                                                                                                                                                                                                                                                               |
| OpenBao "AppRole already exists" but no creds                                                                                        | fixed: existence checks use `curl --fail`; recreate creds via API if needed                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

| Orchestrator build fails with `no space left on device` on VM 150 | Every `--no-cache` build orphans the previous image's layers. The deploy prunes after building (`podman image prune -f`); manual cleanup: `podman image prune -af` on the orchestrator VM (was: 288 dangling images, 23.5 GB). |
| Dashboard shows "Failed to load the dashboard", all org API calls 401 | The org requires MFA (`requireMfa=true`, set by post-deploy) and the user has no MFA method enrolled. Enroll TOTP (Settings → Security); the API returns 403 `MFA_REQUIRED` and the app routes to the enrollment gate. |
| `podman compose up` on the orchestrator VM no longer starts db/redis | The production stack uses EXTERNAL datastores (PostgreSQL HA on 105, Redis cluster on 106–108). The local service definitions were removed from `docker-compose.yml`; the API connects via `POSTGRES_HOST` / `REDIS_CLUSTER_NODES` from `.env`. |
| WireGuard handshake never completes (server peer rx stays 0, tcpdump shows packets reaching the VM's tap) | Strict `rp_filter` on the VM's NIC drops handshakes from outside the 100.x subnet: the wg-quick policy rules pull the reverse-path lookup into the tunnel table, so the ingress-interface check fails. Fixed in `install-wireguard.sh` (loose rp_filter via `/etc/sysctl.d/99-wireguard-rpfilter.conf`). Client-side: peers outside 100.x need a `/32` host route to the wg VM via the Proxmox host (`PostUp` in wg0.conf) — the generated client configs' `Endpoint = 192.168.100.112` is only valid from inside 100.x. |
| SSH key rejected: `Load key ...: invalid format` | Trailing newline was lost (e.g. an old BWS copy from before the `bws-secrets.sh` newline-preservation fix). OpenSSH requires the final newline after the END line. Re-fetch with `scripts/bws-secrets.sh fetch` or append `\\n`. |

## VM full-disk encryption (FDE, ADR-005)

Per-VM TPM-bound LUKS for VMs provisioned through homelab-core. Opt in per
service at (re)deploy time: set `fde_enabled = true` on the service's
`proxmox-vm` module call and invoke the `provisioner-fde` module **last**
(after all other provisioners — it copies the finished system). The caller
generates a per-VM random recovery passphrase (e.g. `random_password`),
passes it as the sensitive `recovery_passphrase` variable, and stores it in
OpenBao (`orchestrator/infra/fde/<vm-name>`; length/hash only in logs).

What the conversion does (all unattended): partitions the FDE disk
(ESP + `/boot` + LUKS2 root), copies the system, enrolls the vTPM (no PCR
binding — see ADR-005 for why), flips the Proxmox boot order, requires two
verified reboots, then detaches and frees the plaintext cloud-image disk.

Operational notes:

- **Break-glass**: if the vTPM ever fails to unlock, open the noVNC console
  and enter the recovery passphrase at the `Please enter passphrase for
disk luks-…` prompt.
- **Recovery-key escrow**: with `openbao_addr` + `vm_name` set on
  `provisioner-fde`, the deploy stores the passphrase in OpenBao at
  `orchestrator/infra/fde/<vm>` after the first verified encrypted boot
  (length/sha256 only in logs). The post-deploy script mirrors every key to
  BWS automatically (`fde-keys.sh sync-openbao`, derived from the workspace
  `vm_name` values); run it manually any time to re-sync. Single VM:
  `scripts/fde-keys.sh pull-openbao <vm>`. Never store these keys in the
  git repos or terraform vars files.
- **Rotation** (e.g. after a suspected leak, or on schedule): run
  `homelab-core/.../provisioner-fde/scripts/rotate-recovery-key.sh` on the
  VM over SSH as root with `FDE_OLD_KEY_B64=<current>`; it validates the
  old key, adds a freshly generated one, removes the old one, and prints
  the new key once. Save it immediately to
  `~/.config/homelab/fde-keys/<vm>.key` (600), then
  `scripts/fde-keys.sh push <vm>` (BWS) and
  `scripts/vault-write.sh orchestrator/infra/fde/<vm> <file>` (OpenBao).
  Rotation does NOT require a reboot and does not touch the TPM token.
- **Rollback before the wipe gate**: the conversion keeps the original disk
  attached until both verified reboots pass; pick the old entry ("Oracle
  Linux") in the OVMF Boot Manager (Esc at the Proxmox BIOS splash) to boot
  the plaintext system. After the wipe the only rollback is redeploy.
- **Do not re-add `rd.luks.*` to the kernel cmdline** and do not remove
  `/etc/crypttab` from the dracut config — both break the boot (see ADR-005).
- Kernel updates work normally (BLS + kernel-install carry the LUKS root
  args; dracut config `90-fde.conf` persists). The FDE layout has **no
  swap** — size VM memory accordingly.
- Host-level disk backups/snapshots of an FDE VM are ciphertext; restoring
  them onto a different VM requires the original vTPM state volume, else use
  the recovery passphrase at the console.
- Restic in-guest backups are unaffected (they read the live filesystem).

## Client deployments

Same scripts, per-client `deploy-config.json`:

- domain + tunnel name per client (token scoped to their zone/account),
- Proxmox endpoint/token per client cluster,
- `CF_ACCESS_EMAIL` → the client's admin address.
- **Small client**: current setup as-is (e-mail OTP + TOTP).
- **Client with IdP** (Google Workspace / Entra ID): connect it under Zero
  Trust → Settings → Identity Providers and change the Access policy include
  to the IdP group; MFA enforced by the IdP. Same tunnel architecture.
- **S3 from outside** (e.g. off-site backups): create an Access **service
  token** for `rgw.` and configure the client with
  `CF-Access-Client-Id/Secret` headers, or expose RGW on a separate hostname
  with IP allow-listing instead of Access.
- Never reuse the homelab's API tokens or SSH keys for clients; the deploy
  script generates throw-away keys per run and removes them afterwards.
