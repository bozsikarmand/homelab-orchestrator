#!/bin/bash
#
# Homelab Orchestrator — Migrate from Dev Machine to Proxmox VM
#
# Run this from your dev machine. It will:
# 1. Export the current DB
# 2. Create a VM on Proxmox via SSH
# 3. Wait for VM to boot
# 4. Install the orchestrator on the VM
# 5. Import the DB
# 6. Update Traefik HTTP provider URL
#
# Prerequisites:
#   - SSH access to Proxmox host (root@192.168.1.156)
#   - SSH deploy key (~/.ssh/terraform-deploy)
#   - Running orchestrator containers on dev machine
#
# Usage:
#   bash scripts/migrate-to-vm.sh
#

set -euo pipefail

# --- Configuration ---
PROXMOX_HOST="192.168.1.156"
PROXMOX_USER="root"
PROXMOX_NODE="tir"
SSH_KEY="$HOME/.ssh/terraform-deploy"

VM_ID=100
VM_NAME="homelab-orchestrator"
VM_IP="192.168.100.100"
VM_GATEWAY="192.168.100.1"
VM_CIDR="${VM_IP}/24"
VM_CORES=2
VM_MEMORY=4096
VM_DISK=40
VM_BRIDGE="vmbr1"
VM_STORAGE="vm"
VM_USER="deploy"

CLOUD_IMAGE_URL="https://yum.oracle.com/templates/OracleLinux/OL9/u6/x86_64/OL9U6_x86_64-kvm-b265.qcow2"
CLOUD_IMAGE_FILE="OL9U6_x86_64-kvm-b265.img"

ORCHESTRATOR_REPO="https://github.com/bozsikarmand/homelab-orchestrator.git"
HOMELAB_CORE_REPO="https://github.com/bozsikarmand/homelab-core.git"

DUMP_FILE="/tmp/orchestrator-dump.sql"

echo "============================================"
echo "  Orchestrator Migration: Dev → Proxmox VM"
echo "============================================"
echo ""
echo "  Proxmox:   ${PROXMOX_HOST} (node: ${PROXMOX_NODE})"
echo "  VM:        ${VM_NAME} (ID: ${VM_ID})"
echo "  IP:        ${VM_IP}"
echo ""

# --- Step 1: Export DB ---
echo "=== Step 1: Exporting current database ==="
podman exec homelab-db pg_dump -U orchestrator homelab_orchestrator > "$DUMP_FILE"
DUMP_SIZE=$(du -h "$DUMP_FILE" | cut -f1)
echo "  DB dump: ${DUMP_FILE} (${DUMP_SIZE})"

# --- Step 2: Generate cloud-init ---
echo ""
echo "=== Step 2: Generating cloud-init ==="

SSH_PUB_KEY=$(cat "${SSH_KEY}.pub")

