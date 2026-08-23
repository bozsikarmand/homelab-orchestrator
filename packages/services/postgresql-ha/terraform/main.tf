# PostgreSQL HA service wrapper — consumed by the orchestrator DeployEngine.
# Reuses homelab-core modules directly so that common infrastructure variables
# from _shared/infra-variables.tf are available.

# ---------------------------------------------------------------------------
# Service-specific variables
# ---------------------------------------------------------------------------

variable "vm_id" {
  description = "VM ID for the PostgreSQL HA node"
  type        = number
  default     = null
}

variable "ip_address" {
  description = "IP address for the PostgreSQL HA VM (CIDR format)"
  type        = string
  default     = ""
}

variable "gateway" {
  description = "Network gateway IP"
  type        = string
  default     = ""
}

variable "node_name" {
  description = "Patroni node name"
  type        = string
  default     = "postgresql-ha-1"
}

variable "node_index" {
  description = "Zero-based index of this node"
  type        = number
  default     = 0
}

variable "cluster_nodes" {
  description = "List of PostgreSQL HA cluster node IPs/hostnames"
  type        = list(string)
  default     = []
}

variable "postgres_version" {
  description = "PostgreSQL major version"
  type        = string
  default     = "16"
}

variable "superuser_password" {
  description = "PostgreSQL superuser password"
  type        = string
  sensitive   = true
  default     = ""
}

variable "repl_password" {
  description = "PostgreSQL replication user password"
  type        = string
  sensitive   = true
  default     = ""
}

variable "admin_username" {
  description = "Application/admin user name"
  type        = string
  default     = "admin"
}

variable "admin_password" {
  description = "Application/admin user password"
  type        = string
  sensitive   = true
  default     = ""
}

variable "admin_database" {
  description = "Application/admin database name"
  type        = string
  default     = "appdb"
}

variable "extra_databases" {
  description = "Extra databases/users to create"
  type = list(object({
    name     = string
    owner    = string
    password = string
  }))
  sensitive = true
  default   = []
}

variable "software_version" {
  description = "PostgreSQL software version tag"
  type        = string
  default     = "16"
}

# ---------------------------------------------------------------------------
# Modules
# ---------------------------------------------------------------------------

module "cloud_init_postgresql_ha" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-postgresql-ha"

  hostname            = var.node_name
  domain              = var.domain
  ssh_authorized_keys = var.ssh_public_keys
}

module "postgresql_ha_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name               = var.node_name
  vm_id                 = var.vm_id
  target_node           = var.proxmox_node
  storage_pool          = var.storage_pool
  ip_address            = var.ip_address
  gateway               = var.gateway
  cloud_init_ssh_keys   = var.ssh_public_keys
  cloud_init_user_data  = module.cloud_init_postgresql_ha.user_data
  cpu_cores             = 2
  memory_mb             = 4096
  disk_size             = "80G"
  cloud_image_datastore = var.cloud_image_datastore
  cloud_init_datastore  = var.cloud_init_datastore
  ssh_private_key_path  = var.ssh_private_key_path
  ssh_jump_host         = var.ssh_jump_host
  ssh_bastion_user      = var.ssh_bastion_user
  ssh_bastion_key_path  = var.ssh_bastion_key_path
  network_bridge        = var.network_bridge
  tags                  = ["homelab", "base-infra", "postgresql-ha", "terraform"]
}

module "provisioner_postgresql_ha" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-postgresql-ha"
  depends_on = [module.postgresql_ha_vm]

  ssh_host                 = module.postgresql_ha_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path

  node_name          = var.node_name
  node_index         = var.node_index
  cluster_nodes      = length(var.cluster_nodes) > 0 ? var.cluster_nodes : [module.postgresql_ha_vm.ip_address]
  postgres_version   = var.postgres_version
  superuser_password = var.superuser_password
  repl_password      = var.repl_password
  admin_username     = var.admin_username
  admin_password     = var.admin_password
  admin_database     = var.admin_database
  extra_databases    = var.extra_databases
}

# ---------------------------------------------------------------------------
# Outputs
# ---------------------------------------------------------------------------

output "vm_ip" {
  value = module.postgresql_ha_vm.ip_address
}

output "vm_id" {
  value = module.postgresql_ha_vm.vm_id
}

output "primary_endpoint" {
  value = "${module.postgresql_ha_vm.ip_address}:5433"
}

output "read_endpoint" {
  value = "${module.postgresql_ha_vm.ip_address}:5434"
}

output "patroni_api" {
  value = "${module.postgresql_ha_vm.ip_address}:7000"
}

output "admin_username" {
  value     = var.admin_username
  sensitive = false
}

output "admin_database" {
  value = var.admin_database
}

output "superuser_username" {
  value = "postgres"
}
