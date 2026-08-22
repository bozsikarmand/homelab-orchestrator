#!/bin/bash
# =============================================================================
# Homelab Orchestrator — Remote Secret Rotation (VM)
# =============================================================================
# Rotates Docker secret files on the running orchestrator VM via SSH.
# SECURITY: No sensitive values are ever printed to terminal or logged.
#
# Prerequisites:
#   - SSH access to orchestrator VM (via bastion/jump host)
#   - VM has openssl, podman, and psql available
#
# Usage:
#   ./scripts/rotate-secrets-remote.sh [options]
#
# Options:
#   --all           Rotate all bootstrap secrets
#   --jwt           Rotate JWT_SECRET only
#   --db            Rotate POSTGRES_PASSWORD only
#   --redis         Rotate REDIS_PASSWORD only
#   --api-key-hash  Rotate API_KEY_HASH_SECRET only
#   --restic        Rotate RESTIC_PASSWORD only
#   --dry-run       Show what would be done without making changes
#   --force         Skip confirmations
# =============================================================================

set -euo pipefail

# Prevent sensitive commands from appearing in shell history
set +o history
HISTCONTROL=ignoreboth
HISTSIZE=0

# Ensure created files are readable only by owner
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC2034
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# VM Configuration (override with env vars if needed)
VM_USER="${VM_USER:-deploy}"
VM_IP="${VM_IP:-192.168.100.100}"
VM_BASTION="${VM_BASTION:-root@192.168.1.156}"
VM_ORCH_DIR="${VM_ORCH_DIR:-/opt/orchestrator}"
VM_SSH_KEY="${VM_SSH_KEY:-$HOME/.ssh/terraform-deploy}"
VM_BASTION_KEY="${VM_BASTION_KEY:-$HOME/.ssh/homeserver}"
VM_SECRETS_DIR="$VM_ORCH_DIR/secrets"

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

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
        log_warn "CONFIG_ENCRYPTION_KEY was removed; secrets are now stored in Docker secrets and a SecretsBackend."
        ;;
      --dry-run) DRY_RUN=true ;;
      --force) FORCE=true ;;
      --help|-h)
        echo "Usage: $0 [options]"
        echo ""
        echo "Rotates Docker secret files on the orchestrator VM ($VM_IP)"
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
        echo ""
        echo "Environment overrides:"
        echo "  VM_USER        SSH user (default: deploy)"
        echo "  VM_IP          VM IP address (default: 192.168.100.100)"
        echo "  VM_BASTION     Bastion/jump host (default: root@192.168.1.156)"
        echo "  VM_ORCH_DIR    Orchestrator directory on VM (default: /opt/orchestrator)"
        echo "  VM_SSH_KEY     SSH key for VM (default: ~/.ssh/terraform-deploy)"
        echo "  VM_BASTION_KEY SSH key for bastion (default: ~/.ssh/homeserver)"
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
# Secure temp file helpers
# =============================================================================

SECURE_TMP=""
VM_TMP_SCRIPT=""

cleanup() {
  if [[ -n "$SECURE_TMP" && -f "$SECURE_TMP" ]]; then
    shred -u "$SECURE_TMP" 2>/dev/null || rm -f "$SECURE_TMP"
  fi
  if [[ -n "$VM_TMP_SCRIPT" ]]; then
    ssh_vm "rm -f $VM_TMP_SCRIPT" 2>/dev/null || true
  fi
}
trap cleanup EXIT

# =============================================================================
# SSH helpers
# =============================================================================

SSH_OPTS="-o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=/dev/null -o ConnectTimeout=10"

ssh_vm() {
  ssh $SSH_OPTS -i "$VM_SSH_KEY" \
    -o ProxyCommand="ssh $SSH_OPTS -i '$VM_BASTION_KEY' -W %h:%p '$VM_BASTION'" \
    "$VM_USER@$VM_IP" "$@"
}

# =============================================================================
# Interactive mode
# =============================================================================

if [[ "$INTERACTIVE" == true ]]; then
  echo ""
  echo "============================================"
  echo "  Remote Secret Rotation"
  echo "  Target: $VM_USER@$VM_IP (via $VM_BASTION)"
  echo "============================================"
  echo ""
  echo "This will:"
  echo "  1. Connect to VM via SSH"
  echo "  2. Backup current secrets/ directory"
  echo "  3. Generate new secrets (NOT displayed)"
  echo "  4. Update secret files in secrets/"
  echo "  5. Optionally update PostgreSQL password"
  echo "  6. Restart podman compose stack"
  echo ""
  echo "WARNING: All existing JWT tokens will become invalid!"
  echo ""

  if ! [[ "$FORCE" == true ]]; then
    read -rp "Do you want to proceed? [y/N] " confirm
    [[ "$confirm" == "y" || "$confirm" == "Y" ]] || { echo "Aborted."; exit 0; }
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
# Validate connectivity
# =============================================================================

