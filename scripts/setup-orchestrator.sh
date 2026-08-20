#!/usr/bin/env bash
#
# Bootstrap the orchestrator through the REST API, skipping the web setup wizard.
#
# Example:
#   bash scripts/setup-orchestrator.sh \
#     --api-url http://192.168.100.150:3003 \
#     --admin-email admin@armands.dev \
#     --admin-password 'Sup3rS3cret!' \
#     --org-name Homelab \
#     --pve-endpoint https://192.168.1.156:8006 \
#     --pve-token-id 'root@pam!terraform' \
#     --pve-token-secret '12345678-1234-1234-1234-123456789abc'
#
set -euo pipefail

API_URL="http://192.168.100.150:3003"
ADMIN_NAME="Admin"
ADMIN_EMAIL=""
ADMIN_PASSWORD=""
ADMIN_PASSWORD_STDIN=false
ORG_NAME="Homelab"
PVE_ENDPOINT=""
PVE_TOKEN_ID=""
PVE_TOKEN_SECRET=""
PVE_INSECURE=true
CF_API_TOKEN=""
ENABLE_BACKUPS=false
BACKUP_RETENTION=7
GLOBAL_SSH_KEY_FILE=""

# OpenBao integration: read secrets from KV v2 instead of CLI arguments
FROM_OPENBAO=false
OPENBAO_URL="${OPENBAO_URL:-https://192.168.100.101:8200}"
OPENBAO_TOKEN="${OPENBAO_TOKEN:-}"
OPENBAO_CA_CERT="${OPENBAO_CA_CERT:-}"
OPENBAO_MOUNT="${OPENBAO_MOUNT:-secret}"
OPENBAO_PATH="${OPENBAO_PATH:-orchestrator/platform}"

usage() {
  cat << 'EOF'
Usage: setup-orchestrator.sh [OPTIONS]

Required:
  --admin-email EMAIL           Initial platform admin email
  --admin-password PASSWORD     Initial platform admin password (min 8 chars)
  --pve-endpoint URL            Proxmox API URL, e.g. https://192.168.1.156:8006
  --pve-token-id ID             Proxmox API token ID, e.g. root@pam!terraform
  --pve-token-secret SECRET     Proxmox API token secret

Optional:
  --api-url URL                 Orchestrator API URL (default: http://192.168.100.150:3003)
  --admin-name NAME             Admin display name (default: Admin)
  --org-name NAME               Organization name (default: Homelab)
  --pve-insecure true|false     Allow insecure Proxmox TLS (default: true)
  --cloudflare-token TOKEN      Connect Cloudflare account (creates Access service token)
  --enable-backups              Enable default backup schedules
  --backup-retention DAYS       Backup retention in days (default: 7)
  --ssh-key-file PATH           Path to global SSH deploy key to store in orchestrator
  --admin-password-stdin        Read admin password from stdin instead of CLI

OpenBao:
  --from-openbao                Read secret values from OpenBao KV v2
  --openbao-url URL             OpenBao URL (default: https://192.168.100.101:8200)
  --openbao-token TOKEN         OpenBao token (env: OPENBAO_TOKEN)
  --openbao-ca-cert PATH        OpenBao CA certificate for TLS verify
  --openbao-mount MOUNT         KV mount (default: secret)
  --openbao-path PATH           KV path prefix (default: orchestrator/platform)

  When --from-openbao is used, the following keys are read from
  ${OPENBAO_MOUNT}/data/${OPENBAO_PATH}/<key>:
    proxmox_token_id, proxmox_token_secret, cloudflare_api_token,
    orchestrator_admin_password, orchestrator_admin_email, orchestrator_org_name
  CLI arguments always take precedence if explicitly provided.

  -h, --help                    Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --api-url)                 API_URL="$2"; shift 2 ;;
    --admin-name)              ADMIN_NAME="$2"; shift 2 ;;
    --admin-email)             ADMIN_EMAIL="$2"; shift 2 ;;
    --admin-password)          ADMIN_PASSWORD="$2"; shift 2 ;;
    --admin-password-stdin)    ADMIN_PASSWORD_STDIN=true; shift ;;
    --org-name)                ORG_NAME="$2"; shift 2 ;;
    --pve-endpoint)            PVE_ENDPOINT="$2"; shift 2 ;;
    --pve-token-id)            PVE_TOKEN_ID="$2"; shift 2 ;;
    --pve-token-secret)        PVE_TOKEN_SECRET="$2"; shift 2 ;;
    --pve-insecure)            PVE_INSECURE="$2"; shift 2 ;;
    --cloudflare-token)        CF_API_TOKEN="$2"; shift 2 ;;
    --enable-backups)          ENABLE_BACKUPS=true; shift ;;
    --backup-retention)        BACKUP_RETENTION="$2"; shift 2 ;;
    --ssh-key-file)            GLOBAL_SSH_KEY_FILE="$2"; shift 2 ;;
    --from-openbao)            FROM_OPENBAO=true; shift ;;
    --openbao-url)             OPENBAO_URL="$2"; shift 2 ;;
    --openbao-token)           OPENBAO_TOKEN="$2"; shift 2 ;;
    --openbao-ca-cert)         OPENBAO_CA_CERT="$2"; shift 2 ;;
    --openbao-mount)           OPENBAO_MOUNT="$2"; shift 2 ;;
    --openbao-path)            OPENBAO_PATH="$2"; shift 2 ;;
    -h|--help)                 usage; exit 0 ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ "$ADMIN_PASSWORD_STDIN" == true ]]; then
  IFS= read -rs ADMIN_PASSWORD
