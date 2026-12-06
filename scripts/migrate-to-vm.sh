#!/bin/bash
#
# Homelab Orchestrator — Migrate from Dev Machine to Proxmox VM
#
# Run this from your dev machine. Fully automated:
# 1. Exports current DB
# 2. Creates VM on Proxmox via SSH
# 3. Installs orchestrator (GitLab SSH clone)
# 4. Generates Docker secret files for bootstrap secrets
# 5. Imports DB
# 6. Updates Traefik config
#
# Prerequisites:
#   - SSH access to Proxmox host (root@192.168.1.156)
#   - SSH deploy key (~/.ssh/terraform-deploy) added to GitLab repos as deploy key
#   - Running orchestrator containers on dev machine
#
# Usage:
#   bash scripts/migrate-to-vm.sh
#

set -euo pipefail

# --- Configuration ---
PROXMOX_HOST="192.168.1.156"
PROXMOX_USER="root"
SSH_KEY="$HOME/.ssh/terraform-deploy"

VM_ID="${VM_ID:-}"  # Auto-assigned from Proxmox if empty
VM_NAME="homelab-orchestrator"
VM_IP="${VM_IP:?Set VM_IP env var (e.g. VM_IP=192.168.100.100)}"
VM_GATEWAY="${VM_GATEWAY:-$(echo "$VM_IP" | sed 's/\.[0-9]*$/.1/')}"
VM_CIDR="${VM_IP}/24"
VM_CORES=2
VM_MEMORY=4096
VM_DISK=40
VM_BRIDGE="vmbr1"
VM_STORAGE="vm"
VM_USER="deploy"

CLOUD_IMAGE_URL="https://yum.oracle.com/templates/OracleLinux/OL9/u6/x86_64/OL9U6_x86_64-kvm-b265.qcow2"
CLOUD_IMAGE_FILE="OL9U6_x86_64-kvm-b265.img"

ORCHESTRATOR_REPO="git@gitlab.com:homelab3964716/homelab-orchestrator.git"
HOMELAB_CORE_REPO="git@gitlab.com:homelab3964716/homelab-core.git"

TRAEFIK_VM="192.168.100.110"
DUMP_FILE="/tmp/orchestrator-dump.sql"

SSH_OPTS="-i $SSH_KEY -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=/dev/null -o ConnectTimeout=10 -o BatchMode=yes"
SSH_PROXY="-J ${PROXMOX_USER}@${PROXMOX_HOST}"

DOMAIN="${DOMAIN:-armands.dev}"

echo "============================================"
echo "  Orchestrator Migration: Dev → Proxmox VM"
echo "============================================"
echo ""
echo "  VM: ${VM_NAME} (IP: ${VM_IP})"
echo ""

# --- Step 1: Export DB ---
echo "=== Step 1/10: Exporting database ==="
if [ -f "$DUMP_FILE" ]; then
  echo "  Using existing dump ($(du -h "$DUMP_FILE" | cut -f1))"
elif podman inspect homelab-db >/dev/null 2>&1; then
  podman exec homelab-db pg_dump -U orchestrator homelab_orchestrator > "$DUMP_FILE"
  echo "  Done ($(du -h "$DUMP_FILE" | cut -f1))"
else
  echo "  No running DB — fresh install (no dump)"
fi

# --- Step 2: Cloud-init ---
echo ""
echo "=== Step 2/10: Uploading cloud-init ==="

SSH_PUB_KEY=$(cat "${SSH_KEY}.pub")
cat > /tmp/orchestrator-cloud-init.yaml << EOF
#cloud-config
users:
  - name: ${VM_USER}
    groups: [wheel]
    sudo: ALL=(ALL) NOPASSWD:ALL
    shell: /bin/bash
    ssh_authorized_keys:
      - ${SSH_PUB_KEY}

package_update: true

packages:
  - podman
  - git
  - curl
  - jq
  - firewalld
  - openssl

runcmd:
  - systemctl enable --now firewalld
  - firewall-cmd --permanent --add-port=8080/tcp
  - firewall-cmd --reload
  - dnf config-manager --enable ol9_developer_EPEL || dnf install -y oracle-epel-release-el9
  - dnf install -y podman-compose
  - loginctl enable-linger ${VM_USER}
  - echo 'unqualified-search-registries = ["docker.io"]' > /etc/containers/registries.conf.d/docker.conf
  - mkdir -p /opt/orchestrator /opt/homelab-core
  - chown -R ${VM_USER}:${VM_USER} /opt/orchestrator /opt/homelab-core
  - touch /var/lib/cloud/instance/boot-finished
