#!/bin/bash
# =============================================================================
# Homelab Orchestrator — Remote Secret Rotation (VM)
# =============================================================================
# Rotates secrets on the running orchestrator VM via SSH.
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
#   --all         Rotate all secrets
#   --jwt         Rotate JWT_SECRET only
#   --encryption  Rotate CONFIG_ENCRYPTION_KEY only
#   --db          Rotate POSTGRES_PASSWORD only
#   --dry-run     Show what would be done without making changes
#   --force       Skip confirmations
# =============================================================================

set -euo pipefail

# Prevent sensitive commands from appearing in shell history
set +o history
HISTCONTROL=ignoreboth
HISTSIZE=0

# Ensure created files are readable only by owner
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# VM Configuration (override with env vars if needed)
VM_USER="${VM_USER:-deploy}"
VM_IP="${VM_IP:-192.168.100.100}"
VM_BASTION="${VM_BASTION:-root@192.168.1.156}"
VM_ORCH_DIR="${VM_ORCH_DIR:-/opt/orchestrator}"
VM_SSH_KEY="${VM_SSH_KEY:-$HOME/.ssh/terraform-deploy}"
VM_BASTION_KEY="${VM_BASTION_KEY:-$HOME/.ssh/homeserver}"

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
ROTATE_ENCRYPTION=false
ROTATE_DB=false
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
        echo "Rotates secrets on the orchestrator VM ($VM_IP)"
        echo ""
        echo "Options:"
        echo "  --all         Rotate all secrets"
        echo "  --jwt         Rotate JWT_SECRET only"
        echo "  --encryption  Rotate CONFIG_ENCRYPTION_KEY only"
        echo "  --db          Rotate POSTGRES_PASSWORD only"
        echo "  --dry-run     Show what would be done without making changes"
        echo "  --force       Skip confirmations"
        echo ""
        echo "Environment overrides:"
        echo "  VM_USER        SSH user (default: deploy)"
        echo "  VM_IP          VM IP address (default: 192.168.100.100)"
        echo "  VM_BASTION     Bastion/jump host (default: root@192.168.1.156)"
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
  echo "  2. Backup current .env"
  echo "  3. Generate new secrets (NOT displayed)"
  echo "  4. Update .env on VM via secure temp file"
  echo "  5. Update PostgreSQL password (if selected)"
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

# Check if .env exists on VM
if ! ssh_vm "test -f $VM_ORCH_DIR/.env" >/dev/null 2>&1; then
  log_error ".env not found on VM at $VM_ORCH_DIR/.env"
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

# Write a shell script to the temp file that will be executed on the VM
cat > "$SECURE_TMP" << 'OUTER_EOF'
#!/bin/bash
set -euo pipefail
umask 077

ENV_FILE="$1"
ROTATE_JWT="$2"
ROTATE_ENC="$3"
ROTATE_DB="$4"
DRY_RUN="$5"

# Generate new secrets
if [[ "$ROTATE_JWT" == "true" ]]; then
  JWT_SECRET=$(openssl rand -base64 48)
  export JWT_SECRET
fi

if [[ "$ROTATE_ENC" == "true" ]]; then
  ENC_KEY=$(openssl rand -base64 48)
  export ENC_KEY
fi

if [[ "$ROTATE_DB" == "true" ]]; then
  DB_PASS=$(openssl rand -base64 32 | tr -d '=+/' | cut -c1-32)
  export DB_PASS
fi

# Update .env file
if [[ "$DRY_RUN" != "true" ]]; then
  if [[ "$ROTATE_JWT" == "true" ]]; then
    sed -i "s|^JWT_SECRET=.*|JWT_SECRET=${JWT_SECRET}|" "$ENV_FILE"
  fi
  if [[ "$ROTATE_ENC" == "true" ]]; then
    sed -i "s|^CONFIG_ENCRYPTION_KEY=.*|CONFIG_ENCRYPTION_KEY=${ENC_KEY}|" "$ENV_FILE"
  fi
  if [[ "$ROTATE_DB" == "true" ]]; then
    sed -i "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=${DB_PASS}|" "$ENV_FILE"
  fi
