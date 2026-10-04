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

# Generic secrets backend integration: read secret values instead of CLI arguments.
# Supported backends: openbao, infisical, bitwarden.
SECRETS_BACKEND="${SECRETS_BACKEND:-openbao}"
FROM_BACKEND=false

# OpenBao
OPENBAO_URL="${OPENBAO_URL:-https://192.168.100.101:8200}"
OPENBAO_TOKEN="${OPENBAO_TOKEN:-}"
OPENBAO_CA_CERT="${OPENBAO_CA_CERT:-}"
OPENBAO_MOUNT="${OPENBAO_MOUNT:-secret}"
OPENBAO_PATH="${OPENBAO_PATH:-orchestrator/platform}"

# Infisical (cloud or self-hosted)
INFISICAL_API_URL="${INFISICAL_API_URL:-https://app.infisical.com}"
INFISICAL_TOKEN="${INFISICAL_TOKEN:-}"
INFISICAL_PROJECT_ID="${INFISICAL_PROJECT_ID:-}"
INFISICAL_ENVIRONMENT="${INFISICAL_ENVIRONMENT:-prod}"
INFISICAL_CA_CERT="${INFISICAL_CA_CERT:-}"

# Bitwarden Secrets Manager
BWS_API_URL="${BWS_API_URL:-https://api.bitwarden.com}"
BWS_ACCESS_TOKEN="${BWS_ACCESS_TOKEN:-}"
BWS_ORGANIZATION_ID="${BWS_ORGANIZATION_ID:-}"
BWS_PROJECT_ID="${BWS_PROJECT_ID:-}"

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

Secrets backend (replaces CLI-provided secrets):
  --from-backend                Read secret values from the configured backend
  --backend NAME                Backend: openbao, infisical, bitwarden (env: SECRETS_BACKEND)

