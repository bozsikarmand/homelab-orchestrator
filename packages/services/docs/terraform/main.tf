# Documentation Site — Terraform Module
#
# Deploys a lightweight VM with nginx + VitePress docs.
# Auto-updates from git every 15 minutes.

# ---------------------------------------------------------------------------
# Infrastructure variables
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
  description = "VM ID"
  type        = number
  default     = null
}

variable "ip_address" {
  description = "IP address (CIDR format)"
  type        = string
  default     = ""
}

variable "gateway" {
  description = "Network gateway IP"
  type        = string
  default     = ""
}

# ---------------------------------------------------------------------------
# Service-specific variables
# ---------------------------------------------------------------------------

variable "docs_repo_url" {
  description = "Git URL of the documentation repository"
  type        = string
}

variable "docs_branch" {
  description = "Git branch to deploy"
  type        = string
  default     = "main"
}

variable "docs_hostname" {
  description = "Public hostname for docs"
  type        = string
  default     = ""
}

# ---------------------------------------------------------------------------
# Shared infra variables (injected by deploy engine)
# ---------------------------------------------------------------------------

variable "proxmox_node" {
  type    = string
  default = "pve"
}

variable "ssh_public_keys" {
  type    = list(string)
  default = []
}

variable "ssh_private_key_path" {
  type    = string
  default = ""
}

variable "ssh_jump_host" {
  type    = string
  default = ""
}

variable "ssh_bastion_user" {
  type    = string
  default = "root"
}

variable "ssh_bastion_key_path" {
  type    = string
  default = ""
}

variable "storage_pool" {
  type    = string
  default = "local-lvm"
}

variable "orchestrator_api_url" {
  type    = string
  default = ""
}

variable "domain" {
  type    = string
  default = ""
}

variable "software_version" {
  type    = string
  default = "1.0.0"
}

# ---------------------------------------------------------------------------
# VM
# ---------------------------------------------------------------------------

module "docs_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  name             = "homelab-docs"
  vm_id            = var.vm_id
  node_name        = var.proxmox_node
  ip_address       = var.ip_address
  gateway          = var.gateway
  cores            = 1
  memory           = 1024
  disk_size        = 10
  storage_pool     = var.storage_pool
  user_data        = module.cloud_init_docs.user_data
  ssh_public_keys  = var.ssh_public_keys
}

module "cloud_init_docs" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-docs"

  hostname            = "homelab-docs"
  ssh_authorized_keys = var.ssh_public_keys
}

# ---------------------------------------------------------------------------
# Provisioner
# ---------------------------------------------------------------------------

module "provisioner_docs" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-docs"
  depends_on = [module.docs_vm]

  ssh_host                 = module.docs_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path
  docs_repo_url            = var.docs_repo_url
  docs_branch              = var.docs_branch
  docs_domain              = var.docs_hostname != "" ? var.docs_hostname : (var.domain != "" ? "docs.${var.domain}" : "")
}

# ---------------------------------------------------------------------------
# Outputs
# ---------------------------------------------------------------------------

output "vm_ip" {
  value = module.docs_vm.ip_address
}

output "vm_id" {
  value = module.docs_vm.vm_id
}

output "docs_url" {
  value = var.docs_hostname != "" ? "https://${var.docs_hostname}" : "http://${module.docs_vm.ip_address}"
}
