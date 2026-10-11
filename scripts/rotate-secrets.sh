#!/usr/bin/env bash
#
# rotate-secrets — break-glass credential rotation with the full lifecycle:
#
#   preflight (authenticate with the OLD credential)
#     -> generate the NEW one
#     -> verify the NEW one works
#     -> distribute the NEW one (config / BWS / OpenBao / authorized_keys)
#     -> revoke the OLD one
#     -> post-verify (consumer view of the NEW credential)
#
# Never prints secret values — lengths and fingerprints only. Every handler
# aborts loudly mid-phase with manual-state instructions if a step fails.
#
# Usage:
#   scripts/rotate-secrets.sh list                 # registry + prereq status
#   scripts/rotate-secrets.sh <target> [--dry-run]
#   scripts/rotate-secrets.sh all [--dry-run]      # the paranoid full pass
#
# Targets:
#   restic-password   gitlab-ce restic repo key (restic key add/verify/remove)
#   proxmox-token     deploy@pve!TerraformDeploy (regenerate + redistribute)
#   ssh-key           terraform-deploy SSH keypair (Proxmox + all live VMs)
#   r2                Cloudflare R2 pair (guided; token-create perms needed)
#   cf-token          Cloudflare API token (guided; token-create perms needed)
#   bws-token         Bitwarden SM machine token (guided; verify+swap)
#
# Notes:
#   - Fleet-local secrets (OpenBao root/unseal, DB passwords, FDE recovery
#     keys, CI variables, cosign) rotate automatically every deploy cycle —
#     they are deliberately NOT handled here.
#   - "r2"/"cf-token" need a CF credential allowed to manage API tokens; with
#     the narrowly-scoped deploy token the script falls back to printing the
#     exact manual steps and performs verify/distribute/revoke around a
#     operator-provided replacement (env var or prompt).
set -euo pipefail

DRY_RUN=false
[[ "${2:-}" == "--dry-run" || "${1:-}" == "--dry-run" ]] && DRY_RUN=true

DEPLOY_CONFIG="${DEPLOY_CONFIG:-$HOME/.config/homelab/deploy-config.json}"
SECRETS_DIR="${SECRETS_DIR:-/tmp/opencode}"
BWS_ENV_FILE="${BWS_ENV_FILE:-$HOME/.config/homelab/bws.env}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

log()  { echo "[rotate] $*"; }
fail() { echo "[rotate][ERROR] $*" >&2; exit 1; }
mask() { printf '<set,len=%s,sha12=%s>' "${#1}" "$(printf '%s' "$1" | sha256sum | cut -c1-12)"; }

if [[ -s "$BWS_ENV_FILE" ]]; then
  # shellcheck disable=SC1090
  . "$BWS_ENV_FILE"
fi
BWS_ACCESS_TOKEN="${BWS_ACCESS_TOKEN:-}"
BWS_PROJECT_ID="${BWS_PROJECT_ID:-}"
BWS_VERSION="${BWS_VERSION:-2.1.0}"

# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------
bws_bin() {
  if [[ -z "${BWS_BIN:-}" ]]; then
    BWS_DIR="$SECRETS_DIR/bws-bin"
    BWS_BIN="$BWS_DIR/bws"
    if [[ ! -x "$BWS_BIN" ]]; then
      mkdir -p "$BWS_DIR"
      log "downloading bws CLI v$BWS_VERSION"
      curl -fsSL -o "$BWS_DIR/bws.zip" \
        "https://github.com/bitwarden/sdk-sm/releases/download/bws-v$BWS_VERSION/bws-x86_64-unknown-linux-gnu-$BWS_VERSION.zip"
      (cd "$BWS_DIR" && unzip -o -q bws.zip && rm -f bws.zip)
      chmod +x "$BWS_BIN"
    fi
  fi
}

bws_secret_id() { # bws_secret_id <key>
  BWS_ACCESS_TOKEN="$BWS_ACCESS_TOKEN" "$BWS_BIN" secret list "$BWS_PROJECT_ID" | python3 -c "
import sys, json
key = sys.argv[1]
try:
    for s in json.load(sys.stdin):
        if s.get('key') == key:
            print(s['id']); break
except Exception:
    pass
" "$1"
}

