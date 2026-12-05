# GitLab Build Runner Service - Terraform Workspace
#
# Dedicated build runner (security-follow-ups.md #1): isolates the jobs that
# bind-mount the host's rootless podman socket AND hold registry push +
# cosign signing credentials (container-api, container-web, verify-provenance,
# trivy-*) onto their own VM. The general runner (gitlab-runner workspace,
# tags homelab,podman) keeps lint/test/scan jobs.
#
# Mirrors the gitlab-runner workspace; only the hostname, VM identity and the
# default tag list (extra `build` tag) differ.

module "cloud_init_gitlab_runner_build" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-base"

  hostname            = "homelab-gitlab-runner-build"
  ssh_authorized_keys = var.ssh_public_keys
  packages            = ["podman", "podman-compose", "firewalld", "curl", "jq", "git"]
  runcmd = [
    "loginctl enable-linger deploy",
    "systemctl enable --now firewalld",
    "mkdir -p /opt/gitlab-runner && chown -R deploy:deploy /opt/gitlab-runner",
    "touch /var/lib/cloud/instance/boot-finished",
  ]
}

module "gitlab_runner_build_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name                 = "homelab-gitlab-runner-build"
  vm_id                   = var.vm_id
  target_node             = var.proxmox_node
  storage_pool            = var.storage_pool
  ip_address              = var.ip_address
  gateway                 = var.gateway
  cloud_init_ssh_keys     = var.ssh_public_keys
  cloud_init_user_data    = module.cloud_init_gitlab_runner_build.user_data
  cpu_cores               = 4
  memory_mb               = 8192
  disk_size               = "200G"
  cloud_image_datastore   = var.cloud_image_datastore
  cloud_init_datastore    = var.cloud_init_datastore
  ssh_private_key_path    = var.ssh_private_key_path
  ssh_jump_host           = var.ssh_jump_host
  ssh_bastion_user        = var.ssh_bastion_user
  ssh_bastion_key_path    = var.ssh_bastion_key_path
  network_bridge          = var.network_bridge
  tags                    = ["homelab", "base-infra", "gitlab-runner", "build", "terraform"]
  install_mode            = "kickstart"
  tpm_state_enabled       = true
  oemdrv_iso_name         = "gitlab-runner-build-oemdrv.iso"
  fde_recovery_passphrase = random_password.fde_recovery.result
}

module "provisioner_gitlab_runner_build" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-gitlab-runner"
  depends_on = [module.gitlab_runner_build_vm]

  ssh_host                 = module.gitlab_runner_build_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path

  gitlab_url           = var.gitlab_url
  runner_token         = var.runner_token
  runner_description   = var.runner_description
  runner_tags          = var.runner_tags
  runner_run_untagged  = false
  docker_default_image = var.docker_default_image
  runner_version       = var.software_version
}

output "vm_ip" {
  value = module.gitlab_runner_build_vm.ip_address
}

output "vm_id" {
  value = module.gitlab_runner_build_vm.vm_id
}


# Full-disk encryption (ADR-005, install-time model): Anaconda installs onto
# LUKS via the OEMDRV kickstart, the vTPM is enrolled in %post. This module
# verifies, finalizes the boot (ejects the passphrase-bearing OEMDRV ISO),
# proves an unattended reboot, and escrows the recovery key to OpenBao
# (mirror to BWS with scripts/fde-keys.sh pull-openbao gitlab-runner-build).
resource "random_password" "fde_recovery" {
  length  = 40
  special = false
}

module "provisioner_fde_finalize" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-fde-finalize"
  depends_on = [module.provisioner_gitlab_runner_build]

  ssh_host                 = module.gitlab_runner_build_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path
  proxmox_host             = "192.168.1.156"
  proxmox_ssh_user         = "root"
  proxmox_ssh_key_path     = "/home/deploy/.ssh/homeserver"
  vm_id                    = var.vm_id
  vm_name                  = "gitlab-runner-build"
  oemdrv_iso               = "local:iso/gitlab-runner-build-oemdrv.iso"
  recovery_passphrase      = random_password.fde_recovery.result
  openbao_addr             = "https://192.168.100.101:8200"
  openbao_token_ssh_target = "deploy@192.168.100.101"
}

output "fde_recovery_sha256" {
  value     = sha256(random_password.fde_recovery.result)
  sensitive = true
}
