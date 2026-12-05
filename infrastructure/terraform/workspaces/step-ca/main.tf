# Step-CA Service - Terraform Workspace

module "cloud_init_step_ca" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-step-ca"

  hostname            = "homelab-step-ca"
  domain              = var.domain
  ssh_authorized_keys = var.ssh_public_keys
}

module "step_ca_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name                 = "homelab-step-ca"
  vm_id                   = var.vm_id
  target_node             = var.proxmox_node
  storage_pool            = var.storage_pool
  ip_address              = var.ip_address
  gateway                 = var.gateway
  cloud_init_ssh_keys     = var.ssh_public_keys
  cloud_init_user_data    = module.cloud_init_step_ca.user_data
  cpu_cores               = 1
  memory_mb               = 2048
  disk_size               = "40G"
  cloud_image_datastore   = var.cloud_image_datastore
  cloud_init_datastore    = var.cloud_init_datastore
  ssh_private_key_path    = var.ssh_private_key_path
  ssh_jump_host           = var.ssh_jump_host
  ssh_bastion_user        = var.ssh_bastion_user
  ssh_bastion_key_path    = var.ssh_bastion_key_path
  network_bridge          = var.network_bridge
  tags                    = ["homelab", "base-infra", "step-ca", "terraform"]
  install_mode            = "kickstart"
  tpm_state_enabled       = true
  oemdrv_iso_name         = "step-ca-oemdrv.iso"
  fde_recovery_passphrase = random_password.fde_recovery.result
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

output "vm_id" {
  value = module.step_ca_vm.vm_id
}

output "ca_url" {
  value = "https://${module.step_ca_vm.ip_address}:9000"
}

output "health_url" {
  value = "https://${module.step_ca_vm.ip_address}:9000/health"
}


# Full-disk encryption (ADR-005, install-time model): Anaconda installs onto
# LUKS via the OEMDRV kickstart, the vTPM is enrolled in %post. This module
# verifies, finalizes the boot (ejects the passphrase-bearing OEMDRV ISO),
# proves an unattended reboot, and escrows the recovery key to OpenBao
# (mirror to BWS with scripts/fde-keys.sh pull-openbao step-ca).
resource "random_password" "fde_recovery" {
  length  = 40
  special = false
}

module "provisioner_fde_finalize" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-fde-finalize"
  depends_on = [module.provisioner_step_ca]

  ssh_host                 = module.step_ca_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path
  proxmox_host             = "192.168.1.156"
  proxmox_ssh_user         = "root"
  proxmox_ssh_key_path     = "/home/deploy/.ssh/homeserver"
  vm_id                    = var.vm_id
  vm_name                  = "step-ca"
  oemdrv_iso               = "local:iso/step-ca-oemdrv.iso"
  recovery_passphrase      = random_password.fde_recovery.result
  openbao_addr             = "https://192.168.100.101:8200"
  openbao_token_ssh_target = "deploy@192.168.100.101"
}

output "fde_recovery_sha256" {
  value     = sha256(random_password.fde_recovery.result)
  sensitive = true
}
