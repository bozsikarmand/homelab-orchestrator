#!/usr/bin/env bash
#
# Sync homelab bootstrap secrets with Bitwarden Secrets Manager (cloud).
# This is the "carry nothing" layer: a fresh machine only needs this repo
# and a BWS machine-account access token — every other secret is pulled
# on demand. Uses the official `bws` CLI (pinned release, auto-downloaded
# like the terraform binary) because the raw REST paths drift between
# server versions while the maintained client stays correct.
#
# Usage:
#   scripts/bws-secrets.sh push
#   scripts/bws-secrets.sh fetch
#
# Configuration (auto-sourced from ~/.config/homelab/bws.env if present):
#   BWS_ACCESS_TOKEN    machine-account access token (required)
#   BWS_PROJECT_ID      project that holds the secrets (required)
#   BWS_ORGANIZATION_ID kept for reference (not used by the CLI commands)
#   BWS_API_URL         only used when downloading the CLI (default:
#                       https://github.com — the CLI itself knows its servers;
#                       set BWS_SERVER_NAME=self-host? not supported here)
#   BWS_BIN             path to an existing bws binary (skips the download)
#   DEPLOY_CONFIG       default ~/.config/homelab/deploy-config.json
#   SECRETS_DIR         default /tmp/opencode (local cache dir)
#
# Secret keys in BWS:
#   homelab-deploy-config          the deploy-config.json content
#   homelab-ssh-homeserver         bastion key (Proxmox root)
#   homelab-ssh-terraform-deploy   persistent VM access key
#   homelab-ssh-gitlab-deploy-key  git clone key
#   homelab-cf-tunnel-token        cached Cloudflare tunnel token
#   homelab-gitlab-runner-token    runner registration token (file form)
#   homelab-r2-access-key-id       R2 bucket API token id (gitlab-ce backups)
#   homelab-r2-secret-access-key   R2 bucket API token secret
#   homelab-gitlab-ce-restic-password  restic repository password
#
set -euo pipefail

# Auto-source machine credentials (mode 600) — zero exports on trusted machines.
BWS_ENV_FILE="${BWS_ENV_FILE:-$HOME/.config/homelab/bws.env}"
if [[ -s "$BWS_ENV_FILE" ]]; then
  # shellcheck disable=SC1090
  . "$BWS_ENV_FILE"
fi

CMD="${1:?usage: bws-secrets.sh push|fetch}"
shift || true
BWS_ACCESS_TOKEN="${BWS_ACCESS_TOKEN:?BWS_ACCESS_TOKEN is required (scripts/bws-setup.sh writes bws.env)}"
BWS_PROJECT_ID="${BWS_PROJECT_ID:?BWS_PROJECT_ID is required (scripts/bws-setup.sh writes bws.env)}"
DEPLOY_CONFIG="${DEPLOY_CONFIG:-$HOME/.config/homelab/deploy-config.json}"
SECRETS_DIR="${SECRETS_DIR:-/tmp/opencode}"
BWS_VERSION="${BWS_VERSION:-2.1.0}"

log()  { echo "[BWS] $*"; }
fail() { echo "[BWS][ERROR] $*" >&2; exit 1; }

# ---------------------------------------------------------------------------
# bws CLI resolution (pinned release, cached next to the other deploy tools)
# ---------------------------------------------------------------------------
BWS_BIN="${BWS_BIN:-}"
if [[ -z "$BWS_BIN" ]]; then
  # Prefer the pinned download over anything found in PATH: an outdated
  # system-wide bws (observed: v1.0.0 from 2024) speaks removed API paths
  # and every call 404s against current servers.
  BWS_DIR="$SECRETS_DIR/bws-bin"
  BWS_BIN="$BWS_DIR/bws"
  if [[ ! -x "$BWS_BIN" ]]; then
    mkdir -p "$BWS_DIR"
    log "downloading bws CLI v$BWS_VERSION..."
    curl -fsSL -o "$BWS_DIR/bws.zip" \
      "https://github.com/bitwarden/sdk-sm/releases/download/bws-v$BWS_VERSION/bws-x86_64-unknown-linux-gnu-$BWS_VERSION.zip" \
      || fail "could not download the bws CLI (set BWS_BIN to a local binary)"
    (cd "$BWS_DIR" && unzip -o -q bws.zip && rm -f bws.zip)
    [[ -f "$BWS_BIN" ]] || fail "bws archive did not contain the binary"
    chmod +x "$BWS_BIN"
  fi
fi

bws() { BWS_ACCESS_TOKEN="$BWS_ACCESS_TOKEN" "$BWS_BIN" "$@"; }

