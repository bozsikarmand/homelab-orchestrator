# Oracle APEX Stack - Terraform Module
#
# Deploys a full Oracle APEX environment with 2 VMs:
#   1. Database VM — Oracle Database + APEX
#   2. Web VM — Tomcat 9 + ORDS
#
# Uses modules from:
#   - homelab-core: proxmox-vm
#   - apex-provisioner-platform: cloud-init-db, cloud-init-web, provisioner-db, provisioner-web

# ---------------------------------------------------------------------------
# Infrastructure variables (injected by DeployEngine)
# ---------------------------------------------------------------------------

variable "proxmox_node" {
  description = "Proxmox node name"
  type        = string
}

variable "db_ssh_public_keys" {
  description = "SSH public keys for the database VM"
  type        = list(string)
}

variable "db_ssh_private_key_path" {
  description = "Path to SSH private key for the database VM"
  type        = string
}

variable "web_ssh_public_keys" {
  description = "SSH public keys for the web VM"
  type        = list(string)
}

variable "web_ssh_private_key_path" {
  description = "Path to SSH private key for the web VM"
  type        = string
}

variable "gateway" {
  description = "Network gateway IP"
  type        = string
  default     = "192.168.100.1"
}

variable "ssh_jump_host" {
  description = "SSH bastion/jump host"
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

# ---------------------------------------------------------------------------
# VM configuration
# ---------------------------------------------------------------------------

variable "db_ip_address" {
  description = "IP address for the database VM (CIDR format)"
  type        = string
}

variable "web_ip_address" {
  description = "IP address for the web VM (CIDR format)"
  type        = string
}

variable "db_vm_id" {
  description = "VM ID for the database VM"
  type        = number
  default     = null
}

variable "web_vm_id" {
  description = "VM ID for the web VM"
  type        = number
  default     = null
}

variable "db_cpu_cores" {
  description = "CPU cores for the database VM"
  type        = number
  default     = 4
}

variable "db_memory_mb" {
  description = "Memory for the database VM in MB"
  type        = number
  default     = 8192
}

variable "db_disk_size" {
  description = "Disk size for the database VM"
  type        = string
  default     = "60G"
}

variable "web_cpu_cores" {
  description = "CPU cores for the web VM"
  type        = number
  default     = 2
}

variable "web_memory_mb" {
  description = "Memory for the web VM in MB"
  type        = number
  default     = 4096
}

variable "web_disk_size" {
  description = "Disk size for the web VM"
  type        = string
  default     = "30G"
}

# ---------------------------------------------------------------------------
# Oracle Database configuration
# ---------------------------------------------------------------------------

variable "oracle_version" {
  description = "Oracle Database version (19c, 21c, 23ai, 26ai)"
  type        = string
  default     = "26ai"
}

variable "oracle_edition" {
  description = "Oracle Database edition (free, xe)"
  type        = string
  default     = "free"
}

variable "oracle_sys_password" {
  description = "Oracle SYS/SYSTEM password"
  type        = string
  sensitive   = true
}

# ---------------------------------------------------------------------------
# APEX configuration
# ---------------------------------------------------------------------------

variable "apex_version" {
  description = "Oracle APEX version"
  type        = string
  default     = "24.2"
}

variable "apex_admin_password" {
  description = "APEX INTERNAL workspace ADMIN password"
  type        = string
  sensitive   = true
}

variable "apex_admin_email" {
  description = "APEX admin email"
  type        = string
  default     = "admin@localhost"
}

variable "apex_public_user_password" {
  description = "APEX_PUBLIC_USER password"
  type        = string
  sensitive   = true
}

variable "apex_listener_password" {
  description = "APEX_LISTENER password"
  type        = string
  sensitive   = true
}

variable "apex_rest_public_user_password" {
  description = "APEX_REST_PUBLIC_USER password"
  type        = string
  sensitive   = true
}

# ---------------------------------------------------------------------------
# ORDS / Tomcat configuration
# ---------------------------------------------------------------------------

variable "ords_version" {
  description = "ORDS version"
  type        = string
  default     = "25.1"
}

variable "ords_public_user_password" {
  description = "ORDS_PUBLIC_USER password"
  type        = string
  sensitive   = true
}

variable "tomcat_version" {
  description = "Apache Tomcat version (must be 9.x)"
  type        = string
  default     = "9.0.113"
}

# ---------------------------------------------------------------------------
# APEX Workspace (optional)
# ---------------------------------------------------------------------------

variable "workspace_name" {
  description = "APEX workspace to create (leave empty to skip)"
  type        = string
  default     = ""
}

variable "workspace_password" {
  description = "Workspace schema password"
  type        = string
  default     = ""
  sensitive   = true
}

variable "dev_username" {
  description = "Developer username for the workspace"
  type        = string
  default     = ""
}

variable "dev_password" {
  description = "Developer password for the workspace"
  type        = string
  default     = ""
  sensitive   = true
}

variable "dev_email" {
  description = "Developer email"
  type        = string
  default     = "dev@localhost"
}

# ---------------------------------------------------------------------------
# Domain
# ---------------------------------------------------------------------------

variable "domain" {
  description = "Domain for the APEX instance"
  type        = string
  default     = ""
}

# ---------------------------------------------------------------------------
# Locals — extract bare IPs from CIDR notation
# ---------------------------------------------------------------------------

locals {
  db_ip  = split("/", var.db_ip_address)[0]
  web_ip = split("/", var.web_ip_address)[0]

  # Oracle SID/PDB based on edition
  oracle_sid = var.oracle_edition == "xe" ? "XE" : "FREE"
  oracle_pdb = var.oracle_edition == "xe" ? "XEPDB1" : "FREEPDB1"

  # Oracle home path based on version/edition
  oracle_home_suffix = var.oracle_edition == "xe" ? "dbhomeXE" : "dbhomeFree"
  oracle_home        = "/opt/oracle/product/${var.oracle_version}/${local.oracle_home_suffix}"
}

# ---------------------------------------------------------------------------
# Cloud-Init — Database VM
# ---------------------------------------------------------------------------

module "cloud_init_db" {
  source = "../../../../../apex-provisioner-platform/infrastructure/services/oracle-apex/dedicated/terraform/modules/cloud-init-db"

  hostname            = "apex-db"
  vm_ip               = local.db_ip
  web_vm_ip           = local.web_ip
  vm_memory_mb        = var.db_memory_mb
  ssh_authorized_keys = var.db_ssh_public_keys
  admin_ssh_source_ip = var.ssh_jump_host
  os_type             = "almalinux"
  oracle_home         = local.oracle_home
  oracle_sid          = local.oracle_sid
}

# ---------------------------------------------------------------------------
# Cloud-Init — Web VM
# ---------------------------------------------------------------------------

module "cloud_init_web" {
  source = "../../../../../apex-provisioner-platform/infrastructure/services/oracle-apex/dedicated/terraform/modules/cloud-init-web"

  hostname            = "apex-web"
  proxy_vm_ip         = "0.0.0.0/0"
  db_vm_ip            = local.db_ip
  gateway_ip          = var.gateway
  ssh_authorized_keys = var.web_ssh_public_keys
  os_type             = "almalinux"
}

# ---------------------------------------------------------------------------
# Database VM
# ---------------------------------------------------------------------------

module "db_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name              = "apex-db"
  vm_id                = var.db_vm_id
  target_node          = var.proxmox_node
  ip_address           = var.db_ip_address
  gateway              = var.gateway
  network_bridge       = "vmbr1"
  cloud_init_ssh_keys  = var.db_ssh_public_keys
  cloud_init_user_data = module.cloud_init_db.user_data
  cpu_cores            = var.db_cpu_cores
  memory_mb            = var.db_memory_mb
  disk_size            = var.db_disk_size
  ssh_private_key_path = var.db_ssh_private_key_path
  ssh_jump_host        = var.ssh_jump_host
  ssh_bastion_user     = var.ssh_bastion_user
  ssh_bastion_key_path = var.ssh_bastion_key_path
}

