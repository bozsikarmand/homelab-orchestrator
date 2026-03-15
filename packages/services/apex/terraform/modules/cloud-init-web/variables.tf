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

# Network - Proxy VM IP for firewall rules
variable "proxy_vm_ip" {
  description = "IP address of the Proxy VM (for firewall rules)"
  type        = string
}

variable "gateway_ip" {
  description = "Network gateway IP (for admin SSH tunnel access to Tomcat)"
  type        = string
  default     = ""
}

# Network - Database VM IP for connection
variable "db_vm_ip" {
  description = "IP address of the Database VM (for /etc/hosts)"
  type        = string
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
