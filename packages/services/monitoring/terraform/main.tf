# Monitoring service wrapper — consumed by the orchestrator DeployEngine.

variable "vm_id" {
  description = "VM ID for Monitoring"
  type        = number
  default     = null
}

variable "ip_address" {
  description = "IP address for Monitoring VM (CIDR format)"
  type        = string
  default     = ""
}

variable "gateway" {
  description = "Network gateway IP"
  type        = string
  default     = ""
}

variable "grafana_admin_password" {
  description = "Grafana admin password"
  type        = string
  sensitive   = true
  default     = ""
}

variable "software_version" {
  description = "Monitoring stack version tag"
  type        = string
  default     = "latest"
}

module "cloud_init_monitoring" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-monitoring"

  hostname            = "homelab-monitoring"
  domain              = var.domain
  ssh_authorized_keys = var.ssh_public_keys
}

module "monitoring_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name               = "homelab-monitoring"
  vm_id                 = var.vm_id
  target_node           = var.proxmox_node
  storage_pool          = var.storage_pool
  ip_address            = var.ip_address
  gateway               = var.gateway
  cloud_init_ssh_keys   = var.ssh_public_keys
  cloud_init_user_data  = module.cloud_init_monitoring.user_data
  cpu_cores             = 2
  memory_mb             = 4096
  disk_size             = "120G"
  cloud_image_datastore = var.cloud_image_datastore
  cloud_init_datastore  = var.cloud_init_datastore
  ssh_private_key_path  = var.ssh_private_key_path
  ssh_jump_host         = var.ssh_jump_host
  ssh_bastion_user      = var.ssh_bastion_user
  ssh_bastion_key_path  = var.ssh_bastion_key_path
  network_bridge        = var.network_bridge
  tags                  = ["homelab", "base-infra", "monitoring", "terraform"]
}

module "provisioner_monitoring" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-monitoring"
  depends_on = [module.monitoring_vm]

  ssh_host                 = module.monitoring_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path
  grafana_admin_password   = var.grafana_admin_password
  domain                   = var.domain
}

output "vm_ip" {
  value = module.monitoring_vm.ip_address
}

output "grafana_url" {
  value = "http://${module.monitoring_vm.ip_address}:3000"
}

output "victoriametrics_url" {
  value = "http://${module.monitoring_vm.ip_address}:8428"
}

output "loki_url" {
  value = "http://${module.monitoring_vm.ip_address}:3100"
}
