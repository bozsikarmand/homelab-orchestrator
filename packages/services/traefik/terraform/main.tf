# Traefik Service - Terraform Module
#
# Wraps homelab-core modules for orchestrator-managed deployment.
# Provider credentials come from environment variables (PM_API_URL, PM_API_TOKEN_ID, PM_API_TOKEN_SECRET).

# ---------------------------------------------------------------------------
# Infrastructure variables (injected by DeployEngine)
# ---------------------------------------------------------------------------

variable "proxmox_node" {
  description = "Proxmox node name"
  type        = string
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
  description = "VM ID for Traefik"
  type        = number
  default     = null
}

variable "ip_address" {
  description = "IP address for Traefik VM (CIDR format)"
  type        = string
  default     = "192.168.100.21/24"
}

variable "gateway" {
  description = "Network gateway IP"
  type        = string
  default     = "192.168.100.1"
}

variable "ssh_jump_host" {
  description = "SSH bastion/jump host (e.g. root@proxmox-ip)"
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

variable "network_bridge" {
  description = "Proxmox network bridge for the VM"
  type        = string
  default     = "vmbr1"
}

variable "console_password_hash" {
  description = "Hashed password for console login (optional, for debugging)"
  type        = string
  default     = null
  sensitive   = true
}

variable "orchestrator_api_url" {
  description = "Orchestrator API URL for Traefik HTTP provider"
  type        = string
  default     = ""
}

# ---------------------------------------------------------------------------
# Service-specific variables (from user config via variableMapping)
# ---------------------------------------------------------------------------

variable "traefik_enable_dashboard" {
  description = "Enable Traefik dashboard"
  type        = bool
  default     = true
}

variable "traefik_dashboard_auth" {
  description = "Require dashboard authentication"
  type        = bool
  default     = true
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

# ---------------------------------------------------------------------------
# Modules
# ---------------------------------------------------------------------------

module "cloud_init_proxy" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-proxy"

  hostname            = "homelab-traefik"
  username            = "deploy"
  ssh_authorized_keys = var.ssh_public_keys
  password_hash       = var.console_password_hash
}

module "traefik_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name              = "homelab-traefik"
  vm_id                = var.vm_id
  target_node          = var.proxmox_node
  ip_address           = var.ip_address
  gateway              = var.gateway
  cloud_init_ssh_keys  = var.ssh_public_keys
  cloud_init_user_data = module.cloud_init_proxy.user_data
  cpu_cores            = 1
  memory_mb            = 1024
  disk_size            = "20G"
  network_bridge       = var.network_bridge
  ssh_private_key_path = var.ssh_private_key_path
  ssh_jump_host        = var.ssh_jump_host
  ssh_bastion_user     = var.ssh_bastion_user
  ssh_bastion_key_path = var.ssh_bastion_key_path
}

module "provisioner_proxy" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-proxy"
  depends_on = [module.traefik_vm]

  ssh_host                  = module.traefik_vm.ip_address
  ssh_private_key_path      = var.ssh_private_key_path
  bastion_host              = var.ssh_jump_host
  bastion_user              = var.ssh_bastion_user
  bastion_private_key_path  = var.ssh_bastion_key_path
  traefik_version           = "3.2.3"
  cloudflare_tunnel_enabled = var.traefik_enable_cloudflare
  cloudflare_tunnel_token   = var.cloudflare_tunnel_token
  http_provider_url         = var.orchestrator_api_url != "" ? "${var.orchestrator_api_url}/api/traefik/config" : ""
}

# ---------------------------------------------------------------------------
# Outputs
# ---------------------------------------------------------------------------

output "vm_ip" {
  value = module.traefik_vm.ip_address
}

output "vm_id" {
  value = module.traefik_vm.vm_id
}

output "dashboard_url" {
  value = "https://${module.traefik_vm.ip_address}:8080/dashboard/"
}
