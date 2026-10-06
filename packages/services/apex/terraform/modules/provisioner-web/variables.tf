variable "ssh_host" {
  description = "SSH host to connect to"
  type        = string
}

variable "ssh_user" {
  description = "SSH username"
  type        = string
  default     = "deploy"
}

variable "ssh_private_key_path" {
  description = "Path to SSH private key"
  type        = string
}

variable "ssh_port" {
  description = "SSH port"
  type        = number
  default     = 22
}

# Database connection
variable "db_vm_ip" {
  description = "IP address of the Database VM"
  type        = string
}

variable "oracle_pdb" {
  description = "Oracle PDB name"
  type        = string
  default     = "FREEPDB1"
}

variable "oracle_sys_password" {
  description = "Oracle SYS password (legacy: prefer rendered file)"
  type        = string
  sensitive   = true
  default     = ""
}

variable "ords_public_user_password" {
  description = "ORDS_PUBLIC_USER password (legacy: prefer rendered file)"
  type        = string
  sensitive   = true
  default     = ""
}

# Tomcat configuration
variable "tomcat_version" {
  description = "Tomcat version (9.0.x required for ORDS)"
  type        = string
  default     = "9.0.122"
}

variable "tomcat_home" {
  description = "Tomcat installation directory"
  type        = string
  default     = "/opt/tomcat"
}

variable "tomcat_port" {
  description = "Tomcat HTTP port"
  type        = number
  default     = 8080
}

# ORDS configuration
variable "ords_version" {
  description = "ORDS version to install"
  type        = string
  default     = "26.3.0.272.1811"
}

variable "ords_config_dir" {
  description = "ORDS configuration directory"
  type        = string
  default     = "/etc/ords"
}

# APEX configuration
variable "apex_version" {
  description = "APEX version (for downloading static files)"
  type        = string
  default     = "24.2"

  validation {
    condition     = contains(["24.2", "26.1"], var.apex_version)
    error_message = "apex_version must be 24.2 or 26.1"
  }
}

# Network - bind to private IP only for security
variable "bind_address" {
  description = "IP address to bind Tomcat to (use private IP or localhost, avoid 0.0.0.0 in production)"
  type        = string
  default     = "127.0.0.1"

  validation {
    condition     = can(regex("^(\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}|localhost)$", var.bind_address))
    error_message = "bind_address must be a valid IP address or 'localhost'"
  }
}

# SSH Bastion/Jump host configuration
variable "bastion_host" {
  description = "SSH bastion/jump host for accessing VMs on private networks"
  type        = string
  default     = null
}

variable "bastion_user" {
  description = "SSH user for bastion host"
  type        = string
  default     = "terraform"
}

variable "bastion_private_key_path" {
  description = "Path to SSH private key for bastion host (defaults to ssh_private_key_path)"
  type        = string
  default     = null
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

# Landing page configuration
variable "enable_landing_page" {
  description = "Enable static landing page (deploys index.html and blocked.html to Tomcat ROOT)"
  type        = bool
  default     = false
}