CLOUD_INIT=$(cat << 'CIEOF'
#cloud-config
users:
  - name: VM_USER_PLACEHOLDER
    groups: [wheel]
    sudo: ALL=(ALL) NOPASSWD:ALL
    shell: /bin/bash
    ssh_authorized_keys:
      - SSH_PUB_KEY_PLACEHOLDER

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
  - loginctl enable-linger VM_USER_PLACEHOLDER

  # Clone repos
  - mkdir -p /opt/orchestrator /opt/homelab-core
  - chown -R VM_USER_PLACEHOLDER:VM_USER_PLACEHOLDER /opt/orchestrator /opt/homelab-core
  - sudo -u VM_USER_PLACEHOLDER git clone ORCHESTRATOR_REPO_PLACEHOLDER /opt/orchestrator
  - sudo -u VM_USER_PLACEHOLDER git clone HOMELAB_CORE_REPO_PLACEHOLDER /opt/homelab-core

  # Generate SSH key for terraform
  - sudo -u VM_USER_PLACEHOLDER ssh-keygen -t ed25519 -f /home/VM_USER_PLACEHOLDER/.ssh/terraform-deploy -N "" -C "orchestrator@VM_IP_PLACEHOLDER"

  # Generate .env
  - |
    PG_PASS=$(openssl rand -base64 32 | tr -d '/+=' | head -c 32)
    JWT=$(openssl rand -base64 48 | tr -d '/+=' | head -c 48)
    ENC=$(openssl rand -base64 48 | tr -d '/+=' | head -c 48)
    cat > /opt/orchestrator/.env << ENVEOF
    POSTGRES_USER=orchestrator
    POSTGRES_PASSWORD=${PG_PASS}
    POSTGRES_DB=homelab_orchestrator
    JWT_SECRET=${JWT}
    CONFIG_ENCRYPTION_KEY=${ENC}
    WEB_PORT=8080
    TRAEFIK_DOMAIN=armands.dev
    ORCHESTRATOR_API_URL=http://VM_IP_PLACEHOLDER:8080
    HOMELAB_CORE_PATH=/opt/homelab-core
    SSH_KEY_PATH=/home/VM_USER_PLACEHOLDER/.ssh/terraform-deploy
    ENVEOF
    chown VM_USER_PLACEHOLDER:VM_USER_PLACEHOLDER /opt/orchestrator/.env
    chmod 600 /opt/orchestrator/.env

  # Build and start
  - |
    cd /opt/orchestrator
    sudo -u VM_USER_PLACEHOLDER XDG_RUNTIME_DIR=/run/user/$(id -u VM_USER_PLACEHOLDER) podman compose build
    sudo -u VM_USER_PLACEHOLDER XDG_RUNTIME_DIR=/run/user/$(id -u VM_USER_PLACEHOLDER) podman compose up -d

  # Auto-start systemd service
  - |
    mkdir -p /home/VM_USER_PLACEHOLDER/.config/systemd/user
    cat > /home/VM_USER_PLACEHOLDER/.config/systemd/user/orchestrator.service << SVCEOF
    [Unit]
    Description=Homelab Orchestrator
    After=network-online.target
    Wants=network-online.target

    [Service]
    Type=oneshot
    RemainAfterExit=yes
    WorkingDirectory=/opt/orchestrator
    ExecStart=/usr/bin/podman compose up -d
    ExecStop=/usr/bin/podman compose down
    TimeoutStartSec=300

    [Install]
    WantedBy=default.target
    SVCEOF
    chown -R VM_USER_PLACEHOLDER:VM_USER_PLACEHOLDER /home/VM_USER_PLACEHOLDER/.config
    sudo -u VM_USER_PLACEHOLDER XDG_RUNTIME_DIR=/run/user/$(id -u VM_USER_PLACEHOLDER) systemctl --user daemon-reload
    sudo -u VM_USER_PLACEHOLDER XDG_RUNTIME_DIR=/run/user/$(id -u VM_USER_PLACEHOLDER) systemctl --user enable orchestrator

  - touch /var/lib/cloud/instance/boot-finished
CIEOF

# Replace placeholders
CLOUD_INIT="${CLOUD_INIT//VM_USER_PLACEHOLDER/$VM_USER}"
CLOUD_INIT="${CLOUD_INIT//SSH_PUB_KEY_PLACEHOLDER/$SSH_PUB_KEY}"
CLOUD_INIT="${CLOUD_INIT//ORCHESTRATOR_REPO_PLACEHOLDER/$ORCHESTRATOR_REPO}"
CLOUD_INIT="${CLOUD_INIT//HOMELAB_CORE_REPO_PLACEHOLDER/$HOMELAB_CORE_REPO}"
CLOUD_INIT="${CLOUD_INIT//VM_IP_PLACEHOLDER/$VM_IP}"

# Upload cloud-init to Proxmox
echo "$CLOUD_INIT" | ssh -i "$SSH_KEY" "${PROXMOX_USER}@${PROXMOX_HOST}" \
  "cat > /var/lib/vz/snippets/${VM_NAME}-cloud-init.yaml"
echo "  Cloud-init uploaded to Proxmox."

# --- Step 3: Create VM ---
echo ""
echo "=== Step 3: Creating VM on Proxmox ==="

# Download cloud image if not present
ssh -i "$SSH_KEY" "${PROXMOX_USER}@${PROXMOX_HOST}" << SSHEOF
  # Download cloud image if not present
  if [ ! -f "/var/lib/vz/template/iso/${CLOUD_IMAGE_FILE}" ]; then
    echo "Downloading OL9 cloud image..."
    wget -q -O "/var/lib/vz/template/iso/${CLOUD_IMAGE_FILE}" "${CLOUD_IMAGE_URL}"
  else
    echo "Cloud image already present."
  fi

  # Destroy existing VM if present
  if qm status ${VM_ID} >/dev/null 2>&1; then
    echo "VM ${VM_ID} exists, destroying..."
    qm stop ${VM_ID} --timeout 10 2>/dev/null || true
    qm destroy ${VM_ID} --purge
  fi

  # Create VM
  qm create ${VM_ID} \
    --name "${VM_NAME}" \
    --ostype l26 \
    --machine q35 \
    --bios ovmf \
    --efidisk0 ${VM_STORAGE}:1,format=raw,efitype=4m,pre-enrolled-keys=0 \
    --cores ${VM_CORES} \
    --memory ${VM_MEMORY} \
    --net0 virtio,bridge=${VM_BRIDGE},firewall=0 \
    --scsihw virtio-scsi-pci \
    --agent enabled=1 \
    --onboot 1

  # Import disk from cloud image
  qm set ${VM_ID} --virtio0 ${VM_STORAGE}:0,import-from=/var/lib/vz/template/iso/${CLOUD_IMAGE_FILE},format=raw
  qm disk resize ${VM_ID} virtio0 ${VM_DISK}G

  # Configure cloud-init
  qm set ${VM_ID} --ide2 local:cloudinit
  qm set ${VM_ID} --boot order=virtio0
  qm set ${VM_ID} --ipconfig0 ip=${VM_CIDR},gw=${VM_GATEWAY}
  qm set ${VM_ID} --nameserver "8.8.8.8 1.1.1.1"
  qm set ${VM_ID} --cicustom "user=local:snippets/${VM_NAME}-cloud-init.yaml"

  # Start VM
  echo "Starting VM ${VM_ID}..."
  qm start ${VM_ID}
  echo "VM created and started."
SSHEOF

# --- Step 4: Wait for VM ---
echo ""
echo "=== Step 4: Waiting for VM to boot ==="

for i in $(seq 1 60); do
  if ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
    -o ConnectTimeout=5 -o BatchMode=yes \
    -J "${PROXMOX_USER}@${PROXMOX_HOST}" \
    "${VM_USER}@${VM_IP}" "echo ready" 2>/dev/null; then
    echo "  VM is ready!"
    break
  fi
  if [ "$i" -eq 60 ]; then
    echo "ERROR: VM not ready after 5 minutes"
    exit 1
  fi
  echo "  Attempt $i/60 — waiting..."
  sleep 5
done

# --- Step 5: Wait for cloud-init to finish ---
echo ""
echo "=== Step 5: Waiting for cloud-init to complete ==="

for i in $(seq 1 60); do
  STATUS=$(ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
    -J "${PROXMOX_USER}@${PROXMOX_HOST}" \
    "${VM_USER}@${VM_IP}" "cloud-init status 2>/dev/null || echo 'running'" 2>/dev/null)
  if echo "$STATUS" | grep -q "done\|disabled"; then
    echo "  Cloud-init complete!"
    break
  fi
  if [ "$i" -eq 60 ]; then
    echo "WARNING: Cloud-init still running after 5 minutes, proceeding..."
    break
  fi
  echo "  Cloud-init: $STATUS ($i/60)"
  sleep 10
done

# --- Step 6: Wait for orchestrator to be healthy ---
echo ""
echo "=== Step 6: Waiting for orchestrator to start ==="

for i in $(seq 1 60); do
  if ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
    -J "${PROXMOX_USER}@${PROXMOX_HOST}" \
    "${VM_USER}@${VM_IP}" "curl -sf http://localhost:8080/health" 2>/dev/null; then
    echo ""
    echo "  Orchestrator is running!"
    break
  fi
  if [ "$i" -eq 60 ]; then
    echo ""
    echo "WARNING: Orchestrator not responding, check cloud-init logs:"
    echo "  ssh -i $SSH_KEY -J ${PROXMOX_USER}@${PROXMOX_HOST} ${VM_USER}@${VM_IP} 'cat /var/log/cloud-init-output.log | tail -50'"
    break
  fi
  echo -n "."
  sleep 10
done

# --- Step 7: Add SSH key to Proxmox host ---
echo ""
echo "=== Step 7: Adding VM's deploy key to Proxmox host ==="

VM_PUB_KEY=$(ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
  -J "${PROXMOX_USER}@${PROXMOX_HOST}" \
  "${VM_USER}@${VM_IP}" "cat ~/.ssh/terraform-deploy.pub" 2>/dev/null)

if [ -n "$VM_PUB_KEY" ]; then
  ssh -i "$SSH_KEY" "${PROXMOX_USER}@${PROXMOX_HOST}" \
    "grep -qF '${VM_PUB_KEY}' /root/.ssh/authorized_keys 2>/dev/null || echo '${VM_PUB_KEY}' >> /root/.ssh/authorized_keys"
  echo "  Deploy key added to Proxmox host."
else
  echo "  WARNING: Could not read VM's deploy key. Add it manually later."
fi

# --- Step 8: Import DB ---
echo ""
echo "=== Step 8: Importing database ==="

scp -i "$SSH_KEY" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
  -o ProxyJump="${PROXMOX_USER}@${PROXMOX_HOST}" \
  "$DUMP_FILE" "${VM_USER}@${VM_IP}:/tmp/orchestrator-dump.sql"

ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
  -J "${PROXMOX_USER}@${PROXMOX_HOST}" \
  "${VM_USER}@${VM_IP}" \
  "podman exec -i homelab-db psql -U orchestrator homelab_orchestrator < /tmp/orchestrator-dump.sql && rm /tmp/orchestrator-dump.sql"

echo "  Database imported."

# --- Step 9: Restart orchestrator (to pick up imported data) ---
echo ""
echo "=== Step 9: Restarting orchestrator ==="

ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
  -J "${PROXMOX_USER}@${PROXMOX_HOST}" \
  "${VM_USER}@${VM_IP}" \
  "cd /opt/orchestrator && podman compose restart"

sleep 10

# --- Step 10: Update Traefik HTTP provider URL ---
echo ""
echo "=== Step 10: Updating Traefik HTTP provider URL ==="

TRAEFIK_VM="192.168.100.110"
TRAEFIK_CONFIG="/etc/traefik/traefik.yml"

ssh -i "$SSH_KEY" -J "${PROXMOX_USER}@${PROXMOX_HOST}" \
  "deploy@${TRAEFIK_VM}" \
  "sudo sed -i 's|endpoint:.*api/traefik/config.*|endpoint: \"http://${VM_IP}:8080/api/traefik/config\"|' ${TRAEFIK_CONFIG} && sudo systemctl restart traefik"

echo "  Traefik HTTP provider updated to http://${VM_IP}:8080/api/traefik/config"

# --- Summary ---
echo ""
echo "============================================"
echo "  Migration Complete!"
echo "============================================"
echo ""
echo "  VM IP:      ${VM_IP}"
echo "  URL:        http://${VM_IP}:8080"
echo "  Public URL: https://orchestrator.armands.dev"
echo ""
echo "  Next steps:"
echo "  1. Verify: open http://${VM_IP}:8080 — login with existing credentials"
echo "  2. Stop orchestrator on dev machine: podman compose down"
echo "============================================"

# Cleanup
rm -f "$DUMP_FILE"
