# Keycloak Service - Terraform Module
#
# This module deploys Keycloak identity provider.
# Based on homelab-core keycloak module patterns.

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
  description = "VM ID for Keycloak"
  type        = number
  default     = 122
}

variable "ip_address" {
  description = "IP address for Keycloak VM (CIDR format)"
  type        = string
  default     = "192.168.100.22/24"
}

variable "keycloak_admin_user" {
  description = "Admin username"
  type        = string
  default     = "admin"
}

variable "keycloak_admin_password" {
  description = "Admin password"
  type        = string
  sensitive   = true
}

variable "keycloak_hostname" {
  description = "Public hostname"
  type        = string
  default     = ""
}

variable "keycloak_db_vendor" {
  description = "Database vendor"
  type        = string
  default     = "postgres"
}

variable "keycloak_db_password" {
  description = "Database password"
  type        = string
  default     = ""
  sensitive   = true
}

variable "keycloak_enable_metrics" {
  description = "Enable metrics"
  type        = bool
  default     = true
}

variable "keycloak_java_opts" {
  description = "JVM options"
  type        = string
  default     = "-Xms512m -Xmx1024m"
}

# Reference to homelab-core modules
module "cloud_init_keycloak" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-keycloak"

  hostname            = "homelab-keycloak"
  username            = "deploy"
  ssh_authorized_keys = var.ssh_public_keys
}

module "keycloak_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name     = "homelab-keycloak"
  vm_id       = var.vm_id
  target_node = var.proxmox_node
  ip_address  = var.ip_address
  cpu_cores   = 2
  memory_mb   = 4096
  disk_size   = "40G"
}

module "provisioner_keycloak" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-keycloak"
  depends_on = [module.keycloak_vm]

  ssh_host       = module.keycloak_vm.ip_address
  admin_user     = var.keycloak_admin_user
  admin_password = var.keycloak_admin_password
  hostname       = var.keycloak_hostname
  db_vendor      = var.keycloak_db_vendor
  db_password    = var.keycloak_db_password
  enable_metrics = var.keycloak_enable_metrics
  java_opts      = var.keycloak_java_opts
}

output "vm_ip" {
  value = module.keycloak_vm.ip_address
}

output "admin_url" {
  value = "https://${module.keycloak_vm.ip_address}:8443/admin"
}

output "realm_url" {
  value = "https://${module.keycloak_vm.ip_address}:8443/realms/master"
}
