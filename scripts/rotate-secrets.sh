#!/bin/bash
set -euo pipefail

# =============================================================================
# Homelab Orchestrator — Secret Rotation Script
# =============================================================================
# Rotates Docker secret files and optionally updates the configured
# SecretsBackend (OpenBao KV, Infisical, Bitwarden).
#
# Bootstrap secrets are NEVER written to .env files. They live in
# $PROJECT_ROOT/secrets/ and are mounted as Docker / Podman secrets.
#
# Usage:
#   ./scripts/rotate-secrets.sh [options]
#
# Options:
#   --all              Rotate all bootstrap secrets
#   --jwt              Rotate JWT_SECRET only
#   --db               Rotate POSTGRES_PASSWORD only
#   --redis            Rotate REDIS_PASSWORD only
#   --api-key-hash     Rotate API_KEY_HASH_SECRET only
#   --restic           Rotate RESTIC_PASSWORD only
#   --dry-run          Show what would be done without making changes
#   --force            Skip confirmations (use with caution)
# =============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
SECRETS_DIR="$PROJECT_ROOT/secrets"

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Logging helpers (never log secret values)
log_info() { echo -e "${BLUE}[INFO]${NC} $1"; }
log_warn() { echo -e "${YELLOW}[WARN]${NC} $1"; }
log_error() { echo -e "${RED}[ERROR]${NC} $1"; }
log_success() { echo -e "${GREEN}[OK]${NC} $1"; }

# Parse arguments
ROTATE_JWT=false
ROTATE_DB=false
ROTATE_REDIS=false
ROTATE_API_KEY_HASH=false
ROTATE_RESTIC=false
DRY_RUN=false
FORCE=false

if [[ $# -eq 0 ]]; then
  # Default: interactive mode
  INTERACTIVE=true
else
  INTERACTIVE=false
  for arg in "$@"; do
    case "$arg" in
      --all)
        ROTATE_JWT=true
        ROTATE_DB=true
        ROTATE_REDIS=true
        ROTATE_API_KEY_HASH=true
        ROTATE_RESTIC=true
        ;;
      --jwt) ROTATE_JWT=true ;;
      --db) ROTATE_DB=true ;;
      --redis) ROTATE_REDIS=true ;;
      --api-key-hash) ROTATE_API_KEY_HASH=true ;;
      --restic) ROTATE_RESTIC=true ;;
      --encryption)
        log_warn "The --encryption flag is no longer supported."
        log_warn "CONFIG_ENCRYPTION_KEY was removed; secrets are now stored in a SecretsBackend."
        ;;
      --dry-run) DRY_RUN=true ;;
      --force) FORCE=true ;;
      --help|-h)
        echo "Usage: $0 [options]"
        echo ""
        echo "Options:"
        echo "  --all           Rotate all bootstrap secrets"
        echo "  --jwt           Rotate JWT_SECRET only"
        echo "  --db            Rotate POSTGRES_PASSWORD only"
        echo "  --redis         Rotate REDIS_PASSWORD only"
        echo "  --api-key-hash  Rotate API_KEY_HASH_SECRET only"
        echo "  --restic        Rotate RESTIC_PASSWORD only"
        echo "  --dry-run       Show what would be done without making changes"
        echo "  --force         Skip confirmations"
        echo "  --help          Show this help"
        exit 0
        ;;
      *)
        log_error "Unknown argument: $arg"
        exit 1
        ;;
    esac
  done
fi

# =============================================================================
# Utility functions
# =============================================================================

generate_jwt_secret() {
  openssl rand -base64 48
}

generate_db_password() {
  openssl rand -base64 32 | tr -d '=+/' | cut -c1-32
}

generate_redis_password() {
  openssl rand -base64 32 | tr -d '=+/' | cut -c1-32
}

generate_api_key_hash_secret() {
  openssl rand -base64 48
}

generate_restic_password() {
  openssl rand -base64 48
}

