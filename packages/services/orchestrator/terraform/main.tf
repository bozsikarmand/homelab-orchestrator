
variable "openbao_address" {
  description = "OpenBao server address (optional; auto-detected by the orchestrator if empty)"
  type        = string
  default     = ""
}

variable "openbao_role_id" {
  description = "OpenBao AppRole Role ID (optional; auto-provisioned by the orchestrator if empty)"
  type        = string
  default     = ""
}

variable "openbao_secret_id" {
  description = "OpenBao AppRole Secret ID (optional; auto-provisioned by the orchestrator if empty)"
  type        = string
  sensitive   = true
  default     = ""
}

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

  vm_name              = "homelab-orchestrator"
  vm_id                = var.vm_id
  target_node          = var.proxmox_node
  storage_pool         = var.storage_pool
  ip_address           = var.ip_address
  gateway              = var.gateway
  cloud_init_ssh_keys  = var.ssh_public_keys
  cloud_init_user_data = module.cloud_init_orchestrator.user_data
  cpu_cores            = 2
  memory_mb            = 4096
  disk_size            = "120G"
  network_bridge       = var.network_bridge
  ssh_private_key_path = var.ssh_private_key_path
  ssh_jump_host        = var.ssh_jump_host
  ssh_bastion_user     = var.ssh_bastion_user
  ssh_bastion_key_path = var.ssh_bastion_key_path
  startup_order        = 10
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