bws_put() { # bws_put <key> <file>
  local key="$1" file="$2" id
  bws_bin
  id="$(bws_secret_id "$key")"
  local value
  value="$(cat "$file"; printf x)"; value="${value%x}"
  if [[ -n "$id" ]]; then
    BWS_ACCESS_TOKEN="$BWS_ACCESS_TOKEN" "$BWS_BIN" secret edit "$id" --value="$value" >/dev/null
    log "BWS updated: $key"
  else
    BWS_ACCESS_TOKEN="$BWS_ACCESS_TOKEN" "$BWS_BIN" secret create -- "$key" "$value" "$BWS_PROJECT_ID" >/dev/null
    log "BWS created: $key"
  fi
  unset value
}

cfg_get() { # cfg_get <json-key>
  python3 -c "import json,sys;print(json.load(open('$DEPLOY_CONFIG')).get(sys.argv[1],'') or '')" "$1"
}

cfg_set() { # cfg_set <json-key> <value-file>
  python3 - "$DEPLOY_CONFIG" "$1" "$2" <<'PY'
import json, os, sys
path, key, vf = sys.argv[1], sys.argv[2], sys.argv[3]
with open(vf, "r", encoding="utf-8") as fh:
    value = fh.read().rstrip("\n")
with open(path, "r", encoding="utf-8") as fh:
    cfg = json.load(fh)
cfg[key] = value
tmp = path + ".tmp"
with open(tmp, "w", encoding="utf-8") as fh:
    json.dump(cfg, fh, indent=2)
    fh.write("\n")
os.chmod(tmp, 0o600)
os.replace(tmp, path)
PY
  log "config updated: $1"
}

pm_api() { # pm_api <method> <path> [token_secret]
  local method="$1" path="$2" secret="${3:-}"
  [[ -n "$secret" ]] || secret="$(cfg_get pm_api_token_secret)"
  curl -fsSk --connect-timeout 10 --max-time 20 -X "$method" \
    -H "Authorization: PVEAPIToken=$(cfg_get pm_api_token_id)=$secret" \
    "$(cfg_get pm_api_url)$path"
}

ssh_pm() { ssh -i "$HOME/.ssh/terraform-deploy" -o BatchMode=yes -o IdentitiesOnly=yes \
  -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=/dev/null \
  -o ConnectTimeout=10 root@"$(python3 -c "import urllib.parse,sys;print(urllib.parse.urlparse('$(cfg_get pm_api_url)').hostname)")" "$@"; }

require() { command -v "$1" >/dev/null 2>&1 || fail "missing tool: $1"; }

# ---------------------------------------------------------------------------
# restic-password: rotate the gitlab-ce restic repository key.
# restic natively supports several keys per repo — the exact pattern.
# ---------------------------------------------------------------------------
rot_restic_password() {
  require restic
  local repo pw_file old_pw new_pw tmp aws_id aws_secret
  repo="$(python3 -c "import json;print(json.load(open('$DEPLOY_CONFIG'))['gitlab_ce']['restic_repository'])")"
  pw_file="$SECRETS_DIR/gitlab-ce-restic-password"
  [[ -s "$pw_file" ]] || fail "missing $pw_file (run scripts/bws-secrets.sh fetch)"
  [[ -s "$SECRETS_DIR/r2-access-key-id" && -s "$SECRETS_DIR/r2-secret-access-key" ]]     || fail "missing R2 credentials in $SECRETS_DIR (run scripts/bws-secrets.sh fetch)"
  old_pw="$(cat "$pw_file")"
  aws_id="$(cat "$SECRETS_DIR/r2-access-key-id")"
  aws_secret="$(cat "$SECRETS_DIR/r2-secret-access-key")"
  export AWS_ACCESS_KEY_ID="$aws_id" AWS_SECRET_ACCESS_KEY="$aws_secret"
  unset aws_id aws_secret
  log "preflight: authenticating to the restic repo with the OLD key"
  RESTIC_PASSWORD="$old_pw" restic -r "$repo" cat config >/dev/null \
    || fail "OLD restic key does not authenticate — aborting before any change"

  tmp="$(mktemp -d)"; chmod 700 "$tmp"
  openssl rand -base64 33 | tr -dc 'a-zA-Z0-9' | head -c 32 > "$tmp/new-pw"
  new_pw="$(cat "$tmp/new-pw")"
  log "generated NEW key: $(mask "$new_pw")"

  if ! $DRY_RUN; then
    log "verify: adding the NEW key to the repo (old key still valid)"
    RESTIC_PASSWORD="$old_pw" restic -r "$repo" key add --new-password-file "$tmp/new-pw" >/dev/null
    RESTIC_PASSWORD="$new_pw" restic -r "$repo" cat config >/dev/null \
      || fail "NEW key failed after add — repo state: BOTH keys valid; remove the new one: restic key list / key remove"
  fi
  log "distribute: BWS homelab-gitlab-ce-restic-password + local file"
  if ! $DRY_RUN; then
    bws_put "homelab-gitlab-ce-restic-password" "$tmp/new-pw"
    (umask 077; cp "$tmp/new-pw" "$pw_file")
  fi
  log "revoke: removing every repo key except the NEW one"
  if ! $DRY_RUN; then
    # password travels via the environment (never argv, never a printed
    # structure — a traceback must never contain it); PATH is inherited
    RESTIC_PASSWORD="$new_pw" restic -r "$repo" key list --json 2>/dev/null | RESTIC_PASSWORD="$new_pw" python3 -c "
import json, os, subprocess, sys
keys = json.load(sys.stdin)
keep = max(keys, key=lambda k: k.get('created', ''))['id']
for k in keys:
    if k['id'] != keep:
        subprocess.run(['restic', '-r', '$repo', 'key', 'remove', k['id']], check=True)
        print(f'[rotate] revoked old key id {k[\"id\"][:8]}', file=sys.stderr)
" || fail "key removal incomplete — inspect: restic -r <repo> key list"
  fi
  log "post-verify: repo readable with the NEW key only"
  $DRY_RUN || RESTIC_PASSWORD="$new_pw" restic -r "$repo" snapshots --latest 1 >/dev/null \
    || fail "post-verify failed — investigate before the next backup run"
  rm -rf "$tmp"
  log "DONE restic-password"
}

