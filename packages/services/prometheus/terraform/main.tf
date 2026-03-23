variable "vm_ip" {
  type = string
}

variable "vm_gateway" {
  type    = string
  default = "192.168.100.1"
}

variable "vm_id" {
  type    = number
  default = 150
}

variable "prometheus_retention" {
  type    = string
  default = "30d"
}

variable "grafana_admin_password" {
  type      = string
  sensitive = true
}

variable "operator_ssh_public_key" {
  type    = string
  default = ""
}

variable "orchestrator_api_url" {
  type    = string
  default = ""
}

# --- VM ---

module "monitoring_vm" {
  source = "file:///homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name      = "homelab-monitoring"
  vm_id        = var.vm_id
  vm_ip        = var.vm_ip
  vm_gateway   = var.vm_gateway
  cores        = 2
  memory       = 2048
  disk_size    = 60
  cloud_init   = templatefile("${path.module}/cloud-init.yaml", {
    operator_ssh_public_key = var.operator_ssh_public_key
  })
}

# --- Outputs ---

output "vm_ip" {
  value = var.vm_ip
}

output "vm_id" {
  value = var.vm_id
}

output "grafana_url" {
  value = "http://${var.vm_ip}:3000"
}

output "prometheus_url" {
  value = "http://${var.vm_ip}:9090"
}
