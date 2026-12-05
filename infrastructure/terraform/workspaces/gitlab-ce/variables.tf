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
  description = "VM ID for GitLab CE (slot 116)"
  type        = number
  default     = 116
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

variable "domain" {
  description = "Public GitLab web domain (e.g. gitlab.example.com)"
  type        = string
}

variable "registry_domain" {
  description = "Container registry domain (VPN-only, not tunneled)"
  type        = string
}

variable "admin_password" {
  description = "Initial GitLab root password"
  type        = string
  sensitive   = true
}

variable "admin_email" {
  description = "GitLab root email address"
  type        = string
}

variable "keycloak_issuer_url" {
  description = "Keycloak realm issuer URL for OIDC"
  type        = string
  default     = ""
}

variable "keycloak_client_id" {
  description = "OIDC client ID for GitLab in Keycloak"
  type        = string
  default     = "gitlab-ce"
}

variable "keycloak_client_secret" {
  description = "OIDC client secret (created in Keycloak by deploy-from-bootstrap)"
  type        = string
  sensitive   = true
  default     = ""
}

variable "smtp_host" {
  type    = string
  default = ""
}

variable "smtp_port" {
  type    = number
  default = 587
}

variable "smtp_user" {
  type    = string
  default = ""
}

variable "smtp_password" {
  type      = string
  sensitive = true
  default   = ""
}

variable "smtp_domain" {
  type    = string
  default = ""
}

variable "backup_retention_days" {
  type    = number
  default = 7
}

variable "restic_repository" {
  type      = string
  default   = ""
  sensitive = true
}

variable "restic_password" {
  type      = string
  sensitive = true
  default   = ""
}

variable "restic_aws_access_key_id" {
  type      = string
  default   = ""
  sensitive = true
}

variable "restic_aws_secret_access_key" {
  type      = string
  sensitive = true
  default   = ""
}

variable "software_version" {
  description = "GitLab CE image version (e.g. 19.3.2-ce.0)"
  type        = string
}
