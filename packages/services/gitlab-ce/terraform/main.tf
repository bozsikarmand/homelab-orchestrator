# GitLab CE — Terraform Module
#
# Wraps homelab-core modules for orchestrator-managed deployment.
# Provider credentials come from environment variables (PM_API_URL, PM_API_TOKEN_ID, PM_API_TOKEN_SECRET).
#
# Common infrastructure variables (proxmox_node, ssh_*, network_bridge, etc.)
# are injected via _shared/infra-variables.tf by the DeployEngine.

# ---------------------------------------------------------------------------
# Infrastructure variables (service-specific)
# ---------------------------------------------------------------------------

variable "vm_id" {
  description = "VM ID for GitLab CE"
  type        = number
  default     = null
}

variable "ip_address" {
  description = "IP address for GitLab CE VM (CIDR format)"
  type        = string
  default     = ""
}

variable "gateway" {
  description = "Network gateway IP"
  type        = string
  default     = ""
}

# ---------------------------------------------------------------------------
# Service-specific variables (from user config via variableMapping)
# ---------------------------------------------------------------------------

variable "gitlab_domain" {
  description = "Public domain for GitLab CE"
  type        = string
  default     = "gitlab.armands.dev"
}

variable "gitlab_registry_domain" {
  description = "Public domain for GitLab Container Registry"
  type        = string
  default     = "registry.gitlab.armands.dev"
}

variable "gitlab_admin_password" {
  description = "Initial GitLab root password"
  type        = string
  sensitive   = true
}

variable "gitlab_admin_email" {
  description = "GitLab root email"
  type        = string
  default     = "admin@armands.dev"
}

variable "keycloak_realm" {
  description = "Keycloak realm for OIDC"
  type        = string
  default     = "homelab"
}

variable "keycloak_client_id" {
  description = "Keycloak OIDC client ID"
  type        = string
  default     = "gitlab-ce"
}

variable "keycloak_client_secret" {
  description = "Keycloak OIDC client secret (injected by deploy engine)"
  type        = string
  sensitive   = true
  default     = ""
}

variable "smtp_host" {
  description = "SMTP server hostname"
  type        = string
  default     = ""
}

variable "smtp_port" {
  description = "SMTP server port"
  type        = number
  default     = 587
}

variable "smtp_user" {
  description = "SMTP username"
  type        = string
  default     = ""
}

variable "smtp_password" {
  description = "SMTP password"
  type        = string
  sensitive   = true
  default     = ""
}

variable "smtp_domain" {
  description = "SMTP domain"
  type        = string
  default     = ""
}

variable "backup_retention_days" {
  description = "Number of days to retain local GitLab backups"
  type        = number
  default     = 7
}

variable "restic_repository" {
  description = "Restic repository URL for offsite backups (optional)"
  type        = string
  default     = ""
}

variable "restic_password" {
  description = "Restic repository password (optional)"
  type        = string
  sensitive   = true
  default     = ""
}

variable "restic_aws_access_key_id" {
  description = "AWS access key ID for Restic S3 backend (optional)"
  type        = string
  default     = ""
}

variable "restic_aws_secret_access_key" {
  description = "AWS secret access key for Restic S3 backend (optional)"
  type        = string
  sensitive   = true
  default     = ""
}

variable "operator_ssh_public_key" {
  description = "Operator SSH public key for debug access"
  type        = string
  default     = ""
}

variable "software_version" {
  description = "GitLab CE version (injected from versions.json)"
  type        = string
  default     = "latest"
}

variable "orchestrator_public_url" {
  description = "Orchestrator public URL (not used by GitLab CE directly)"
  type        = string
  default     = ""
}

variable "headscale_url" {
  description = "Headscale server URL for Tailscale client registration"
  type        = string
  default     = ""
}

variable "headscale_auth_key" {
  description = "Headscale pre-auth key for Tailscale client registration"
  type        = string
  sensitive   = true
  default     = ""
}

variable "tailscale_tags" {
  description = "Comma-separated Tailscale tags for this node"
  type        = string
  default     = "tag:homelab"
}

locals {
  ip_bare         = replace(var.ip_address, "/\\/\\d+$/", "")
  all_ssh_keys    = compact(concat(var.ssh_public_keys, var.operator_ssh_public_key != "" ? [var.operator_ssh_public_key] : []))
  base_domain     = replace(var.gitlab_domain, "/^[^.]+\\./", "")
  keycloak_issuer = "https://auth.${local.base_domain}/realms/${var.keycloak_realm}"
  enable_keycloak = var.keycloak_client_secret != ""
}

# ---------------------------------------------------------------------------
# Cloud-init
# ---------------------------------------------------------------------------

module "cloud_init_gitlab_ce" {
  source = "file:///app/homelab-core/infrastructure/terraform/modules/cloud-init-base"

  hostname            = "homelab-gitlab-ce"
  ssh_authorized_keys = local.all_ssh_keys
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

# ---------------------------------------------------------------------------
# VM
# ---------------------------------------------------------------------------

module "gitlab_ce_vm" {
  source = "file:///app/homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name              = "homelab-gitlab-ce"
  vm_id                = var.vm_id
  target_node          = var.proxmox_node
  storage_pool         = var.storage_pool
  ip_address           = var.ip_address
  gateway              = var.gateway
  cloud_init_ssh_keys  = local.all_ssh_keys
  cloud_init_user_data = module.cloud_init_gitlab_ce.user_data
  cpu_cores            = 4
  memory_mb            = 8192
  disk_size            = "250G"
  ssh_private_key_path = var.ssh_private_key_path
  ssh_jump_host        = var.ssh_jump_host
  ssh_bastion_user     = var.ssh_bastion_user
  ssh_bastion_key_path = var.ssh_bastion_key_path
  network_bridge       = var.network_bridge
}

# ---------------------------------------------------------------------------
# Provisioner
# ---------------------------------------------------------------------------

module "provisioner_gitlab_ce" {
  source     = "file:///app/homelab-core/infrastructure/terraform/modules/provisioner-gitlab-ce"
  depends_on = [module.gitlab_ce_vm]

  ssh_host                 = module.gitlab_ce_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path

  domain                       = var.gitlab_domain
  registry_domain              = var.gitlab_registry_domain
  admin_password               = var.gitlab_admin_password
  admin_email                  = var.gitlab_admin_email
  gitlab_version               = var.software_version
  ssh_shell_port               = 2222
  web_host_port                = 8080
  registry_host_port           = 5050
  enable_keycloak_oidc         = local.enable_keycloak
  keycloak_issuer_url          = local.keycloak_issuer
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
}

# ---------------------------------------------------------------------------
# Tailscale client (optional)
# ---------------------------------------------------------------------------

module "tailscale_client" {
  count      = var.headscale_url != "" && var.headscale_auth_key != "" ? 1 : 0
  source     = "file:///app/homelab-core/infrastructure/terraform/modules/provisioner-tailscale-client"
  depends_on = [module.provisioner_gitlab_ce]

  ssh_host                 = module.gitlab_ce_vm.ip_address
  ssh_private_key_path     = var.ssh_private_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path

  headscale_url = var.headscale_url
  auth_key      = var.headscale_auth_key
  tags          = split(",", var.tailscale_tags)
}

# ---------------------------------------------------------------------------
# Outputs
# ---------------------------------------------------------------------------

output "vm_ip" {
  value = local.ip_bare
}

output "vm_id" {
  value = var.vm_id
}

output "web_url" {
  value = "https://${var.gitlab_domain}"
}

output "registry_url" {
  value = "https://${var.gitlab_registry_domain}"
}