fi

# ---------------------------------------------------------------------------
# OpenBao secret loading
# ---------------------------------------------------------------------------
if [[ "$FROM_OPENBAO" == true ]]; then
  if [[ -z "$OPENBAO_TOKEN" ]]; then
    echo "ERROR: --openbao-token (or OPENBAO_TOKEN env) is required with --from-openbao" >&2
    exit 1
  fi
  if ! command -v curl >/dev/null 2>&1 || ! command -v jq >/dev/null 2>&1; then
    echo "ERROR: curl and jq are required" >&2
    exit 1
  fi

  echo "[INFO] Reading secrets from OpenBao (${OPENBAO_URL})..."

  fetch_kv() {
    local key="$1"
    local url="${OPENBAO_URL%/}/v1/${OPENBAO_MOUNT}/data/${OPENBAO_PATH}/${key}"
    local ca_arg=""
    if [[ -n "$OPENBAO_CA_CERT" && -f "$OPENBAO_CA_CERT" ]]; then
      ca_arg="--cacert $OPENBAO_CA_CERT"
    fi
    curl -fsS $ca_arg -H "X-Vault-Token: ${OPENBAO_TOKEN}" "$url" 2>/dev/null | jq -r '.data.data.value // empty'
  }

  [[ -z "$PVE_TOKEN_ID" ]]      && PVE_TOKEN_ID=$(fetch_kv proxmox_token_id)
  [[ -z "$PVE_TOKEN_SECRET" ]]  && PVE_TOKEN_SECRET=$(fetch_kv proxmox_token_secret)
  [[ -z "$CF_API_TOKEN" ]]      && CF_API_TOKEN=$(fetch_kv cloudflare_api_token)
  [[ -z "$ADMIN_PASSWORD" ]]    && ADMIN_PASSWORD=$(fetch_kv orchestrator_admin_password)
  [[ -z "$ADMIN_EMAIL" ]]       && ADMIN_EMAIL=$(fetch_kv orchestrator_admin_email)
  [[ -z "$ORG_NAME" ]]          && ORG_NAME=$(fetch_kv orchestrator_org_name)
fi

# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------
errors=0
if [[ -z "$ADMIN_EMAIL" ]]; then
  echo "ERROR: --admin-email is required" >&2; ((errors++)) || true
fi
if [[ -z "$ADMIN_PASSWORD" ]]; then
  echo "ERROR: --admin-password (or --admin-password-stdin) is required" >&2; ((errors++)) || true
fi
if [[ -z "$PVE_ENDPOINT" ]]; then
  echo "ERROR: --pve-endpoint is required" >&2; ((errors++)) || true
fi
if [[ -z "$PVE_TOKEN_ID" ]]; then
  echo "ERROR: --pve-token-id is required" >&2; ((errors++)) || true
fi
if [[ -z "$PVE_TOKEN_SECRET" ]]; then
  echo "ERROR: --pve-token-secret is required" >&2; ((errors++)) || true
fi
if [[ "$errors" -gt 0 ]]; then
  exit 1
fi

if ! command -v curl >/dev/null 2>&1 || ! command -v jq >/dev/null 2>&1; then
  echo "ERROR: curl and jq are required" >&2
  exit 1
fi

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
COOKIE_JAR=$(mktemp)
trap 'rm -f "$COOKIE_JAR"' EXIT

api_call() {
  local method="$1"
  local path="$2"
  local body="${3:-}"
  local resp_file
  resp_file=$(mktemp)
  local http_code
  local opts=(-s -H "Content-Type: application/json" -b "$COOKIE_JAR" -c "$COOKIE_JAR")
  if [[ -n "$body" ]]; then
    opts+=(-d "$body")
  fi

  http_code=$(curl "${opts[@]}" -o "$resp_file" -w "%{http_code}" -X "$method" "${API_URL}${path}")
  if [[ "$http_code" -ge 400 ]]; then
    echo "ERROR: $method $path failed (HTTP $http_code)" >&2
    cat "$resp_file" >&2
    echo >&2
    rm -f "$resp_file"
    return 1
  fi
  cat "$resp_file"
  rm -f "$resp_file"
}

