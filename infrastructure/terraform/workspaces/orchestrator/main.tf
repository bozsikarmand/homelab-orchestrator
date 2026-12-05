terraform {
  required_version = ">= 1.5.0"
}

# ---------------------------------------------------------------------------
# Infrastructure variables (service-specific)
# ---------------------------------------------------------------------------

variable "vm_id" {
  description = "VM ID for Orchestrator"
  type        = number
  default     = null
}

variable "ip_address" {
  description = "IP address for Orchestrator VM (CIDR format)"
  type        = string
  default     = ""
}

variable "gateway" {
  description = "Network gateway IP"
  type        = string
  default     = ""
}

variable "orchestrator_public_url" {
  description = "Orchestrator public URL for OAuth redirect URIs"
  type        = string
  default     = ""
}

variable "openbao_url" {
  description = "OpenBao API URL"
  type        = string
  default     = ""
}

variable "software_version" {
  description = "Placeholder for version tracking"
  type        = string
  default     = "main"
}

# ---------------------------------------------------------------------------
# Modules
# ---------------------------------------------------------------------------

module "cloud_init_orchestrator" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-base"

  hostname            = "homelab-orchestrator"
  username            = "deploy"
  ssh_authorized_keys = var.ssh_public_keys
  packages            = ["podman", "git", "curl", "jq", "python3-pip", "nodejs", "npm"]
  runcmd = [
    "loginctl enable-linger deploy",
    "sudo -H pip3 install podman-compose",
    "mkdir -p /opt/orchestrator /home/deploy/Projects",
    "chown -R deploy:deploy /home/deploy/Projects",
  ]
}

module "orchestrator_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name                 = "homelab-orchestrator"
  vm_id                   = var.vm_id
  target_node             = var.proxmox_node
  storage_pool            = var.storage_pool
  ip_address              = var.ip_address
  gateway                 = var.gateway
  cloud_init_ssh_keys     = var.ssh_public_keys
  cloud_init_user_data    = module.cloud_init_orchestrator.user_data
  cpu_cores               = 2
  memory_mb               = 4096
  disk_size               = "120G"
  network_bridge          = var.network_bridge
  cloud_image_datastore   = var.cloud_image_datastore
  cloud_init_datastore    = var.cloud_init_datastore
  ssh_private_key_path    = var.ssh_private_key_path
  ssh_jump_host           = var.ssh_jump_host
  ssh_bastion_user        = var.ssh_bastion_user
  ssh_bastion_key_path    = var.ssh_bastion_key_path
  startup_order           = 10
  tags                    = ["homelab", "base-infra", "orchestrator", "terraform"]
  install_mode            = "kickstart"
  tpm_state_enabled       = true
  oemdrv_iso_name         = "orchestrator-oemdrv.iso"
  fde_recovery_passphrase = random_password.fde_recovery.result
}

# ---------------------------------------------------------------------------
# Outputs
# ---------------------------------------------------------------------------

output "vm_ip" {
  value = module.orchestrator_vm.ip_address
}

output "vm_id" {
  value = module.orchestrator_vm.vm_id
}


# Full-disk encryption (ADR-005, install-time model): Anaconda installs onto
# LUKS via the OEMDRV kickstart, the vTPM is enrolled in %post. This module
# verifies, finalizes the boot (ejects the passphrase-bearing OEMDRV ISO),
# proves an unattended reboot, and escrows the recovery key to OpenBao
# (mirror to BWS with scripts/fde-keys.sh pull-openbao orchestrator).
resource "random_password" "fde_recovery" {
  length  = 40
  special = false
}

module "provisioner_fde_finalize" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-fde-finalize"
  depends_on = [module.orchestrator_vm]

  ssh_host                 = module.orchestrator_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path
  proxmox_host             = "192.168.1.156"
  proxmox_ssh_user         = "root"
  proxmox_ssh_key_path     = "/home/deploy/.ssh/homeserver"
  vm_id                    = var.vm_id
  vm_name                  = "orchestrator"
  oemdrv_iso               = "local:iso/orchestrator-oemdrv.iso"
  recovery_passphrase      = random_password.fde_recovery.result
  openbao_addr             = "https://192.168.100.101:8200"
  openbao_token_ssh_target = "deploy@192.168.100.101"
}

output "fde_recovery_sha256" {
  value     = sha256(random_password.fde_recovery.result)
  sensitive = true
}
