# Traefik Service - Terraform Module
#
# This module deploys Traefik as a reverse proxy service.
# Based on homelab-core proxy module patterns.

variable "server_ip" {
  description = "Target Proxmox server IP"
  type        = string
}

variable "proxmox_api_token" {
  description = "Proxmox API token"
  type        = string
  sensitive   = true
}

variable "vm_id" {
  description = "VM ID for Traefik"
  type        = number
  default     = 121
}

variable "ip_address" {
  description = "IP address for Traefik VM (CIDR format)"
  type        = string
  default     = "192.168.100.21/24"
}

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

# Reference to homelab-core modules
module "cloud_init_proxy" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-proxy"

  hostname            = "homelab-traefik"
  username            = "deploy"
  ssh_authorized_keys = var.ssh_public_keys
}

module "traefik_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name     = "homelab-traefik"
  vm_id       = var.vm_id
  target_node = var.proxmox_node
  ip_address  = var.ip_address
  cpu_cores   = 1
  memory_mb   = 1024
  disk_size   = "20G"
}

module "provisioner_proxy" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-proxy"
  depends_on = [module.traefik_vm]

  ssh_host                = module.traefik_vm.ip_address
  traefik_version         = "3.2.0"
  enable_dashboard        = var.traefik_enable_dashboard
  dashboard_auth          = var.traefik_dashboard_auth
  dashboard_user          = var.traefik_dashboard_user
  dashboard_password      = var.traefik_dashboard_password
  acme_email              = var.traefik_acme_email
  cloudflare_tunnel_token = var.cloudflare_tunnel_token
}

output "vm_ip" {
  value = module.traefik_vm.ip_address
}

output "dashboard_url" {
  value = "https://${module.traefik_vm.ip_address}:8080/dashboard/"
}