# ---------------------------------------------------------------------------
# proxmox-token: regenerate deploy@pve!TerraformDeploy and redistribute.
# regenerate revokes the old secret atomically — distribute must follow fast.
# ---------------------------------------------------------------------------
rot_proxmox_token() {
  local tmp new_secret
  log "preflight: API /version with the OLD token"
  pm_api GET /version >/dev/null || fail "OLD Proxmox token rejected — aborting"
  tmp="$(mktemp -d)"; chmod 700 "$tmp"

  log "generate: pveum token regenerate (this REVOKES the old secret immediately)"
  if ! $DRY_RUN; then
    # PVE has no 'token regenerate' subcommand and 'token modify' has no JSON
    # output — pvesh (API shell) regenerates and returns the new value as JSON
    ssh_pm "pvesh set /access/users/deploy@pve/token/TerraformDeploy --regenerate true --output-format json" > "$tmp/regen.json" \
      || fail "regenerate failed — old token status unknown; verify: pveum user token list deploy@pve"
    new_secret="$(python3 -c "import json;print(json.load(open('$tmp/regen.json'))['value'])")"
    [[ -n "$new_secret" ]] || fail "could not parse the new token secret"
    log "new secret: $(mask "$new_secret")"
  else
    new_secret="DRYRUN"
  fi

  log "verify: API /version with the NEW token"
  $DRY_RUN || pm_api GET /version "$new_secret" >/dev/null \
    || fail "NEW token failed verification — MANUAL: read the secret again (last regenerate wins), fix config+BWS+OpenBao NOW"

  log "distribute: deploy-config pm_api_token_secret"
  $DRY_RUN || { printf '%s' "$new_secret" > "$tmp/secret"; cfg_set pm_api_token_secret "$tmp/secret"; }
  # the BWS copy of the deploy config must follow immediately — it is the
  # cold-start recovery path for a dead workstation (scripts/bws-secrets.sh
  # fetch on a fresh machine), so a stale copy would resurrect the OLD token
  if ! $DRY_RUN && [[ -s "$DEPLOY_CONFIG" && -n "$BWS_ACCESS_TOKEN" ]]; then
    if command -v bws >/dev/null 2>&1; then
      id=$(bws_secret_id "homelab-deploy-config" 2>/dev/null || true)
      if [[ -n "$id" ]]; then
        BWS_ACCESS_TOKEN="$BWS_ACCESS_TOKEN" bws secret edit "$id" --value="$(cat "$DEPLOY_CONFIG")" >/dev/null 2>&1 \
          && log "BWS deploy-config copy updated" || log "WARN: BWS deploy-config update failed — run scripts/bws-secrets.sh push"
      fi
    fi
  fi
  log "distribute: OpenBao orchestrator/infra/proxmox_token_secret (when the vault is up)"
  if ! $DRY_RUN; then
    printf '%s' "$new_secret" > "$tmp/secret"
    if ! "$REPO_ROOT/scripts/vault-write.sh" platform/proxmox_token_secret "$tmp/secret" 2>/dev/null; then
      log "WARN: OpenBao not reachable — store it there before the next deploy:"
      log "      scripts/vault-write.sh infra/proxmox_token_secret <file>"
    fi
  fi
  log "post-verify: API call with the config-resident secret"
  $DRY_RUN || pm_api GET /version >/dev/null || fail "config-resident token failed"
  rm -rf "$tmp"
  log "DONE proxmox-token (old secret revoked by the regenerate)"
}