echo ""
log_info "Checking SSH connectivity to $VM_IP..."

if ! ssh_vm "echo 'SSH_OK'" >/dev/null 2>&1; then
  log_error "Cannot connect to $VM_USER@$VM_IP via $VM_BASTION"
  log_info "Check:"
  echo "  - VM is running"
  echo "  - SSH keys are correct"
  echo "  - Bastion ($VM_BASTION) is reachable"
  exit 1
fi

log_success "SSH connection OK"

# Check if secrets directory exists on VM
if ! ssh_vm "test -d $VM_SECRETS_DIR" >/dev/null 2>&1; then
  log_error "Secrets directory not found on VM at $VM_SECRETS_DIR"
  exit 1
fi

# =============================================================================
# Generate secrets locally into secure temp file
# Secrets are NEVER echoed to terminal
# =============================================================================

echo ""
log_info "Generating new secrets..."

SECURE_TMP=$(mktemp)
chmod 600 "$SECURE_TMP"

# Write a shell script to the temp file that will be executed on the VM.
# Only booleans are passed as arguments; secrets are generated inside the VM.
cat > "$SECURE_TMP" << 'OUTER_EOF'
#!/bin/bash
set -euo pipefail
umask 077

SECRETS_DIR="$1"
ROTATE_JWT="$2"
ROTATE_DB="$3"
ROTATE_REDIS="$4"
ROTATE_API_KEY_HASH="$5"
ROTATE_RESTIC="$6"
DRY_RUN="$7"

# Generate new secrets inside the VM so they never leave over SSH.
if [[ "$ROTATE_JWT" == "true" ]]; then
  JWT_SECRET=$(openssl rand -base64 48)
fi
if [[ "$ROTATE_DB" == "true" ]]; then
  DB_PASS=$(openssl rand -base64 32 | tr -d '=+/' | cut -c1-32)
fi
if [[ "$ROTATE_REDIS" == "true" ]]; then
  REDIS_PASS=$(openssl rand -base64 32 | tr -d '=+/' | cut -c1-32)
fi
if [[ "$ROTATE_API_KEY_HASH" == "true" ]]; then
  API_KEY_HASH_SECRET=$(openssl rand -base64 48)
fi
if [[ "$ROTATE_RESTIC" == "true" ]]; then
  RESTIC_PASS=$(openssl rand -base64 48)
fi

