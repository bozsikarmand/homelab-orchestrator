#!/usr/bin/env bash
#
# Sync homelab bootstrap secrets with Bitwarden Secrets Manager (cloud).
# This is the "carry nothing" layer: a fresh machine only needs this repo,
# a BWS machine-account access token (BWS_ACCESS_TOKEN) and the organisation
# id (BWS_ORGANIZATION_ID) — every other secret is pulled on demand.
#
# Usage:
#   BWS_ACCESS_TOKEN=... BWS_ORGANIZATION_ID=... scripts/bws-secrets.sh push
#   BWS_ACCESS_TOKEN=... BWS_ORGANIZATION_ID=... scripts/bws-secrets.sh fetch
#
# Optional env:
#   BWS_API_URL        default https://api.bitwarden.com (use
#                      https://api.bitwarden.eu for EU accounts)
#   BWS_PROJECT_ID     required for push (secrets are created in this project)
#   DEPLOY_CONFIG      default ~/.config/homelab/deploy-config.json
#   SECRETS_DIR        default /tmp/opencode (local cache dir)
#
# Secret keys in BWS:
#   homelab-deploy-config          the deploy-config.json content
#   homelab-ssh-homeserver         bastion key (Proxmox root)
#   homelab-ssh-terraform-deploy   persistent VM access key
#   homelab-ssh-gitlab-deploy-key  git clone key
#   homelab-cf-tunnel-token        cached Cloudflare tunnel token
#
set -euo pipefail

# Auto-source machine credentials (mode 600) — zero exports on trusted machines.
BWS_ENV_FILE="${BWS_ENV_FILE:-$HOME/.config/homelab/bws.env}"
if [[ -s "$BWS_ENV_FILE" ]]; then
  # shellcheck disable=SC1090
  . "$BWS_ENV_FILE"
fi

CMD="${1:?usage: bws-secrets.sh push|fetch}"
BWS_API_URL="${BWS_API_URL:-https://api.bitwarden.com}"
BWS_ACCESS_TOKEN="${BWS_ACCESS_TOKEN:?BWS_ACCESS_TOKEN is required}"
BWS_ORGANIZATION_ID="${BWS_ORGANIZATION_ID:?BWS_ORGANIZATION_ID is required}"
DEPLOY_CONFIG="${DEPLOY_CONFIG:-$HOME/.config/homelab/deploy-config.json}"
SECRETS_DIR="${SECRETS_DIR:-/tmp/opencode}"

log()  { echo "[BWS] $*"; }
fail() { echo "[BWS][ERROR] $*" >&2; exit 1; }

api() { # api <METHOD> <path> [body] — fails loudly on non-2xx
  local method="$1" path="$2" body="${3:-}"
  local -a args=(-fsS -X "$method" -H "Authorization: Bearer $BWS_ACCESS_TOKEN" -H 'Content-Type: application/json')
  [[ -n "$body" ]] && args+=(-d "$body")
  curl "${args[@]}" "$BWS_API_URL$path"
}

# Map of BWS secret key -> local absolute path.
FILES=(
  "homelab-deploy-config:$DEPLOY_CONFIG:600"
  "homelab-ssh-homeserver:$HOME/.ssh/homeserver:600"
  "homelab-ssh-terraform-deploy:$HOME/.ssh/terraform-deploy:600"
  "homelab-ssh-gitlab-deploy-key:$HOME/.ssh/gitlab-deploy-key:600"
  "homelab-cf-tunnel-token:$SECRETS_DIR/cf-tunnel-token:600"
)

org_secrets_json() { api GET "/v1/secrets?organizationId=$BWS_ORGANIZATION_ID" 2>/dev/null || true; }

secret_id_by_key() { # secret_id_by_key <key> -> id or empty
  org_secrets_json | python3 -c "
import sys, json
key = sys.argv[1]
try:
    for s in json.load(sys.stdin)['data']:
        if s.get('key') == key:
            print(s['id'])
except Exception:
    pass
" "$1"
}

case "$CMD" in
  push)
    BWS_PROJECT_ID="${BWS_PROJECT_ID:?BWS_PROJECT_ID is required for push}"
    for entry in "${FILES[@]}"; do
      key="${entry%%:*}"; rest="${entry#*:}"; path="${rest%:*}"
      [[ -f "$path" ]] || { log "skip $key (local file missing: $path)"; continue; }
      value="$(cat "$path")"
      id="$(secret_id_by_key "$key")"
      if [[ -n "$id" ]]; then
        api PATCH "/v1/secrets/$id" "$(python3 -c 'import json,sys; print(json.dumps({"key": sys.argv[1], "value": sys.argv[2], "projectIds": [sys.argv[3]], "note": "managed by bws-secrets.sh"}))' "$key" "$value" "$BWS_PROJECT_ID")" >/dev/null \
          || fail "failed to update $key"
        log "updated $key"
      else
        api POST "/v1/secrets" "$(python3 -c 'import json,sys; print(json.dumps({"key": sys.argv[1], "value": sys.argv[2], "projectIds": [sys.argv[3]], "note": "managed by bws-secrets.sh"}))' "$key" "$value" "$BWS_PROJECT_ID")" >/dev/null \
          || fail "failed to create $key"
        log "created $key"
      fi
    done
    log "push complete"
    ;;
  fetch)
    for entry in "${FILES[@]}"; do
      key="${entry%%:*}"; rest="${entry#*:}"; path="${rest%:*}"; mode="${rest##*:}"
      id="$(secret_id_by_key "$key")"
      [[ -n "$id" ]] || { log "skip $key (not in BWS)"; continue; }
      mkdir -p "$(dirname "$path")"
      api GET "/v1/secrets/$id" | python3 -c "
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
