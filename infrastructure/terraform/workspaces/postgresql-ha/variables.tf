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
  description = "VM ID for the PostgreSQL HA node"
  type        = number
  default     = null
}

variable "ip_address" {
  description = "IP address for the PostgreSQL HA VM (CIDR format)"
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

variable "node_name" {
  description = "Patroni node name"
  type        = string
  default     = "postgresql-ha-1"
}

variable "node_index" {
  description = "Zero-based index of this node"
  type        = number
  default     = 0
}

variable "cluster_nodes" {
  description = "List of PostgreSQL HA cluster node IPs/hostnames"
  type        = list(string)
  default     = []
}

variable "postgres_version" {
  description = "PostgreSQL major version"
  type        = string
  default     = "16"
}

variable "superuser_password" {
  description = "PostgreSQL superuser password"
  type        = string
  sensitive   = true
  default     = ""
}

variable "repl_password" {
  description = "PostgreSQL replication user password"
  type        = string
  sensitive   = true
  default     = ""
}

variable "admin_username" {
  description = "Application/admin user name"
  type        = string
  default     = "admin"
}

variable "admin_password" {
  description = "Application/admin user password"
  type        = string
  sensitive   = true
  default     = ""
}

variable "admin_database" {
  description = "Application/admin database name"
  type        = string
  default     = "appdb"
}

variable "extra_databases" {
  description = "Extra databases/users to create (e.g. keycloak). Items: {name, owner, password}"
  type = list(object({
    name     = string
    owner    = string
    password = string
  }))
  sensitive = true
  default   = []
}

variable "software_version" {
  description = "PostgreSQL software version tag"
  type        = string
  default     = "16"
}
