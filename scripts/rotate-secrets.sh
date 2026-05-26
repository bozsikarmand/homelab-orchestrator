#!/bin/bash
set -euo pipefail

# =============================================================================
# Homelab Orchestrator — Secret Rotation Script
# =============================================================================
# Safely rotates secrets and updates all dependent systems.
#
# WARNING: This script modifies .env files and optionally updates
#          PostgreSQL + OpenBao. Run with care.
#
# Usage:
#   ./scripts/rotate-secrets.sh [options]
#
# Options:
#   --all         Rotate all secrets (JWT, encryption key, DB password)
#   --jwt         Rotate JWT_SECRET only
#   --encryption  Rotate CONFIG_ENCRYPTION_KEY only
#   --db          Rotate POSTGRES_PASSWORD only
#   --dry-run     Show what would be done without making changes
#   --force       Skip confirmations (use with caution)
# =============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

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
ROTATE_ENCRYPTION=false
ROTATE_DB=false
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
        ROTATE_ENCRYPTION=true
        ROTATE_DB=true
        ;;
      --jwt) ROTATE_JWT=true ;;
      --encryption) ROTATE_ENCRYPTION=true ;;
      --db) ROTATE_DB=true ;;
      --dry-run) DRY_RUN=true ;;
      --force) FORCE=true ;;
      --help|-h)
        echo "Usage: $0 [options]"
        echo ""
        echo "Options:"
        echo "  --all         Rotate all secrets"
        echo "  --jwt         Rotate JWT_SECRET only"
        echo "  --encryption  Rotate CONFIG_ENCRYPTION_KEY only"
        echo "  --db          Rotate POSTGRES_PASSWORD only"
        echo "  --dry-run     Show what would be done without making changes"
        echo "  --force       Skip confirmations"
        echo "  --help        Show this help"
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

generate_encryption_key() {
  openssl rand -base64 48
}

generate_db_password() {
  openssl rand -base64 32 | tr -d '=+/' | cut -c1-32
}

backup_env_files() {
  local backup_dir="$PROJECT_ROOT/.env.backups"
  local timestamp
  timestamp=$(date +%Y%m%d_%H%M%S)
  local backup_subdir="$backup_dir/$timestamp"

  if [[ "$DRY_RUN" == true ]]; then
    log_info "Would create backup directory: $backup_subdir"
    return
  fi

  mkdir -p "$backup_subdir"
  chmod 700 "$backup_dir"
  chmod 700 "$backup_subdir"

  if [[ -f "$PROJECT_ROOT/.env" ]]; then
    cp "$PROJECT_ROOT/.env" "$backup_subdir/.env"
    chmod 600 "$backup_subdir/.env"
  fi

  if [[ -f "$PROJECT_ROOT/apps/api/.env" ]]; then
    cp "$PROJECT_ROOT/apps/api/.env" "$backup_subdir/apps-api.env"
    chmod 600 "$backup_subdir/apps-api.env"
  fi

  log_success "Backup created: $backup_subdir"
  echo "$backup_subdir"
}

read_env_value() {
  local file="$1"
  local key="$2"
  if [[ -f "$file" ]]; then
    grep "^${key}=" "$file" 2>/dev/null | cut -d'=' -f2- | sed 's/^"//;s/"$//' | head -1
  else
    echo ""
  fi
}

update_env_value() {
  local file="$1"
  local key="$2"
  local value="$3"

  if [[ "$DRY_RUN" == true ]]; then
    log_info "Would update $key in $(basename "$file")"
    return
  fi

  if grep -q "^${key}=" "$file" 2>/dev/null; then
    # Update existing line
    sed -i "s|^${key}=.*|${key}=${value}|" "$file"
  else
    # Add new line
    echo "${key}=${value}" >> "$file"
  fi
}

