# PowerDNS service wrapper — consumed by the orchestrator DeployEngine.

variable "vm_id" {
  description = "VM ID for PowerDNS"
  type        = number
  default     = null
}

variable "ip_address" {
  description = "IP address for PowerDNS VM (CIDR format)"
  type        = string
  default     = ""
}

variable "gateway" {
  description = "Network gateway IP"
  type        = string
  default     = ""
}

variable "db_host" {
  description = "PostgreSQL backend host"
  type        = string
  default     = ""
}

variable "db_port" {
  description = "PostgreSQL backend port"
  type        = number
  default     = 5433
}

variable "db_name" {
  description = "PostgreSQL database name"
  type        = string
  default     = "powerdns"
}

variable "db_username" {
  description = "PostgreSQL username"
  type        = string
  default     = "powerdns"
}

variable "db_password" {
  description = "PostgreSQL password"
  type        = string
  sensitive   = true
  default     = ""
}

variable "api_key" {
  description = "PowerDNS API key"
  type        = string
  sensitive   = true
  default     = ""
}

variable "software_version" {
  description = "PowerDNS version tag"
  type        = string
  default     = "latest"
}

module "cloud_init_powerdns" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-powerdns"

  hostname            = "homelab-powerdns"
  domain              = var.domain
  ssh_authorized_keys = var.ssh_public_keys
}

module "powerdns_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name               = "homelab-powerdns"
  vm_id                 = var.vm_id
  target_node           = var.proxmox_node
  storage_pool          = var.storage_pool
  ip_address            = var.ip_address
  gateway               = var.gateway
  cloud_init_ssh_keys   = var.ssh_public_keys
  cloud_init_user_data  = module.cloud_init_powerdns.user_data
  cpu_cores             = 1
  memory_mb             = 2048
  disk_size             = "40G"
  cloud_image_datastore = var.cloud_image_datastore
  cloud_init_datastore  = var.cloud_init_datastore
  ssh_private_key_path  = var.ssh_private_key_path
  ssh_jump_host         = var.ssh_jump_host
  ssh_bastion_user      = var.ssh_bastion_user
  ssh_bastion_key_path  = var.ssh_bastion_key_path
  network_bridge        = var.network_bridge
  tags                  = ["homelab", "base-infra", "powerdns", "terraform"]
}

module "provisioner_powerdns" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-powerdns"
  depends_on = [module.powerdns_vm]

  ssh_host                 = module.powerdns_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path
  db_host                  = var.db_host
  db_port                  = var.db_port
  db_name                  = var.db_name
  db_username              = var.db_username
  db_password              = var.db_password
  api_key                  = var.api_key
}

output "vm_ip" {
  value = module.powerdns_vm.ip_address
}

output "api_url" {
  value = "http://${module.powerdns_vm.ip_address}:8081"
}

output "dns_endpoint" {
  value = "${module.powerdns_vm.ip_address}:53"
}
