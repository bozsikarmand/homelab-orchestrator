terraform {
  required_version = ">= 1.5.0"
}

# ---------------------------------------------------------------------------
# Infrastructure variables (service-specific)
# ---------------------------------------------------------------------------

variable "vm_id" {
  description = "VM ID for Cloudflare Edge"
  type        = number
  default     = null
}

variable "ip_address" {
  description = "IP address for Edge VM (CIDR format)"
  type        = string
  default     = ""
}

variable "gateway" {
  description = "Network gateway IP"
  type        = string
  default     = ""
}

variable "cloudflare_tunnel_token" {
  description = "Cloudflare Tunnel token"
  type        = string
  sensitive   = true
  default     = ""
}

# ---------------------------------------------------------------------------
# Modules
# ---------------------------------------------------------------------------

module "cloud_init_edge" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-base"

  hostname            = "homelab-edge"
  username            = "deploy"
  ssh_authorized_keys = var.ssh_public_keys
  packages            = ["curl", "jq"]
  runcmd = [
    "loginctl enable-linger deploy",
    "mkdir -p /home/deploy/Projects",
  ]
}

module "edge_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name               = "homelab-edge"
  vm_id                 = var.vm_id
  target_node           = var.proxmox_node
  storage_pool          = var.storage_pool
  ip_address            = var.ip_address
  gateway               = var.gateway
  cloud_init_ssh_keys   = var.ssh_public_keys
  cloud_init_user_data  = module.cloud_init_edge.user_data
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
  startup_order         = 5
  tags                  = ["homelab", "base-infra", "edge", "terraform"]
}

module "provisioner_edge" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-edge"
  depends_on = [module.edge_vm]

  ssh_host                 = module.edge_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path
  cloudflare_tunnel_token  = var.cloudflare_tunnel_token
}

# ---------------------------------------------------------------------------
# Outputs
# ---------------------------------------------------------------------------

output "vm_ip" {
  value = module.edge_vm.ip_address
}

output "vm_id" {
  value = module.edge_vm.vm_id
}