EOF

scp -i "$SSH_KEY" /tmp/orchestrator-cloud-init.yaml \
  "${PROXMOX_USER}@${PROXMOX_HOST}:/var/lib/vz/snippets/${VM_NAME}-cloud-init.yaml"
rm -f /tmp/orchestrator-cloud-init.yaml
echo "  Done"

# --- Step 3: Create VM ---
echo ""
echo "=== Step 3/10: Creating VM ==="

# Get next free VM ID from Proxmox if not set
if [ -z "$VM_ID" ]; then
  VM_ID=$(ssh -i "$SSH_KEY" "${PROXMOX_USER}@${PROXMOX_HOST}" "pvesh get /cluster/nextid" 2>/dev/null | tr -d '"')
  echo "  Auto-assigned VM ID: ${VM_ID}"
fi

ssh -i "$SSH_KEY" "${PROXMOX_USER}@${PROXMOX_HOST}" bash -s << SSHEOF
  set -e

  if [ ! -f "/var/lib/vz/template/iso/${CLOUD_IMAGE_FILE}" ]; then
    echo "  Downloading cloud image..."
    wget -q -O "/var/lib/vz/template/iso/${CLOUD_IMAGE_FILE}" "${CLOUD_IMAGE_URL}" || \
      curl -fSL -o "/var/lib/vz/template/iso/${CLOUD_IMAGE_FILE}" "${CLOUD_IMAGE_URL}"
  fi

  if qm status ${VM_ID} >/dev/null 2>&1; then
    echo "  VM ${VM_ID} already exists — destroying..."
    qm stop ${VM_ID} --timeout 10 2>/dev/null || true
    sleep 2
    qm destroy ${VM_ID} --purge 2>/dev/null || true
  fi

  qm create ${VM_ID} \
    --name "${VM_NAME}" --ostype l26 --machine q35 --bios ovmf --cpu host \
    --efidisk0 ${VM_STORAGE}:1,format=raw,efitype=4m,pre-enrolled-keys=0 \
    --cores ${VM_CORES} --memory ${VM_MEMORY} --balloon 0 --numa 0 \
    --net0 virtio,bridge=${VM_BRIDGE},firewall=0 \
    --scsihw virtio-scsi-pci --serial0 socket --vga type=virtio,memory=16 \
    --agent enabled=1 --onboot 1 --tablet 1

  qm set ${VM_ID} --virtio0 ${VM_STORAGE}:0,import-from=/var/lib/vz/template/iso/${CLOUD_IMAGE_FILE},format=raw
  qm disk resize ${VM_ID} virtio0 ${VM_DISK}G
  qm set ${VM_ID} --ide2 ${VM_STORAGE}:cloudinit
  qm set ${VM_ID} --boot order=virtio0
  qm set ${VM_ID} --ipconfig0 ip=${VM_CIDR},gw=${VM_GATEWAY}
  qm set ${VM_ID} --nameserver "8.8.8.8 1.1.1.1"
  qm set ${VM_ID} --cicustom "user=local:snippets/${VM_NAME}-cloud-init.yaml"

  qm start ${VM_ID}
  echo "  VM created and started"
SSHEOF

# --- Step 4: Wait for SSH ---
echo ""
echo "=== Step 4/10: Waiting for VM ==="
for i in $(seq 1 60); do
  if ssh $SSH_OPTS $SSH_PROXY "${VM_USER}@${VM_IP}" "echo ready" 2>/dev/null; then
    echo "  SSH ready!"; break
  fi
  [ "$i" -eq 60 ] && { echo "ERROR: VM not ready"; exit 1; }
  echo "  $i/60..."
  sleep 5
done

# --- Step 5: Wait for cloud-init ---
echo ""
echo "=== Step 5/10: Waiting for cloud-init ==="
for i in $(seq 1 60); do
  if ssh $SSH_OPTS $SSH_PROXY "${VM_USER}@${VM_IP}" "test -f /var/lib/cloud/instance/boot-finished" 2>/dev/null; then
    echo "  Cloud-init done!"; break
  fi
  [ "$i" -eq 60 ] && { echo "WARNING: Cloud-init timeout"; break; }
  echo "  $i/60..."
  sleep 10
