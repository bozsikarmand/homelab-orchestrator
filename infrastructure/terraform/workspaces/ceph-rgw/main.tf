# Ceph RGW Service - Terraform Workspace (single-node demo)

module "cloud_init_ceph_rgw" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-ceph-rgw"

  hostname            = "homelab-ceph-rgw"
  domain              = var.domain
  ssh_authorized_keys = var.ssh_public_keys
}

module "ceph_rgw_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name               = "homelab-ceph-rgw"
  vm_id                 = var.vm_id
  target_node           = var.proxmox_node
  storage_pool          = var.storage_pool
  ip_address            = var.ip_address
  gateway               = var.gateway
  cloud_init_ssh_keys   = var.ssh_public_keys
  cloud_init_user_data  = module.cloud_init_ceph_rgw.user_data
  cpu_cores             = 2
  # The Ceph demo container runs MON+OSD+MGR+RGW simultaneously; 4GB is not
  # enough for a clean bootstrap and the container dies mid-initialization.
  memory_mb             = 8192
  disk_size             = "160G"
  cloud_image_datastore = var.cloud_image_datastore
  cloud_init_datastore  = var.cloud_init_datastore
  ssh_private_key_path  = var.ssh_private_key_path
  ssh_jump_host         = var.ssh_jump_host
  ssh_bastion_user      = var.ssh_bastion_user
  ssh_bastion_key_path  = var.ssh_bastion_key_path
  network_bridge        = var.network_bridge
  tags                  = ["homelab", "base-infra", "ceph-rgw", "terraform"]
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
