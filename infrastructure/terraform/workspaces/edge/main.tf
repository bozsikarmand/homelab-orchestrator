terraform {
  required_version = ">= 1.5.0"
}

# ---------------------------------------------------------------------------
# Infrastructure variables (service-specific)
# ---------------------------------------------------------------------------

variable "vm_id" {
  description = "VM ID for Cloudflare Edge"
  type        = number
  default     = 104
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
  fde_enabled           = true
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

# Full-disk encryption (ADR-005): runs LAST — it copies the finished system
# into the LUKS root. Recovery passphrase is escrowed to OpenBao
# (orchestrator/infra/fde/edge) after the first verified encrypted boot;
# mirror it to BWS with scripts/fde-keys.sh pull-openbao edge.
resource "random_password" "fde_recovery" {
  length  = 40
  special = false
}

module "provisioner_fde" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-fde"
  depends_on = [module.provisioner_edge]

  ssh_host                 = module.edge_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path
  # host-side steps (boot flip / reboot / wipe) run ON the bootstrap VM: the
  # chain copies the bastion key there and authorizes it on Proxmox root for
  # the deploy duration (ssh_jump_host is null in this context - the 100.x
  # net is directly reachable, so VM-side SSH needs no jump either)
  proxmox_host             = "192.168.1.156"
  proxmox_ssh_user         = "root"
  proxmox_ssh_key_path     = "/home/deploy/.ssh/homeserver"
  vm_id                    = var.vm_id
  vm_name                  = "edge"
  recovery_passphrase      = random_password.fde_recovery.result
  openbao_addr             = "https://192.168.100.101:8200"
  openbao_token_ssh_target = "deploy@192.168.100.101"
}

output "fde_recovery_sha256" {
  value     = sha256(random_password.fde_recovery.result)
  sensitive = true
}
