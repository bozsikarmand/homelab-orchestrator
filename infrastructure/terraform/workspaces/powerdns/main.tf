# PowerDNS Service - Terraform Workspace

module "cloud_init_powerdns" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-powerdns"

  hostname            = "homelab-powerdns"
  domain              = var.domain
  ssh_authorized_keys = var.ssh_public_keys
}

module "powerdns_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name               = "homelab-powerdns"
  vm_id                 = var.vm_id
  target_node           = var.proxmox_node
  storage_pool          = var.storage_pool
  ip_address            = var.ip_address
  gateway               = var.gateway
  cloud_init_ssh_keys   = var.ssh_public_keys
  cloud_init_user_data  = module.cloud_init_powerdns.user_data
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
  tags                  = ["homelab", "base-infra", "powerdns", "terraform"]
  fde_enabled           = true
}

module "provisioner_powerdns" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-powerdns"
  depends_on = [module.powerdns_vm]

  ssh_host                 = module.powerdns_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path
  db_host                  = var.db_host
  db_port                  = var.db_port
  db_name                  = var.db_name
  db_username              = var.db_username
  db_password              = var.db_password
  api_key                  = var.api_key
}

output "vm_ip" {
  value = module.powerdns_vm.ip_address
}

output "vm_id" {
  value = module.powerdns_vm.vm_id
}

output "api_url" {
  value = "http://${module.powerdns_vm.ip_address}:8081"
}

output "dns_endpoint" {
  value = "${module.powerdns_vm.ip_address}:53"
}

# Full-disk encryption (ADR-005): runs LAST — it copies the finished system
# into the LUKS root. Recovery passphrase is escrowed to OpenBao
# (orchestrator/infra/fde/powerdns) after the first verified encrypted boot;
# mirror it to BWS with scripts/fde-keys.sh pull-openbao powerdns.
resource "random_password" "fde_recovery" {
  length  = 40
  special = false
}

module "provisioner_fde" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-fde"
  depends_on = [module.provisioner_powerdns]

  ssh_host                 = module.powerdns_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path
  # host-side steps (boot flip / reboot / wipe) run ON the bootstrap VM: the
  # chain copies the bastion key there and authorizes it on Proxmox root for
  # the deploy duration (ssh_jump_host is null in this context - the 100.x
  # net is directly reachable, so VM-side SSH needs no jump either)
  proxmox_host             = "192.168.1.156"
  proxmox_ssh_user         = "root"
  proxmox_ssh_key_path     = "/home/deploy/.ssh/homeserver"
  vm_id                    = var.vm_id
  vm_name                  = "powerdns"
  recovery_passphrase      = random_password.fde_recovery.result
  openbao_addr             = "https://192.168.100.101:8200"
  openbao_token_ssh_target = "deploy@192.168.100.101"
}

output "fde_recovery_sha256" {
  value     = sha256(random_password.fde_recovery.result)
  sensitive = true
}
