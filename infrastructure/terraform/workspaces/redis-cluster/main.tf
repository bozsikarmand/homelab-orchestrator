# Redis Cluster Service - Terraform Workspace
#
# Deploys a single Redis Cluster node (one VM with master + replica instances).
# The bootstrap script deploys N instances and the provisioner on node 0 forms
# the cluster once all nodes are reachable.

module "cloud_init_redis_cluster" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-redis-cluster"

  hostname            = var.node_name
  domain              = var.domain
  ssh_authorized_keys = var.ssh_public_keys
}

module "redis_cluster_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name               = var.node_name
  vm_id                 = var.vm_id
  target_node           = var.proxmox_node
  storage_pool          = var.storage_pool
  ip_address            = var.ip_address
  gateway               = var.gateway
  cloud_init_ssh_keys   = var.ssh_public_keys
  cloud_init_user_data  = module.cloud_init_redis_cluster.user_data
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
  tags                  = ["homelab", "base-infra", "redis-cluster", "terraform"]
  fde_enabled           = true
}

module "provisioner_redis_cluster" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-redis-cluster"
  depends_on = [module.redis_cluster_vm]

  ssh_host                 = module.redis_cluster_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path

  node_name      = var.node_name
  node_index     = var.node_index
  cluster_nodes  = length(var.cluster_nodes) > 0 ? var.cluster_nodes : [module.redis_cluster_vm.ip_address]
  redis_password = var.redis_password
  master_port    = var.master_port
  replica_port   = var.replica_port
}

output "vm_ip" {
  value = module.redis_cluster_vm.ip_address
}

output "vm_id" {
  value = module.redis_cluster_vm.vm_id
}

output "master_endpoint" {
  value = "${module.redis_cluster_vm.ip_address}:${var.master_port}"
}

output "replica_endpoint" {
  value = "${module.redis_cluster_vm.ip_address}:${var.replica_port}"
}

# Full-disk encryption (ADR-005): runs LAST — it copies the finished system
# into the LUKS root. Recovery passphrase is escrowed to OpenBao
# (orchestrator/infra/fde/redis-cluster) after the first verified encrypted boot;
# mirror it to BWS with scripts/fde-keys.sh pull-openbao redis-cluster.
resource "random_password" "fde_recovery" {
  length  = 40
  special = false
}

module "provisioner_fde" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-fde"
  depends_on = [module.provisioner_redis_cluster]

  ssh_host                 = module.redis_cluster_vm.ip_address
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
  vm_name                  = "redis-cluster"
  recovery_passphrase      = random_password.fde_recovery.result
  openbao_addr             = "https://192.168.100.101:8200"
  openbao_token_ssh_target = "deploy@192.168.100.101"
}

output "fde_recovery_sha256" {
  value     = sha256(random_password.fde_recovery.result)
  sensitive = true
}