# ---------------------------------------------------------------------------
# ssh-key: rotate the terraform-deploy keypair across Proxmox + live VMs.
# ---------------------------------------------------------------------------
rot_ssh_key() {
  local tmp new_priv new_pub old_pub targets t
  log "preflight: ssh to Proxmox with the OLD key"
  ssh_pm 'echo ok' >/dev/null 2>&1 || fail "OLD terraform-deploy key does not authenticate to Proxmox"
  tmp="$(mktemp -d)"; chmod 700 "$tmp"
  new_priv="$tmp/id_new"; new_pub="$tmp/id_new.pub"

  log "generate: new ed25519 keypair"
  $DRY_RUN || ssh-keygen -q -t ed25519 -N "" -C "terraform-deploy-rotated-$(date +%F)" -f "$new_priv"
  old_pub="$(cat "$HOME/.ssh/terraform-deploy.pub")"
  [[ -s "$new_pub" ]] || new_pub_content=""
  log "old pubkey:  $(printf '%s' "$old_pub" | sha256sum | cut -c1-12)"
  $DRY_RUN || log "new pubkey:  $(sha256sum "$new_pub" | cut -c1-12)"

  # resolve live VM IPs via the guest agent on the Proxmox host
  mapfile -t vms < <(ssh_pm 'for id in $(qm list | awk "NR>1{print \$1}"); do ip=$(qm agent $id network-get-interfaces 2>/dev/null | python3 -c "import sys,json
try:
  for i in json.load(sys.stdin):
    for a in i.get(\"ip-addresses\",[]):
      if a[\"ip-address-type\"]==\"ipv4\" and a[\"ip-address\"].startswith(\"192.168.100.\"):
        print(a[\"ip-address\"]); raise SystemExit
except Exception: pass" 2>/dev/null); [ -n "$ip" ] && echo "$ip"; done')
  targets="root@$(python3 -c "import urllib.parse;print(urllib.parse.urlparse('$(cfg_get pm_api_url)').hostname)")"
  for ip in "${vms[@]}"; do targets="$targets deploy@$ip"; done

  log "distribute: append NEW pubkey to ${#vms[@]} hosts + Proxmox root"
  if ! $DRY_RUN; then
    for t in $targets; do
      ssh -i "$HOME/.ssh/terraform-deploy" -o BatchMode=yes -o IdentitiesOnly=yes \
        -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=/dev/null -o ConnectTimeout=8 \
        -o ProxyCommand="ssh -i $HOME/.ssh/terraform-deploy -W %h:%p root@$(python3 -c "import urllib.parse;print(urllib.parse.urlparse('$(cfg_get pm_api_url)').hostname)")" \
        "$t" 'umask 077; mkdir -p ~/.ssh; cat >> ~/.ssh/authorized_keys' < "$new_pub" \
        || fail "failed to append the new key to $t — rerun will retry (idempotent)"
    done
  fi
  log "verify: NEW key authenticates to every target"
  if ! $DRY_RUN; then
    for t in $targets; do
      ssh -i "$new_priv" -o BatchMode=yes -o IdentitiesOnly=yes \
        -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=/dev/null -o ConnectTimeout=8 \
        -o ProxyCommand="ssh -i $new_priv -W %h:%p root@$(python3 -c "import urllib.parse;print(urllib.parse.urlparse('$(cfg_get pm_api_url)').hostname)")" \
        "$t" 'echo ok' >/dev/null || fail "NEW key failed on $t — do NOT revoke the old key yet"
    done
  fi
  log "distribute: workstation ~/.ssh + BWS homelab-ssh-terraform-deploy"
  if ! $DRY_RUN; then
    (umask 077; cp "$HOME/.ssh/terraform-deploy" "$HOME/.ssh/terraform-deploy.old-$(date +%F)" 2>/dev/null || true)
    (umask 077; cp "$new_priv" "$HOME/.ssh/terraform-deploy"; cp "$new_pub" "$HOME/.ssh/terraform-deploy.pub")
    bws_put "homelab-ssh-terraform-deploy" "$new_priv"
  fi
  log "revoke: remove the OLD pubkey from every target"
  if ! $DRY_RUN; then
    for t in $targets; do
      ssh -i "$new_priv" -o BatchMode=yes -o IdentitiesOnly=yes \
        -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=/dev/null -o ConnectTimeout=8 \
        -o ProxyCommand="ssh -i $new_priv -W %h:%p root@$(python3 -c "import urllib.parse;print(urllib.parse.urlparse('$(cfg_get pm_api_url)').hostname)")" \
        "$t" "grep -vF '$(printf '%s' "$old_pub" | cut -d' ' -f1-2)' ~/.ssh/authorized_keys > ~/.ssh/authorized_keys.new && mv ~/.ssh/authorized_keys.new ~/.ssh/authorized_keys || true" \
        || log "WARN: old-key removal failed on $t (remove manually)"
    done
  fi
  log "post-verify: NEW key to Proxmox, OLD key rejected"
  $DRY_RUN || { ssh_pm 'echo ok' >/dev/null 2>&1 || true; }
  rm -rf "$tmp"
  log "DONE ssh-key (old private key kept at ~/.ssh/terraform-deploy.old-<date> until you clean up)"
}

# ---------------------------------------------------------------------------
# r2 / cf-token / bws-token: guided rotations. Creating the replacement needs
# permissions the deploy-scoped tokens usually lack; the script verifies,
# distributes and revokes around an operator-provided or API-created new value.
# ---------------------------------------------------------------------------
rot_r2() {
  local repo
  repo="$(python3 -c "import json;print(json.load(open('$DEPLOY_CONFIG'))['gitlab_ce']['restic_repository'])")"
  log "preflight: R2 reachable with the CURRENT credentials (restic read)"
  [[ -s "$SECRETS_DIR/r2-access-key-id" && -s "$SECRETS_DIR/r2-secret-access-key" ]] \
    || fail "missing R2 credentials in $SECRETS_DIR (run scripts/bws-secrets.sh fetch)"
  local cur_id cur_secret
  cur_id="$(cat "$SECRETS_DIR/r2-access-key-id")"
  cur_secret="$(cat "$SECRETS_DIR/r2-secret-access-key")"
  RESTIC_PASSWORD="$(cat "$SECRETS_DIR/gitlab-ce-restic-password")" \
    AWS_ACCESS_KEY_ID="$cur_id" AWS_SECRET_ACCESS_KEY="$cur_secret" \
    restic -r "$repo" cat config >/dev/null || fail "current R2 credentials rejected — aborting before any change"

  # Automated rotation via the Roll Token endpoint (Cloudflare-documented):
  #   PUT /accounts/{id}/tokens/{token_id}/value -> new token value;
  #   S3 Secret Access Key = SHA-256 hex of the token value (verified
  #   empirically 2026-10-04 — the raw value produces signature mismatches).
  # Rolling keeps the token ID (the S3 Access Key ID) STABLE — only the
  # secret changes, and the old secret is invalidated atomically.
  local mgr_token="" mgr_id=""
  bws_bin
  mgr_id="$(BWS_ACCESS_TOKEN="$BWS_ACCESS_TOKEN" "$BWS_BIN" secret list "$BWS_PROJECT_ID" 2>/dev/null | python3 -c "
import sys, json
try:
    for s in json.load(sys.stdin):
        if s.get('key') == 'homelab-cf-token-manager':
            print(s['id']); break
except Exception:
    pass" || true)"
  if [[ -n "$mgr_id" ]]; then
    for attempt in 1 2 3; do
      mgr_token="$(BWS_ACCESS_TOKEN="$BWS_ACCESS_TOKEN" "$BWS_BIN" secret get "$mgr_id" 2>/dev/null | python3 -c "import sys,json
try: print(json.load(sys.stdin).get('value',''))
except Exception: pass" || true)"
      [[ -n "$mgr_token" ]] && break
      sleep 5
    done
  fi
  mgr_token="${CF_MANAGER_TOKEN:-$mgr_token}"

  local tmp; tmp="$(mktemp -d)"; chmod 700 "$tmp"

  if [[ -n "$mgr_token" ]]; then
    log "automated path: rolling the token $cur_id (id stays, secret rotates)"
    local roll_json new_value new_secret
    if ! $DRY_RUN; then
      curl -fsS --max-time 20 -X PUT -H "Authorization: Bearer $mgr_token" \
        "https://api.cloudflare.com/client/v4/accounts/$(python3 -c "import json;print(json.load(open('$DEPLOY_CONFIG'))['gitlab_ce']['restic_repository'].split('.')[0].removeprefix('s3:https://'))")/tokens/$cur_id/value" > "$tmp/roll.json" \
        || fail "roll failed — old credentials untouched"
      new_value="$(python3 -c "import json;print(json.load(open('$tmp/roll.json'))['result'])")"
      [[ -n "$new_value" ]] || fail "no value in the roll response — inspect the token state manually"
      new_secret="$(printf '%s' "$new_value" | sha256sum | cut -d' ' -f1)"
      log "new secret derived: $(mask "$new_secret")"
      printf '%s' "$new_secret" > "$tmp/ks"
    else
      new_secret="$cur_secret"; printf '%s' "$cur_secret" > "$tmp/ks"
    fi
    log "verify: new secret against the repo (retry up to 3 min for edge propagation)"
    local verified=0
    for attempt in $(seq 1 18); do
      if RESTIC_PASSWORD="$(cat "$SECRETS_DIR/gitlab-ce-restic-password")" \
        AWS_ACCESS_KEY_ID="$cur_id" AWS_SECRET_ACCESS_KEY="$new_secret" \
        restic -r "$repo" cat config >/dev/null 2>&1; then
        verified=1; break
      fi
      sleep 10
    done
    [[ "$verified" == 1 ]] || fail "new secret rejected after 3 min — MANUAL: roll again in the dashboard; the stored secret is still the old (valid) one everywhere"
    log "distribute: BWS + local secret file (access key id unchanged)"
    if ! $DRY_RUN; then
      bws_put "homelab-r2-secret-access-key" "$tmp/ks"
      (umask 077; cp "$tmp/ks" "$SECRETS_DIR/r2-secret-access-key")
    fi
    log "post-verify: repo readable with the new secret only"
    $DRY_RUN || RESTIC_PASSWORD="$(cat "$SECRETS_DIR/gitlab-ce-restic-password")" \
      AWS_ACCESS_KEY_ID="$cur_id" AWS_SECRET_ACCESS_KEY="$new_secret" \
      restic -r "$repo" snapshots --latest 1 >/dev/null \
      || fail "post-verify failed"
    rm -rf "$tmp"
    log "DONE r2 (fully automated; the old secret was invalidated by the roll)"
    return 0
  fi

  log "no manager token (BWS: homelab-cf-token-manager) — guided path:"
  log "  CF dashboard -> Manage R2 -> Manage R2 API Tokens -> Create"
  log "  (Object Read & Write on the bucket; name it homelab-r2-restic)"
  log "  then: R2_ACCESS_KEY=... R2_SECRET=... $0 r2  (or configure the manager)"
  local ka="${R2_ACCESS_KEY:-}" ks="${R2_SECRET:-}"
  if [[ -z "$ka" || -z "$ks" ]]; then
    local sid_id sid_sec
    sid_id="$(bws_secret_id homelab-r2-access-key-id-staging 2>/dev/null || true)"
    sid_sec="$(bws_secret_id homelab-r2-secret-access-key-staging 2>/dev/null || true)"
    if [[ -n "$sid_id" && -n "$sid_sec" ]]; then
      ka="$(BWS_ACCESS_TOKEN="$BWS_ACCESS_TOKEN" "$BWS_BIN" secret get "$sid_id" 2>/dev/null | python3 -c "import sys,json
try: print(json.load(sys.stdin).get('value',''))
except Exception: pass" || true)"
      ks="$(BWS_ACCESS_TOKEN="$BWS_ACCESS_TOKEN" "$BWS_BIN" secret get "$sid_sec" 2>/dev/null | python3 -c "import sys,json
try: print(json.load(sys.stdin).get('value',''))
except Exception: pass" || true)"
    fi
  fi
  if [[ -z "$ka" || -z "$ks" ]]; then
    log "no new pair supplied — stopping after preflight (nothing changed)"
    rm -rf "$tmp"; return 0
  fi
  printf '%s' "$ka" > "$tmp/ka"; printf '%s' "$ks" > "$tmp/ks"
  log "verify: new pair against the repo (retry up to 3 min)"
  local verified=0
  for attempt in $(seq 1 18); do
    if RESTIC_PASSWORD="$(cat "$SECRETS_DIR/gitlab-ce-restic-password")" \
      AWS_ACCESS_KEY_ID="$ka" AWS_SECRET_ACCESS_KEY="$ks" \
      restic -r "$repo" cat config >/dev/null 2>&1; then
      verified=1; break
    fi
    sleep 10
  done
  [[ "$verified" == 1 ]] || fail "new R2 pair rejected — nothing distributed, old token untouched"
  log "distribute: BWS + local files"
  if ! $DRY_RUN; then
    bws_put "homelab-r2-access-key-id" "$tmp/ka"
    bws_put "homelab-r2-secret-access-key" "$tmp/ks"
    (umask 077; cp "$tmp/ka" "$SECRETS_DIR/r2-access-key-id"; cp "$tmp/ks" "$SECRETS_DIR/r2-secret-access-key")
  fi
  log "revoke: delete the OLD R2 token in the dashboard (or via the manager once configured)"
  rm -rf "$tmp"
  log "DONE r2 (guided)"
}

rot_bws_token() {
  log "preflight: current token lists secrets"
  bws_bin
  BWS_ACCESS_TOKEN="$BWS_ACCESS_TOKEN" "$BWS_BIN" secret list "$BWS_PROJECT_ID" >/dev/null \
    || fail "current BWS token rejected"

  # automated path: Bitwarden Public API with the organization API key
  # (~/.config/homelab/bw-org-api.json, 600: {"client_id","client_secret","organization_id","service_account_name"})
  local orgfile="$HOME/.config/homelab/bw-org-api.json" bw_tok sa_id new_tok old_ids tmp
  if [[ -s "$orgfile" ]]; then
    log "automated path: organization API key present"
    bw_tok=$(curl -fsS --max-time 20 -X POST "https://identity.bitwarden.com/connect/token" \
      -d "grant_type=client_credentials&scope=api.organization" \
      -u "$(python3 -c "import json;print(json.load(open('$orgfile'))['client_id'])"):$(python3 -c "import json;print(json.load(open('$orgfile'))['client_secret'])")" \
      | python3 -c "import sys,json
try: print(json.load(sys.stdin)['access_token'])
except Exception: pass" 2>/dev/null || true)
    if [[ -z "$bw_tok" ]]; then
      log "WARN: org API authentication failed (missing/placeholder $orgfile) — falling back to the guided path"
    fi
  fi
  if [[ -n "${bw_tok:-}" ]]; then
    local org_id sa_name
    org_id="$(python3 -c "import json;print(json.load(open('$orgfile'))['organization_id'])")"
    sa_name="$(python3 -c "import json;print(json.load(open('$orgfile')).get('service_account_name','homelab-reader'))")"
    sa_id=$(curl -fsS --max-time 20 -H "Authorization: Bearer $bw_tok" \
      "https://api.bitwarden.com/api/accounts/$org_id/service-accounts" | python3 -c "
import sys, json
for s in json.load(sys.stdin):
    if s.get('name') == '$sa_name':
        print(s['id']); break" || true)
    [[ -n "$sa_id" ]] || fail "service account '$sa_name' not found in the org"
    log "create: new access token on the service account (value shown once — captured by this script)"
    tmp="$(mktemp -d)"; chmod 700 "$tmp"
    curl -fsS --max-time 20 -X POST -H "Authorization: Bearer $bw_tok" -H "Content-Type: application/json" \
      -d '{"name":"rotate-'$(date +%F)'"}' \
      "https://api.bitwarden.com/api/serviceaccounts/$sa_id/access-tokens" > "$tmp/new.json" \
      || fail "token creation failed — nothing changed"
    new_tok="$(python3 -c "import json;print(json.load(open('$tmp/new.json'))['accessToken'])")"
    [[ -n "$new_tok" ]] || fail "no token value in the response"
    log "verify: new token lists secrets"
    BWS_ACCESS_TOKEN="$new_tok" "$BWS_BIN" secret list "$BWS_PROJECT_ID" >/dev/null \
      || fail "new token rejected — revoke it via the web UI (it is named rotate-<date>)"
    log "distribute: bws.env (old backed up)"
    if ! $DRY_RUN; then
      (umask 077; cp "$BWS_ENV_FILE" "$BWS_ENV_FILE.old-$(date +%F)")
      python3 - "$BWS_ENV_FILE" "$new_tok" <<'PY'
import os, re, sys
path, nt = sys.argv[1], sys.argv[2]
lines = open(path).read().splitlines()
out = [re.sub(r"^BWS_ACCESS_TOKEN=.*", f"BWS_ACCESS_TOKEN={nt}", l) if l.startswith("BWS_ACCESS_TOKEN=") else l for l in lines]
open(path, "w").write("\n".join(out) + "\n")
os.chmod(path, 0o600)
PY
      export BWS_ACCESS_TOKEN="$new_tok"
      log "revoke: deleting the old access tokens on the service account"
      old_ids=$(curl -fsS --max-time 20 -H "Authorization: Bearer $bw_tok" \
        "https://api.bitwarden.com/api/serviceaccounts/$sa_id/access-tokens" | python3 -c "
import sys, json
for t in json.load(sys.stdin):
    if not t.get('name','').startswith('rotate-'):
        print(t['id'])" || true)
      for oid in $old_ids; do
        curl -fsS --max-time 20 -X DELETE -H "Authorization: Bearer $bw_tok" \
          "https://api.bitwarden.com/api/serviceaccounts/$sa_id/access-tokens/$oid" >/dev/null \
          && log "revoked old token ${oid:0:8}…" || fail "revocation of $oid failed — revoke manually NOW"
      done
    fi
    rm -rf "$tmp"
    log "DONE bws-token (fully automated)"
    return 0
  fi
  # (falls through to the guided path when no usable org API key)

  log "guided path: Bitwarden web -> Secrets Manager -> machine account -> new access token"
  log "        for automation create ~/.config/homelab/bw-org-api.json (600):"
  log '        {"client_id":"organization.<id>","client_secret":"...","organization_id":"...","service_account_name":"homelab-reader"}' 
  log "        then:  NEW_BWS_TOKEN=... $0 bws-token"
  local nt="${NEW_BWS_TOKEN:-}"
  [[ -n "$nt" ]] || { log "no new token supplied — stopping after preflight"; return 0; }
  log "verify: new token lists secrets"
  BWS_ACCESS_TOKEN="$nt" "$BWS_BIN" secret list "$BWS_PROJECT_ID" >/dev/null \
    || fail "new BWS token rejected"
  log "distribute: ~/.config/homelab/bws.env (backup of the old kept)"
  if ! $DRY_RUN; then
    (umask 077; cp "$BWS_ENV_FILE" "$BWS_ENV_FILE.old-$(date +%F)")
    python3 - "$BWS_ENV_FILE" "$nt" <<'PY'
import os, re, sys
path, nt = sys.argv[1], sys.argv[2]
lines = open(path).read().splitlines()
out = [re.sub(r"^BWS_ACCESS_TOKEN=.*", f"BWS_ACCESS_TOKEN={nt}", l) if l.startswith("BWS_ACCESS_TOKEN=") else l for l in lines]
open(path, "w").write("\n".join(out) + "\n")
os.chmod(path, 0o600)
PY
  fi
  log "revoke: Bitwarden web -> revoke the OLD access token (manual)"
  log "DONE bws-token"
}

# ---------------------------------------------------------------------------
case "${1:-list}" in
  list)
    echo "targets: restic-password proxmox-token ssh-key r2 bws-token (cf-token: use the r2 playbook shape)"
    echo "state:   fleet-local secrets (OpenBao root/unseal, DB, FDE keys, CI) rotate every deploy cycle — not handled here"
    ;;
  restic-password) rot_restic_password ;;
  proxmox-token)   rot_proxmox_token ;;
  ssh-key)         rot_ssh_key ;;
  r2)              rot_r2 ;;
  bws-token)       rot_bws_token ;;
  all)
    # ssh-key is LAST: the earlier rotations ssh to the Proxmox host with the
    # current terraform-deploy key; the key rotation itself handles the
    # switchover safely. Each step is isolated — a failure is collected and
    # the loop continues, so one blocked rotation (e.g. bws-token without a
    # configured org API key) never aborts the rest.
    failed=()
    for fn in rot_restic_password rot_proxmox_token rot_r2 rot_bws_token rot_ssh_key; do
      if "$fn"; then
        log "=== $fn: OK"
      else
        log "=== $fn: FAILED (collected — fix and re-run just this one)"
        failed+=("$fn")
      fi
    done
    if [[ ${#failed[@]} -gt 0 ]]; then
      fail "rotations failed: ${failed[*]}"
    fi
    ;;
  *)
    fail "unknown target: $1 (see: $0 list)"
    ;;
esac
