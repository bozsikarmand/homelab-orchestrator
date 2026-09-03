# Step-CA service wrapper — consumed by the orchestrator DeployEngine.

variable "vm_id" {
  description = "VM ID for Step-CA"
  type        = number
  default     = null
}

variable "ip_address" {
  description = "IP address for Step-CA VM (CIDR format)"
  type        = string
  default     = ""
}

variable "gateway" {
  description = "Network gateway IP"
  type        = string
  default     = ""
}

variable "ca_password" {
  description = "Password protecting the CA key"
  type        = string
  sensitive   = true
  default     = ""
}

variable "provisioner_password" {
  description = "Password for the JWK provisioner"
  type        = string
  sensitive   = true
  default     = ""
}

variable "software_version" {
  description = "Step-CA version tag"
  type        = string
  default     = "latest"
}

module "cloud_init_step_ca" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-step-ca"

  hostname            = "homelab-step-ca"
  domain              = var.domain
  ssh_authorized_keys = var.ssh_public_keys
}

module "step_ca_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name               = "homelab-step-ca"
  vm_id                 = var.vm_id
  target_node           = var.proxmox_node
  storage_pool          = var.storage_pool
  ip_address            = var.ip_address
  gateway               = var.gateway
  cloud_init_ssh_keys   = var.ssh_public_keys
  cloud_init_user_data  = module.cloud_init_step_ca.user_data
  cpu_cores             = 1
  memory_mb             = 2048
  disk_size             = "40G"
  cloud_image_datastore = var.cloud_image_datastore
  cloud_init_datastore  = var.cloud_init_datastore
  ssh_private_key_path  = var.ssh_private_key_path
  ssh_jump_host         = var.ssh_jump_host
  ssh_bastion_user      = var.ssh_bastion_user
  ssh_bastion_key_path  = var.ssh_bastion_key_path
  network_bridge        = var.network_bridge
  tags                  = ["homelab", "base-infra", "step-ca", "terraform"]
}

module "provisioner_step_ca" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-step-ca"
  depends_on = [module.step_ca_vm]

  ssh_host                 = module.step_ca_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path
  ca_password              = var.ca_password
  provisioner_password     = var.provisioner_password
  domain                   = var.domain
}

output "vm_ip" {
  value = module.step_ca_vm.ip_address
}

output "ca_url" {
  value = "https://${module.step_ca_vm.ip_address}:8443"
}
