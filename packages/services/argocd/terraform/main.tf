# ArgoCD service wrapper — consumed by the orchestrator DeployEngine.

variable "vm_id" {
  description = "VM ID for ArgoCD"
  type        = number
  default     = null
}

variable "ip_address" {
  description = "IP address for ArgoCD VM (CIDR format)"
  type        = string
  default     = ""
}

variable "gateway" {
  description = "Network gateway IP"
  type        = string
  default     = ""
}

variable "argocd_admin_password" {
  description = "ArgoCD admin password"
  type        = string
  sensitive   = true
  default     = ""
}

variable "software_version" {
  description = "ArgoCD version tag"
  type        = string
  default     = "latest"
}

module "cloud_init_argocd" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-argocd"

  hostname            = "homelab-argocd"
  domain              = var.domain
  ssh_authorized_keys = var.ssh_public_keys
}

module "argocd_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name               = "homelab-argocd"
  vm_id                 = var.vm_id
  target_node           = var.proxmox_node
  storage_pool          = var.storage_pool
  ip_address            = var.ip_address
  gateway               = var.gateway
  cloud_init_ssh_keys   = var.ssh_public_keys
  cloud_init_user_data  = module.cloud_init_argocd.user_data
  cpu_cores             = 2
  memory_mb             = 4096
  disk_size             = "80G"
  cloud_image_datastore = var.cloud_image_datastore
  cloud_init_datastore  = var.cloud_init_datastore
  ssh_private_key_path  = var.ssh_private_key_path
  ssh_jump_host         = var.ssh_jump_host
  ssh_bastion_user      = var.ssh_bastion_user
  ssh_bastion_key_path  = var.ssh_bastion_key_path
  network_bridge        = var.network_bridge
  tags                  = ["homelab", "base-infra", "argocd", "terraform"]
}

module "provisioner_argocd" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-argocd"
  depends_on = [module.argocd_vm]

  ssh_host                 = module.argocd_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path
  argocd_admin_password    = var.argocd_admin_password
}

output "vm_ip" {
  value = module.argocd_vm.ip_address
}

output "argocd_http_url" {
  value = "http://${module.argocd_vm.ip_address}:30080"
}

output "argocd_https_url" {
  value = "https://${module.argocd_vm.ip_address}:30443"
}