backup_secrets() {
  local backup_dir="$PROJECT_ROOT/.secrets.backups"
  local timestamp
  timestamp=$(date +%Y%m%d_%H%M%S)
  local backup_subdir="$backup_dir/$timestamp"

  if [[ "$DRY_RUN" == true ]]; then
    log_info "Would create backup directory: $backup_subdir"
    echo "$backup_subdir"
    return
  fi

  mkdir -p "$backup_subdir"
  chmod 700 "$backup_dir"
  chmod 700 "$backup_subdir"

  if [[ -d "$SECRETS_DIR" ]]; then
    cp -r "$SECRETS_DIR/." "$backup_subdir/"
    find "$backup_subdir" -type f -exec chmod 600 {} \;
  fi

  log_success "Backup created: $backup_subdir"
  echo "$backup_subdir"
}

read_secret_file() {
  local name="$1"
  local file="$SECRETS_DIR/$name"
  if [[ -f "$file" ]]; then
    cat "$file"
  else
    echo ""
  fi
}

write_secret_file() {
  local name="$1"
  local value="$2"
  local file="$SECRETS_DIR/$name"

  if [[ "$DRY_RUN" == true ]]; then
    log_info "Would update secret file: $file"
    return
  fi

  mkdir -p "$SECRETS_DIR"
  printf '%s' "$value" > "$file"
  chmod 600 "$file"
  log_success "Updated $file"
}

confirm() {
  local message="$1"
  if [[ "$FORCE" == true ]]; then
    return 0
  fi
  read -rp "$message [y/N] " response
  [[ "$response" == "y" || "$response" == "Y" ]]
}

# Platform-secret backend helpers
backend_name() {
  echo "$1" | tr '[:upper:]_' '[:lower:]-'
}

put_openbao_kv() {
  local key="$1"
  local value="$2"
  local name
  name=$(backend_name "$key")

  if [[ -z "${VAULT_ADDR:-}" ]] || ! command -v bao &> /dev/null; then
    return 1
  fi

  bao kv put "secret/orchestrator/platform/${name}" "value=${value}" >/dev/null 2>&1
}

put_infisical_kv() {
  local key="$1"
  local value="$2"
  local name
  name=$(backend_name "$key")

  if [[ -z "${INFISICAL_TOKEN:-}" || -z "${INFISICAL_PROJECT_ID:-}" ]]; then
    return 1
  fi

  local payload
  payload=$(jq -n \
    --arg wid "$INFISICAL_PROJECT_ID" \
    --arg env "${INFISICAL_ENVIRONMENT:-prod}" \
    --arg name "$name" \
    --arg value "$value" \
    '{workspaceId:$wid,environment:$env,secretPath:"/",secretName:$name,secretValue:$value}')

  curl -fsS -H "Authorization: Bearer ${INFISICAL_TOKEN}" \
    -H "Content-Type: application/json" \
    -X POST \
    --data "$payload" \
    "${INFISICAL_API_URL:-https://app.infisical.com}/api/v3/secrets/raw" >/dev/null 2>&1
}

put_bws_secret() {
  local key="$1"
  local value="$2"
  local name
  name=$(backend_name "$key")

  if [[ -z "${BWS_ACCESS_TOKEN:-}" ]]; then
    return 1
  fi

  local project_ids_json payload
  project_ids_json=$(jq -n --arg p "${BWS_PROJECT_ID:-}" 'if $p == "" then [] else [$p] end')
  payload=$(jq -n \
    --arg key "$name" \
    --arg value "$value" \
    --arg note "homelab-orchestrator bootstrap" \
    --argjson projectIds "$project_ids_json" \
    --arg orgId "${BWS_ORGANIZATION_ID:-}" \
    '{key:$key,value:$value,note:$note,projectIds:$projectIds,organizationId:$orgId}')

  curl -fsS -H "Authorization: Bearer ${BWS_ACCESS_TOKEN}" \
    -H "Content-Type: application/json" \
    -X POST \
    --data "$payload" \
    "${BWS_API_URL:-https://api.bitwarden.com}/api/v1/secrets" >/dev/null 2>&1
}

