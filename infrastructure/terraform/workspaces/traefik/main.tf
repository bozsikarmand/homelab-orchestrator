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

variable "traefik_enable_cloudflare" {
  description = "Enable Cloudflare tunnel"
  type        = bool
  default     = false
}

variable "cloudflare_tunnel_token" {
  description = "Cloudflare tunnel token"
  type        = string
  default     = ""
  sensitive   = true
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

variable "vpn_wstunnel_domain" {
  description = "Public hostname for the VPN endpoint"
  type        = string
  default     = ""
}

variable "vpn_wstunnel_prefix" {
  description = "Secret WebSocket upgrade path prefix for wstunnel clients"
  type        = string
  sensitive   = true
  default     = ""
}

variable "vpn_wg_easy_ui_password" {
  description = "Initial admin password for the wg-easy web UI"
  type        = string
  sensitive   = true
  default     = ""
}

module "cloud_init_proxy" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-proxy"

  hostname            = "homelab-traefik"
  username            = "deploy"
  ssh_authorized_keys = var.ssh_public_keys
}

module "traefik_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name              = "homelab-traefik"
  vm_id                = var.vm_id
  target_node          = var.proxmox_node
  storage_pool         = var.storage_pool
  ip_address           = var.ip_address
  gateway              = var.gateway
  cloud_init_ssh_keys  = var.ssh_public_keys
  cloud_init_user_data = module.cloud_init_proxy.user_data
  cpu_cores            = 1
  memory_mb            = 1024
  disk_size            = "40G"
  network_bridge       = var.network_bridge
  cloud_image_datastore = var.cloud_image_datastore
  cloud_init_datastore  = var.cloud_init_datastore
  ssh_private_key_path = var.ssh_private_key_path
  ssh_jump_host        = var.ssh_jump_host
  ssh_bastion_user     = var.ssh_bastion_user
  ssh_bastion_key_path = var.ssh_bastion_key_path
  tags                 = ["homelab", "base-infra", "traefik", "terraform"]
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
  cloudflare_tunnel_enabled = var.traefik_enable_cloudflare
  cloudflare_tunnel_token   = var.cloudflare_tunnel_token
  http_provider_url         = var.orchestrator_api_url != "" ? "${var.orchestrator_api_url}/traefik/config" : ""
  warp_access_enabled       = true

  wstunnel_enabled     = true
  wstunnel_domain      = var.vpn_wstunnel_domain
  wstunnel_prefix      = var.vpn_wstunnel_prefix
  wg_easy_ui_password  = var.vpn_wg_easy_ui_password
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
