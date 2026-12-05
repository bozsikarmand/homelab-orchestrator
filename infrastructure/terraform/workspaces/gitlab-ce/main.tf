# GitLab CE Workspace - Terraform root module
#
# Self-hosted GitLab Community Edition as the source-of-truth git server.
# Deployed by deploy-from-bootstrap.sh as part of the base stack (not via
# the catalog): fixed VM slot 116 / 192.168.100.116, destroyed and
# re-provisioned by the deploy lifecycle like every other base VM.
#
# Mirrors OUT to gitlab.com/GitHub are configured separately (see
# docs/operations/source-of-truth-migration.md) — this workspace only
# builds the VM and installs GitLab.

module "cloud_init_gitlab_ce" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-base"

  hostname            = "homelab-gitlab-ce"
  ssh_authorized_keys = var.ssh_public_keys
  packages            = ["podman", "podman-compose", "firewalld", "curl", "jq"]
  runcmd = [
    "loginctl enable-linger deploy",
    "systemctl enable --now firewalld",
    "firewall-cmd --permanent --add-port=8080/tcp",
    "firewall-cmd --permanent --add-port=5050/tcp",
    "firewall-cmd --permanent --add-port=2222/tcp",
    "firewall-cmd --reload",
    "mkdir -p /opt/gitlab-ce && chown -R deploy:deploy /opt/gitlab-ce",
    "touch /var/lib/cloud/instance/boot-finished",
  ]
}

module "gitlab_ce_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name                 = "homelab-gitlab-ce"
  vm_id                   = var.vm_id
  target_node             = var.proxmox_node
  storage_pool            = var.storage_pool
  ip_address              = var.ip_address
  gateway                 = var.gateway
  cloud_init_ssh_keys     = var.ssh_public_keys
  cloud_init_user_data    = module.cloud_init_gitlab_ce.user_data
  cpu_cores               = 4
  memory_mb               = 8192
  disk_size               = "250G"
  cloud_image_datastore   = var.cloud_image_datastore
  cloud_init_datastore    = var.cloud_init_datastore
  ssh_private_key_path    = var.ssh_private_key_path
  ssh_jump_host           = var.ssh_jump_host
  ssh_bastion_user        = var.ssh_bastion_user
  ssh_bastion_key_path    = var.ssh_bastion_key_path
  network_bridge          = var.network_bridge
  tags                    = ["homelab", "base-infra", "gitlab-ce", "terraform"]
  install_mode            = "kickstart"
  tpm_state_enabled       = true
  oemdrv_iso_name         = "gitlab-ce-oemdrv.iso"
  fde_recovery_passphrase = random_password.fde_recovery.result
}

variable "registry_certs_dir" {
  description = "Bootstrap-side registry cert dir (deploy-from-bootstrap exports it before the apply)"
  type        = string
  default     = ""
}

module "provisioner_gitlab_ce" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-gitlab-ce"
  depends_on = [module.gitlab_ce_vm]

  ssh_host                 = module.gitlab_ce_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path

  domain                       = var.domain
  registry_domain              = var.registry_domain
  admin_password               = var.admin_password
  admin_email                  = var.admin_email
  gitlab_version               = var.software_version
  ssh_shell_port               = 2222
  web_host_port                = 8080
  registry_host_port           = 5050
  keycloak_issuer_url          = var.keycloak_issuer_url
  keycloak_client_id           = var.keycloak_client_id
  keycloak_client_secret       = var.keycloak_client_secret
  smtp_host                    = var.smtp_host
  smtp_port                    = var.smtp_port
  smtp_user                    = var.smtp_user
  smtp_password                = var.smtp_password
  smtp_domain                  = var.smtp_domain
  backup_retention_days        = var.backup_retention_days
  restic_repository            = var.restic_repository
  restic_password              = var.restic_password
  restic_aws_access_key_id     = var.restic_aws_access_key_id
  restic_aws_secret_access_key = var.restic_aws_secret_access_key
  registry_certs_dir           = var.registry_certs_dir
}


output "vm_ip" {
  value = module.gitlab_ce_vm.ip_address
}

output "vm_id" {
  value = module.gitlab_ce_vm.vm_id
}

output "web_url" {
  value = "https://${var.domain}"
}


# Full-disk encryption (ADR-005, install-time model): Anaconda installs onto
# LUKS via the OEMDRV kickstart, the vTPM is enrolled in %post. This module
# verifies, finalizes the boot (ejects the passphrase-bearing OEMDRV ISO),
# proves an unattended reboot, and escrows the recovery key to OpenBao
# (mirror to BWS with scripts/fde-keys.sh pull-openbao gitlab-ce).
resource "random_password" "fde_recovery" {
  length  = 40
  special = false
}

module "provisioner_fde_finalize" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-fde-finalize"
  depends_on = [module.provisioner_gitlab_ce]

  ssh_host                 = module.gitlab_ce_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path
  proxmox_host             = "192.168.1.156"
  proxmox_ssh_user         = "root"
  proxmox_ssh_key_path     = "/home/deploy/.ssh/homeserver"
  vm_id                    = var.vm_id
  vm_name                  = "gitlab-ce"
  oemdrv_iso               = "local:iso/gitlab-ce-oemdrv.iso"
  recovery_passphrase      = random_password.fde_recovery.result
  openbao_addr             = "https://192.168.100.101:8200"
  openbao_token_ssh_target = "deploy@192.168.100.101"
}

output "fde_recovery_sha256" {
  value     = sha256(random_password.fde_recovery.result)
  sensitive = true
}
