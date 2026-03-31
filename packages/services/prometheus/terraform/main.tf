# Prometheus + Grafana Monitoring Stack
#
# Common infrastructure variables (proxmox_node, ssh_*, network_bridge, etc.)
# are injected via _shared/infra-variables.tf by the DeployEngine.

variable "ip_address" {
  description = "IP address for monitoring VM (CIDR format)"
  type        = string
}

variable "gateway" {
  description = "Network gateway"
  type        = string
  default     = "192.168.100.1"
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

variable "orchestrator_api_url" {
  type    = string
  default = ""
}

variable "domain" {
  type    = string
  default = "armands.dev"
}

# --- VM ---

locals {
  orchestrator_url_host = var.orchestrator_api_url != "" ? replace(replace(var.orchestrator_api_url, "http://", ""), "/api", "") : ""
  domain                = var.domain
  ip_bare               = replace(var.ip_address, "/\\/\\d+$/", "")
}

module "monitoring_vm" {
  source = "file:///homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name              = "homelab-monitoring"
  vm_id                = var.vm_id
  target_node          = var.proxmox_node
  storage_pool         = var.storage_pool
  ip_address           = var.ip_address
  gateway              = var.gateway
  cloud_init_ssh_keys  = var.ssh_public_keys
  ssh_private_key_path = var.ssh_private_key_path
  ssh_jump_host        = var.ssh_jump_host
  ssh_bastion_user     = var.ssh_bastion_user
  ssh_bastion_key_path = var.ssh_bastion_key_path
  network_bridge       = var.network_bridge
  cpu_cores            = 2
  memory_mb            = 2048
  disk_size            = 60
  cloud_init_user_data = templatefile("${path.module}/cloud-init.yaml", {
    ssh_authorized_keys       = var.ssh_public_keys
    operator_ssh_public_key   = var.operator_ssh_public_key
    orchestrator_api_url_host = local.orchestrator_url_host
    prometheus_retention      = var.prometheus_retention
    grafana_admin_user        = var.grafana_admin_user
    grafana_admin_password    = var.grafana_admin_password
    domain                    = local.domain
    dashboard_json            = file("${path.module}/dashboards/homelab-overview.json")
  })
}

# --- Outputs ---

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
