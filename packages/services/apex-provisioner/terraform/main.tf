# APEX Provisioner Service - Terraform Module
#
# Deploys the APEX Provisioner Platform as a VM via the orchestrator.
# Uses homelab-core proxmox-vm module and apex-provisioner-platform provisioner.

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
  description = "VM ID for APEX Provisioner"
  type        = number
  default     = null
}

variable "ip_address" {
  description = "IP address for VM (CIDR format)"
  type        = string
  default     = ""
}

variable "gateway" {
  description = "Network gateway IP"
  type        = string
  default     = ""
}

variable "ssh_jump_host" {
  description = "SSH bastion/jump host"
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

variable "domain" {
  description = "Domain for the platform"
  type        = string
  default     = "_"
}

variable "db_password" {
  description = "PostgreSQL password"
  type        = string
  default     = ""
  sensitive   = true
}

variable "redis_password" {
  description = "Redis password"
  type        = string
  default     = ""
  sensitive   = true
}

variable "jwt_secret" {
  description = "JWT signing secret"
  type        = string
  default     = ""
  sensitive   = true
}

variable "openbao_address" {
  description = "OpenBao server address"
  type        = string
  default     = ""
}

variable "openbao_role_id" {
  description = "OpenBao AppRole Role ID"
  type        = string
  default     = ""
  sensitive   = true
}

variable "openbao_secret_id" {
  description = "OpenBao AppRole Secret ID"
  type        = string
  default     = ""
  sensitive   = true
}

variable "app_git_repo" {
  description = "Git repository URL"
  type        = string
  default     = ""
}

variable "orchestrator_public_url" {
  description = "Orchestrator public URL for OAuth redirect URIs (must match what the browser sees)"
  type        = string
  default     = ""
}

variable "git_deploy_key_b64" {
  description = "Git deploy key (base64)"
  type        = string
  default     = ""
  sensitive   = true
}

# ---------------------------------------------------------------------------
# Modules
# ---------------------------------------------------------------------------

module "cloud_init" {
  source = "../../../../../apex-provisioner-platform/infrastructure/terraform/modules/cloud-init"

  hostname            = "apex-provisioner"
  username            = "deploy"
  ssh_authorized_keys = var.ssh_public_keys
}

module "platform_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name              = "apex-provisioner"
  vm_id                = var.vm_id
  target_node          = var.proxmox_node
  storage_pool         = var.storage_pool
  ip_address           = var.ip_address
  gateway              = var.gateway
  cloud_init_ssh_keys  = var.ssh_public_keys
  cloud_init_user_data = module.cloud_init.user_data
  cpu_cores            = 2
  memory_mb            = 4096
  disk_size            = "40G"
  ssh_private_key_path = var.ssh_private_key_path
  ssh_jump_host        = var.ssh_jump_host
  ssh_bastion_user     = var.ssh_bastion_user
  ssh_bastion_key_path = var.ssh_bastion_key_path
}

module "provisioner" {
  source     = "../../../../../apex-provisioner-platform/infrastructure/terraform/modules/provisioner"
  depends_on = [module.platform_vm]

  vm_id                = module.platform_vm.vm_id
  ssh_host             = module.platform_vm.ip_address
  ssh_private_key_path = var.ssh_private_key_path
  bastion_host         = var.ssh_jump_host
  bastion_user         = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path
  db_password          = var.db_password
  redis_password       = var.redis_password
  domain               = var.domain
  app_git_repo         = var.app_git_repo
  git_deploy_key       = var.git_deploy_key_b64 != "" ? base64decode(var.git_deploy_key_b64) : ""

  # OpenBao AppRole credentials so the APEX platform can read tenant secrets
  # from the secret/apex-provisioner KV path instead of relying on static keys.
  # The downstream provisioner module must accept these variables.
  openbao_address   = var.openbao_address
  openbao_role_id   = var.openbao_role_id
  openbao_secret_id = var.openbao_secret_id
}

# ---------------------------------------------------------------------------
# Outputs
# ---------------------------------------------------------------------------

output "vm_ip" {
  value = module.platform_vm.ip_address
}

output "vm_id" {
  value = module.platform_vm.vm_id
}

output "web_url" {
  value = "http://${module.platform_vm.ip_address}"
}

output "api_url" {
  value = "http://${module.platform_vm.ip_address}/api"
}
