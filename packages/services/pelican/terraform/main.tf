# Pelican Game Server Panel + Wings
#
# Deploys Panel (web UI) + Wings (game server daemon) on a single VM.
# Common infrastructure variables (proxmox_node, ssh_*, network_bridge, etc.)
# are injected via _shared/infra-variables.tf by the DeployEngine.

variable "ip_address" {
  description = "IP address for Pelican VM (CIDR format)"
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

variable "panel_admin_email" {
  type = string
}

variable "panel_admin_user" {
  type    = string
  default = "admin"
}

variable "panel_admin_password" {
  type      = string
  sensitive = true
}

variable "panel_db_password" {
  type      = string
  sensitive = true
}

variable "operator_ssh_public_key" {
  type    = string
  default = ""
}

variable "domain" {
  type    = string
  default = "armands.dev"
}

# --- VM ---

locals {
  domain  = var.domain
  ip_bare = replace(var.ip_address, "/\\/\\d+$/", "")
}

module "pelican_vm" {
  source = "file:///homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name              = "homelab-pelican"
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
  cpu_cores            = 4
  memory_mb            = 8192
  disk_size            = 120
  cloud_init_user_data = templatefile("${path.module}/cloud-init.yaml", {
    ssh_authorized_keys    = var.ssh_public_keys
    operator_ssh_public_key = var.operator_ssh_public_key
    panel_admin_email      = var.panel_admin_email
    panel_admin_user       = var.panel_admin_user
    panel_admin_password   = var.panel_admin_password
    panel_db_password      = var.panel_db_password
    domain                 = local.domain
  })
}

# --- Outputs ---

output "vm_ip" {
  value = local.ip_bare
}

output "vm_id" {
  value = var.vm_id
}

output "panel_url" {
  value = "https://pelican.${local.domain}"
}
