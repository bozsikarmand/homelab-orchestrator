# Container Host Service - Terraform Module
#
# Shared container host for running marketplace services as Podman containers
# instead of dedicated Proxmox VMs. Cloud-init installs podman + podman-compose,
# firewalld, opens the container service port range, and ensures services are
# restarted on boot.
# Common infrastructure variables (proxmox_node, ssh_*, network_bridge, etc.)
# are injected via _shared/infra-variables.tf by the DeployEngine.

# ---------------------------------------------------------------------------
# Variables
# ---------------------------------------------------------------------------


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

variable "openbao_agent_version" {
  description = "OpenBao Agent binary version to pre-install on the VM"
  type        = string
  default     = "2.5.1"
}

variable "ip_address" {
  description = "IP address for the container host VM (CIDR format)"
  type        = string
}

variable "gateway" {
  description = "Network gateway"
  type        = string
  default     = ""
}

variable "vm_id" {
  description = "VM ID"
  type        = number
  default     = null
}

variable "operator_ssh_public_key" {
  type    = string
  default = ""
}

variable "port_range_start" {
  description = "Start of the container service port range"
  type        = number
  default     = 20000
}

variable "port_range_end" {
  description = "End of the container service port range"
  type        = number
  default     = 29999
}

# ---------------------------------------------------------------------------
# Locals
# ---------------------------------------------------------------------------

locals {
  ip_bare      = replace(var.ip_address, "/\\/\\d+$/", "")
  all_ssh_keys = compact(concat(var.ssh_public_keys, var.operator_ssh_public_key != "" ? [var.operator_ssh_public_key] : []))
}

# ---------------------------------------------------------------------------
# Cloud-init (base module — handles user, SSH keys, packages)
# ---------------------------------------------------------------------------

module "cloud_init" {
  source              = "file:///app/homelab-core/infrastructure/terraform/modules/cloud-init-base"
  hostname            = "homelab-container-host"
  ssh_authorized_keys = local.all_ssh_keys
  packages            = ["podman", "firewalld", "python3-pip"]
  runcmd = [
    "loginctl enable-linger deploy",
    "systemctl enable --now firewalld",
    # podman-compose is not packaged in Oracle Linux 9; install via pip
    "python3 -m pip install --upgrade pip",
    "python3 -m pip install podman-compose",
    # Allow short image names (e.g. linuxserver/...) to resolve to docker.io
    # without a TTY, which podman-compose needs in non-interactive deploys.
    "mkdir -p /etc/containers && printf 'short-name-mode=\"permissive\"\\nunqualified-search-registries=[\"docker.io\"]\\n' > /etc/containers/registries.conf",
    # Container service port range (orchestrator-managed services reach the
    # containers on these ports)
    "firewall-cmd --permanent --add-port=${var.port_range_start}-${var.port_range_end}/tcp",
    "firewall-cmd --reload",
    # Rootless Podman storage for deploy user
    "mkdir -p /opt/services /opt/apps && chown -R deploy:deploy /opt/services /opt/apps",
    # Boot-time service restarter for deploy user (rootless podman)
    "su - deploy -c 'mkdir -p ~/.config/systemd/user'",
    "echo 'W1VuaXRdCkRlc2NyaXB0aW9uPUNvbnRhaW5lciBTZXJ2aWNlcwpBZnRlcj1uZXR3b3JrLW9ubGluZS50YXJnZXQKV2FudHM9bmV0d29yay1vbmxpbmUudGFyZ2V0CgpbU2VydmljZV0KVHlwZT1vbmVzaG90ClJlbWFpbkFmdGVyRXhpdD15ZXMKV29ya2luZ0RpcmVjdG9yeT0vb3B0L3NlcnZpY2VzCkV4ZWNTdGFydD0vYmluL2Jhc2ggLWMgJ2ZvciBkIGluICovOyBkbyBbIC1mICIkZC9wb2RtYW4tY29tcG9zZS55bWwiIF0gJiYgY2QgIiRkIiAmJiBwb2RtYW4gY29tcG9zZSB1cCAtZCAmJiBjZCAuLjsgZG9uZScKCltJbnN0YWxsXQpXYW50ZWRCeT1kZWZhdWx0LnRhcmdldAo=' | base64 -d > /home/deploy/.config/systemd/user/container-services.service",
    "chown -R deploy:deploy /home/deploy/.config",
    "su - deploy -c 'systemctl --user daemon-reload && systemctl --user enable container-services.service'",
    # OpenBao Agent readiness: create user/directories and pre-install the
    # agent binary. The orchestrator deploy engine will supply AppRole
    # credentials and agent templates post-deploy via SSH.
    "id openbao-agent &>/dev/null || useradd --system --home-dir /etc/openbao-agent --shell /usr/sbin/nologin openbao-agent",
    "mkdir -p /etc/openbao-agent/templates /var/lib/openbao-agent/rendered",
    "chown -R openbao-agent:openbao-agent /etc/openbao-agent /var/lib/openbao-agent",
    "chmod 750 /etc/openbao-agent /var/lib/openbao-agent",
    "curl -fSL https://github.com/openbao/openbao/releases/download/v${var.openbao_agent_version}/bao_${var.openbao_agent_version}_Linux_x86_64.tar.gz | tar xz -C /usr/local/bin bao && chmod 755 /usr/local/bin/bao",
  ]
}

# ---------------------------------------------------------------------------
# VM
# ---------------------------------------------------------------------------

module "container_host_vm" {
  source = "file:///app/homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name              = "homelab-container-host"
  vm_id                = var.vm_id
  target_node          = var.proxmox_node
  storage_pool         = var.storage_pool
  ip_address           = var.ip_address
  gateway              = var.gateway
  cloud_init_ssh_keys  = local.all_ssh_keys
  cloud_init_user_data = module.cloud_init.user_data
  ssh_private_key_path = var.ssh_private_key_path
  ssh_jump_host        = var.ssh_jump_host
  ssh_bastion_user     = var.ssh_bastion_user
  ssh_bastion_key_path = var.ssh_bastion_key_path
  network_bridge       = var.network_bridge
  cpu_cores            = 4
  memory_mb            = 8192
  disk_size            = 120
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
