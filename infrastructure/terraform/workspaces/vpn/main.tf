terraform {
  required_version = ">= 1.5.0"
}

# ---------------------------------------------------------------------------
# Infrastructure variables (service-specific)
# ---------------------------------------------------------------------------

variable "vm_id" {
  description = "VM ID for VPN"
  type        = number
  default     = null
}

variable "ip_address" {
  description = "IP address for VPN VM (CIDR format)"
  type        = string
  default     = ""
}

variable "gateway" {
  description = "Network gateway IP"
  type        = string
  default     = ""
}

variable "domain" {
  description = "Base domain for the homelab"
  type        = string
  default     = ""
}

variable "wstunnel_domain" {
  description = "Public hostname for the VPN endpoint"
  type        = string
  default     = ""
}

variable "wstunnel_prefix" {
  description = "Secret WebSocket upgrade path prefix"
  type        = string
  sensitive   = true
  default     = ""
}

variable "wg_easy_ui_password" {
  description = "Initial admin password for wg-easy UI"
  type        = string
  sensitive   = true
  default     = ""
}

# ---------------------------------------------------------------------------
# Modules
# ---------------------------------------------------------------------------

module "cloud_init_vpn" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-base"

  hostname            = "homelab-vpn"
  username            = "deploy"
  ssh_authorized_keys = var.ssh_public_keys
  packages            = ["podman", "wireguard-tools", "chrony", "curl", "jq"]
  runcmd = [
    "loginctl enable-linger deploy",
    "mkdir -p /home/deploy/Projects",
  ]
}

module "vpn_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name               = "homelab-vpn"
  vm_id                 = var.vm_id
  target_node           = var.proxmox_node
  storage_pool          = var.storage_pool
  ip_address            = var.ip_address
  gateway               = var.gateway
  cloud_init_ssh_keys   = var.ssh_public_keys
  cloud_init_user_data  = module.cloud_init_vpn.user_data
  cpu_cores             = 1
  memory_mb             = 1024
  disk_size             = "40G"
  network_bridge        = var.network_bridge
  cloud_image_datastore = var.cloud_image_datastore
  cloud_init_datastore  = var.cloud_init_datastore
  ssh_private_key_path  = var.ssh_private_key_path
  ssh_jump_host         = var.ssh_jump_host
  ssh_bastion_user      = var.ssh_bastion_user
  ssh_bastion_key_path  = var.ssh_bastion_key_path
  startup_order         = 20
  tags                  = ["homelab", "base-infra", "vpn", "terraform"]
}

module "provisioner_vpn" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-vpn"
  depends_on = [module.vpn_vm]

  ssh_host                 = module.vpn_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path
  domain                   = var.domain
  wstunnel_domain          = var.wstunnel_domain
  wstunnel_prefix          = var.wstunnel_prefix
  wg_easy_ui_password      = var.wg_easy_ui_password
}

# ---------------------------------------------------------------------------
# Outputs
# ---------------------------------------------------------------------------

output "vm_ip" {
  value = module.vpn_vm.ip_address
}

output "vm_id" {
  value = module.vpn_vm.vm_id
}
