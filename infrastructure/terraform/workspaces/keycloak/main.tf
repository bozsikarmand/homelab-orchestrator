# Keycloak Service - Terraform workspace
#
# Self-contained workspace for bootstrapping Keycloak before the orchestrator
# DeployEngine is available. Provider credentials come from .env.

# ---------------------------------------------------------------------------
# Service-specific variables
# ---------------------------------------------------------------------------

variable "vm_id" {
  description = "VM ID for Keycloak"
  type        = number
  default     = null
}

variable "ip_address" {
  description = "IP address for Keycloak VM (CIDR format)"
  type        = string
  default     = ""
}

variable "gateway" {
  description = "Network gateway IP"
  type        = string
  default     = ""
}

variable "keycloak_admin_user" {
  description = "Admin username"
  type        = string
  default     = "admin"
}

variable "orchestrator_admin_email" {
  description = "Permanent realm admin email (created by the provisioner)"
  type        = string
  default     = ""
}

variable "orchestrator_admin_password" {
  description = "Permanent realm admin password (from the secrets backend)"
  type        = string
  sensitive   = true
  default     = ""
}

variable "keycloak_admin_client_secret" {
  description = "homelab-deploy-admin service account secret"
  type        = string
  sensitive   = true
  default     = ""
}

variable "keycloak_admin_password" {
  description = "Admin password"
  type        = string
  sensitive   = true
  default     = ""
}

variable "keycloak_hostname" {
  description = "Public hostname"
  type        = string
  default     = "keycloak.armands.dev"
}

variable "keycloak_db_vendor" {
  description = "Database vendor"
  type        = string
  default     = "postgres"
}

variable "keycloak_db_password" {
  description = "Database password"
  type        = string
  default     = ""
  sensitive   = true
}

variable "keycloak_db_host" {
  description = "External PostgreSQL host (leave empty for embedded postgres container)"
  type        = string
  default     = ""
}

variable "keycloak_db_port" {
  description = "External PostgreSQL port"
  type        = number
  default     = 5432
}

variable "keycloak_db_name" {
  description = "External PostgreSQL database name"
  type        = string
  default     = "keycloak"
}

variable "keycloak_db_username" {
  description = "External PostgreSQL username"
  type        = string
  default     = "keycloak"
}

variable "keycloak_enable_metrics" {
  description = "Enable metrics"
  type        = bool
  default     = true
}

variable "keycloak_java_opts" {
  description = "JVM options"
  type        = string
  default     = "-Xms512m -Xmx1024m"
}

variable "keycloak_realm" {
  description = "Keycloak realm name"
  type        = string
  default     = "homelab"
}

variable "keycloak_orchestrator_client_id" {
  description = "OIDC client ID for the orchestrator"
  type        = string
  default     = "homelab-orchestrator"
}

variable "operator_ssh_public_key" {
  description = "Operator SSH public key for debug access"
  type        = string
  default     = ""
}

variable "orchestrator_api_url" {
  description = "Orchestrator API URL for internal endpoints (Traefik HTTP provider)"
  type        = string
  default     = ""
}

variable "orchestrator_public_url" {
  description = "Orchestrator public URL for OAuth redirect URIs"
  type        = string
  default     = "https://orchestrator.armands.dev"
}

variable "software_version" {
  description = "Keycloak version (always injected by the deploy from versions.json — no default, a stale one silently ignores the pin)"
  type        = string
}

locals {
  public_base = replace(
    coalesce(
      var.orchestrator_public_url != "" ? var.orchestrator_public_url : null,
      var.orchestrator_api_url != "" ? var.orchestrator_api_url : null,
      "",
    ),
    "/\\/api\\/?$/",
    "",
  )
}

# ---------------------------------------------------------------------------
# Modules
# ---------------------------------------------------------------------------

module "cloud_init_keycloak" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/cloud-init-keycloak"

  hostname            = "homelab-keycloak"
  username            = "deploy"
  ssh_authorized_keys = var.ssh_public_keys
}