store_backend_secret() {
  local key="$1"
  local value="$2"
  local backend="${SECRETS_BACKEND:-openbao}"

  case "$backend" in
    infisical) put_infisical_kv "$key" "$value" ;;
    bitwarden) put_bws_secret "$key" "$value" ;;
    *)         put_openbao_kv "$key" "$value" ;;
  esac
}

update_postgres_password() {
  local new_password="$1"

  if [[ "$DRY_RUN" == true ]]; then
    log_info "Would update PostgreSQL password inside container"
    return
  fi

  if ! command -v podman &> /dev/null; then
    log_warn "podman not found. Skipping automatic PostgreSQL update."
    return 1
  fi

  if ! podman ps --format '{{.Names}}' | grep -q '^homelab-db$'; then
    log_warn "PostgreSQL container 'homelab-db' not running. Skipping automatic DB update."
    return 1
  fi

  local db_user
  db_user=$(read_secret_file postgres_password || true)
  db_user="${db_user:-orchestrator}"

  log_info "Updating PostgreSQL user 'orchestrator' password..."
  if podman exec -i homelab-db psql -U orchestrator -d homelab_orchestrator \
       -c "ALTER USER orchestrator WITH PASSWORD '${new_password}';" >/dev/null 2>&1; then
    log_success "PostgreSQL password updated inside container"
    return 0
  else
    log_error "Failed to update PostgreSQL password inside container"
    return 1
  fi
}

restart_stack() {
  if [[ "$DRY_RUN" == true ]]; then
    log_info "Would restart podman compose stack"
    return
  fi

  if ! command -v podman &> /dev/null; then
    log_warn "podman not found. Skipping automatic stack restart."
    return 1
  fi

  log_info "Restarting orchestrator stack to pick up new secrets..."
  if podman compose down && podman compose up -d; then
    log_success "Orchestrator stack restarted"
  else
    log_error "Failed to restart orchestrator stack"
    return 1
  fi
}

# =============================================================================
# Interactive mode
# =============================================================================

if [[ "$INTERACTIVE" == true ]]; then
  echo ""
  echo "============================================"
  echo "  Homelab Orchestrator Secret Rotation"
  echo "============================================"
  echo ""
  echo "This script will:"
  echo "  1. Generate new secret values"
  echo "  2. Backup current secret files in secrets/"
  echo "  3. Update secret files in secrets/"
  echo "  4. Optionally update the configured SecretsBackend"
  echo "  5. Optionally update PostgreSQL password"
  echo "  6. Restart the podman compose stack"
  echo ""
  echo "WARNING:"
  echo "  - All existing JWT tokens will become invalid"
  echo "  - PostgreSQL password change requires DB/container restart"
  echo ""

  if ! confirm "Do you want to proceed?"; then
    echo "Aborted."
    exit 0
  fi

  echo ""
  echo "Select secrets to rotate:"
  read -rp "  Rotate JWT_SECRET? [y/N] " r_jwt
  [[ "$r_jwt" == "y" || "$r_jwt" == "Y" ]] && ROTATE_JWT=true

  read -rp "  Rotate POSTGRES_PASSWORD? [y/N] " r_db
  [[ "$r_db" == "y" || "$r_db" == "Y" ]] && ROTATE_DB=true

  read -rp "  Rotate REDIS_PASSWORD? [y/N] " r_redis
  [[ "$r_redis" == "y" || "$r_redis" == "Y" ]] && ROTATE_REDIS=true

  read -rp "  Rotate API_KEY_HASH_SECRET? [y/N] " r_api
  [[ "$r_api" == "y" || "$r_api" == "Y" ]] && ROTATE_API_KEY_HASH=true

  read -rp "  Rotate RESTIC_PASSWORD? [y/N] " r_restic
  [[ "$r_restic" == "y" || "$r_restic" == "Y" ]] && ROTATE_RESTIC=true

  if [[ "$ROTATE_JWT" == false && "$ROTATE_DB" == false && "$ROTATE_REDIS" == false && "$ROTATE_API_KEY_HASH" == false && "$ROTATE_RESTIC" == false ]]; then
    echo "No secrets selected. Exiting."
    exit 0
  fi
