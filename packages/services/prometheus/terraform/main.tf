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

variable "domain" {
  type    = string
  default = "armands.dev"
}

# --- VM ---

locals {
  # Extract host:port from orchestrator URL for Prometheus scrape target
  orchestrator_url_host = var.orchestrator_api_url != "" ? replace(replace(var.orchestrator_api_url, "http://", ""), "/api", "") : ""
  domain = var.domain
}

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
    orchestrator_api_url_host = local.orchestrator_url_host
    prometheus_retention = var.prometheus_retention
    grafana_admin_password = var.grafana_admin_password
    domain = local.domain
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