module "keycloak_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name                 = "homelab-keycloak"
  vm_id                   = var.vm_id
  target_node             = var.proxmox_node
  storage_pool            = var.storage_pool
  ip_address              = var.ip_address
  gateway                 = var.gateway
  cloud_init_ssh_keys     = var.ssh_public_keys
  cloud_init_user_data    = module.cloud_init_keycloak.user_data
  cpu_cores               = 2
  memory_mb               = 4096
  disk_size               = "40G"
  cloud_image_datastore   = var.cloud_image_datastore
  cloud_init_datastore    = var.cloud_init_datastore
  ssh_private_key_path    = var.ssh_private_key_path
  ssh_jump_host           = var.ssh_jump_host
  ssh_bastion_user        = var.ssh_bastion_user
  ssh_bastion_key_path    = var.ssh_bastion_key_path
  network_bridge          = var.network_bridge
  tags                    = ["homelab", "base-infra", "keycloak", "terraform"]
  install_mode            = "kickstart"
  tpm_state_enabled       = true
  oemdrv_iso_name         = "keycloak-oemdrv.iso"
  fde_recovery_passphrase = random_password.fde_recovery.result
}

module "provisioner_keycloak" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-keycloak"
  depends_on = [module.keycloak_vm]

  ssh_host                 = module.keycloak_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path
  domain                   = var.keycloak_hostname
  admin_user               = var.keycloak_admin_user
  admin_password           = var.keycloak_admin_password
  # Permanent realm admin — Keycloak 26 removes the bootstrap admin after
  # provisioning, so the provisioner must create this itself.
  orchestrator_admin_email     = var.orchestrator_admin_email
  orchestrator_admin_password  = var.orchestrator_admin_password
  keycloak_admin_client_secret = var.keycloak_admin_client_secret
  db_password                  = var.keycloak_db_password
  db_host                      = var.keycloak_db_host
  db_port                      = var.keycloak_db_port
  db_name                      = var.keycloak_db_name
  db_username                  = var.keycloak_db_username
  keycloak_version             = var.software_version
  realm_name                   = var.keycloak_realm
  client_id                    = var.keycloak_orchestrator_client_id
  orchestrator_url             = var.orchestrator_public_url
  # The OIDC redirect goes back to the ORCHESTRATOR (its /auth/callback
  # endpoint), not to Keycloak itself.
  client_redirect_uris = compact([
    var.orchestrator_public_url != "" ? "${var.orchestrator_public_url}/auth/callback" : "",
    "http://localhost:8080/auth/callback",
  ])
}

# ---------------------------------------------------------------------------
# Outputs
# ---------------------------------------------------------------------------

output "vm_ip" {
  value = module.keycloak_vm.ip_address
}

output "vm_id" {
  value = module.keycloak_vm.vm_id
}

locals {
  keycloak_base_url = var.keycloak_hostname != "" ? "https://${var.keycloak_hostname}" : "https://${module.keycloak_vm.ip_address}:8443"
}

output "admin_url" {
  value = "${local.keycloak_base_url}/admin"
}

output "realm_url" {
  value = "${local.keycloak_base_url}/realms/${var.keycloak_realm}"
}

output "keycloak_url" {
  value = local.keycloak_base_url
}

output "admin_password" {
  description = "Keycloak admin password"
  value       = module.provisioner_keycloak.admin_password
  sensitive   = true
}

output "db_password" {
  description = "Keycloak database password"
  value       = module.provisioner_keycloak.db_password
  sensitive   = true
}


# Full-disk encryption (ADR-005, install-time model): Anaconda installs onto
# LUKS via the OEMDRV kickstart, the vTPM is enrolled in %post. This module
# verifies, finalizes the boot (ejects the passphrase-bearing OEMDRV ISO),
# proves an unattended reboot, and escrows the recovery key to OpenBao
# (mirror to BWS with scripts/fde-keys.sh pull-openbao keycloak).
resource "random_password" "fde_recovery" {
  length  = 40
  special = false
}

module "provisioner_fde_finalize" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-fde-finalize"
  depends_on = [module.provisioner_keycloak]

  ssh_host                 = module.keycloak_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path
  proxmox_host             = "192.168.1.156"
  proxmox_ssh_user         = "root"
  proxmox_ssh_key_path     = "/home/deploy/.ssh/homeserver"
  vm_id                    = var.vm_id
  vm_name                  = "keycloak"
  oemdrv_iso               = "local:iso/keycloak-oemdrv.iso"
  recovery_passphrase      = random_password.fde_recovery.result
  openbao_addr             = "https://192.168.100.101:8200"
  openbao_token_ssh_target = "deploy@192.168.100.101"
}

output "fde_recovery_sha256" {
  value     = sha256(random_password.fde_recovery.result)
  sensitive = true
}