fi

# =============================================================================
# Validate environment
# =============================================================================

if [[ "$DRY_RUN" == false ]]; then
  if ! command -v openssl &> /dev/null; then
    log_error "openssl is required but not installed"
    exit 1
  fi
fi

if [[ ! -d "$SECRETS_DIR" ]]; then
  log_warn "Secrets directory not found at $SECRETS_DIR"
  log_warn "A new one will be created."
fi

# =============================================================================
# Generate new secrets
# =============================================================================

echo ""
log_info "Generating new secrets..."

NEW_JWT_SECRET=""
NEW_DB_PASSWORD=""
NEW_REDIS_PASSWORD=""
NEW_API_KEY_HASH_SECRET=""
NEW_RESTIC_PASSWORD=""

if [[ "$ROTATE_JWT" == true ]]; then
  NEW_JWT_SECRET=$(generate_jwt_secret)
  log_success "JWT_SECRET generated"
fi

if [[ "$ROTATE_DB" == true ]]; then
  NEW_DB_PASSWORD=$(generate_db_password)
  log_success "POSTGRES_PASSWORD generated"
fi

if [[ "$ROTATE_REDIS" == true ]]; then
  NEW_REDIS_PASSWORD=$(generate_redis_password)
  log_success "REDIS_PASSWORD generated"
fi

if [[ "$ROTATE_API_KEY_HASH_SECRET" == true ]]; then
  NEW_API_KEY_HASH_SECRET=$(generate_api_key_hash_secret)
  log_success "API_KEY_HASH_SECRET generated"
fi

if [[ "$ROTATE_RESTIC" == true ]]; then
  NEW_RESTIC_PASSWORD=$(generate_restic_password)
  log_success "RESTIC_PASSWORD generated"
fi

# =============================================================================
# Special warnings
# =============================================================================

if [[ "$ROTATE_DB" == true ]]; then
  echo ""
  log_warn "POSTGRES_PASSWORD rotation detected!"
  echo ""
  echo "  This will:"
  echo "    - Update the secrets/postgres_password file"
  echo "    - Optionally update the PostgreSQL user password inside the container"
  echo "    - Require container restart"
  echo ""

  if ! confirm "Continue with database password rotation?"; then
    echo "Aborted."
    exit 0
  fi
fi

# =============================================================================
# Create backups
# =============================================================================

echo ""
log_info "Creating backups..."
BACKUP_DIR=$(backup_secrets)

# =============================================================================
# Update secret files
# =============================================================================

echo ""
log_info "Updating secret files..."

if [[ "$ROTATE_JWT" == true ]]; then
  write_secret_file jwt_secret "$NEW_JWT_SECRET"
fi
if [[ "$ROTATE_DB" == true ]]; then
  write_secret_file postgres_password "$NEW_DB_PASSWORD"
fi
if [[ "$ROTATE_REDIS" == true ]]; then
  write_secret_file redis_password "$NEW_REDIS_PASSWORD"
fi
if [[ "$ROTATE_API_KEY_HASH_SECRET" == true ]]; then
  write_secret_file api_key_hash_secret "$NEW_API_KEY_HASH_SECRET"
fi
if [[ "$ROTATE_RESTIC" == true ]]; then
  write_secret_file restic_password "$NEW_RESTIC_PASSWORD"
fi

# =============================================================================
# Update PostgreSQL (optional)
# =============================================================================

