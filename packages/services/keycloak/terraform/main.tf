# Keycloak Service - Terraform Module
#
# Wraps homelab-core modules for orchestrator-managed deployment.
# Provider credentials come from environment variables (PM_API_URL, PM_API_TOKEN_ID, PM_API_TOKEN_SECRET).

# ---------------------------------------------------------------------------
# Infrastructure variables (injected by DeployEngine)
# ---------------------------------------------------------------------------

variable "proxmox_node" {
  description = "Proxmox node name"
  type        = string
}

variable "storage_pool" {
  description = "Proxmox storage pool for VM disks"
  type        = string
  default     = "local-lvm"
}

variable "ssh_public_keys" {
  description = "SSH public keys for VM access"
  type        = list(string)
}

variable "ssh_private_key_path" {
  description = "Path to SSH private key for provisioners"
  type        = string
}

variable "vm_id" {
  description = "VM ID for Keycloak"
  type        = number
  default     = null
}

variable "ip_address" {
  description = "IP address for Keycloak VM (CIDR format)"
  type        = string
  default     = "192.168.100.22/24"
}

variable "gateway" {
  description = "Network gateway IP"
  type        = string
  default     = "192.168.100.1"
}

variable "ssh_jump_host" {
  description = "SSH bastion/jump host (e.g. root@proxmox-ip)"
  type        = string
  default     = null
}

variable "ssh_bastion_user" {
  description = "SSH user for the bastion/jump host"
  type        = string
  default     = "root"
}

variable "ssh_bastion_key_path" {
  description = "Path to SSH private key for the bastion/jump host"
  type        = string
  default     = null
}

# ---------------------------------------------------------------------------
# Service-specific variables (from user config via variableMapping)
# ---------------------------------------------------------------------------

variable "keycloak_admin_user" {
  description = "Admin username"
  type        = string
  default     = "admin"
}

variable "keycloak_admin_password" {
  description = "Admin password"
  type        = string
  sensitive   = true
  default     = ""
}

variable "keycloak_hostname" {
  description = "Public hostname"
  type        = string
  default     = ""
}

variable "keycloak_db_vendor" {
  description = "Database vendor"
  type        = string
  default     = "postgres"
}

variable "keycloak_db_password" {
  description = "Database password"
  type        = string
  default     = ""
  sensitive   = true
}

variable "keycloak_enable_metrics" {
  description = "Enable metrics"
  type        = bool
  default     = true
}

variable "keycloak_java_opts" {
  description = "JVM options"
  type        = string
  default     = "-Xms512m -Xmx1024m"
}

# ---------------------------------------------------------------------------
# Modules
# ---------------------------------------------------------------------------

module "cloud_init_keycloak" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-keycloak"

  hostname            = "homelab-keycloak"
  username            = "deploy"
  ssh_authorized_keys = var.ssh_public_keys
}

module "keycloak_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name              = "homelab-keycloak"
  vm_id                = var.vm_id
  target_node          = var.proxmox_node
  storage_pool         = var.storage_pool
  ip_address           = var.ip_address
  gateway              = var.gateway
  cloud_init_ssh_keys  = var.ssh_public_keys
  cloud_init_user_data = module.cloud_init_keycloak.user_data
  cpu_cores            = 2
  memory_mb            = 4096
  disk_size            = "40G"
  ssh_private_key_path = var.ssh_private_key_path
  ssh_jump_host        = var.ssh_jump_host
  ssh_bastion_user     = var.ssh_bastion_user
  ssh_bastion_key_path = var.ssh_bastion_key_path
}

module "provisioner_keycloak" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-keycloak"
  depends_on = [module.keycloak_vm]

  ssh_host             = module.keycloak_vm.ip_address
  ssh_private_key_path = var.ssh_private_key_path
  bastion_host         = var.ssh_jump_host
  bastion_user         = var.ssh_bastion_user
  domain               = var.keycloak_hostname
  admin_user           = var.keycloak_admin_user
  admin_password       = var.keycloak_admin_password
  db_password          = var.keycloak_db_password
}

# ---------------------------------------------------------------------------
# Outputs
# ---------------------------------------------------------------------------

output "vm_ip" {
  value = module.keycloak_vm.ip_address
}

output "vm_id" {
  value = module.keycloak_vm.vm_id
}

output "admin_url" {
  value = "https://${module.keycloak_vm.ip_address}:8443/admin"
}

output "realm_url" {
  value = "https://${module.keycloak_vm.ip_address}:8443/realms/master"
}
