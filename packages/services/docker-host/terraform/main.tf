# Docker Host Service - Terraform Module
#
# Shared container host for git-deployed apps. No provisioner module needed:
# cloud-init installs podman + firewalld and opens the app port range.
# Common infrastructure variables (proxmox_node, ssh_*, network_bridge, etc.)
# are injected via _shared/infra-variables.tf by the DeployEngine.

# ---------------------------------------------------------------------------
# Variables
# ---------------------------------------------------------------------------


variable "openbao_address" {
  description = "OpenBao server address (optional; auto-detected by the orchestrator if empty)"
  type        = string
  default     = ""
}

variable "openbao_role_id" {
  description = "OpenBao AppRole Role ID (optional; auto-provisioned by the orchestrator if empty)"
  type        = string
  default     = ""
}

variable "openbao_secret_id" {
  description = "OpenBao AppRole Secret ID (optional; auto-provisioned by the orchestrator if empty)"
  type        = string
  sensitive   = true
  default     = ""
}

variable "openbao_agent_version" {
  description = "OpenBao Agent binary version to pre-install on the VM"
  type        = string
  default     = "2.5.1"
}

variable "ip_address" {
  description = "IP address for the docker host VM (CIDR format)"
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
  source              = "file:///app/homelab-core/infrastructure/terraform/modules/cloud-init-base"
  hostname            = "homelab-docker-host"
  ssh_authorized_keys = local.all_ssh_keys
  packages            = ["podman", "firewalld"]
  runcmd = [
    "loginctl enable-linger deploy",
    "systemctl enable --now firewalld",
    # App port range for git-deployed applications (Traefik/tunnel reach the
    # apps on these ports)
    "firewall-cmd --permanent --add-port=10000-10100/tcp",
    "firewall-cmd --reload",
    "mkdir -p /opt/apps && chown deploy:deploy /opt/apps",
    # OpenBao Agent readiness: create user/directories and pre-install the
    # agent binary. The orchestrator deploy engine will supply AppRole
    # credentials and agent templates post-deploy via SSH.
    "id openbao-agent &>/dev/null || useradd --system --home-dir /etc/openbao-agent --shell /usr/sbin/nologin openbao-agent",
    "mkdir -p /etc/openbao-agent/templates /var/lib/openbao-agent/rendered",
    "chown -R openbao-agent:openbao-agent /etc/openbao-agent /var/lib/openbao-agent",
    "chmod 750 /etc/openbao-agent /var/lib/openbao-agent",
    "curl -fSL https://github.com/openbao/openbao/releases/download/v${var.openbao_agent_version}/bao_${var.openbao_agent_version}_Linux_x86_64.tar.gz | tar xz -C /usr/local/bin bao && chmod 755 /usr/local/bin/bao",
  ]
}

# ---------------------------------------------------------------------------
# VM
# ---------------------------------------------------------------------------

module "docker_host_vm" {
  source = "file:///app/homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name              = "homelab-docker-host"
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
  disk_size            = 100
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
