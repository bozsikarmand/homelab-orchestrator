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

  vm_name                 = "homelab-openbao"
  vm_id                   = var.vm_id
  target_node             = var.proxmox_node
  storage_pool            = var.storage_pool
  ip_address              = var.ip_address
  gateway                 = var.gateway
  cloud_init_ssh_keys     = var.ssh_public_keys
  cloud_init_user_data    = module.cloud_init_openbao.user_data
  cpu_cores               = 1
  memory_mb               = 2048
  disk_size               = "40G"
  cloud_image_datastore   = var.cloud_image_datastore
  cloud_init_datastore    = var.cloud_init_datastore
  ssh_private_key_path    = var.ssh_private_key_path
  ssh_jump_host           = var.ssh_jump_host
  ssh_bastion_user        = var.ssh_bastion_user
  ssh_bastion_key_path    = var.ssh_bastion_key_path
  network_bridge          = var.network_bridge
  tags                    = ["homelab", "base-infra", "openbao", "terraform"]
  install_mode            = "kickstart"
  tpm_state_enabled       = true
  oemdrv_iso_name         = "openbao-oemdrv.iso"
  fde_recovery_passphrase = random_password.fde_recovery.result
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
  enable_audit_log         = false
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


# Full-disk encryption (ADR-005, install-time model): Anaconda installs onto
# LUKS via the OEMDRV kickstart, the vTPM is enrolled in %post. This module
# verifies, finalizes the boot (ejects the passphrase-bearing OEMDRV ISO),
# proves an unattended reboot, and escrows the recovery key to OpenBao
# (mirror to BWS with scripts/fde-keys.sh pull-openbao openbao).
resource "random_password" "fde_recovery" {
  length  = 40
  special = false
}

module "provisioner_fde_finalize" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-fde-finalize"
  depends_on = [module.provisioner_openbao]

  ssh_host                 = module.openbao_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path
  proxmox_host             = "192.168.1.156"
  proxmox_ssh_user         = "root"
  proxmox_ssh_key_path     = "/home/deploy/.ssh/homeserver"
  vm_id                    = var.vm_id
  vm_name                  = "openbao"
  oemdrv_iso               = "local:iso/openbao-oemdrv.iso"
  recovery_passphrase      = random_password.fde_recovery.result
  openbao_addr             = "https://192.168.100.101:8200"
  openbao_token_ssh_target = "deploy@192.168.100.101"
}

output "fde_recovery_sha256" {
  value     = sha256(random_password.fde_recovery.result)
  sensitive = true
}
