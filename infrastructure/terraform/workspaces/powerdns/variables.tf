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
  description = "VM ID for PowerDNS"
  type        = number
  default     = null
}

variable "ip_address" {
  description = "IP address for PowerDNS VM (CIDR format)"
  type        = string
  default     = ""
}

variable "gateway" {
  description = "Network gateway IP"
  type        = string
  default     = ""
}

variable "domain" {
  description = "Domain suffix for the VM hostname"
  type        = string
  default     = "local"
}

variable "db_host" {
  description = "PostgreSQL backend host"
  type        = string
  default     = ""
}

variable "db_port" {
  description = "PostgreSQL backend port"
  type        = number
  default     = 5433
}

variable "db_name" {
  description = "PostgreSQL database name"
  type        = string
  default     = "powerdns"
}

variable "db_username" {
  description = "PostgreSQL username"
  type        = string
  default     = "powerdns"
}

variable "db_password" {
  description = "PostgreSQL password"
  type        = string
  sensitive   = true
  default     = ""
}

variable "api_key" {
  description = "PowerDNS API key"
  type        = string
  sensitive   = true
  default     = ""
}

variable "software_version" {
  description = "PowerDNS version tag"
  type        = string
  default     = "latest"
}
