variable "proxmox_api_url" {
  description = "Proxmox API endpoint, e.g. https://192.168.1.156:8006/api2/json"
  type        = string
}

variable "proxmox_api_token_id" {
  description = "Proxmox API token ID, e.g. root@pam!terraform"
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

variable "proxmox_node" {
  description = "Proxmox node name"
  type        = string
}

variable "storage_pool" {
  description = "Proxmox storage pool for VM disks"
  type        = string
}

variable "file_storage_pool" {
  description = "Proxmox file-based storage pool for ISOs and cloud-init snippets"
  type        = string
  default     = "local"
}

variable "network_bridge" {
  description = "Proxmox network bridge"
  type        = string
  default     = "vmbr1"
}

variable "gateway" {
  description = "Default gateway for VMs"
  type        = string
}

variable "dns_servers" {
  description = "DNS servers for VMs"
  type        = list(string)
  default     = ["1.1.1.1", "8.8.8.8"]
}

variable "domain" {
  description = "Base domain for services"
  type        = string
}

variable "bootstrap_vm_id" {
  description = "VM ID for the bootstrap VM"
  type        = number
}

variable "bootstrap_hostname" {
  description = "Hostname for the bootstrap VM"
  type        = string
  default     = "homelab-bootstrap"
}

variable "bootstrap_ip" {
  description = "Static IP for the bootstrap VM with CIDR"
  type        = string
}

variable "ssh_public_keys" {
  description = "SSH public keys for the deploy user"
  type        = list(string)
}

variable "ssh_private_key_path" {
  description = "Path to SSH private key for provisioning"
  type        = string
}

variable "ssh_public_key_path" {
  description = "Path to SSH public key for provisioning"
  type        = string
}

variable "cloudflare_tunnel_token" {
  description = "Cloudflare Tunnel token for Traefik/proxy ingress"
  type        = string
  sensitive   = true
  default     = ""
}

variable "ssh_jump_host" {
  description = "SSH jump host for reaching private VM IPs (hostname or IP only)"
  type        = string
  default     = "192.168.100.100"
}

variable "ssh_bastion_user" {
  description = "SSH user for the jump host"
  type        = string
  default     = "deploy"
}

variable "ssh_bastion_key_path" {
  description = "SSH private key for the jump host"
  type        = string
  default     = null
}
