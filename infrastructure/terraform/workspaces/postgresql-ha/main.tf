# PostgreSQL HA Service - Terraform Workspace
#
# Deploys a Patroni-managed PostgreSQL cluster (single or multi-node) with
# etcd DCS and HAProxy load balancing. Designed as the shared database
# backend for Keycloak, the orchestrator, and other stateful services.

module "cloud_init_postgresql_ha" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-postgresql-ha"

  hostname            = var.node_name
  domain              = var.domain
  ssh_authorized_keys = var.ssh_public_keys
}

module "postgresql_ha_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name               = var.node_name
  vm_id                 = var.vm_id
  target_node           = var.proxmox_node
  storage_pool          = var.storage_pool
  ip_address            = var.ip_address
  gateway               = var.gateway
  cloud_init_ssh_keys   = var.ssh_public_keys
  cloud_init_user_data  = module.cloud_init_postgresql_ha.user_data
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
  tags                  = ["homelab", "base-infra", "postgresql-ha", "terraform"]
  fde_enabled           = true
}

module "provisioner_postgresql_ha" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-postgresql-ha"
  depends_on = [module.postgresql_ha_vm]

  ssh_host                 = module.postgresql_ha_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path

  node_name          = var.node_name
  node_index         = var.node_index
  cluster_nodes      = length(var.cluster_nodes) > 0 ? var.cluster_nodes : [module.postgresql_ha_vm.ip_address]
  postgres_version   = var.postgres_version
  superuser_password = var.superuser_password
  repl_password      = var.repl_password
  admin_username     = var.admin_username
  admin_password     = var.admin_password
  admin_database     = var.admin_database
  extra_databases    = var.extra_databases
}

output "vm_ip" {
  value = module.postgresql_ha_vm.ip_address
}

output "vm_id" {
  value = module.postgresql_ha_vm.vm_id
}

output "primary_endpoint" {
  value = "${module.postgresql_ha_vm.ip_address}:5433"
}

output "read_endpoint" {
  value = "${module.postgresql_ha_vm.ip_address}:5434"
}

output "patroni_api" {
  value = "${module.postgresql_ha_vm.ip_address}:7000"
}

output "admin_username" {
  value     = var.admin_username
  sensitive = false
}

output "admin_database" {
  value = var.admin_database
}

output "superuser_username" {
  value = "postgres"
}

# Full-disk encryption (ADR-005): runs LAST — it copies the finished system
# into the LUKS root. Recovery passphrase is escrowed to OpenBao
# (orchestrator/infra/fde/postgresql-ha) after the first verified encrypted boot;
# mirror it to BWS with scripts/fde-keys.sh pull-openbao postgresql-ha.
resource "random_password" "fde_recovery" {
  length  = 40
  special = false
}

module "provisioner_fde" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-fde"
  depends_on = [module.provisioner_postgresql_ha]

  ssh_host                 = module.postgresql_ha_vm.ip_address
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
  vm_name                  = "postgresql-ha"
  recovery_passphrase      = random_password.fde_recovery.result
  openbao_addr             = "https://192.168.100.101:8200"
  openbao_token_ssh_target = "deploy@192.168.100.101"
}

output "fde_recovery_sha256" {
  value     = sha256(random_password.fde_recovery.result)
  sensitive = true
}
