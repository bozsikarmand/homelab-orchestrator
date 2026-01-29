# OpenBao Service - Terraform Module
#
# This module wraps the homelab-core OpenBao modules for use with the orchestrator.
# Source modules: /var/home/abozsik/Projects/homelab-core/infrastructure/terraform/modules/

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
  description = "VM ID for OpenBao"
  type        = number
  default     = 120
}

variable "ip_address" {
  description = "IP address for OpenBao VM (CIDR format)"
  type        = string
  default     = "192.168.100.20/24"
}

variable "openbao_enable_tls" {
  description = "Enable TLS"
  type        = bool
  default     = true
}

variable "openbao_enable_ui" {
  description = "Enable Web UI"
  type        = bool
  default     = true
}

variable "openbao_storage_backend" {
  description = "Storage backend"
  type        = string
  default     = "file"
}

variable "openbao_admin_password" {
  description = "Admin password"
  type        = string
  default     = ""
  sensitive   = true
}

variable "openbao_kv_mount_path" {
  description = "KV mount path"
  type        = string
  default     = "secret"
}

# Reference to homelab-core modules
# In production, these would be actual module calls

module "cloud_init_openbao" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-openbao"

  hostname            = "homelab-openbao"
  username            = "deploy"
  ssh_authorized_keys = var.ssh_public_keys
}

module "openbao_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name     = "homelab-openbao"
  vm_id       = var.vm_id
  target_node = var.proxmox_node
  ip_address  = var.ip_address
  # ... other variables
}

module "provisioner_openbao" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-openbao"
  depends_on = [module.openbao_vm]

  ssh_host        = module.openbao_vm.ip_address
  api_addr        = "http://${module.openbao_vm.ip_address}:8200"
  enable_tls      = var.openbao_enable_tls
  enable_ui       = var.openbao_enable_ui
  storage_backend = var.openbao_storage_backend
  admin_password  = var.openbao_admin_password
  kv_mount_path   = var.openbao_kv_mount_path
}

output "vm_ip" {
  value = module.openbao_vm.ip_address
}

output "api_addr" {
  value = "${var.openbao_enable_tls ? "https" : "http"}://${module.openbao_vm.ip_address}:8200"
}

output "credentials_info" {
  value = "SSH into VM and run: cat ~/.openbao/approle-credentials.json"
}