# ---------------------------------------------------------------------------
# Web VM
# ---------------------------------------------------------------------------

module "web_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name              = "apex-web"
  vm_id                = var.web_vm_id
  target_node          = var.proxmox_node
  ip_address           = var.web_ip_address
  gateway              = var.gateway
  network_bridge       = "vmbr1"
  cloud_init_ssh_keys  = var.web_ssh_public_keys
  cloud_init_user_data = module.cloud_init_web.user_data
  cpu_cores            = var.web_cpu_cores
  memory_mb            = var.web_memory_mb
  disk_size            = var.web_disk_size
  ssh_private_key_path = var.web_ssh_private_key_path
  ssh_jump_host        = var.ssh_jump_host
  ssh_bastion_user     = var.ssh_bastion_user
  ssh_bastion_key_path = var.ssh_bastion_key_path
}

# ---------------------------------------------------------------------------
# Database Provisioner — Oracle DB + APEX installation
# ---------------------------------------------------------------------------

module "provisioner_db" {
  source     = "../../../../../apex-provisioner-platform/infrastructure/services/oracle-apex/dedicated/terraform/modules/provisioner-db"
  depends_on = [module.db_vm]

  ssh_host             = module.db_vm.ip_address
  ssh_private_key_path = var.db_ssh_private_key_path
  bastion_host         = var.ssh_jump_host
  bastion_user         = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path