confirm() {
  local message="$1"
  if [[ "$FORCE" == true ]]; then
    return 0
  fi
  read -rp "$message [y/N] " response
  [[ "$response" == "y" || "$response" == "Y" ]]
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
  echo "  2. Backup current .env files"
  echo "  3. Update .env files with new values"
  echo "  4. Optionally update PostgreSQL password"
  echo "  5. Optionally update OpenBao KV store"
  echo ""
  echo "WARNING:"
  echo "  - All existing JWT tokens will become invalid"
  echo "  - CONFIG_ENCRYPTION_KEY rotation affects restic backups"
  echo "  - PostgreSQL password change requires DB restart"
  echo ""

  if ! confirm "Do you want to proceed?"; then
    echo "Aborted."
    exit 0
  fi

  echo ""
  echo "Select secrets to rotate:"
  read -rp "  Rotate JWT_SECRET? [y/N] " r_jwt
  [[ "$r_jwt" == "y" || "$r_jwt" == "Y" ]] && ROTATE_JWT=true

  read -rp "  Rotate CONFIG_ENCRYPTION_KEY? [y/N] " r_enc
  [[ "$r_enc" == "y" || "$r_enc" == "Y" ]] && ROTATE_ENCRYPTION=true

  read -rp "  Rotate POSTGRES_PASSWORD? [y/N] " r_db
  [[ "$r_db" == "y" || "$r_db" == "Y" ]] && ROTATE_DB=true

  if [[ "$ROTATE_JWT" == false && "$ROTATE_ENCRYPTION" == false && "$ROTATE_DB" == false ]]; then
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

# Check .env files exist
if [[ ! -f "$PROJECT_ROOT/.env" ]]; then
  log_warn "Root .env not found at $PROJECT_ROOT/.env"
fi

if [[ ! -f "$PROJECT_ROOT/apps/api/.env" ]]; then
  log_warn "API .env not found at $PROJECT_ROOT/apps/api/.env"
fi

# =============================================================================
# Generate new secrets
# =============================================================================

echo ""
log_info "Generating new secrets..."

NEW_JWT_SECRET=""
NEW_ENCRYPTION_KEY=""
NEW_DB_PASSWORD=""

if [[ "$ROTATE_JWT" == true ]]; then
  NEW_JWT_SECRET=$(generate_jwt_secret)
  log_success "JWT_SECRET generated"
fi

if [[ "$ROTATE_ENCRYPTION" == true ]]; then
  NEW_ENCRYPTION_KEY=$(generate_encryption_key)
  log_success "CONFIG_ENCRYPTION_KEY generated"
fi

if [[ "$ROTATE_DB" == true ]]; then
  NEW_DB_PASSWORD=$(generate_db_password)
  log_success "POSTGRES_PASSWORD generated"
fi

# =============================================================================
# Special warnings
# =============================================================================

if [[ "$ROTATE_ENCRYPTION" == true ]]; then
  echo ""
  log_warn "CONFIG_ENCRYPTION_KEY rotation detected!"
  echo ""
  echo "  This key is used for restic backup encryption."
  echo "  After rotation:"
  echo "    - New backups will use the new key"
  echo "    - OLD BACKUPS CANNOT BE RESTORED without the original key"
  echo ""
  echo "  Options:"
  echo "    1. Keep the old key for backup recovery (recommended)"
  echo "    2. Re-initialize the restic repo (loses old backups)"
  echo ""

  if ! confirm "Do you understand and want to continue?"; then
    echo "Aborted."
    exit 0
  fi
fi

if [[ "$ROTATE_DB" == true ]]; then
  echo ""
  log_warn "POSTGRES_PASSWORD rotation detected!"
  echo ""
  echo "  This will:"
  echo "    - Update the .env files"
  echo "    - Optionally update the PostgreSQL user password"
  echo "    - Require application restart"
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
BACKUP_DIR=$(backup_env_files)

# =============================================================================
# Update .env files
# =============================================================================

echo ""
log_info "Updating .env files..."

# Root .env
if [[ -f "$PROJECT_ROOT/.env" ]]; then
  if [[ "$ROTATE_JWT" == true ]]; then
    update_env_value "$PROJECT_ROOT/.env" "JWT_SECRET" "$NEW_JWT_SECRET"
  fi
  if [[ "$ROTATE_ENCRYPTION" == true ]]; then
    update_env_value "$PROJECT_ROOT/.env" "CONFIG_ENCRYPTION_KEY" "$NEW_ENCRYPTION_KEY"
  fi
  if [[ "$ROTATE_DB" == true ]]; then
    update_env_value "$PROJECT_ROOT/.env" "POSTGRES_PASSWORD" "$NEW_DB_PASSWORD"
  fi
  log_success "Updated $PROJECT_ROOT/.env"
fi

# API .env
if [[ -f "$PROJECT_ROOT/apps/api/.env" ]]; then
  if [[ "$ROTATE_JWT" == true ]]; then
    update_env_value "$PROJECT_ROOT/apps/api/.env" "JWT_SECRET" "$NEW_JWT_SECRET"
  fi
  if [[ "$ROTATE_ENCRYPTION" == true ]]; then
    update_env_value "$PROJECT_ROOT/apps/api/.env" "CONFIG_ENCRYPTION_KEY" "$NEW_ENCRYPTION_KEY"
  fi
  if [[ "$ROTATE_DB" == true ]]; then
    # Update DATABASE_URL with new password
    CURRENT_DB_URL=$(read_env_value "$PROJECT_ROOT/apps/api/.env" "DATABASE_URL")
    if [[ -n "$CURRENT_DB_URL" ]]; then
      # Extract components and rebuild with new password
      # Format: postgresql://user:password@host:port/db
      NEW_DB_URL=$(echo "$CURRENT_DB_URL" | sed -E "s|(:[^@]+@)|:${NEW_DB_PASSWORD}@|")
      update_env_value "$PROJECT_ROOT/apps/api/.env" "DATABASE_URL" "$NEW_DB_URL"
      log_success "Updated DATABASE_URL in API .env"
    fi
  fi
  log_success "Updated $PROJECT_ROOT/apps/api/.env"
fi

# =============================================================================
# Update PostgreSQL (optional)
# =============================================================================

if [[ "$ROTATE_DB" == true && "$DRY_RUN" == false ]]; then
  echo ""
  log_info "PostgreSQL password update"

  # Check if PostgreSQL is running locally
  if command -v psql &> /dev/null && pg_isready -q 2>/dev/null; then
    echo ""
    echo "  PostgreSQL appears to be running locally."
    read -rp "  Update the database user password now? [y/N] " update_pg

    if [[ "$update_pg" == "y" || "$update_pg" == "Y" ]]; then
      # Read current DB user from .env
      DB_USER=$(read_env_value "$PROJECT_ROOT/.env" "POSTGRES_USER")
      DB_USER=${DB_USER:-orchestrator}

      log_info "Updating PostgreSQL user '$DB_USER' password..."

      if psql -U postgres -c "ALTER USER $DB_USER WITH PASSWORD '$NEW_DB_PASSWORD';" 2>/dev/null; then
        log_success "PostgreSQL password updated successfully"
      else
        log_error "Failed to update PostgreSQL password"
        log_info "You may need to run manually:"
        echo "  ALTER USER $DB_USER WITH PASSWORD '...';"
      fi
    else
      log_warn "Skipping PostgreSQL update. Remember to update manually:"
      echo "  ALTER USER orchestrator WITH PASSWORD '...';"
    fi
  else
    log_warn "PostgreSQL not detected locally. Skipping automatic DB update."
    log_info "Update manually with: ALTER USER orchestrator WITH PASSWORD '...';"
  fi
fi

# =============================================================================
# Update OpenBao KV (optional)
# =============================================================================

if [[ "$DRY_RUN" == false ]]; then
  echo ""
  log_info "OpenBao KV update"

  # Check if OpenBao is accessible
  if [[ -n "${VAULT_ADDR:-}" ]] && command -v bao &> /dev/null; then
    echo ""
    echo "  OpenBao CLI detected (VAULT_ADDR=$VAULT_ADDR)"
    read -rp "  Update secrets in OpenBao KV? [y/N] " update_bao

    if [[ "$update_bao" == "y" || "$update_bao" == "Y" ]]; then
      if [[ "$ROTATE_JWT" == true ]]; then
        log_info "Updating JWT_SECRET in OpenBao..."
        if bao kv put secret/orchestrator/jwt-secret value="$NEW_JWT_SECRET" 2>/dev/null; then
          log_success "JWT_SECRET stored in OpenBao"
        else
          log_warn "Failed to store JWT_SECRET in OpenBao"
        fi
      fi

      if [[ "$ROTATE_ENCRYPTION" == true ]]; then
        log_info "Updating CONFIG_ENCRYPTION_KEY in OpenBao..."
        if bao kv put secret/orchestrator/config-encryption-key value="$NEW_ENCRYPTION_KEY" 2>/dev/null; then
          log_success "CONFIG_ENCRYPTION_KEY stored in OpenBao"
        else
          log_warn "Failed to store CONFIG_ENCRYPTION_KEY in OpenBao"
        fi
      fi

      if [[ "$ROTATE_DB" == true ]]; then
        log_info "Updating POSTGRES_PASSWORD in OpenBao..."
        if bao kv put secret/orchestrator/postgres-password value="$NEW_DB_PASSWORD" 2>/dev/null; then
          log_success "POSTGRES_PASSWORD stored in OpenBao"
        else
          log_warn "Failed to store POSTGRES_PASSWORD in OpenBao"
        fi
      fi
    else
      log_warn "Skipping OpenBao update"
    fi
  else
    log_warn "OpenBao CLI not detected. Skipping automatic KV update."
    log_info "If using OpenBao, update manually with:"
    echo "  bao kv put secret/orchestrator/jwt-secret value=..."
    echo "  bao kv put secret/orchestrator/config-encryption-key value=..."
    echo "  bao kv put secret/orchestrator/postgres-password value=..."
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

if [[ "$ROTATE_JWT" == true ]]; then
  log_success "JWT_SECRET: rotated"
  echo "    Impact: All existing JWT tokens are now invalid"
  echo "    Action: Users must log in again"
fi

if [[ "$ROTATE_ENCRYPTION" == true ]]; then
  log_success "CONFIG_ENCRYPTION_KEY: rotated"
  echo "    Impact: New restic backups use new key"
  echo "    Action: Keep old backup key for recovery, or re-init repo"
fi

if [[ "$ROTATE_DB" == true ]]; then
  log_success "POSTGRES_PASSWORD: rotated"
  echo "    Impact: Database password changed"
  echo "    Action: Restart application services"
fi

echo ""
log_info "Backup location: $BACKUP_DIR"
log_info "Next steps:"
echo "  1. Review the updated .env files"
echo "  2. Restart application services"
echo "  3. Verify everything works"
echo "  4. (Optional) Delete old backup after verification"
echo ""
echo "============================================"
