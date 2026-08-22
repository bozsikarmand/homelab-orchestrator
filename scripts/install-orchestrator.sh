#!/bin/bash
#
# Homelab Orchestrator — VM Installation Script
#
# Run this on a fresh OL9/RHEL9 VM to set up the orchestrator.
# Prerequisites: VM with static IP on 192.168.100.x subnet, SSH access.
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/bozsikarmand/homelab-orchestrator/main/scripts/install-orchestrator.sh | bash
#   # OR
#   scp scripts/install-orchestrator.sh deploy@192.168.100.100:/tmp/ && ssh deploy@192.168.100.100 bash /tmp/install-orchestrator.sh
#

set -euo pipefail

echo "============================================"
echo "  Homelab Orchestrator — VM Installation"
echo "============================================"
echo ""

# --- Configuration ---
ORCHESTRATOR_DIR="/opt/orchestrator"
HOMELAB_CORE_DIR="/opt/homelab-core"
REPO_URL="${REPO_URL:-https://github.com/bozsikarmand/homelab-orchestrator.git}"
CORE_REPO_URL="${CORE_REPO_URL:-https://github.com/bozsikarmand/homelab-core.git}"
BRANCH="${BRANCH:-main}"
VM_IP=$(hostname -I | awk '{print $1}')

echo "VM IP: ${VM_IP}"
echo "Repo: ${REPO_URL}"
echo ""

# --- Install dependencies ---
echo "=== Installing dependencies ==="
sudo dnf install -y podman podman-compose git curl jq firewalld
sudo systemctl enable --now firewalld

# Open port 8080 for web UI
sudo firewall-cmd --permanent --add-port=8080/tcp
sudo firewall-cmd --reload
echo "Firewall: port 8080 opened."

# Enable lingering for rootless podman (if running as non-root)
if [ "$(id -u)" -ne 0 ]; then
  sudo loginctl enable-linger "$(whoami)"
fi

# --- Clone repositories ---
echo ""
echo "=== Cloning repositories ==="

if [ -d "$ORCHESTRATOR_DIR" ]; then
  echo "Orchestrator directory exists, pulling latest..."
  cd "$ORCHESTRATOR_DIR" && git pull origin "$BRANCH"
else
  sudo mkdir -p "$ORCHESTRATOR_DIR"
  sudo chown "$(whoami):$(whoami)" "$ORCHESTRATOR_DIR"
  git clone --branch "$BRANCH" "$REPO_URL" "$ORCHESTRATOR_DIR"
fi

if [ -d "$HOMELAB_CORE_DIR" ]; then
  echo "homelab-core directory exists, pulling latest..."
  cd "$HOMELAB_CORE_DIR" && git pull origin main
else
  sudo mkdir -p "$HOMELAB_CORE_DIR"
  sudo chown "$(whoami):$(whoami)" "$HOMELAB_CORE_DIR"
  git clone "$CORE_REPO_URL" "$HOMELAB_CORE_DIR"
fi

cd "$ORCHESTRATOR_DIR"

# --- Generate SSH key for Terraform provisioning ---
echo ""
echo "=== SSH Key Setup ==="

SSH_KEY_PATH="$HOME/.ssh/terraform-deploy"
if [ ! -f "$SSH_KEY_PATH" ]; then
  ssh-keygen -t ed25519 -f "$SSH_KEY_PATH" -N "" -C "orchestrator-deploy@$(hostname)"
  echo "SSH key generated: $SSH_KEY_PATH"
  echo ""
  echo "IMPORTANT: Add this public key to your Proxmox host's authorized_keys:"
  echo ""
  cat "${SSH_KEY_PATH}.pub"
  echo ""
  echo "Run on Proxmox host:"
  echo "  echo '$(cat ${SSH_KEY_PATH}.pub)' >> /root/.ssh/authorized_keys"
  echo ""
else
  echo "SSH key already exists: $SSH_KEY_PATH"
fi

# --- Generate bootstrap secrets and .env file ---
echo ""
echo "=== Environment Configuration ==="

SECRETS_DIR="$ORCHESTRATOR_DIR/secrets"
mkdir -p "$SECRETS_DIR"
chmod 700 "$SECRETS_DIR"

