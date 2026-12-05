# Ceph RGW Service - Terraform Workspace (single-node demo)

module "cloud_init_ceph_rgw" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-ceph-rgw"

  hostname            = "homelab-ceph-rgw"
  domain              = var.domain
  ssh_authorized_keys = var.ssh_public_keys
}

module "ceph_rgw_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name              = "homelab-ceph-rgw"
  vm_id                = var.vm_id
  target_node          = var.proxmox_node
  storage_pool         = var.storage_pool
  ip_address           = var.ip_address
  gateway              = var.gateway
  cloud_init_ssh_keys  = var.ssh_public_keys
  cloud_init_user_data = module.cloud_init_ceph_rgw.user_data
  cpu_cores            = 2
  # The Ceph demo container runs MON+OSD+MGR+RGW simultaneously; 4GB is not
  # enough for a clean bootstrap and the container dies mid-initialization.
  memory_mb               = 8192
  disk_size               = "160G"
  cloud_image_datastore   = var.cloud_image_datastore
  cloud_init_datastore    = var.cloud_init_datastore
  ssh_private_key_path    = var.ssh_private_key_path
  ssh_jump_host           = var.ssh_jump_host
  ssh_bastion_user        = var.ssh_bastion_user
  ssh_bastion_key_path    = var.ssh_bastion_key_path
  network_bridge          = var.network_bridge
  tags                    = ["homelab", "base-infra", "ceph-rgw", "terraform"]
  install_mode            = "kickstart"
  tpm_state_enabled       = true
  oemdrv_iso_name         = "ceph-rgw-oemdrv.iso"
  fde_recovery_passphrase = random_password.fde_recovery.result
}

module "provisioner_ceph_rgw" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-ceph-rgw"
  depends_on = [module.ceph_rgw_vm]

  ssh_host                 = module.ceph_rgw_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path
  rgw_user                 = var.rgw_user
  rgw_password             = var.rgw_password
}

output "vm_ip" {
  value = module.ceph_rgw_vm.ip_address
}

output "vm_id" {
  value = module.ceph_rgw_vm.vm_id
}

output "s3_endpoint" {
  value = "http://${module.ceph_rgw_vm.ip_address}:8080"
}

output "dashboard_url" {
  value = "https://${module.ceph_rgw_vm.ip_address}:8443"
}


# Full-disk encryption (ADR-005, install-time model): Anaconda installs onto
# LUKS via the OEMDRV kickstart, the vTPM is enrolled in %post. This module
# verifies, finalizes the boot (ejects the passphrase-bearing OEMDRV ISO),
# proves an unattended reboot, and escrows the recovery key to OpenBao
# (mirror to BWS with scripts/fde-keys.sh pull-openbao ceph-rgw).
resource "random_password" "fde_recovery" {
  length  = 40
  special = false
}

module "provisioner_fde_finalize" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-fde-finalize"
  depends_on = [module.provisioner_ceph_rgw]

  ssh_host                 = module.ceph_rgw_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path
  proxmox_host             = "192.168.1.156"
  proxmox_ssh_user         = "root"
  proxmox_ssh_key_path     = "/home/deploy/.ssh/homeserver"
  vm_id                    = var.vm_id
  vm_name                  = "ceph-rgw"
  oemdrv_iso               = "local:iso/ceph-rgw-oemdrv.iso"
  recovery_passphrase      = random_password.fde_recovery.result
  openbao_addr             = "https://192.168.100.101:8200"
  openbao_token_ssh_target = "deploy@192.168.100.101"
}

output "fde_recovery_sha256" {
  value     = sha256(random_password.fde_recovery.result)
  sensitive = true
}
