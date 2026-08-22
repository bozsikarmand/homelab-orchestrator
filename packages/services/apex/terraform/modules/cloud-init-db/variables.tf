variable "hostname" {
  description = "Hostname for the VM"
  type        = string
}

variable "timezone" {
  description = "Timezone"
  type        = string
  default     = "Europe/Budapest"
}

variable "locale" {
  description = "System locale"
  type        = string
  default     = "en_US.UTF-8"
}

variable "username" {
  description = "Primary admin username"
  type        = string
  default     = "deploy"
}

variable "ssh_authorized_keys" {
  description = "SSH public keys"
  type        = list(string)
}

variable "password_hash" {
  description = "Hashed password for the user (optional)"
  type        = string
  default     = null
  sensitive   = true
}

variable "os_type" {
  description = "Operating system type: oracle, almalinux, rocky"
  type        = string
  default     = "oracle"
}

# Network - VM IP for /etc/hosts (Oracle requires hostname to resolve to real IP, not 127.0.0.1)
variable "vm_ip" {
  description = "IP address of this VM (required for Oracle listener to work correctly)"
  type        = string
}

# Network - Web VM IP for firewall rules
variable "web_vm_ip" {
  description = "IP address of the Web VM (for firewall rules)"
  type        = string
}

# Security: Admin/bastion host IP for SSH access
variable "admin_ssh_source_ip" {
  description = "IP address or CIDR allowed for SSH access (e.g., Proxmox host IP for bastion access)"
  type        = string
  default     = null
}

variable "gateway_ip" {
  description = "Gateway IP address (SSH from bastion may arrive via gateway)"
  type        = string
  default     = ""
}

variable "oracle_home" {
  description = "ORACLE_HOME path (e.g., /opt/oracle/product/26ai/dbhomeFree)"
  type        = string
  default     = "/opt/oracle/product/26ai/dbhomeFree"
}

variable "oracle_sid" {
  description = "Oracle SID for profile.d/oracle.sh"
  type        = string
  default     = "FREE"
}

# Oracle-specific settings
variable "oracle_user" {
  description = "Oracle OS user"
  type        = string
  default     = "oracle"
}

variable "oracle_groups" {
  description = "Oracle OS groups"
  type = object({
    oinstall = number
    dba      = number
    oper     = number
  })
  default = {
    oinstall = 54321
    dba      = 54322
    oper     = 54323
  }
}

variable "vm_memory_mb" {
  description = "VM memory in MB (used to calculate appropriate hugepages allocation)"
  type        = number
  default     = 16384  # 16GB default

  validation {
    condition     = var.vm_memory_mb >= 8192
    error_message = "Database VM requires at least 8GB RAM (8192 MB) for Oracle Database"
  }
}

variable "oracle_kernel_params" {
  description = "Kernel parameters for Oracle Database (vm.nr_hugepages is calculated automatically based on vm_memory_mb)"
  type        = map(string)
  default = {
    "kernel.shmall"                = "1073741824"
    "kernel.shmmax"                = "4398046511104"
    "kernel.shmmni"                = "4096"
    "kernel.sem"                   = "250 32000 100 128"
    "fs.file-max"                  = "6815744"
    "fs.aio-max-nr"                = "1048576"
    "net.ipv4.ip_local_port_range" = "9000 65500"
    "net.core.rmem_default"        = "262144"
    "net.core.rmem_max"            = "4194304"
    "net.core.wmem_default"        = "262144"
    "net.core.wmem_max"            = "1048576"
    "vm.hugetlb_shm_group"         = "54322"
    # Note: vm.nr_hugepages is calculated dynamically in main.tf based on vm_memory_mb
    # Default is approximately 20% of VM memory for SGA (2MB hugepages)
  }
}

variable "oracle_limits" {
  description = "Resource limits for Oracle user"
  type = list(object({
    domain = string
    type   = string
    item   = string
    value  = string
  }))
  default = [
    { domain = "oracle", type = "soft", item = "nproc", value = "2047" },
    { domain = "oracle", type = "hard", item = "nproc", value = "16384" },
    { domain = "oracle", type = "soft", item = "nofile", value = "1024" },
    { domain = "oracle", type = "hard", item = "nofile", value = "65536" },
    { domain = "oracle", type = "soft", item = "stack", value = "10240" },
    { domain = "oracle", type = "hard", item = "stack", value = "32768" },
    { domain = "oracle", type = "soft", item = "memlock", value = "unlimited" },
    { domain = "oracle", type = "hard", item = "memlock", value = "unlimited" },
  ]
}

variable "ntp_servers" {
  description = "NTP servers"
  type        = list(string)
  default     = ["0.pool.ntp.org", "1.pool.ntp.org", "2.pool.ntp.org"]
}

variable "extra_packages" {
  description = "Additional packages to install"
  type        = list(string)
  default     = []
}

# /etc/hosts entries for private network
variable "etc_hosts" {
  description = "Additional /etc/hosts entries"
  type        = map(string)
  default     = {}
}

# OpenBao AppRole credentials (optional — enables boot-time secret rendering)
variable "openbao_address" {
  description = "OpenBao server address"
  type        = string
  default     = ""
}

variable "openbao_role_id" {
  description = "OpenBao AppRole Role ID"
  type        = string
  default     = ""
}

variable "openbao_secret_id" {
  description = "OpenBao AppRole Secret ID"
  type        = string
  sensitive   = true
  default     = ""
}

variable "openbao_agent_version" {
  description = "OpenBao Agent binary version to pre-install on the VM"
  type        = string
  default     = "2.5.1"
}
