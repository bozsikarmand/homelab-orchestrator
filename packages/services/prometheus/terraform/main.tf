# Prometheus + Grafana Monitoring Stack
#
# Uses cloud-init-base for VM setup + provisioner-prometheus for service install.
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

variable "ip_address" {
  description = "IP address for monitoring VM (CIDR format)"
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

variable "prometheus_retention" {
  type    = string
  default = "30d"
}

variable "grafana_admin_user" {
  type    = string
  default = "admin"
}

variable "grafana_admin_password" {
  type      = string
  sensitive = true
}

variable "operator_ssh_public_key" {
  type    = string
  default = ""
}

variable "orchestrator_public_url" {
  description = "Orchestrator public URL for OAuth redirect URIs (must match what the browser sees)"
  type        = string
  default     = ""
}

variable "orchestrator_api_url" {
  type    = string
  default = ""
}

variable "domain" {
  type    = string
  default = ""
}

# ---------------------------------------------------------------------------
# Locals
# ---------------------------------------------------------------------------

locals {
  orchestrator_url_host = var.orchestrator_api_url != "" ? replace(replace(var.orchestrator_api_url, "http://", ""), "/\\/api\\/?$/", "") : ""
  ip_bare               = replace(var.ip_address, "/\\/\\d+$/", "")
  all_ssh_keys          = compact(concat(var.ssh_public_keys, var.operator_ssh_public_key != "" ? [var.operator_ssh_public_key] : []))
}

# ---------------------------------------------------------------------------
# Cloud-init (base module — handles user, SSH keys, packages)
# ---------------------------------------------------------------------------

module "cloud_init" {
  source              = "file:///app/homelab-core/infrastructure/terraform/modules/cloud-init-base"
  hostname            = "homelab-monitoring"
  ssh_authorized_keys = local.all_ssh_keys
  packages            = ["podman", "firewalld"]
  runcmd = [
    "loginctl enable-linger deploy",
  ]
}

# ---------------------------------------------------------------------------
# VM
# ---------------------------------------------------------------------------

module "monitoring_vm" {
  source = "file:///app/homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name              = "homelab-monitoring"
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
  cpu_cores            = 2
  memory_mb            = 2048
  disk_size            = 60
}

# ---------------------------------------------------------------------------
# Provisioner (installs Prometheus + Grafana + Alertmanager)
# ---------------------------------------------------------------------------

module "provisioner_prometheus" {
  source = "file:///app/homelab-core/infrastructure/terraform/modules/provisioner-prometheus"

  vm_ip                    = local.ip_bare
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path
  prometheus_retention     = var.prometheus_retention
  grafana_admin_user       = var.grafana_admin_user
  grafana_admin_password   = var.grafana_admin_password
  orchestrator_host        = local.orchestrator_url_host
  domain                   = var.domain
  dashboard_json_path      = "${path.module}/dashboards/homelab-overview.json"
  depends_on_resource      = module.monitoring_vm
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

output "grafana_url" {
  value = "http://${local.ip_bare}:3000"
}

output "prometheus_url" {
  value = "http://${local.ip_bare}:9090"
}
