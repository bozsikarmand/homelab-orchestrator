# GitLab Runner — Terraform Module
#
# Wraps homelab-core modules for orchestrator-managed deployment.
#
# Common infrastructure variables (proxmox_node, ssh_*, network_bridge, etc.)
# are injected via _shared/infra-variables.tf by the DeployEngine.

# ---------------------------------------------------------------------------
# Infrastructure variables (service-specific)
# ---------------------------------------------------------------------------

variable "vm_id" {
  description = "VM ID for GitLab Runner"
  type        = number
  default     = null
}

variable "ip_address" {
  description = "IP address for GitLab Runner VM (CIDR format)"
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

variable "gitlab_ce_service_id" {
  description = "GitLab CE service ID (for token lookup)"
  type        = string
  default     = ""
}

variable "gitlab_url" {
  description = "GitLab CE URL (internal). Injected by deploy engine if gitlab_ce_service_id is set."
  type        = string
  default     = ""
}

variable "runner_token" {
  description = "GitLab Runner authentication token. Injected by deploy engine from OpenBao."
  type        = string
  sensitive   = true
  default     = ""
}

variable "runner_description" {
  description = "Description for the runner"
  type        = string
  default     = "homelab-orchestrator-runner"
}

variable "runner_tags" {
  description = "Comma-separated tags for the runner"
  type        = string
  default     = "homelab,podman"
}

variable "docker_default_image" {
  description = "Default Docker image for CI jobs"
  type        = string
  default     = "alpine:latest"
}

variable "operator_ssh_public_key" {
  description = "Operator SSH public key for debug access"
  type        = string
  default     = ""
}

variable "software_version" {
  description = "GitLab Runner version (injected from versions.json)"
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
  ip_bare      = replace(var.ip_address, "/\\/\\d+$/", "")
  all_ssh_keys = compact(concat(var.ssh_public_keys, var.operator_ssh_public_key != "" ? [var.operator_ssh_public_key] : []))
}

# ---------------------------------------------------------------------------
# Cloud-init
# ---------------------------------------------------------------------------

module "cloud_init_gitlab_runner" {
  source = "file:///app/homelab-core/infrastructure/terraform/modules/cloud-init-base"

  hostname            = "homelab-gitlab-runner"
  ssh_authorized_keys = local.all_ssh_keys
  packages            = ["podman", "podman-compose", "firewalld", "curl", "jq", "git"]
  runcmd = [
    "loginctl enable-linger deploy",
    "systemctl enable --now firewalld",
    "mkdir -p /opt/gitlab-runner && chown -R deploy:deploy /opt/gitlab-runner",
    "touch /var/lib/cloud/instance/boot-finished",
  ]
}

# ---------------------------------------------------------------------------
# VM
# ---------------------------------------------------------------------------

module "gitlab_runner_vm" {
  source = "file:///app/homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name              = "homelab-gitlab-runner"
  vm_id                = var.vm_id
  target_node          = var.proxmox_node
  storage_pool         = var.storage_pool
  ip_address           = var.ip_address
  gateway              = var.gateway
  cloud_init_ssh_keys  = local.all_ssh_keys
  cloud_init_user_data = module.cloud_init_gitlab_runner.user_data
  cpu_cores            = 4
  memory_mb            = 8192
  disk_size            = "200G"
  ssh_private_key_path = var.ssh_private_key_path
  ssh_jump_host        = var.ssh_jump_host
  ssh_bastion_user     = var.ssh_bastion_user
  ssh_bastion_key_path = var.ssh_bastion_key_path
  network_bridge       = var.network_bridge
}

# ---------------------------------------------------------------------------
# Provisioner
# ---------------------------------------------------------------------------

module "provisioner_gitlab_runner" {
  source     = "file:///app/homelab-core/infrastructure/terraform/modules/provisioner-gitlab-runner"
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

# ---------------------------------------------------------------------------
# Tailscale client (optional)
# ---------------------------------------------------------------------------

module "tailscale_client" {
  count      = var.headscale_url != "" && var.headscale_auth_key != "" ? 1 : 0
  source     = "file:///app/homelab-core/infrastructure/terraform/modules/provisioner-tailscale-client"
  depends_on = [module.provisioner_gitlab_runner]

  ssh_host                 = module.gitlab_runner_vm.ip_address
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
