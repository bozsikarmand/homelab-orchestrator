# WireGuard service wrapper — consumed by the orchestrator DeployEngine.

variable "vm_id" {
  description = "VM ID for WireGuard"
  type        = number
  default     = null
}

variable "ip_address" {
  description = "IP address for WireGuard VM (CIDR format)"
  type        = string
  default     = ""
}

variable "gateway" {
  description = "Network gateway IP"
  type        = string
  default     = ""
}

variable "listen_port" {
  description = "WireGuard UDP listen port"
  type        = number
  default     = 51820
}

variable "vpn_subnet" {
  description = "WireGuard VPN subnet"
  type        = string
  default     = "10.200.200.0/24"
}

variable "server_ip" {
  description = "Server IP inside the VPN subnet"
  type        = string
  default     = "10.200.200.1"
}

variable "peers" {
  description = "List of peer configurations {name, allowed_ips}"
  type = list(object({
    name        = string
    allowed_ips = string
  }))
  default = [
    { name = "laptop", allowed_ips = "0.0.0.0/0" },
    { name = "phone", allowed_ips = "0.0.0.0/0" }
  ]
}

variable "software_version" {
  description = "WireGuard version tag"
  type        = string
  default     = "latest"
}

module "cloud_init_wireguard" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-wireguard"

  hostname            = "homelab-wireguard"
  domain              = var.domain
  ssh_authorized_keys = var.ssh_public_keys
}

module "wireguard_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name               = "homelab-wireguard"
  vm_id                 = var.vm_id
  target_node           = var.proxmox_node
  storage_pool          = var.storage_pool
  ip_address            = var.ip_address
  gateway               = var.gateway
  cloud_init_ssh_keys   = var.ssh_public_keys
  cloud_init_user_data  = module.cloud_init_wireguard.user_data
  cpu_cores             = 1
  memory_mb             = 1024
  disk_size             = "20G"
  cloud_image_datastore = var.cloud_image_datastore
  cloud_init_datastore  = var.cloud_init_datastore
  ssh_private_key_path  = var.ssh_private_key_path
  ssh_jump_host         = var.ssh_jump_host
  ssh_bastion_user      = var.ssh_bastion_user
  ssh_bastion_key_path  = var.ssh_bastion_key_path
  network_bridge        = var.network_bridge
  tags                  = ["homelab", "base-infra", "wireguard", "terraform"]
}

module "provisioner_wireguard" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-wireguard"
  depends_on = [module.wireguard_vm]

  ssh_host                 = module.wireguard_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path
  listen_port              = var.listen_port
  vpn_subnet               = var.vpn_subnet
  server_ip                = var.server_ip
  peers                    = var.peers
}

output "vm_ip" {
  value = module.wireguard_vm.ip_address
}

output "endpoint" {
  value = "${module.wireguard_vm.ip_address}:${var.listen_port}"
}

output "vpn_subnet" {
  value = var.vpn_subnet
}