OpenBao (--backend openbao):
  --openbao-url URL             OpenBao URL (default: https://192.168.100.101:8200)
  --openbao-token TOKEN         OpenBao token (env: OPENBAO_TOKEN)
  --openbao-ca-cert PATH        OpenBao CA certificate for TLS verify
  --openbao-mount MOUNT         KV mount (default: secret)
  --openbao-path PATH           KV path prefix (default: orchestrator/platform)

Infisical (--backend infisical):
  --infisical-api-url URL       Infisical API URL (default: https://app.infisical.com)
  --infisical-token TOKEN       Infisical service token (env: INFISICAL_TOKEN)
  --infisical-project-id ID     Infisical project ID (env: INFISICAL_PROJECT_ID)
  --infisical-environment ENV   Environment slug (default: prod)
  --infisical-ca-cert PATH      Self-hosted CA certificate

Bitwarden (--backend bitwarden):
  --bws-api-url URL             BWS API URL (default: https://api.bitwarden.com)
  --bws-access-token TOKEN      BWS access token (env: BWS_ACCESS_TOKEN)
  --bws-organization-id ID      Bitwarden organization ID (env: BWS_ORGANIZATION_ID)
  --bws-project-id ID           Bitwarden project ID (env: BWS_PROJECT_ID)

When --from-backend is used, the following keys are read from the backend:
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
    --from-backend)            FROM_BACKEND=true; shift ;;
    --backend)                 SECRETS_BACKEND="$2"; shift 2 ;;
    --from-openbao)            FROM_BACKEND=true; SECRETS_BACKEND=openbao; shift ;;
    --openbao-url)             OPENBAO_URL="$2"; shift 2 ;;
    --openbao-token)           OPENBAO_TOKEN="$2"; shift 2 ;;
    --openbao-ca-cert)         OPENBAO_CA_CERT="$2"; shift 2 ;;
    --openbao-mount)           OPENBAO_MOUNT="$2"; shift 2 ;;
    --openbao-path)            OPENBAO_PATH="$2"; shift 2 ;;
    --infisical-api-url)       INFISICAL_API_URL="$2"; shift 2 ;;
    --infisical-token)         INFISICAL_TOKEN="$2"; shift 2 ;;
    --infisical-project-id)    INFISICAL_PROJECT_ID="$2"; shift 2 ;;
    --infisical-environment)   INFISICAL_ENVIRONMENT="$2"; shift 2 ;;
    --infisical-ca-cert)       INFISICAL_CA_CERT="$2"; shift 2 ;;
    --bws-api-url)             BWS_API_URL="$2"; shift 2 ;;
    --bws-access-token)        BWS_ACCESS_TOKEN="$2"; shift 2 ;;
    --bws-organization-id)     BWS_ORGANIZATION_ID="$2"; shift 2 ;;
    --bws-project-id)          BWS_PROJECT_ID="$2"; shift 2 ;;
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
# Backend secret loading
# ---------------------------------------------------------------------------
if [[ "$FROM_BACKEND" == true ]]; then
  if ! command -v curl >/dev/null 2>&1 || ! command -v jq >/dev/null 2>&1; then
    echo "ERROR: curl and jq are required" >&2
    exit 1
  fi

  echo "[INFO] Reading secrets from ${SECRETS_BACKEND}..."

  to_backend_name() {
    echo "$1" | tr '[:upper:]_' '[:lower:]-'
  }

  case "$SECRETS_BACKEND" in
    openbao)
      if [[ -z "$OPENBAO_TOKEN" ]]; then
        echo "ERROR: --openbao-token (or OPENBAO_TOKEN env) is required" >&2
        exit 1
      fi
      fetch_kv() {
        local key="$1"
        local url="${OPENBAO_URL%/}/v1/${OPENBAO_MOUNT}/data/${OPENBAO_PATH}/${key}"
        local ca_arg=""
        if [[ -n "$OPENBAO_CA_CERT" && -f "$OPENBAO_CA_CERT" ]]; then
          ca_arg="--cacert $OPENBAO_CA_CERT"
        fi
        curl -fsS $ca_arg -H "X-Vault-Token: ${OPENBAO_TOKEN}" "$url" 2>/dev/null | jq -r '.data.data.value // empty'
      }
      # infrastructure subtree (security-follow-ups #3)
      fetch_kv_infra() {
        local key="$1"
        local infra_path="${OPENBAO_PATH%/platform}/infra"
        local url="${OPENBAO_URL%/}/v1/${OPENBAO_MOUNT}/data/${infra_path}/${key}"
        local ca_arg=""
        if [[ -n "$OPENBAO_CA_CERT" && -f "$OPENBAO_CA_CERT" ]]; then
          ca_arg="--cacert $OPENBAO_CA_CERT"
        fi
        curl -fsS $ca_arg -H "X-Vault-Token: ${OPENBAO_TOKEN}" "$url" 2>/dev/null | jq -r '.data.data.value // empty'
      }
      ;;

    infisical)
      if [[ -z "$INFISICAL_TOKEN" ]]; then
        echo "ERROR: --infisical-token (or INFISICAL_TOKEN env) is required" >&2
        exit 1
      fi
      if [[ -z "$INFISICAL_PROJECT_ID" ]]; then
        echo "ERROR: --infisical-project-id (or INFISICAL_PROJECT_ID env) is required" >&2
        exit 1
      fi
      fetch_kv() {
        local key="$1"
        local name
        name=$(to_backend_name "$key")
        local encoded_name encoded_project encoded_env
        encoded_name=$(printf '%s' "$name" | jq -sRr @uri)
        encoded_project=$(printf '%s' "$INFISICAL_PROJECT_ID" | jq -sRr @uri)
        encoded_env=$(printf '%s' "$INFISICAL_ENVIRONMENT" | jq -sRr @uri)
        local url="${INFISICAL_API_URL%/}/api/v3/secrets/raw/${encoded_name}?workspaceId=${encoded_project}&environment=${encoded_env}&secretPath=%2F"
        local ca_arg=""
        if [[ -n "$INFISICAL_CA_CERT" && -f "$INFISICAL_CA_CERT" ]]; then
          ca_arg="--cacert $INFISICAL_CA_CERT"
        fi
        curl -fsS $ca_arg -H "Authorization: Bearer ${INFISICAL_TOKEN}" "$url" 2>/dev/null | jq -r '.secret.secretValue // empty'
      }
      ;;

    bitwarden)
      if [[ -z "$BWS_ACCESS_TOKEN" ]]; then
        echo "ERROR: --bws-access-token (or BWS_ACCESS_TOKEN env) is required" >&2
        exit 1
      fi
      fetch_kv() {
        local key="$1"
        local name
        name=$(to_backend_name "$key")
        local params encoded_name
        encoded_name=$(printf '%s' "$name" | jq -sRr @uri)
        params="search=${encoded_name}"
        if [[ -n "$BWS_ORGANIZATION_ID" ]]; then
          params+="&organizationId=$(printf '%s' "$BWS_ORGANIZATION_ID" | jq -sRr @uri)"
        fi
        if [[ -n "$BWS_PROJECT_ID" ]]; then
          params+="&projectId=$(printf '%s' "$BWS_PROJECT_ID" | jq -sRr @uri)"
        fi
        local url="${BWS_API_URL%/}/api/v1/secrets?${params}"
        curl -fsS -H "Authorization: Bearer ${BWS_ACCESS_TOKEN}" "$url" 2>/dev/null | \
          jq -r --arg name "$name" '.data // [] | map(select(.key == $name)) | first | .value // empty'
      }
      ;;

    *)
      echo "ERROR: Unknown secrets backend: ${SECRETS_BACKEND}" >&2
      exit 1
      ;;
  esac

  [[ -z "$PVE_TOKEN_ID" ]]      && PVE_TOKEN_ID=$(fetch_kv_infra proxmox_token_id)
  [[ -z "$PVE_TOKEN_SECRET" ]]  && PVE_TOKEN_SECRET=$(fetch_kv_infra proxmox_token_secret)
  [[ -z "$CF_API_TOKEN" ]]      && CF_API_TOKEN=$(fetch_kv_infra cloudflare_api_token)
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
# Prefer the actual cluster node name (e.g. "tir") over a generic label —
# this name becomes the auto-discovered server's display name.
PVE_NODE_NAME=""
if [[ "$PVE_INSECURE" == "true" ]]; then
  PVE_CURL_OPTS=(-fsSk)
else
  PVE_CURL_OPTS=(-fsS)
fi
if PVE_NODES=$(curl "${PVE_CURL_OPTS[@]}" -H "Authorization: PVEAPIToken=${PVE_TOKEN_ID}=${PVE_TOKEN_SECRET}" "${PVE_ENDPOINT%/}/api2/json/nodes" 2>/dev/null); then
  PVE_NODE_NAME=$(echo "$PVE_NODES" | jq -r '.data[0].node // empty' 2>/dev/null || true)
fi
PROVIDER_NAME="${PVE_NODE_NAME:-Proxmox VE}"
echo "[INFO] Provider display name: ${PROVIDER_NAME}"
provider_payload=$(jq -n \
  --arg type "PROXMOX" \
  --arg name "$PROVIDER_NAME" \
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
