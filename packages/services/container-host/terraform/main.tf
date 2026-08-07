# Container Host Service - Terraform Module
#
# Shared container host for running marketplace services as Podman containers
# instead of dedicated Proxmox VMs. Cloud-init installs podman + podman-compose,
# firewalld, opens the container service port range, and ensures services are
# restarted on boot.
# Common infrastructure variables (proxmox_node, ssh_*, network_bridge, etc.)
# are injected via _shared/infra-variables.tf by the DeployEngine.

# ---------------------------------------------------------------------------
# Variables
# ---------------------------------------------------------------------------

variable "ip_address" {
  description = "IP address for the container host VM (CIDR format)"
  type        = string
}

variable "gateway" {
  description = "Network gateway"
  type        = string
  default     = ""
}

variable "vm_id" {
  description = "VM ID"
  type        = number
  default     = null
}

variable "operator_ssh_public_key" {
  type    = string
  default = ""
}

variable "port_range_start" {
  description = "Start of the container service port range"
  type        = number
  default     = 20000
}

variable "port_range_end" {
  description = "End of the container service port range"
  type        = number
  default     = 29999
}

# ---------------------------------------------------------------------------
# Locals
# ---------------------------------------------------------------------------

locals {
  ip_bare      = replace(var.ip_address, "/\\/\\d+$/", "")
  all_ssh_keys = compact(concat(var.ssh_public_keys, var.operator_ssh_public_key != "" ? [var.operator_ssh_public_key] : []))
}

# ---------------------------------------------------------------------------
# Cloud-init (base module — handles user, SSH keys, packages)
# ---------------------------------------------------------------------------

module "cloud_init" {
  source              = "file:///homelab-core/infrastructure/terraform/modules/cloud-init-base"
  hostname            = "homelab-container-host"
  ssh_authorized_keys = local.all_ssh_keys
  packages            = ["podman", "firewalld", "python3-pip"]
  runcmd = [
    "loginctl enable-linger deploy",
    "systemctl enable --now firewalld",
    # podman-compose is not packaged in Oracle Linux 9; install via pip
    "python3 -m pip install --upgrade pip",
    "python3 -m pip install podman-compose",
    # Container service port range (orchestrator-managed services reach the
    # containers on these ports)
    "firewall-cmd --permanent --add-port=${var.port_range_start}-${var.port_range_end}/tcp",
    "firewall-cmd --reload",
    # Rootless Podman storage for deploy user
    "mkdir -p /opt/services /opt/apps && chown -R deploy:deploy /opt/services /opt/apps",
    # Boot-time service restarter for deploy user (rootless podman)
    "su - deploy -c 'mkdir -p ~/.config/systemd/user'",
    "cat > /home/deploy/.config/systemd/user/container-services.service <<'EOF'\n[Unit]\nDescription=Container Services\nAfter=network-online.target\nWants=network-online.target\n\n[Service]\nType=oneshot\nRemainAfterExit=yes\nWorkingDirectory=/opt/services\nExecStart=/bin/bash -c 'for d in */; do [ -f \"$$d/podman-compose.yml\" ] && cd \"$$d\" && podman compose up -d && cd ..; done'\n\n[Install]\nWantedBy=default.target\nEOF",
    "chown -R deploy:deploy /home/deploy/.config",
    "su - deploy -c 'systemctl --user daemon-reload && systemctl --user enable container-services.service'",
  ]
}

# ---------------------------------------------------------------------------
# VM
# ---------------------------------------------------------------------------

module "container_host_vm" {
  source = "file:///homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name              = "homelab-container-host"
  vm_id                = var.vm_id
  target_node          = var.proxmox_node
  storage_pool         = var.storage_pool
  ip_address           = var.ip_address
  gateway              = var.gateway
  cloud_init_ssh_keys  = local.all_ssh_keys
  cloud_init_user_data = module.cloud_init.user_data
  ssh_private_key_path = var.ssh_private_key_path
  ssh_jump_host        = var.ssh_jump_host
  ssh_bastion_user     = var.ssh_bastion_user
  ssh_bastion_key_path = var.ssh_bastion_key_path
  network_bridge       = var.network_bridge
  cpu_cores            = 4
  memory_mb            = 8192
  disk_size            = 120
}

# ---------------------------------------------------------------------------
# Outputs
# ---------------------------------------------------------------------------

output "vm_ip" {
  value = local.ip_bare
}

output "vm_id" {
  value = var.vm_id
}
