# Generic Container Service - Terraform Module
#
# Deploys any Coolify-compatible container service as a Proxmox VM running
# Podman. The full docker-compose YAML is passed in base64-encoded and is
# written to /opt/service/podman-compose.yml on first boot; cloud-init then
# runs `podman compose up -d`.
#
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
  description = "IP address for the service VM (CIDR format)"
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

variable "service_name" {
  description = "Short service name used for hostname and VM name"
  type        = string
}

variable "compose_yaml_base64" {
  description = "Base64-encoded docker-compose YAML rendered by the orchestrator"
  type        = string
}

variable "environment_base64" {
  description = "Base64-encoded .env file for podman compose"
  type        = string
  default     = ""
}

variable "operator_ssh_public_key" {
  description = "Optional extra SSH public key for debug access"
  type        = string
  default     = ""
}

variable "ports" {
  description = "Container ports that must be opened on the VM firewall"
  type        = list(number)
  default     = []
}

variable "cpu_cores" {
  description = "CPU cores for the VM"
  type        = number
  default     = 2
}

variable "memory_mb" {
  description = "Memory in MB for the VM"
  type        = number
  default     = 4096
}

variable "disk_size" {
  description = "Disk size in GB for the VM"
  type        = number
  default     = 40
}

# ---------------------------------------------------------------------------
# Locals
# ---------------------------------------------------------------------------

locals {
  ip_bare      = replace(var.ip_address, "/\\/\\d+$/", "")
  all_ssh_keys = compact(concat(var.ssh_public_keys, var.operator_ssh_public_key != "" ? [var.operator_ssh_public_key] : []))
  firewall_cmds = length(var.ports) > 0 ? [
    "firewall-cmd --permanent ${join(" ", [for p in var.ports : "--add-port=${p}/tcp"])}",
    "firewall-cmd --reload"
  ] : []
}

# ---------------------------------------------------------------------------
# Cloud-init
# ---------------------------------------------------------------------------

module "cloud_init" {
  source              = "file:///app/homelab-core/infrastructure/terraform/modules/cloud-init-base"
  hostname            = "homelab-${var.service_name}"
  ssh_authorized_keys = local.all_ssh_keys
  packages            = ["podman", "podman-compose", "firewalld"]
  runcmd = concat(
    [
      "loginctl enable-linger deploy",
      "systemctl enable --now firewalld",
      "mkdir -p /opt/service && chown -R deploy:deploy /opt/service",
      "echo '${var.compose_yaml_base64}' | base64 -d > /opt/service/podman-compose.yml",
      var.environment_base64 != "" ? "echo '${var.environment_base64}' | base64 -d > /opt/service/.env" : "touch /opt/service/.env",
      "cd /opt/service && podman compose up -d",
      # OpenBao Agent readiness: create user/directories and pre-install the
      # agent binary. The orchestrator deploy engine will supply AppRole
      # credentials and agent templates post-deploy via SSH.
      "id openbao-agent &>/dev/null || useradd --system --home-dir /etc/openbao-agent --shell /usr/sbin/nologin openbao-agent",
      "mkdir -p /etc/openbao-agent/templates /var/lib/openbao-agent/rendered",
      "chown -R openbao-agent:openbao-agent /etc/openbao-agent /var/lib/openbao-agent",
      "chmod 750 /etc/openbao-agent /var/lib/openbao-agent",
      "curl -fSL https://github.com/openbao/openbao/releases/download/v${var.openbao_agent_version}/bao_${var.openbao_agent_version}_Linux_x86_64.tar.gz | tar xz -C /usr/local/bin bao && chmod 755 /usr/local/bin/bao"
    ],
    local.firewall_cmds,
    [
      "touch /var/lib/cloud/instance/boot-finished"
    ]
  )
}

# ---------------------------------------------------------------------------
# VM
# ---------------------------------------------------------------------------

module "service_vm" {
  source = "file:///app/homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name              = "homelab-${var.service_name}"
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
  cpu_cores            = var.cpu_cores
  memory_mb            = var.memory_mb
  disk_size            = var.disk_size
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
