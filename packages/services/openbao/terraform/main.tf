# OpenBao Service - Terraform Module
#
# Wraps homelab-core modules for orchestrator-managed deployment.
# Provider credentials come from environment variables (PM_API_URL, PM_API_TOKEN_ID, PM_API_TOKEN_SECRET).
#
# Common infrastructure variables (proxmox_node, ssh_*, network_bridge, etc.)
# are injected via _shared/infra-variables.tf by the DeployEngine.

# ---------------------------------------------------------------------------
# Infrastructure variables (service-specific)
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

variable "vm_id" {
  description = "VM ID for OpenBao"
  type        = number
  default     = null
}

variable "ip_address" {
  description = "IP address for OpenBao VM (CIDR format)"
  type        = string
  default     = ""
}

variable "gateway" {
  description = "Network gateway IP"
  type        = string
  default     = ""
}

# ---------------------------------------------------------------------------
# Service-specific variables (from user config via variableMapping)
# ---------------------------------------------------------------------------

variable "openbao_enable_tls" {
  description = "Enable TLS"
  type        = bool
  default     = true
}

variable "openbao_enable_ui" {
  description = "Enable Web UI"
  type        = bool
  default     = true
}

variable "openbao_storage_backend" {
  description = "Storage backend"
  type        = string
  default     = "file"
}

variable "openbao_admin_password" {
  description = "Admin password"
  type        = string
  default     = ""
  sensitive   = true
}

variable "openbao_kv_mount_path" {
  description = "KV mount path"
  type        = string
  default     = "secret"
}

variable "openbao_enable_database_engine" {
  description = "Enable Database secret engine"
  type        = bool
  default     = true
}

variable "openbao_enable_audit_log" {
  description = "Enable audit logging"
  type        = bool
  default     = true
}

variable "openbao_shamir_shares" {
  description = "Shamir key shares"
  type        = number
  default     = 3
}

variable "openbao_shamir_threshold" {
  description = "Shamir threshold"
  type        = number
  default     = 2
}

variable "orchestrator_public_url" {
  description = "Orchestrator public URL for OAuth redirect URIs (must match what the browser sees)"
  type        = string
  default     = ""
}

variable "software_version" {
  description = "OpenBao software version (injected from versions.json)"
  type        = string
  default     = "2.5.1"
}

# ---------------------------------------------------------------------------
# Modules
# ---------------------------------------------------------------------------

module "cloud_init_openbao" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-openbao"

  hostname            = "homelab-openbao"
  username            = "deploy"
  ssh_authorized_keys = var.ssh_public_keys
}

module "openbao_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name              = "homelab-openbao"
  vm_id                = var.vm_id
  target_node          = var.proxmox_node
  storage_pool         = var.storage_pool
  ip_address           = var.ip_address
  gateway              = var.gateway
  cloud_init_ssh_keys  = var.ssh_public_keys
  cloud_init_user_data = module.cloud_init_openbao.user_data
  cpu_cores            = 1
  memory_mb            = 2048
  disk_size            = "40G"
  ssh_private_key_path = var.ssh_private_key_path
  ssh_jump_host        = var.ssh_jump_host
  ssh_bastion_user     = var.ssh_bastion_user
  ssh_bastion_key_path = var.ssh_bastion_key_path
  network_bridge       = var.network_bridge
}

module "provisioner_openbao" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-openbao"
  depends_on = [module.openbao_vm]

  ssh_host                 = module.openbao_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path
  api_addr                 = "${var.openbao_enable_tls ? "https" : "http"}://${module.openbao_vm.ip_address}:8200"
  enable_tls               = var.openbao_enable_tls
  enable_ui                = var.openbao_enable_ui
  storage_backend          = var.openbao_storage_backend
  admin_password           = var.openbao_admin_password
  kv_mount_path            = var.openbao_kv_mount_path
  enable_database_engine   = var.openbao_enable_database_engine
  enable_audit_log         = var.openbao_enable_audit_log
  shamir_shares            = var.openbao_shamir_shares
  shamir_threshold         = var.openbao_shamir_threshold
  openbao_version          = var.software_version
}

# ---------------------------------------------------------------------------
# Outputs
# ---------------------------------------------------------------------------

output "vm_ip" {
  value = module.openbao_vm.ip_address
}

output "vm_id" {
  value = module.openbao_vm.vm_id
}

output "api_addr" {
  value = "${var.openbao_enable_tls ? "https" : "http"}://${module.openbao_vm.ip_address}:8200"
}

output "credentials_info" {
  value = "SSH into VM and run: cat ~/.openbao/approle-credentials.json"
}
