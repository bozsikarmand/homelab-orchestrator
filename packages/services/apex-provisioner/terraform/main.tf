# APEX Provisioner Service - Terraform Module
#
# This module deploys the APEX Provisioner Platform.
# Source: /var/home/abozsik/Projects/apex-provisioner-platform/infrastructure/terraform/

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
  description = "VM ID for APEX Provisioner"
  type        = number
  default     = 115
}

variable "ip_address" {
  description = "IP address for APEX Provisioner VM (CIDR format)"
  type        = string
  default     = "192.168.100.15/24"
}

variable "domain" {
  description = "Domain for the platform"
  type        = string
  default     = "_"
}

variable "db_password" {
  description = "PostgreSQL password"
  type        = string
  default     = ""
  sensitive   = true
}

variable "redis_password" {
  description = "Redis password"
  type        = string
  default     = ""
  sensitive   = true
}

variable "jwt_secret" {
  description = "JWT signing secret"
  type        = string
  default     = ""
  sensitive   = true
}

variable "config_encryption_key" {
  description = "Config encryption key"
  type        = string
  default     = ""
  sensitive   = true
}

variable "openbao_address" {
  description = "OpenBao server address"
  type        = string
  default     = ""
}

variable "openbao_role_id" {
  description = "OpenBao AppRole Role ID"
  type        = string
  default     = ""
  sensitive   = true
}

variable "openbao_secret_id" {
  description = "OpenBao AppRole Secret ID"
  type        = string
  default     = ""
  sensitive   = true
}

variable "app_git_repo" {
  description = "Git repository URL"
  type        = string
  default     = ""
}

variable "git_deploy_key_b64" {
  description = "Git deploy key (base64)"
  type        = string
  default     = ""
  sensitive   = true
}

# Reference to apex-provisioner-platform modules
module "cloud_init" {
  source = "../../../../../apex-provisioner-platform/infrastructure/terraform/modules/cloud-init"

  hostname            = "apex-provisioner"
  username            = "deploy"
  ssh_authorized_keys = var.ssh_public_keys
}

module "platform_vm" {
  source = "../../../../../apex-provisioner-platform/infrastructure/terraform/modules/proxmox-vm"

  vm_name     = "apex-provisioner"
  vm_id       = var.vm_id
  target_node = var.proxmox_node
  ip_address  = var.ip_address
  cpu_cores   = 2
  memory_mb   = 2048
  disk_size   = "40G"
}

module "provisioner" {
  source     = "../../../../../apex-provisioner-platform/infrastructure/terraform/modules/provisioner"
  depends_on = [module.platform_vm]

  ssh_host       = module.platform_vm.ip_address
  db_password    = var.db_password
  redis_password = var.redis_password
  domain         = var.domain
  app_git_repo   = var.app_git_repo
  git_deploy_key = var.git_deploy_key_b64 != "" ? base64decode(var.git_deploy_key_b64) : ""
}

output "vm_ip" {
  value = module.platform_vm.ip_address
}

output "web_url" {
  value = "http://${module.platform_vm.ip_address}"
}

output "api_url" {
  value = "http://${module.platform_vm.ip_address}/api"
}
