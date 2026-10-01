# ArgoCD Service - Terraform Workspace (single-node k3s)

module "cloud_init_argocd" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-argocd"

  hostname            = "homelab-argocd"
  domain              = var.domain
  ssh_authorized_keys = var.ssh_public_keys
}

module "argocd_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name               = "homelab-argocd"
  vm_id                 = var.vm_id
  target_node           = var.proxmox_node
  storage_pool          = var.storage_pool
  ip_address            = var.ip_address
  gateway               = var.gateway
  cloud_init_ssh_keys   = var.ssh_public_keys
  cloud_init_user_data  = module.cloud_init_argocd.user_data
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
  tags                  = ["homelab", "base-infra", "argocd", "terraform"]
  fde_enabled           = true
}

module "provisioner_argocd" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-argocd"
  depends_on = [module.argocd_vm]

  ssh_host                 = module.argocd_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path
  argocd_admin_password    = var.argocd_admin_password
}

# Full-disk encryption (ADR-005): runs LAST — it copies the finished system
# into the LUKS root. The recovery passphrase is escrowed to OpenBao
# (orchestrator/infra/fde/argocd) after the first verified encrypted boot;
# mirror it to BWS with scripts/fde-keys.sh pull-openbao argocd.
resource "random_password" "fde_recovery" {
  length  = 40
  special = false
}

module "provisioner_fde" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-fde"
  depends_on = [module.provisioner_argocd]

  ssh_host                 = module.argocd_vm.ip_address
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
  vm_name                  = "argocd"
  recovery_passphrase      = random_password.fde_recovery.result
  openbao_addr             = "https://192.168.100.101:8200"
  openbao_token_ssh_target = "deploy@192.168.100.101"
}

output "fde_recovery_sha256" {
  value     = sha256(random_password.fde_recovery.result)
  sensitive = true
}

output "vm_ip" {
  value = module.argocd_vm.ip_address
}

output "vm_id" {
  value = module.argocd_vm.vm_id
}

output "argocd_http_url" {
  value = "http://${module.argocd_vm.ip_address}:30080"
}

output "argocd_https_url" {
  value = "https://${module.argocd_vm.ip_address}:30443"
}