# Update secret files
if [[ "$DRY_RUN" != "true" ]]; then
  [[ "$ROTATE_JWT" == "true" ]] && printf '%s' "$JWT_SECRET" > "$SECRETS_DIR/jwt_secret"
  [[ "$ROTATE_DB" == "true" ]] && printf '%s' "$DB_PASS" > "$SECRETS_DIR/postgres_password"
  [[ "$ROTATE_REDIS" == "true" ]] && printf '%s' "$REDIS_PASS" > "$SECRETS_DIR/redis_password"
  [[ "$ROTATE_API_KEY_HASH" == "true" ]] && printf '%s' "$API_KEY_HASH_SECRET" > "$SECRETS_DIR/api_key_hash_secret"
  [[ "$ROTATE_RESTIC" == "true" ]] && printf '%s' "$RESTIC_PASS" > "$SECRETS_DIR/restic_password"
  chmod 600 "$SECRETS_DIR"/*_secret "$SECRETS_DIR"/*_password 2>/dev/null || true
fi

# Update PostgreSQL password inside container
if [[ "$ROTATE_DB" == "true" && "$DRY_RUN" != "true" ]]; then
  if podman ps --format '{{.Names}}' | grep -q '^homelab-db$'; then
    if podman exec -i homelab-db psql -U orchestrator -d homelab_orchestrator \
         -c "ALTER USER orchestrator WITH PASSWORD '${DB_PASS}';" >/dev/null 2>&1; then
      echo "DB_UPDATED=true"
    else
      echo "DB_UPDATED=error"
    fi
  else
    echo "DB_UPDATED=false"
  fi
else
  echo "DB_UPDATED=skipped"
fi

# Unset sensitive vars
unset JWT_SECRET DB_PASS REDIS_PASS API_KEY_HASH_SECRET RESTIC_PASS
OUTER_EOF

# =============================================================================
# Backup secrets on VM
# =============================================================================

echo ""
log_info "Creating backup on VM..."

BACKUP_TIMESTAMP=$(date +%Y%m%d_%H%M%S)
BACKUP_PATH="$VM_ORCH_DIR/.secrets.backups/$BACKUP_TIMESTAMP"

if [[ "$DRY_RUN" == true ]]; then
  log_info "Would create backup: $BACKUP_PATH"
else
  ssh_vm "mkdir -p $BACKUP_PATH && cp -r $VM_SECRETS_DIR/. $BACKUP_PATH/ && find $BACKUP_PATH -type f -exec chmod 600 {} \\;" >/dev/null
  log_success "Backup created: $BACKUP_PATH"
fi

# =============================================================================
# Copy secure script to VM and execute it
# =============================================================================

echo ""
log_info "Updating secrets on VM..."

VM_TMP_SCRIPT="/tmp/rotate-secrets-$(date +%s).sh"

if [[ "$DRY_RUN" == true ]]; then
  log_info "Would copy update script to VM and execute"
  log_info "Would rotate: JWT=$ROTATE_JWT, DB=$ROTATE_DB, REDIS=$ROTATE_REDIS, API_KEY_HASH=$ROTATE_API_KEY_HASH, RESTIC=$ROTATE_RESTIC"
else
  # Copy script to VM via SSH (avoids SCP proxy issues)
  ssh_vm "cat > $VM_TMP_SCRIPT" < "$SECURE_TMP"

  ssh_vm "chmod 700 $VM_TMP_SCRIPT" >/dev/null

  # Execute script on the VM — pass only booleans and paths, never secret values
  DB_UPDATE_RESULT=$(ssh_vm "bash $VM_TMP_SCRIPT $VM_SECRETS_DIR $ROTATE_JWT $ROTATE_DB $ROTATE_REDIS $ROTATE_API_KEY_HASH $ROTATE_RESTIC false" 2>/dev/null || echo "DB_UPDATED=error")

  if echo "$DB_UPDATE_RESULT" | grep -q "DB_UPDATED=true"; then
    log_success "PostgreSQL password updated inside container"
  elif echo "$DB_UPDATE_RESULT" | grep -q "DB_UPDATED=false"; then
    log_warn "PostgreSQL container not running, DB password not updated"
  elif echo "$DB_UPDATE_RESULT" | grep -q "DB_UPDATED=error"; then
    log_warn "Error updating PostgreSQL password"
  fi

  # Remove script from VM
  ssh_vm "shred -u $VM_TMP_SCRIPT 2>/dev/null || rm -f $VM_TMP_SCRIPT" >/dev/null 2>&1 || true
  VM_TMP_SCRIPT=""
fi

# =============================================================================
# Restart podman compose
# =============================================================================

echo ""
log_info "Restarting orchestrator stack..."

if [[ "$DRY_RUN" == true ]]; then
  log_info "Would run: podman compose restart"
else
  if ssh_vm "cd $VM_ORCH_DIR && podman compose down && podman compose up -d" >/dev/null 2>&1; then
    log_success "Orchestrator stack recreated with new secrets"
  else
    log_error "Failed to restart orchestrator stack"
    exit 1
  fi
fi

# =============================================================================
# Summary
# =============================================================================

echo ""
echo "============================================"
echo "  Remote Secret Rotation Complete"
echo ""

if [[ "$DRY_RUN" == true ]]; then
  echo "  (DRY RUN — no changes were made)"
  echo ""
fi

[[ "$ROTATE_JWT" == true ]] && echo "  JWT_SECRET: rotated"
[[ "$ROTATE_DB" == true ]] && echo "  POSTGRES_PASSWORD: rotated"
[[ "$ROTATE_REDIS" == true ]] && echo "  REDIS_PASSWORD: rotated"
[[ "$ROTATE_API_KEY_HASH" == true ]] && echo "  API_KEY_HASH_SECRET: rotated"
[[ "$ROTATE_RESTIC" == true ]] && echo "  RESTIC_PASSWORD: rotated"

echo ""
echo "  Backup: $BACKUP_PATH"
echo "  Target: $VM_USER@$VM_IP"
echo ""
echo "============================================"
