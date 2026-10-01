# Monitoring Stack Service - Terraform Workspace
#
# Deploys VictoriaMetrics + Loki + Grafana on a single VM.

module "cloud_init_monitoring" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-monitoring"

  hostname            = "homelab-monitoring"
  domain              = var.domain
  ssh_authorized_keys = var.ssh_public_keys
}

module "monitoring_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name               = "homelab-monitoring"
  vm_id                 = var.vm_id
  target_node           = var.proxmox_node
  storage_pool          = var.storage_pool
  ip_address            = var.ip_address
  gateway               = var.gateway
  cloud_init_ssh_keys   = var.ssh_public_keys
  cloud_init_user_data  = module.cloud_init_monitoring.user_data
  cpu_cores             = 2
  memory_mb             = 4096
  disk_size             = "120G"
  cloud_image_datastore = var.cloud_image_datastore
  cloud_init_datastore  = var.cloud_init_datastore
  ssh_private_key_path  = var.ssh_private_key_path
  ssh_jump_host         = var.ssh_jump_host
  ssh_bastion_user      = var.ssh_bastion_user
  ssh_bastion_key_path  = var.ssh_bastion_key_path
  network_bridge        = var.network_bridge
  tags                  = ["homelab", "base-infra", "monitoring", "terraform"]
  fde_enabled           = true
}

module "provisioner_monitoring" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-monitoring"
  depends_on = [module.monitoring_vm]

  ssh_host                 = module.monitoring_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path
  grafana_admin_password   = var.grafana_admin_password
  domain                   = var.domain
}

output "vm_ip" {
  value = module.monitoring_vm.ip_address
}

output "vm_id" {
  value = module.monitoring_vm.vm_id
}

output "victoriametrics_url" {
  value = "http://${module.monitoring_vm.ip_address}:8428"
}

output "loki_url" {
  value = "http://${module.monitoring_vm.ip_address}:3100"
}

output "grafana_url" {
  value = "http://${module.monitoring_vm.ip_address}:3000"
}

# Full-disk encryption (ADR-005): runs LAST — it copies the finished system
# into the LUKS root. Recovery passphrase is escrowed to OpenBao
# (orchestrator/infra/fde/monitoring) after the first verified encrypted boot;
# mirror it to BWS with scripts/fde-keys.sh pull-openbao monitoring.
resource "random_password" "fde_recovery" {
  length  = 40
  special = false
}

module "provisioner_fde" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-fde"
  depends_on = [module.provisioner_monitoring]

  ssh_host                 = module.monitoring_vm.ip_address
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
  vm_name                  = "monitoring"
  recovery_passphrase      = random_password.fde_recovery.result
  openbao_addr             = "https://192.168.100.101:8200"
  openbao_token_ssh_target = "deploy@192.168.100.101"
}

output "fde_recovery_sha256" {
  value     = sha256(random_password.fde_recovery.result)
  sensitive = true
}
