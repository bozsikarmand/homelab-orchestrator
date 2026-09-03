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

# Oracle Database configuration
variable "oracle_version" {
  description = "Oracle Database version: 19c, 21c, 23ai, 26ai"
  type        = string
  default     = "26ai"

  validation {
    condition     = contains(["19c", "21c", "23ai", "26ai"], var.oracle_version)
    error_message = "oracle_version must be: 19c, 21c, 23ai, 26ai"
  }
}

variable "oracle_edition" {
  description = "Oracle Database edition: free, xe, ee, se2"
  type        = string
  default     = "free"

  validation {
    condition     = contains(["free", "xe", "ee", "se2"], var.oracle_edition)
    error_message = "oracle_edition must be: free, xe, ee, se2"
  }
}

variable "oracle_sid" {
  description = "Oracle SID"
  type        = string
  default     = "FREE"
}

variable "oracle_pdb" {
  description = "Oracle PDB name"
  type        = string
  default     = "FREEPDB1"
}

variable "oracle_charset" {
  description = "Oracle character set"
  type        = string
  default     = "AL32UTF8"
}

# Passwords (sensitive)
variable "oracle_sys_password" {
  description = "Oracle SYS password (legacy: prefer rendered file)"
  type        = string
  sensitive   = true
  default     = ""
}

variable "apex_admin_password" {
  description = "APEX ADMIN password (legacy: prefer rendered file)"
  type        = string
  sensitive   = true
  default     = ""
}

variable "apex_admin_email" {
  description = "APEX admin email"
  type        = string
  default     = "admin@localhost"
}

variable "apex_public_user_password" {
  description = "APEX_PUBLIC_USER password (legacy: prefer rendered file)"
  type        = string
  sensitive   = true
  default     = ""
}

variable "apex_listener_password" {
  description = "APEX_LISTENER password (legacy: prefer rendered file)"
  type        = string
  sensitive   = true
  default     = ""
}

variable "apex_rest_public_user_password" {
  description = "APEX_REST_PUBLIC_USER password (legacy: prefer rendered file)"
  type        = string
  sensitive   = true
  default     = ""
}

# APEX configuration
variable "apex_version" {
  description = "APEX version to install"
  type        = string
  default     = "26.1"

  validation {
    condition     = can(regex("^(24\\.2|26\\.1)$", var.apex_version))
    error_message = "apex_version must be 24.2 or 26.1"
  }
}

variable "apex_tablespace" {
  description = "APEX tablespace name"
  type        = string
  default     = "APEX"
}

# Network configuration for remote access
variable "bind_address" {
  description = "IP address to bind Oracle listener to"
  type        = string
  default     = "0.0.0.0"
}

variable "web_vm_ip" {
  description = "IP address of the Web VM (for listener security)"
  type        = string
}

variable "extra_invited_clients" {
  description = "Comma-separated list of additional client IPs allowed past Oracle's VALID_NODE_CHECKING. Used for the network gateway IP so SSH-tunneled connections from the bastion can reach the listener — without it dev tools like SQL Developer / DBeaver hang on ORA-17800."
  type        = string
  default     = ""
}

variable "enable_ai_integration" {
  description = "Set up the database side of the Gemini AI integration: network ACL grant on generativelanguage.googleapis.com, OPENBAO_SECRETS DIRECTORY object, and grants to LIB. The Gemini API key itself must be set in OpenBao manually after deploy — the orchestrator never stores third-party API keys for you."
  type        = bool
  default     = false
}

variable "install_custom_app" {
  description = "Install custom PL/SQL packages, Java libraries, and schemas (LIB, LIB_LOG, PORTFOLIO). When false, custom schema and portfolio resources are skipped."
  type        = bool
  default     = false
}

variable "install_nexus_schema" {
  description = "Install Nexus domain tables (venues, performances, hours, assignments) in the NXS schema. Requires install_custom_app=true so the LIB tables exist."
  type        = bool
  default     = false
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

# APEX Workspace configuration (optional)
variable "workspace_name" {
  description = "APEX workspace name (leave empty to skip workspace creation)"
  type        = string
  default     = ""
}

variable "workspace_password" {
  description = "APEX workspace schema password (legacy: prefer rendered file)"
  type        = string
  sensitive   = true
  default     = ""
}

variable "dev_username" {
  description = "APEX developer username"
  type        = string
  default     = ""
}

variable "dev_password" {
  description = "APEX developer password (legacy: prefer rendered file)"
  type        = string
  sensitive   = true
  default     = ""
}

variable "dev_email" {
  description = "APEX developer email"
  type        = string
  default     = "dev@localhost"
}

# Custom schema passwords (legacy: prefer OpenBao Agent rendered files)
variable "lib_password" {
  description = "LIB schema password (legacy: prefer rendered file)"
  type        = string
  sensitive   = true
  default     = ""
}

variable "lib_log_password" {
  description = "LIB_LOG schema password (legacy: prefer rendered file)"
  type        = string
  sensitive   = true
  default     = ""
}

variable "nxs_password" {
  description = "NXS schema password (Nexus domain tables) (legacy: prefer rendered file)"
  type        = string
  sensitive   = true
  default     = ""
}

variable "nxs_log_password" {
  description = "NXS_LOG schema password (Nexus audit logs) (legacy: prefer rendered file)"
  type        = string
  sensitive   = true
  default     = ""
}

# SMTP configuration for APEX instance
variable "smtp_host" {
  description = "SMTP server host for APEX instance email"
  type        = string
  default     = ""
}

variable "smtp_port" {
  description = "SMTP server port for APEX instance email"
  type        = string
  default     = ""
}

variable "smtp_user" {
  description = "SMTP username for APEX instance email"
  type        = string
  default     = ""
}

variable "smtp_pass" {
  description = "SMTP password for APEX instance email"
  type        = string
  sensitive   = true
  default     = ""
}

variable "smtp_from" {
  description = "SMTP from address for APEX instance email"
  type        = string
  default     = ""
}

# Portfolio API schema (legacy: prefer OpenBao Agent rendered file)
variable "portfolio_schema_password" {
  description = "PORTFOLIO schema password for public REST API (legacy: prefer rendered file)"
  type        = string
  sensitive   = true
  default     = ""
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