# Map of BWS secret key -> local absolute path -> mode.
FILES=(
  "homelab-deploy-config:$DEPLOY_CONFIG:600"
  "homelab-ssh-homeserver:$HOME/.ssh/homeserver:600"
  "homelab-ssh-terraform-deploy:$HOME/.ssh/terraform-deploy:600"
  "homelab-ssh-github-mirror-deploy:$HOME/.ssh/github-mirror-deploy:600"
  "homelab-ssh-gitlab-homelab:$HOME/.ssh/gitlab-homelab:600"
  # Read-only deploy key used by scripts/mirror-sync.sh on the runner VM to
  # READ from the internal GitLab (security-follow-ups #5): dedicated,
  # read_repository only, never the operator's key.
  "homelab-ssh-homelab-mirror:$HOME/.ssh/homelab-mirror:600"
  # Personal MAIN identity keys (github-auth, gitlab-auth) deliberately stay
  # OFF the BWS round-trip: a leaked BWS/machine token must never open the
  # operator's personal GitHub/GitLab accounts, and human-login re-issuance
  # makes the recovery argument moot. Workstation-local (FDE+600) only.
  "homelab-ssh-gitlab-deploy-key:$HOME/.ssh/gitlab-deploy-key:600"
  "homelab-cf-tunnel-token:$SECRETS_DIR/cf-tunnel-token:600"
  "homelab-gitlab-runner-token:$SECRETS_DIR/gitlab-runner-token:600"
  "homelab-r2-access-key-id:$SECRETS_DIR/r2-access-key-id:600"
  "homelab-r2-secret-access-key:$SECRETS_DIR/r2-secret-access-key:600"
  "homelab-gitlab-ce-restic-password:$SECRETS_DIR/gitlab-ce-restic-password:600"
  "homelab-openbao-reader-password:$SECRETS_DIR/openbao-reader-password:600"
)

# key -> secret id lookup from the project listing (JSON: [{id,key,...}])
secret_id_by_key() {
  bws secret list "$BWS_PROJECT_ID" | python3 -c "
import sys, json
key = sys.argv[1]
try:
    for s in json.load(sys.stdin):
        if s.get('key') == key:
            print(s['id'])
except Exception:
    pass
" "$1"
}

case "$CMD" in
  push)
    for entry in "${FILES[@]}"; do
      key="${entry%%:*}"; rest="${entry#*:}"; path="${rest%:*}"
      [[ -f "$path" ]] || { log "skip $key (local file missing: $path)"; continue; }
      # $(...) strips trailing newlines; OpenSSH private keys REQUIRE the
      # final newline after the END line — ssh/ssh-keygen reject the file
      # without it ("invalid format"). The printf-x trick preserves the
      # exact bytes.
      value="$(cat "$path"; printf x)"
      value="${value%x}"
      id="$(secret_id_by_key "$key")"
      if [[ -n "$id" ]]; then
        # `--value=...` (equals form): values starting with "-----BEGIN" are
        # rejected as unexpected arguments in the space-separated form.
        bws secret edit "$id" --value="$value" >/dev/null || fail "failed to update $key"
        log "updated $key"
      else
        # `--` stops option parsing: private keys start with "-----BEGIN"
        # which clap would otherwise read as flags.
        bws secret create -- "$key" "$value" "$BWS_PROJECT_ID" >/dev/null || fail "failed to create $key"
        log "created $key"
      fi
    done
    log "push complete"
    ;;
  fetch)
    # Optional key filter: `fetch homelab-r2-access-key-id ...` syncs only
    # the named secrets (used by deploy-homelab for the granular secrets
    # that intentionally do NOT live in the deploy-config blob).
    WANTED=()
    if [[ $# -gt 0 ]]; then
      WANTED=("$@")
    fi
    for entry in "${FILES[@]}"; do
      key="${entry%%:*}"; rest="${entry#*:}"; path="${rest%:*}"; mode="${rest##*:}"
      if [[ ${#WANTED[@]} -gt 0 ]]; then
        skip=1
        for w in "${WANTED[@]}"; do [[ "$w" == "$key" ]] && skip=0; done
        [[ $skip -eq 1 ]] && continue
      fi
      id="$(secret_id_by_key "$key")"
      [[ -n "$id" ]] || { log "skip $key (not in BWS)"; continue; }
      mkdir -p "$(dirname "$path")"
      bws secret get "$id" | python3 -c "
import sys, json
try:
    print(json.load(sys.stdin)['value'], end='')
except Exception:
    sys.exit(1)
" > "$path" || fail "failed to fetch $key"
      chmod "$mode" "$path"
      log "fetched $key -> $path"
    done
    log "fetch complete"
    ;;
  *)
    fail "unknown command: $CMD (use push or fetch)"
    ;;
esac