if [[ "$ROTATE_DB" == true && "$DRY_RUN" == false ]]; then
  echo ""
  log_info "PostgreSQL password update"
  read -rp "  Update the database user password inside the container now? [y/N] " update_pg
  if [[ "$update_pg" == "y" || "$update_pg" == "Y" ]]; then
    update_postgres_password "$NEW_DB_PASSWORD"
  else
    log_warn "Skipping PostgreSQL update. Remember to update manually:"
    echo "  podman exec -i homelab-db psql -U orchestrator -d homelab_orchestrator -c \"ALTER USER orchestrator WITH PASSWORD '...';\""
  fi
fi

# =============================================================================
update_backend_secrets() {
  local backend="${SECRETS_BACKEND:-openbao}"
  echo "  Backend: $backend"

  if [[ "$ROTATE_JWT" == true ]]; then
    if store_backend_secret jwt_secret "$NEW_JWT_SECRET"; then
      log_success "JWT_SECRET stored in backend"
    else
      log_warn "Failed to store JWT_SECRET in backend"
    fi
  fi

  if [[ "$ROTATE_DB" == true ]]; then
    if store_backend_secret postgres_password "$NEW_DB_PASSWORD"; then
      log_success "POSTGRES_PASSWORD stored in backend"
    else
      log_warn "Failed to store POSTGRES_PASSWORD in backend"
    fi
  fi

  if [[ "$ROTATE_REDIS" == true ]]; then
    if store_backend_secret redis_password "$NEW_REDIS_PASSWORD"; then
      log_success "REDIS_PASSWORD stored in backend"
    else
      log_warn "Failed to store REDIS_PASSWORD in backend"
    fi
  fi

  if [[ "$ROTATE_API_KEY_HASH_SECRET" == true ]]; then
    if store_backend_secret api_key_hash_secret "$NEW_API_KEY_HASH_SECRET"; then
      log_success "API_KEY_HASH_SECRET stored in backend"
    else
      log_warn "Failed to store API_KEY_HASH_SECRET in backend"
    fi
  fi

  if [[ "$ROTATE_RESTIC" == true ]]; then
    if store_backend_secret restic_password "$NEW_RESTIC_PASSWORD"; then
      log_success "RESTIC_PASSWORD stored in backend"
    else
      log_warn "Failed to store RESTIC_PASSWORD in backend"
    fi
  fi
}

# =============================================================================
# Update configured SecretsBackend (optional)
# =============================================================================

if [[ "$DRY_RUN" == false ]]; then
  echo ""
  log_info "SecretsBackend update"
  update_backend_secrets
fi

# =============================================================================
# Restart stack
# =============================================================================

if [[ "$DRY_RUN" == false ]]; then
  echo ""
  read -rp "Restart the orchestrator stack now? [y/N] " restart_now
  if [[ "$restart_now" == "y" || "$restart_now" == "Y" ]]; then
    restart_stack
  else
    log_warn "Stack not restarted. New secrets will be picked up on the next restart."
  fi
fi

# =============================================================================
# Summary
# =============================================================================

echo ""
echo "============================================"
echo "  Secret Rotation Complete"
echo "============================================"
echo ""

if [[ "$DRY_RUN" == true ]]; then
  echo "  (DRY RUN — no changes were made)"
  echo ""
fi

[[ "$ROTATE_JWT" == true ]] && log_success "JWT_SECRET: rotated"
[[ "$ROTATE_DB" == true ]] && log_success "POSTGRES_PASSWORD: rotated"
[[ "$ROTATE_REDIS" == true ]] && log_success "REDIS_PASSWORD: rotated"
[[ "$ROTATE_API_KEY_HASH_SECRET" == true ]] && log_success "API_KEY_HASH_SECRET: rotated"
[[ "$ROTATE_RESTIC" == true ]] && log_success "RESTIC_PASSWORD: rotated"

echo ""
log_info "Backup location: $BACKUP_DIR"
log_info "Next steps:"
echo "  1. Review the updated secret files in $SECRETS_DIR"
echo "  2. Verify the orchestrator stack is healthy"
echo "  3. (Optional) Delete old backup after verification"
echo ""
echo "============================================"
