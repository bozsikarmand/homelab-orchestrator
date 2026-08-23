# Ceph RGW service wrapper — consumed by the orchestrator DeployEngine.

variable "vm_id" {
  description = "VM ID for Ceph RGW"
  type        = number
  default     = null
}

variable "ip_address" {
  description = "IP address for Ceph RGW VM (CIDR format)"
  type        = string
  default     = ""
}

variable "gateway" {
  description = "Network gateway IP"
  type        = string
  default     = ""
}

variable "rgw_user" {
  description = "S3 user name"
  type        = string
  default     = "homelab"
}

variable "rgw_password" {
  description = "S3 user password"
  type        = string
  sensitive   = true
  default     = ""
}

variable "software_version" {
  description = "Ceph version tag"
  type        = string
  default     = "latest-reef"
}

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
  memory_mb             = 4096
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

output "s3_endpoint" {
  value = "http://${module.ceph_rgw_vm.ip_address}:8080"
}

output "dashboard_url" {
  value = "https://${module.ceph_rgw_vm.ip_address}:8443"
}