  # Oracle Database
  oracle_version = var.oracle_version
  oracle_edition = var.oracle_edition
  oracle_sid     = local.oracle_sid
  oracle_pdb     = local.oracle_pdb
  oracle_sys_password = var.oracle_sys_password

  # APEX
  apex_version                  = var.apex_version
  apex_admin_password           = var.apex_admin_password
  apex_admin_email              = var.apex_admin_email
  apex_public_user_password     = var.apex_public_user_password
  apex_listener_password        = var.apex_listener_password
  apex_rest_public_user_password = var.apex_rest_public_user_password

  # Network
  web_vm_ip = local.web_ip

  # Workspace (optional — only created if workspace_name is set)
  workspace_name     = var.workspace_name
  workspace_password = var.workspace_password
  dev_username       = var.dev_username
  dev_password       = var.dev_password
  dev_email          = var.dev_email
}

# ---------------------------------------------------------------------------
# Web Provisioner — Tomcat + ORDS installation
# ---------------------------------------------------------------------------

module "provisioner_web" {
  source     = "../../../../../apex-provisioner-platform/infrastructure/services/oracle-apex/dedicated/terraform/modules/provisioner-web"
  depends_on = [module.web_vm, module.provisioner_db]

  ssh_host             = module.web_vm.ip_address
  ssh_private_key_path = var.web_ssh_private_key_path
  bastion_host         = var.ssh_jump_host
  bastion_user         = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path

  # Database connection
  db_vm_ip           = module.db_vm.ip_address
  oracle_pdb         = local.oracle_pdb
  oracle_sys_password = var.oracle_sys_password

  # Tomcat
  tomcat_version = var.tomcat_version

  # ORDS
  ords_version             = var.ords_version
  ords_public_user_password = var.ords_public_user_password

  # APEX static files
  apex_version = var.apex_version
}

# ---------------------------------------------------------------------------
# Outputs
# ---------------------------------------------------------------------------

output "db_vm_ip" {
  value = module.db_vm.ip_address
}

output "web_vm_ip" {
  value = module.web_vm.ip_address
}

output "db_vm_id" {
  value = module.db_vm.vm_id
}

output "web_vm_id" {
  value = module.web_vm.vm_id
}

output "web_url" {
  value = "http://${module.web_vm.ip_address}:8080"
}

output "apex_url" {
  value = "http://${module.web_vm.ip_address}:8080/ords/apex"
}

output "apex_admin_url" {
  value = "http://${module.web_vm.ip_address}:8080/ords/apex_admin"
}

output "db_connection_string" {
  value = module.provisioner_db.connection_string
}