done

# --- Step 6: Deploy key + clone ---
echo ""
echo "=== Step 6/10: Installing orchestrator ==="

# Copy GitLab deploy key
scp $SSH_OPTS -o ProxyJump="${PROXMOX_USER}@${PROXMOX_HOST}" \
  "${SSH_KEY}" "${VM_USER}@${VM_IP}:~/.ssh/gitlab-deploy"
scp $SSH_OPTS -o ProxyJump="${PROXMOX_USER}@${PROXMOX_HOST}" \
  "${SSH_KEY}.pub" "${VM_USER}@${VM_IP}:~/.ssh/gitlab-deploy.pub"

# Configure GitLab SSH + clone + install (separate commands to avoid heredoc issues)
ssh $SSH_OPTS $SSH_PROXY "${VM_USER}@${VM_IP}" "chmod 600 ~/.ssh/gitlab-deploy && printf 'Host gitlab.com\n  IdentityFile ~/.ssh/gitlab-deploy\n  StrictHostKeyChecking no\n' >> ~/.ssh/config && chmod 600 ~/.ssh/config"

ssh $SSH_OPTS $SSH_PROXY "${VM_USER}@${VM_IP}" "git clone ${ORCHESTRATOR_REPO} /opt/orchestrator && git clone ${HOMELAB_CORE_REPO} /opt/homelab-core"

ssh $SSH_OPTS $SSH_PROXY "${VM_USER}@${VM_IP}" "ssh-keygen -t ed25519 -f ~/.ssh/terraform-deploy -N '' -C 'orchestrator@${VM_IP}'"

# Generate Docker secret files and non-sensitive .env
ssh $SSH_OPTS $SSH_PROXY "${VM_USER}@${VM_IP}" bash -s "$DOMAIN" "$VM_IP" "$VM_USER" "$PROXMOX_HOST" <<'EOF'
set -euo pipefail
umask 077

DOMAIN="$1"
VM_IP="$2"
VM_USER="$3"
PROXMOX_HOST="$4"

PG_PASS=$(openssl rand -base64 32 | tr -d '/+=' | head -c 32)
REDIS_PASS=$(openssl rand -base64 32 | tr -d '/+=' | head -c 32)
JWT=$(openssl rand -base64 48 | tr -d '/+=' | head -c 48)
API_KEY_HASH=$(openssl rand -base64 48 | tr -d '/+=' | head -c 48)
RESTIC=$(openssl rand -base64 48 | tr -d '/+=' | head -c 48)

