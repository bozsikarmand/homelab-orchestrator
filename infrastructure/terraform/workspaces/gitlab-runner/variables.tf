# Shared infrastructure variables — injected by DeployEngine into every service workspace.
# Do not modify directly — edit packages/services/_shared/infra-variables.tf instead.

variable "proxmox_node" {
  description = "Proxmox node name"
  type        = string
}

variable "storage_pool" {
  description = "Proxmox storage pool for VM disks"
  type        = string
  default     = "local-lvm"
}

variable "ssh_public_keys" {
  description = "SSH public keys for VM access"
  type        = list(string)
  default     = []
}

variable "ssh_private_key_path" {
  description = "Path to SSH private key for provisioners"
  type        = string
  default     = ""
}

variable "ssh_jump_host" {
  description = "SSH bastion/jump host IP or hostname"
  type        = string
  default     = null
}

variable "ssh_bastion_user" {
  description = "SSH user for the bastion/jump host"
  type        = string
  default     = "root"
}

variable "ssh_bastion_key_path" {
  description = "Path to SSH private key for the bastion/jump host"
  type        = string
  default     = null
}

variable "network_bridge" {
  description = "Proxmox network bridge for the VM"
  type        = string
  default     = "vmbr1"
}

variable "cloud_image_datastore" {
  description = "Proxmox storage pool for cloud images"
  type        = string
  default     = "local"
}

variable "cloud_init_datastore" {
  description = "Proxmox storage pool for cloud-init snippets"
  type        = string
  default     = "local"
}

# Provider credentials
variable "proxmox_api_url" {
  description = "Proxmox API endpoint"
  type        = string
}

variable "proxmox_api_token_id" {
  description = "Proxmox API token ID"
  type        = string
}

variable "proxmox_api_token_secret" {
  description = "Proxmox API token secret"
  type        = string
  sensitive   = true
}

variable "proxmox_insecure" {
  description = "Skip Proxmox TLS verification"
  type        = bool
  default     = true
}

# ---------------------------------------------------------------------------
# Service-specific variables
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

variable "gitlab_url" {
  description = "GitLab instance URL to register against (e.g. https://gitlab.com)"
  type        = string
  default     = ""
}

variable "runner_token" {
  description = "GitLab Runner authentication token"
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
  description = "Comma-separated tags for the runner (must include `ci`: every non-build CI job is tagged [homelab,podman,ci] so it can never land on the build runner)"
  type        = string
  default     = "homelab,podman,ci"
}

variable "docker_default_image" {
  description = "Default Docker image for CI jobs"
  type        = string
  default     = "alpine:latest"
}

variable "software_version" {
  description = "GitLab Runner package version (e.g. 19.3.2-1)"
  type        = string
  default     = ""
}
