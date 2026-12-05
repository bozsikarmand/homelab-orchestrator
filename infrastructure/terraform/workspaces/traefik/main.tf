# Traefik Service - Terraform workspace
#
# Self-contained workspace for bootstrapping Traefik + Cloudflare Tunnel before
# the orchestrator DeployEngine is available.

variable "vm_id" {
  description = "VM ID for Traefik"
  type        = number
  default     = null
}

variable "ip_address" {
  description = "IP address for Traefik VM (CIDR format)"
  type        = string
  default     = ""
}

variable "gateway" {
  description = "Network gateway IP"
  type        = string
  default     = ""
}

variable "orchestrator_api_url" {
  description = "Orchestrator API URL for Traefik HTTP provider"
  type        = string
  default     = ""
}

variable "traefik_enable_dashboard" {
  description = "Enable Traefik dashboard"
  type        = bool
  default     = true
}

variable "traefik_dashboard_auth_mode" {
  description = "Dashboard authentication mode: none, basic_auth, or cf_access"
  type        = string
  default     = "cf_access"
}

variable "traefik_dashboard_user" {
  description = "Dashboard username"
  type        = string
  default     = "admin"
}

variable "traefik_dashboard_password" {
  description = "Dashboard password"
  type        = string
  default     = ""
  sensitive   = true
}

variable "traefik_acme_email" {
  description = "ACME email for Let's Encrypt"
  type        = string
  default     = ""
}

variable "orchestrator_public_url" {
  description = "Orchestrator public URL for OAuth redirect URIs"
  type        = string
  default     = "https://orchestrator.armands.dev"
}

variable "software_version" {
  description = "Traefik software version"
  type        = string
  default     = "3.6.11"
}

module "cloud_init_proxy" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-proxy"

  hostname            = "homelab-traefik"
  username            = "deploy"
  ssh_authorized_keys = var.ssh_public_keys
}

module "traefik_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name                 = "homelab-traefik"
  vm_id                   = var.vm_id
  target_node             = var.proxmox_node
  storage_pool            = var.storage_pool
  ip_address              = var.ip_address
  gateway                 = var.gateway
  cloud_init_ssh_keys     = var.ssh_public_keys
  cloud_init_user_data    = module.cloud_init_proxy.user_data
  cpu_cores               = 1
  memory_mb               = 2048
  disk_size               = "40G"
  network_bridge          = var.network_bridge
  cloud_image_datastore   = var.cloud_image_datastore
  cloud_init_datastore    = var.cloud_init_datastore
  ssh_private_key_path    = var.ssh_private_key_path
  ssh_jump_host           = var.ssh_jump_host
  ssh_bastion_user        = var.ssh_bastion_user
  ssh_bastion_key_path    = var.ssh_bastion_key_path
  tags                    = ["homelab", "base-infra", "traefik", "terraform"]
  install_mode            = "kickstart"
  tpm_state_enabled       = true
  oemdrv_iso_name         = "traefik-oemdrv.iso"
  fde_recovery_passphrase = random_password.fde_recovery.result
}

module "provisioner_proxy" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-proxy"
  depends_on = [module.traefik_vm]

  ssh_host                  = module.traefik_vm.ip_address
  ssh_private_key_path      = var.ssh_private_key_path
  bastion_host              = var.ssh_jump_host
  bastion_user              = var.ssh_bastion_user
  bastion_private_key_path  = var.ssh_bastion_key_path
  domain                    = var.domain
  traefik_version           = var.software_version
  cloudflare_tunnel_enabled = false
  cloudflare_tunnel_token   = ""
  http_provider_url         = var.orchestrator_api_url != "" ? "${var.orchestrator_api_url}/api/traefik/config" : ""
  warp_access_enabled       = true
  wstunnel_enabled          = false
}

output "vm_ip" {
  value = module.traefik_vm.ip_address
}

output "vm_id" {
  value = module.traefik_vm.vm_id
}

output "dashboard_url" {
  value = "http://127.0.0.1:8081/dashboard/ (via SSH tunnel to ${module.traefik_vm.ip_address})"
}


# Full-disk encryption (ADR-005, install-time model): Anaconda installs onto
# LUKS via the OEMDRV kickstart, the vTPM is enrolled in %post. This module
# verifies, finalizes the boot (ejects the passphrase-bearing OEMDRV ISO),
# proves an unattended reboot, and escrows the recovery key to OpenBao
# (mirror to BWS with scripts/fde-keys.sh pull-openbao traefik).
resource "random_password" "fde_recovery" {
  length  = 40
  special = false
}

module "provisioner_fde_finalize" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-fde-finalize"
  depends_on = [module.provisioner_proxy]

  ssh_host                 = module.traefik_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path
  proxmox_host             = "192.168.1.156"
  proxmox_ssh_user         = "root"
  proxmox_ssh_key_path     = "/home/deploy/.ssh/homeserver"
  vm_id                    = var.vm_id
  vm_name                  = "traefik"
  oemdrv_iso               = "local:iso/traefik-oemdrv.iso"
  recovery_passphrase      = random_password.fde_recovery.result
  openbao_addr             = "https://192.168.100.101:8200"
  openbao_token_ssh_target = "deploy@192.168.100.101"
}

output "fde_recovery_sha256" {
  value     = sha256(random_password.fde_recovery.result)
  sensitive = true
}