# ---------------------------------------------------------------------------
# 1. Check status
# ---------------------------------------------------------------------------
echo "[INFO] Checking orchestrator setup status at ${API_URL}..."
status=$(api_call GET /api/setup/status)
if [[ "$(echo "$status" | jq -r '.isComplete')" == "true" ]]; then
  echo "[INFO] Setup is already complete. Nothing to do."
  exit 0
fi
echo "[INFO] Current step: $(echo "$status" | jq -r '.currentStep')"

# ---------------------------------------------------------------------------
# 2. Welcome
# ---------------------------------------------------------------------------
echo "[INFO] Completing welcome step..."
api_call POST /api/setup/welcome '{}' >/dev/null

# ---------------------------------------------------------------------------
# 3. Provider (Proxmox)
# ---------------------------------------------------------------------------
echo "[INFO] Configuring Proxmox provider..."
provider_payload=$(jq -n \
  --arg type "PROXMOX" \
  --arg name "Proxmox VE" \
  --arg endpoint "$PVE_ENDPOINT" \
  --arg tokenId "$PVE_TOKEN_ID" \
  --arg tokenSecret "$PVE_TOKEN_SECRET" \
  --argjson insecureTls "${PVE_INSECURE}" \
  '{
    type: $type,
    name: $name,
    credentials: {
      endpoint: $endpoint,
      tokenId: $tokenId,
      tokenSecret: $tokenSecret,
      insecureTls: $insecureTls
    }
  }')
api_call POST /api/setup/provider "$provider_payload" >/dev/null

# ---------------------------------------------------------------------------
# 4. Email (skip)
# ---------------------------------------------------------------------------
echo "[INFO] Skipping email configuration..."
api_call POST /api/setup/email '{"skip":true}' >/dev/null

# ---------------------------------------------------------------------------
# 5. Admin + organization
# ---------------------------------------------------------------------------
echo "[INFO] Creating admin user and organization..."
admin_payload=$(jq -n \
  --arg name "$ADMIN_NAME" \
  --arg email "$ADMIN_EMAIL" \
  --arg password "$ADMIN_PASSWORD" \
  --arg orgName "$ORG_NAME" \
  '{name: $name, email: $email, password: $password, orgName: $orgName}')
api_call POST /api/setup/admin "$admin_payload" >/dev/null
echo "[INFO] Admin session established."

# ---------------------------------------------------------------------------
# 6. Cloudflare (optional)
# ---------------------------------------------------------------------------
if [[ -n "$CF_API_TOKEN" ]]; then
  echo "[INFO] Connecting Cloudflare account..."
  cf_payload=$(jq -n --arg apiToken "$CF_API_TOKEN" '{apiToken: $apiToken}')
  api_call POST /api/setup/cloudflare/connect "$cf_payload" >/dev/null
fi

# ---------------------------------------------------------------------------
# 7. Security (optional global SSH key)
# ---------------------------------------------------------------------------
security_payload="{}"
if [[ -n "$GLOBAL_SSH_KEY_FILE" ]]; then
  if [[ ! -f "$GLOBAL_SSH_KEY_FILE" ]]; then
    echo "ERROR: SSH key file not found: $GLOBAL_SSH_KEY_FILE" >&2
    exit 1
  fi
  ssh_key=$(cat "$GLOBAL_SSH_KEY_FILE")
  security_payload=$(jq -n --arg globalSshKey "$ssh_key" '{globalSshKey: $globalSshKey}')
fi
if [[ "$security_payload" != "{}" ]]; then
  echo "[INFO] Saving security settings..."
  api_call POST /api/setup/security "$security_payload" >/dev/null
fi

# ---------------------------------------------------------------------------
# 8. Backups (optional)
# ---------------------------------------------------------------------------
if [[ "$ENABLE_BACKUPS" == true ]]; then
  echo "[INFO] Enabling default backup schedules (retention: ${BACKUP_RETENTION} days)..."
  backup_payload=$(jq -n --argjson enabled true --argjson retentionDays "$BACKUP_RETENTION" '{enabled: $enabled, retentionDays: $retentionDays}')
  api_call POST /api/setup/backups "$backup_payload" >/dev/null
fi

# ---------------------------------------------------------------------------
# 9. Complete
# ---------------------------------------------------------------------------
echo "[INFO] Completing setup..."
api_call POST /api/setup/complete '{}' >/dev/null

echo "[SUCCESS] Orchestrator setup complete."
echo "          Login: ${ADMIN_EMAIL}"
echo "          URL:   ${API_URL}"