ENV_FILE="$ORCHESTRATOR_DIR/.env"
if [ ! -f "$ENV_FILE" ]; then
  POSTGRES_PASSWORD=$(openssl rand -base64 32 | tr -d '/+=' | head -c 32)
  REDIS_PASSWORD=$(openssl rand -base64 32 | tr -d '/+=' | head -c 32)
  JWT_SECRET=$(openssl rand -base64 48 | tr -d '/+=' | head -c 48)
  API_KEY_HASH_SECRET=$(openssl rand -base64 48 | tr -d '/+=' | head -c 48)
  RESTIC_PASSWORD=$(openssl rand -base64 48 | tr -d '/+=' | head -c 48)

  # Write sensitive values as Docker secrets, NOT into .env.
  printf '%s' "$POSTGRES_PASSWORD" > "$SECRETS_DIR/postgres_password"
  printf '%s' "$REDIS_PASSWORD" > "$SECRETS_DIR/redis_password"
  printf '%s' "$JWT_SECRET" > "$SECRETS_DIR/jwt_secret"
  printf '%s' "$API_KEY_HASH_SECRET" > "$SECRETS_DIR/api_key_hash_secret"
  printf '%s' "$RESTIC_PASSWORD" > "$SECRETS_DIR/restic_password"
  chmod 600 "$SECRETS_DIR"/*

  # .env contains only non-sensitive configuration.
  cat > "$ENV_FILE" << EOF
# Homelab Orchestrator — Auto-generated configuration
# Generated: $(date -Iseconds)
# WARNING: Do NOT add real secrets to this file. They belong in the secrets/
# directory as Docker secrets or in a configured SecretsBackend.

# PostgreSQL
POSTGRES_USER=orchestrator
POSTGRES_HOST=postgres
POSTGRES_PORT=5432
POSTGRES_DB=homelab_orchestrator
DATABASE_SSL_MODE=disable

# Web server
WEB_PORT=8080

# Domain
TRAEFIK_DOMAIN=armands.dev

# Orchestrator API URL (for Traefik HTTP provider callback)
ORCHESTRATOR_API_URL=http://${VM_IP}:8080

# Paths
HOMELAB_CORE_PATH=${HOMELAB_CORE_DIR}
SSH_KEY_PATH=${SSH_KEY_PATH}
EOF

  chmod 640 "$ENV_FILE"
  echo ".env file generated: $ENV_FILE"
  echo "Docker secrets generated in: $SECRETS_DIR"
  echo "  POSTGRES_PASSWORD: (auto-generated)"
  echo "  REDIS_PASSWORD: (auto-generated)"
  echo "  JWT_SECRET: (auto-generated)"
  echo "  API_KEY_HASH_SECRET: (auto-generated)"
  echo "  RESTIC_PASSWORD: (auto-generated)"
else
  echo ".env file already exists, skipping generation."
  echo "Update ORCHESTRATOR_API_URL if needed:"
  echo "  ORCHESTRATOR_API_URL=http://${VM_IP}:8080"
fi

# --- Build and start ---
echo ""
echo "=== Building and Starting Orchestrator ==="

cd "$ORCHESTRATOR_DIR"
podman compose build --no-cache
podman compose up -d

echo ""
echo "Waiting for services to start..."
sleep 10

# Check health
for i in {1..30}; do
  if curl -sf http://localhost:8080/health >/dev/null 2>&1; then
    echo "Orchestrator is running!"
    break
  fi
  if [ "$i" -eq 30 ]; then
    echo "WARNING: Orchestrator not responding after 30 attempts"
    echo "Check: podman compose logs"
    exit 1
  fi
  echo "  Attempt $i/30..."
  sleep 5
done

# --- Auto-start on boot ---
echo ""
echo "=== Configuring Auto-Start ==="

# Create systemd user service for orchestrator
mkdir -p "$HOME/.config/systemd/user"
cat > "$HOME/.config/systemd/user/orchestrator.service" << EOF
[Unit]
Description=Homelab Orchestrator
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
WorkingDirectory=${ORCHESTRATOR_DIR}
ExecStart=/usr/bin/podman compose up -d
ExecStop=/usr/bin/podman compose down
TimeoutStartSec=120

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable orchestrator
echo "Auto-start enabled (systemd user service)."

# --- Summary ---
echo ""
echo "============================================"
echo "  Installation Complete!"
echo "============================================"
echo ""
echo "  URL:        http://${VM_IP}:8080"
echo "  Data:       ${ORCHESTRATOR_DIR}"
echo "  Logs:       podman compose -f ${ORCHESTRATOR_DIR}/docker-compose.yml logs"
echo "  SSH Key:    ${SSH_KEY_PATH}"
echo ""
echo "  Next steps:"
echo "  1. Add the SSH public key to your Proxmox host"
echo "  2. Import DB dump (if migrating): "
echo "     podman exec -i homelab-db psql -U orchestrator homelab_orchestrator < dump.sql"
echo "  3. Configure Traefik HTTP provider URL:"
echo "     Update to http://${VM_IP}:8080/api/traefik/config"
echo "  4. Open https://orchestrator.armands.dev"
echo "============================================"