mkdir -p /opt/orchestrator/secrets
printf '%s' "$PG_PASS" > /opt/orchestrator/secrets/postgres_password
printf '%s' "$REDIS_PASS" > /opt/orchestrator/secrets/redis_password
printf '%s' "$JWT" > /opt/orchestrator/secrets/jwt_secret
printf '%s' "$API_KEY_HASH" > /opt/orchestrator/secrets/api_key_hash_secret
printf '%s' "$RESTIC" > /opt/orchestrator/secrets/restic_password
chmod 600 /opt/orchestrator/secrets/*

cat > /opt/orchestrator/.env << ENV_EOF
POSTGRES_USER=orchestrator
POSTGRES_HOST=postgres
POSTGRES_PORT=5432
POSTGRES_DB=homelab_orchestrator
DATABASE_SSL_MODE=disable
WEB_PORT=8080
TRAEFIK_DOMAIN=${DOMAIN}
ORCHESTRATOR_API_URL=http://${VM_IP}:8080
ORCHESTRATOR_PUBLIC_URL=https://orchestrator.${DOMAIN}
HOMELAB_CORE_PATH=/opt/homelab-core
SSH_KEY_PATH=/home/${VM_USER}/.ssh/terraform-deploy
PVE_ENDPOINT=https://${PROXMOX_HOST}:8006
PVE_INSECURE_TLS=true
PROJECTS_ROOT=/home/${VM_USER}/Projects
SMTP_HOST=
SMTP_PORT=587
SMTP_USER=
SMTP_FROM=
SECRETS_BACKEND=openbao
OPENBAO_URL=https://192.168.100.101:8200
OPENBAO_CA_CERT_PATH=/run/secrets/openbao-ca.crt
INFISICAL_API_URL=
INFISICAL_PROJECT_ID=
INFISICAL_ENVIRONMENT=prod
INFISICAL_CA_CERT_PATH=
BWS_API_URL=https://api.bitwarden.com
BWS_ORGANIZATION_ID=
BWS_PROJECT_ID=
ENV_EOF
chmod 640 /opt/orchestrator/.env

# Mount bootstrap secrets via a compose override.
cat > /opt/orchestrator/docker-compose.override.yml << OVERRIDES_EOF
services:
  postgres:
    env_file:
      - .env
    secrets:
      - postgres_password
  redis:
    env_file:
      - .env
    secrets:
      - redis_password
  api:
    env_file:
      - .env
    secrets:
      - postgres_password
      - redis_password
      - jwt_secret
      - api_key_hash_secret
      - restic_password

secrets:
  postgres_password:
    file: ./secrets/postgres_password
  redis_password:
    file: ./secrets/redis_password
  jwt_secret:
    file: ./secrets/jwt_secret
  api_key_hash_secret:
    file: ./secrets/api_key_hash_secret
  restic_password:
    file: ./secrets/restic_password
OVERRIDES_EOF
chmod 640 /opt/orchestrator/docker-compose.override.yml
EOF

# Build and start
ssh $SSH_OPTS $SSH_PROXY "${VM_USER}@${VM_IP}" "cd /opt/orchestrator && podman compose build && podman compose up -d"

# Auto-start systemd service
ssh $SSH_OPTS $SSH_PROXY "${VM_USER}@${VM_IP}" "mkdir -p ~/.config/systemd/user && printf '[Unit]\nDescription=Homelab Orchestrator\nAfter=network-online.target\nWants=network-online.target\n\n[Service]\nType=oneshot\nRemainAfterExit=yes\nWorkingDirectory=/opt/orchestrator\nExecStart=/usr/bin/podman compose up -d\nExecStop=/usr/bin/podman compose down\nTimeoutStartSec=300\n\n[Install]\nWantedBy=default.target\n' > ~/.config/systemd/user/orchestrator.service && systemctl --user daemon-reload && systemctl --user enable orchestrator"

echo "  Orchestrator installed"

# --- Step 7: Wait for health ---
echo ""
echo "=== Step 7/10: Waiting for orchestrator ==="
for i in $(seq 1 60); do
  if ssh $SSH_OPTS $SSH_PROXY "${VM_USER}@${VM_IP}" "curl -sf http://localhost:8080/health" 2>/dev/null; then
    echo ""; echo "  Orchestrator running!"; break
  fi
  [ "$i" -eq 60 ] && { echo ""; echo "ERROR: Not responding"; exit 1; }
  echo -n "."
  sleep 10
done

# --- Step 8: Deploy key → Proxmox host ---
echo ""
echo "=== Step 8/11: Adding deploy key to Proxmox ==="
VM_PUB_KEY=$(ssh $SSH_OPTS $SSH_PROXY "${VM_USER}@${VM_IP}" "cat ~/.ssh/terraform-deploy.pub" 2>/dev/null)
if [ -n "$VM_PUB_KEY" ]; then
  ssh -i "$SSH_KEY" "${PROXMOX_USER}@${PROXMOX_HOST}" \
    "grep -qF '${VM_PUB_KEY}' /root/.ssh/authorized_keys 2>/dev/null || echo '${VM_PUB_KEY}' >> /root/.ssh/authorized_keys"
  echo "  Done"
fi

# --- Step 9: Create Proxmox API token ---
echo ""
echo "=== Step 9/11: Creating Proxmox API token ==="
PVE_API_TOKEN=$(ssh -i "$SSH_KEY" "${PROXMOX_USER}@${PROXMOX_HOST}" bash -s << 'TOKENEOF'
  set -e
  PVE_USER="orchestrator@pve"
  PVE_TOKEN_ID="deploy"

  # Create user if not exists
  if ! pveum user list --output-format json 2>/dev/null | grep -q "$PVE_USER"; then
    pveum user add "$PVE_USER" --comment "Homelab Orchestrator service account"
    pveum aclmod / -user "$PVE_USER" -role PVEAdmin
    echo "  User created: $PVE_USER" >&2
  else
    echo "  User exists: $PVE_USER" >&2
  fi

  # Delete existing token (if any) and create fresh one
  pveum user token remove "$PVE_USER" "$PVE_TOKEN_ID" 2>/dev/null || true
  TOKEN_OUTPUT=$(pveum user token add "$PVE_USER" "$PVE_TOKEN_ID" --privsep 0 --output-format json 2>/dev/null)
  TOKEN_VALUE=$(echo "$TOKEN_OUTPUT" | grep -oP '"value"\s*:\s*"\K[^"]+')
  echo "$TOKEN_VALUE"
TOKENEOF
)

if [ -n "$PVE_API_TOKEN" ]; then
  echo "  Token: orchestrator@pve!deploy=****"

  # TODO: Move PVE_API_TOKEN to the configured SecretsBackend once the
  # orchestrator runtime loads platform secrets exclusively from the backend.
  # Until then, the token is appended to .env so the existing runtime can read
  # it. This is the last remaining sensitive value allowed in .env.
  ssh $SSH_OPTS $SSH_PROXY "${VM_USER}@${VM_IP}" bash -s "$PVE_API_TOKEN" <<'EOF'
TOKEN="$1"
cat >> /opt/orchestrator/.env << ENV_EOF
PVE_API_TOKEN=orchestrator@pve!deploy=${TOKEN}
ENV_EOF
EOF
  echo "  Saved to .env (temporary — migrate to SecretsBackend ASAP)"
else
  echo "  WARNING: Token generation failed — configure manually in setup wizard"
fi

# --- Step 10: Import DB (if dump exists) ---
echo ""
echo "=== Step 10/11: Importing database ==="
if [ -f "$DUMP_FILE" ]; then
  scp $SSH_OPTS -o ProxyJump="${PROXMOX_USER}@${PROXMOX_HOST}" \
    "$DUMP_FILE" "${VM_USER}@${VM_IP}:/tmp/orchestrator-dump.sql"
  ssh $SSH_OPTS $SSH_PROXY "${VM_USER}@${VM_IP}" \
    "podman exec -i homelab-db psql -U orchestrator homelab_orchestrator < /tmp/orchestrator-dump.sql && rm /tmp/orchestrator-dump.sql"
  echo "  Done"

  # Restart to pick up imported data
  ssh $SSH_OPTS $SSH_PROXY "${VM_USER}@${VM_IP}" \
    "cd /opt/orchestrator && podman compose down && podman compose up -d"
else
  echo "  No dump — fresh install (setup wizard will appear)"
fi

# --- Step 11: Traefik config (optional — skip if Traefik not deployed yet) ---
echo ""
echo "=== Step 11/11: Configuring Traefik ==="

if ssh $SSH_OPTS $SSH_PROXY "deploy@${TRAEFIK_VM}" "echo reachable" 2>/dev/null; then
  ssh $SSH_OPTS $SSH_PROXY "deploy@${TRAEFIK_VM}" \
    "sudo sed -i 's|endpoint:.*api/traefik/config.*|endpoint: \"http://${VM_IP}:8080/api/traefik/config\"|' /etc/traefik/traefik.yml"

  ssh $SSH_OPTS $SSH_PROXY "deploy@${TRAEFIK_VM}" "sudo bash -c 'cat > /etc/traefik/dynamic/orchestrator.yml << "YAMLEOF"
http:
  routers:
    orchestrator:
      rule: Host(\`orchestrator.${DOMAIN}\`)
      service: orchestrator
      entryPoints:
        - websecure
      tls: {}
  services:
    orchestrator:
      loadBalancer:
        servers:
          - url: http://${VM_IP}:8080
YAMLEOF' && sudo systemctl restart traefik"
  echo "  Done"
else
  echo "  Traefik VM not reachable — skipping (configure after Traefik deploy)"
fi

# --- Summary ---
rm -f "$DUMP_FILE"

echo ""
echo "============================================"
echo "  Migration Complete"
echo "============================================"
echo ""
echo "  VM: ${VM_IP}"
echo "  Orchestrator: https://orchestrator.${DOMAIN}"
echo ""
echo "  Bootstrap secrets are in /opt/orchestrator/secrets/"
echo "  Non-sensitive config is in /opt/orchestrator/.env"
echo ""
echo "  IMPORTANT: PVE_API_TOKEN is temporarily in .env."
echo "  Once the orchestrator loads platform secrets from the SecretsBackend,"
echo "  move it there and remove it from .env."
echo ""
echo "============================================"
