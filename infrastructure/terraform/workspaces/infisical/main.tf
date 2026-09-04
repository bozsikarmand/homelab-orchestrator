# Infisical Service - Terraform Workspace

module "cloud_init_infisical" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-infisical"

  hostname            = "homelab-infisical"
  ssh_authorized_keys = var.ssh_public_keys
}

module "infisical_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name               = "homelab-infisical"
  vm_id                 = var.vm_id
  target_node           = var.proxmox_node
  storage_pool          = var.storage_pool
  ip_address            = var.ip_address
  gateway               = var.gateway
  cloud_init_ssh_keys   = var.ssh_public_keys
  cloud_init_user_data  = module.cloud_init_infisical.user_data
  cpu_cores             = 2
  memory_mb             = 4096
  disk_size             = "60G"
  cloud_image_datastore = var.cloud_image_datastore
  cloud_init_datastore  = var.cloud_init_datastore
  ssh_private_key_path  = var.ssh_private_key_path
  ssh_jump_host         = var.ssh_jump_host
  ssh_bastion_user      = var.ssh_bastion_user
  ssh_bastion_key_path  = var.ssh_bastion_key_path
  network_bridge        = var.network_bridge
  tags                  = ["homelab", "base-infra", "infisical", "terraform"]
}

module "provisioner_infisical" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-infisical"
  depends_on = [module.infisical_vm]

  ssh_host                 = module.infisical_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path
  domain                   = var.infisical_domain
  site_url                 = "https://${var.infisical_domain}"
}

output "vm_ip" {
  value = module.infisical_vm.ip_address
}

output "vm_id" {
  value = module.infisical_vm.vm_id
}

output "site_url" {
  value = "https://${var.infisical_domain}"
}