fi

# Update PostgreSQL password inside container
if [[ "$ROTATE_DB" == "true" && "$DRY_RUN" != "true" ]]; then
  if podman ps --format '{{.Names}}' | grep -q '^homelab-db$'; then
    DB_USER=$(grep '^POSTGRES_USER=' "$ENV_FILE" | cut -d'=' -f2 || echo "orchestrator")
    DB_NAME=$(grep '^POSTGRES_DB=' "$ENV_FILE" | cut -d'=' -f2 || echo "homelab_orchestrator")
    echo "ALTER USER ${DB_USER} WITH PASSWORD '${DB_PASS}';" | podman exec -i homelab-db psql -U "$DB_USER" -d "$DB_NAME" >/dev/null 2>&1
    echo "DB_UPDATED=true"
  else
    echo "DB_UPDATED=false"
  fi
else
  echo "DB_UPDATED=skipped"
fi

# Unset sensitive vars
unset JWT_SECRET ENC_KEY DB_PASS
OUTER_EOF

# =============================================================================
# Backup .env on VM
# =============================================================================

echo ""
log_info "Creating backup on VM..."

BACKUP_TIMESTAMP=$(date +%Y%m%d_%H%M%S)
BACKUP_PATH="$VM_ORCH_DIR/.env.backups/$BACKUP_TIMESTAMP"

if [[ "$DRY_RUN" == true ]]; then
  log_info "Would create backup: $BACKUP_PATH"
else
  ssh_vm "mkdir -p $BACKUP_PATH && cp $VM_ORCH_DIR/.env $BACKUP_PATH/.env && chmod 600 $BACKUP_PATH/.env" >/dev/null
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
  log_info "Would rotate: JWT=$ROTATE_JWT, ENC=$ROTATE_ENCRYPTION, DB=$ROTATE_DB"
else
  # Copy script to VM via SSH (avoids SCP proxy issues)
  ssh_vm "cat > $VM_TMP_SCRIPT" < "$SECURE_TMP"

  ssh_vm "chmod 700 $VM_TMP_SCRIPT" >/dev/null

  # Execute script on VM — pass only booleans, never secret values
  DB_UPDATE_RESULT=$(ssh_vm "bash $VM_TMP_SCRIPT $VM_ORCH_DIR/.env $ROTATE_JWT $ROTATE_ENCRYPTION $ROTATE_DB false" 2>/dev/null || echo "DB_UPDATED=error")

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
    log_warn "Restart command returned non-zero, checking status..."
    ssh_vm "cd $VM_ORCH_DIR && podman compose ps"
  fi
fi

# =============================================================================
# Verify health
# =============================================================================

if [[ "$DRY_RUN" == false ]]; then
  echo ""
  log_info "Waiting for services to come back..."
  sleep 5

  for i in {1..30}; do
    if ssh_vm "curl -sf http://localhost:8080/health >/dev/null 2>&1" >/dev/null 2>&1; then
      log_success "Orchestrator is healthy!"
      break
    fi
    if [[ "$i" -eq 30 ]]; then
      log_warn "Orchestrator not responding after 30 attempts"
      log_info "Check logs: ssh $VM_USER@$VM_IP 'cd $VM_ORCH_DIR && podman compose logs'"
    fi
    echo -n "."
    sleep 2
  done
fi

# =============================================================================
# Summary
# =============================================================================

echo ""
echo "============================================"
echo "  Remote Secret Rotation Complete"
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
  echo "    Action: Verify DB connectivity"
fi

echo ""
log_info "Backup on VM: $BACKUP_PATH"
log_info "Next steps:"
echo "  1. Verify orchestrator UI is accessible"
echo "  2. Test login with a user account"
echo "  3. Check that jobs/provisioning still works"
echo "  4. (Optional) Delete old backup after verification"
echo ""
echo "============================================"
