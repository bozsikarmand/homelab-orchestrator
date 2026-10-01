# GitLab Runner Service - Terraform Workspace
#
# Self-hosted GitLab Runner with rootless Podman executor. Registers against
# the GitLab instance given by var.gitlab_url (e.g. https://gitlab.com with a
# project runner token, or an internal GitLab CE).

module "cloud_init_gitlab_runner" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-base"

  hostname            = "homelab-gitlab-runner"
  ssh_authorized_keys = var.ssh_public_keys
  packages            = ["podman", "podman-compose", "firewalld", "curl", "jq", "git"]
  runcmd = [
    "loginctl enable-linger deploy",
    "systemctl enable --now firewalld",
    "mkdir -p /opt/gitlab-runner && chown -R deploy:deploy /opt/gitlab-runner",
    "touch /var/lib/cloud/instance/boot-finished",
  ]
}

module "gitlab_runner_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name               = "homelab-gitlab-runner"
  vm_id                 = var.vm_id
  target_node           = var.proxmox_node
  storage_pool          = var.storage_pool
  ip_address            = var.ip_address
  gateway               = var.gateway
  cloud_init_ssh_keys   = var.ssh_public_keys
  cloud_init_user_data  = module.cloud_init_gitlab_runner.user_data
  cpu_cores             = 4
  memory_mb             = 8192
  disk_size             = "200G"
  cloud_image_datastore = var.cloud_image_datastore
  cloud_init_datastore  = var.cloud_init_datastore
  ssh_private_key_path  = var.ssh_private_key_path
  ssh_jump_host         = var.ssh_jump_host
  ssh_bastion_user      = var.ssh_bastion_user
  ssh_bastion_key_path  = var.ssh_bastion_key_path
  network_bridge        = var.network_bridge
  tags                  = ["homelab", "base-infra", "gitlab-runner", "terraform"]
  fde_enabled           = true
}

module "provisioner_gitlab_runner" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-gitlab-runner"
  depends_on = [module.gitlab_runner_vm]

  ssh_host                 = module.gitlab_runner_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path

  gitlab_url           = var.gitlab_url
  runner_token         = var.runner_token
  runner_description   = var.runner_description
  runner_tags          = var.runner_tags
  docker_default_image = var.docker_default_image
  runner_version       = var.software_version
}

output "vm_ip" {
  value = module.gitlab_runner_vm.ip_address
}

output "vm_id" {
  value = module.gitlab_runner_vm.vm_id
}

# Full-disk encryption (ADR-005): runs LAST — it copies the finished system
# into the LUKS root. Recovery passphrase is escrowed to OpenBao
# (orchestrator/infra/fde/gitlab-runner) after the first verified encrypted boot;
# mirror it to BWS with scripts/fde-keys.sh pull-openbao gitlab-runner.
resource "random_password" "fde_recovery" {
  length  = 40
  special = false
}

module "provisioner_fde" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-fde"
  depends_on = [module.provisioner_gitlab_runner]

  ssh_host                 = module.gitlab_runner_vm.ip_address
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
  vm_name                  = "gitlab-runner"
  recovery_passphrase      = random_password.fde_recovery.result
  openbao_addr             = "https://192.168.100.101:8200"
  openbao_token_ssh_target = "deploy@192.168.100.101"
}

output "fde_recovery_sha256" {
  value     = sha256(random_password.fde_recovery.result)
  sensitive = true
}
