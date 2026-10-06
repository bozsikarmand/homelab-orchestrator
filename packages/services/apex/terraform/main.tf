# Oracle APEX Stack - Terraform Module
#
# Deploys Oracle APEX in two modes:
#   - "multi" (default): 2 VMs — Database VM + Web VM
#   - "single": 1 VM — everything on a single VM
#
# Uses modules from:
#   - homelab-core: proxmox-vm
#   - local modules: cloud-init-db, cloud-init-web, provisioner-db, provisioner-web

# ---------------------------------------------------------------------------
# Deployment mode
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

variable "openbao_role_id_db" {
  description = "OpenBao AppRole Role ID for the DB VM (optional; auto-provisioned by the orchestrator if empty)"
  type        = string
  default     = ""
}

variable "openbao_secret_id_db" {
  description = "OpenBao AppRole Secret ID for the DB VM (optional; auto-provisioned by the orchestrator if empty)"
  type        = string
  sensitive   = true
  default     = ""
}

variable "openbao_role_id_web" {
  description = "OpenBao AppRole Role ID for the Web VM (optional; auto-provisioned by the orchestrator if empty)"
  type        = string
  default     = ""
}

variable "openbao_secret_id_web" {
  description = "OpenBao AppRole Secret ID for the Web VM (optional; auto-provisioned by the orchestrator if empty)"
  type        = string
  sensitive   = true
  default     = ""
}

variable "service_id" {
  description = "Orchestrator service instance ID (used for OpenBao secret paths)"
  type        = string
  default     = ""
}

variable "deployment_mode" {
  description = "single = all-in-one VM, multi = separate DB + Web VMs"
  type        = string
  default     = "multi"
  validation {
    condition     = contains(["single", "multi"], var.deployment_mode)
    error_message = "deployment_mode must be 'single' or 'multi'"
  }
}

# ---------------------------------------------------------------------------
# Infrastructure variables (injected by DeployEngine via _shared/infra-variables.tf)
# Only service-specific variables below — shared vars (proxmox_node, ssh_*, etc.)
# come from _shared/infra-variables.tf which is auto-copied to the workspace.
# ---------------------------------------------------------------------------

# Multi-VM mode: per-VM SSH keys
variable "db_ssh_public_keys" {
  description = "SSH public keys for the database VM"
  type        = list(string)
  default     = []
}

variable "db_ssh_private_key_path" {
  description = "Path to SSH private key for the database VM"
  type        = string
  default     = ""
}

variable "web_ssh_public_keys" {
  description = "SSH public keys for the web VM"
  type        = list(string)
  default     = []
}

variable "web_ssh_private_key_path" {
  description = "Path to SSH private key for the web VM"
  type        = string
  default     = ""
}

variable "gateway" {
  description = "Network gateway IP"
  type        = string
  default     = ""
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
  default     = ""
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
  default     = "40G"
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
  description = "DEPRECATED — the edition is derived from oracle_version (23ai/26ai only exist as Free, 19c/21c only as XE). Kept declared so older tfvars don't warn."
  type        = string
  default     = ""
}

variable "oracle_sys_password" {
  description = "Oracle SYS/SYSTEM password (legacy: prefer OpenBao Agent rendered file)"
  type        = string
  sensitive   = true
  default     = ""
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
  description = "APEX INTERNAL workspace ADMIN password (legacy: prefer OpenBao Agent rendered file)"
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
  description = "APEX_PUBLIC_USER password (legacy: prefer OpenBao Agent rendered file)"
  type        = string
  sensitive   = true
  default     = ""
}

variable "apex_listener_password" {
  description = "APEX_LISTENER password (legacy: prefer OpenBao Agent rendered file)"
  type        = string
  sensitive   = true
  default     = ""
}

variable "apex_rest_public_user_password" {
  description = "APEX_REST_PUBLIC_USER password (legacy: prefer OpenBao Agent rendered file)"
  type        = string
  sensitive   = true
  default     = ""
}

# ---------------------------------------------------------------------------
# ORDS / Tomcat configuration
# ---------------------------------------------------------------------------

variable "ords_version" {
  description = "ORDS version (full build, e.g. 26.3.0.272.1811)"
  type        = string
  default     = "26.3.0.272.1811"
}

variable "ords_public_user_password" {
  description = "ORDS_PUBLIC_USER password (legacy: prefer OpenBao Agent rendered file)"
  type        = string
  sensitive   = true
  default     = ""
}

variable "tomcat_version" {
  description = "Apache Tomcat version (must be 9.x)"
  type        = string
  default     = "9.0.122"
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
  description = "Developer password for the workspace (legacy: prefer OpenBao Agent rendered file)"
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

variable "install_custom_app" {
  description = "Install custom PL/SQL packages, Java libraries, schemas (LIB, LIB_LOG, PORTFOLIO)"
  type        = bool
  default     = false
}

variable "enable_ai_integration" {
  description = "Set up the database side of the Gemini AI integration (network ACL, OPENBAO_SECRETS directory, grants to LIB). Requires install_custom_app=true so the LIB schema exists."
  type        = bool
  default     = false
}

variable "lib_password" {
  description = "LIB schema password"
  type        = string
  sensitive   = true
  default     = ""
}

variable "lib_log_password" {
  description = "LIB_LOG schema password"
  type        = string
  sensitive   = true
  default     = ""
}

variable "install_nexus_schema" {
  description = "Install Nexus domain tables (venues, performances, hours, assignments) in the NXS schema"
  type        = bool
  default     = false
}

variable "nxs_password" {
  description = "NXS schema password (Nexus domain tables)"
  type        = string
  sensitive   = true
  default     = ""
}

variable "nxs_log_password" {
  description = "NXS_LOG schema password (Nexus audit logs)"
  type        = string
  sensitive   = true
  default     = ""
}

variable "portfolio_schema_password" {
  description = "PORTFOLIO schema password for public REST API"
  type        = string
  sensitive   = true
  default     = ""
}

variable "domain" {
  description = "Domain for the APEX instance"
  type        = string
  default     = ""
}

# --- SMTP (injected from orchestrator central config) ---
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

variable "enable_geoip" {
  description = "Enable MaxMind GeoIP download and load into LIB.lib_geoip_* tables"
  type        = bool
  default     = false
}

variable "orchestrator_public_url" {
  description = "Orchestrator public URL for OAuth redirect URIs (must match what the browser sees)"
  type        = string
  default     = ""
}

variable "orchestrator_api_url" {
  description = "Internal orchestrator API URL (used by Traefik HTTP provider, not by APEX directly)"
  type        = string
  default     = ""
}

# ---------------------------------------------------------------------------
# Locals — extract bare IPs from CIDR notation
# ---------------------------------------------------------------------------

locals {
  is_single = var.deployment_mode == "single"

  db_ip  = split("/", var.db_ip_address)[0]
  web_ip = local.is_single ? local.db_ip : (var.web_ip_address != "" ? split("/", var.web_ip_address)[0] : "")

  # SSH keys: resolve single vs multi-VM mode
  eff_db_ssh_keys      = local.is_single ? var.ssh_public_keys : var.db_ssh_public_keys
  eff_db_ssh_key_path  = local.is_single ? var.ssh_private_key_path : var.db_ssh_private_key_path
  eff_web_ssh_keys     = local.is_single ? var.ssh_public_keys : var.web_ssh_public_keys
  eff_web_ssh_key_path = local.is_single ? var.ssh_private_key_path : var.web_ssh_private_key_path

  # Oracle edition is derived from the version — 23ai/26ai only exist as
  # Free, 19c/21c only as XE. (var.oracle_edition is deprecated/ignored.)
  oracle_edition = contains(["23ai", "26ai"], var.oracle_version) ? "free" : "xe"

  # Oracle SID/PDB based on edition
  oracle_sid = local.oracle_edition == "xe" ? "XE" : "FREE"
  oracle_pdb = local.oracle_edition == "xe" ? "XEPDB1" : "FREEPDB1"

  # Oracle home path based on version/edition
  oracle_home_suffix = local.oracle_edition == "xe" ? "dbhomeXE" : "dbhomeFree"
  oracle_home        = "/opt/oracle/product/${var.oracle_version}/${local.oracle_home_suffix}"
}

# ---------------------------------------------------------------------------
# Cloud-Init — Database VM
# ---------------------------------------------------------------------------

module "cloud_init_db" {
  source = "./modules/cloud-init-db"

  hostname            = local.is_single ? "apex" : "apex-db"
  vm_ip               = local.db_ip
  web_vm_ip           = local.web_ip
  vm_memory_mb        = var.db_memory_mb
  ssh_authorized_keys = local.eff_db_ssh_keys
  admin_ssh_source_ip = var.ssh_jump_host
  gateway_ip          = var.gateway
  os_type             = "oracle"
  oracle_home         = local.oracle_home
  oracle_sid          = local.oracle_sid

  # OpenBao AppRole credentials for boot-time secret rendering
  openbao_address   = var.openbao_address
  openbao_role_id   = var.openbao_role_id
  openbao_secret_id = var.openbao_secret_id
}

# ---------------------------------------------------------------------------
# Cloud-Init — Web VM (multi-VM mode only)
# ---------------------------------------------------------------------------

module "cloud_init_web" {
  count  = local.is_single ? 0 : 1
  source = "./modules/cloud-init-web"

  hostname            = "apex-web"
  proxy_vm_ip         = "0.0.0.0/0"
  db_vm_ip            = local.db_ip
  gateway_ip          = var.gateway
  ssh_authorized_keys = local.eff_web_ssh_keys
  os_type             = "oracle"

  # OpenBao AppRole credentials for boot-time secret rendering
  openbao_address   = var.openbao_address
  openbao_role_id   = var.openbao_role_id
  openbao_secret_id = var.openbao_secret_id
}

# ---------------------------------------------------------------------------
# Database VM
# ---------------------------------------------------------------------------

module "db_vm" {
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name              = local.is_single ? "apex" : "apex-db"
  vm_id                = var.db_vm_id
  target_node          = var.proxmox_node
  os_type              = "oracle"
  os_version           = "9"
  ip_address           = var.db_ip_address
  gateway              = var.gateway
  storage_pool         = var.storage_pool
  network_bridge       = "vmbr1"
  cloud_init_ssh_keys  = local.eff_db_ssh_keys
  cloud_init_user_data = module.cloud_init_db.user_data
  cpu_cores            = local.is_single ? var.db_cpu_cores + var.web_cpu_cores : var.db_cpu_cores
  memory_mb            = local.is_single ? var.db_memory_mb + var.web_memory_mb : var.db_memory_mb
  disk_size            = local.is_single ? "${tonumber(trimsuffix(var.db_disk_size, "G")) + tonumber(trimsuffix(var.web_disk_size, "G"))}G" : var.db_disk_size
  ssh_private_key_path = local.eff_db_ssh_key_path
  ssh_jump_host        = var.ssh_jump_host
  ssh_bastion_user     = var.ssh_bastion_user
  ssh_bastion_key_path = var.ssh_bastion_key_path
}

# ---------------------------------------------------------------------------
# Web VM (multi-VM mode only)
# ---------------------------------------------------------------------------

module "web_vm" {
  count  = local.is_single ? 0 : 1
  source = "../../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name              = "apex-web"
  vm_id                = var.web_vm_id
  target_node          = var.proxmox_node
  os_type              = "oracle"
  os_version           = "9"
  ip_address           = var.web_ip_address
  gateway              = var.gateway
  storage_pool         = var.storage_pool
  network_bridge       = "vmbr1"
  cloud_init_ssh_keys  = local.eff_web_ssh_keys
  cloud_init_user_data = module.cloud_init_web[0].user_data
  cpu_cores            = var.web_cpu_cores
  memory_mb            = var.web_memory_mb
  disk_size            = var.web_disk_size
  ssh_private_key_path = local.eff_web_ssh_key_path
  ssh_jump_host        = var.ssh_jump_host
  ssh_bastion_user     = var.ssh_bastion_user
  ssh_bastion_key_path = var.ssh_bastion_key_path
}

# ---------------------------------------------------------------------------
# OpenBao Agent — DB VM (renders DB secrets before provisioner scripts run)
# ---------------------------------------------------------------------------

locals {
  db_template_configs = [
    { source = "{{ with secret \"secret/data/services/apex/{{ env \"SERVICE_ID\" }}\" }}{{ .Data.data.oracle_sys_password }}{{ end }}", destination = "/var/lib/openbao-agent/rendered/oracle-sys-password" },
    { source = "{{ with secret \"secret/data/services/apex/{{ env \"SERVICE_ID\" }}\" }}{{ .Data.data.apex_admin_password }}{{ end }}", destination = "/var/lib/openbao-agent/rendered/apex-admin-password" },
    { source = "{{ with secret \"secret/data/services/apex/{{ env \"SERVICE_ID\" }}\" }}{{ .Data.data.apex_public_user_password }}{{ end }}", destination = "/var/lib/openbao-agent/rendered/apex-public-user-password" },
    { source = "{{ with secret \"secret/data/services/apex/{{ env \"SERVICE_ID\" }}\" }}{{ .Data.data.apex_listener_password }}{{ end }}", destination = "/var/lib/openbao-agent/rendered/apex-listener-password" },
    { source = "{{ with secret \"secret/data/services/apex/{{ env \"SERVICE_ID\" }}\" }}{{ .Data.data.apex_rest_public_user_password }}{{ end }}", destination = "/var/lib/openbao-agent/rendered/apex-rest-public-user-password" },
    { source = "{{ with secret \"secret/data/services/apex/{{ env \"SERVICE_ID\" }}\" }}{{ .Data.data.workspace_password }}{{ end }}", destination = "/var/lib/openbao-agent/rendered/workspace-password" },
    { source = "{{ with secret \"secret/data/services/apex/{{ env \"SERVICE_ID\" }}\" }}{{ .Data.data.dev_password }}{{ end }}", destination = "/var/lib/openbao-agent/rendered/dev-password" },
    { source = "{{ with secret \"secret/data/services/apex/{{ env \"SERVICE_ID\" }}\" }}{{ .Data.data.lib_password }}{{ end }}", destination = "/var/lib/openbao-agent/rendered/lib-password" },
    { source = "{{ with secret \"secret/data/services/apex/{{ env \"SERVICE_ID\" }}\" }}{{ .Data.data.lib_log_password }}{{ end }}", destination = "/var/lib/openbao-agent/rendered/lib-log-password" },
    { source = "{{ with secret \"secret/data/services/apex/{{ env \"SERVICE_ID\" }}\" }}{{ .Data.data.nxs_password }}{{ end }}", destination = "/var/lib/openbao-agent/rendered/nxs-password" },
    { source = "{{ with secret \"secret/data/services/apex/{{ env \"SERVICE_ID\" }}\" }}{{ .Data.data.nxs_log_password }}{{ end }}", destination = "/var/lib/openbao-agent/rendered/nxs-log-password" },
    { source = "{{ with secret \"secret/data/services/apex/{{ env \"SERVICE_ID\" }}\" }}{{ .Data.data.portfolio_schema_password }}{{ end }}", destination = "/var/lib/openbao-agent/rendered/portfolio-schema-password" },
    { source = "{{ with secret \"secret/data/services/apex/{{ env \"SERVICE_ID\" }}\" }}{{ .Data.data.gemini_api_key }}{{ end }}", destination = "/var/lib/openbao-agent/rendered/gemini-api-key" },
  ]
  web_template_configs = [
    { source = "{{ with secret \"secret/data/services/apex/{{ env \"SERVICE_ID\" }}\" }}{{ .Data.data.oracle_sys_password }}{{ end }}", destination = "/var/lib/openbao-agent/rendered/oracle-sys-password" },
    { source = "{{ with secret \"secret/data/services/apex/{{ env \"SERVICE_ID\" }}\" }}{{ .Data.data.ords_public_user_password }}{{ end }}", destination = "/var/lib/openbao-agent/rendered/ords-public-user-password" },
  ]
}

module "openbao_agent_db" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-openbao-agent"
  count      = var.openbao_address != "" && var.openbao_role_id_db != "" && var.openbao_secret_id_db != "" && var.service_id != "" ? 1 : 0
  depends_on = [module.db_vm]

  vm_ip                = module.db_vm.ip_address
  ssh_private_key_path = local.eff_db_ssh_key_path
  ssh_jump_host        = var.ssh_jump_host
  ssh_bastion_key_path = var.ssh_bastion_key_path
  openbao_addr         = var.openbao_address
  role_id              = var.openbao_role_id_db
  secret_id            = var.openbao_secret_id_db
  service_id           = var.service_id
  vm_role              = "db"
  skip_tls_verify      = true
  template_configs     = concat(local.db_template_configs, local.is_single ? local.web_template_configs : [])
}

# ---------------------------------------------------------------------------
# Database Provisioner — Oracle DB + APEX installation
# ---------------------------------------------------------------------------

module "provisioner_db" {
  source     = "./modules/provisioner-db"
  depends_on = [module.db_vm, module.openbao_agent_db]

  ssh_host                 = module.db_vm.ip_address
  ssh_private_key_path     = local.eff_db_ssh_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path

  # Oracle Database
  oracle_version = var.oracle_version
  oracle_edition = local.oracle_edition
  oracle_sid     = local.oracle_sid
  oracle_pdb     = local.oracle_pdb

  # APEX
  apex_version     = var.apex_version
  apex_admin_email = var.apex_admin_email

  # Network — single-VM: web provisioner connects to localhost, but DB still needs the IP for grants
  web_vm_ip = local.web_ip

  # Allow tunneled connections from the bastion → DB listener.
  # The bastion (Proxmox host) routes via vmbr1, so packets arrive at the
  # DB VM with the gateway IP as their source. Without this, dev tools
  # connecting via SSH local-forward hit ORA-17800 because the listener's
  # TCP.INVITED_NODES list rejects them.
  extra_invited_clients = var.gateway

  # Workspace (optional — only created if workspace_name is set)
  workspace_name = var.workspace_name
  dev_username   = var.dev_username
  dev_email      = var.dev_email

  # Custom application (optional — only installed if install_custom_app is true)
  install_custom_app = var.install_custom_app

  # Nexus schema (optional — only installed if install_custom_app and install_nexus_schema are true)
  install_nexus_schema = var.install_custom_app && var.install_nexus_schema

  # AI integration (Gemini). Only meaningful if install_custom_app is true
  # because the AI integration grants live on the LIB schema; we still pass
  # it through unconditionally so the count = 0 inside the module short-
  # circuits the resource cleanly.
  enable_ai_integration = var.install_custom_app && var.enable_ai_integration

  # SMTP (injected from orchestrator central config)
  smtp_host = var.smtp_host
  smtp_port = var.smtp_port
  smtp_user = var.smtp_user
  smtp_pass = var.smtp_pass
  smtp_from = var.smtp_from

  # OpenBao AppRole credentials for boot-time secret rendering
  openbao_address   = var.openbao_address
  openbao_role_id   = var.openbao_role_id
  openbao_secret_id = var.openbao_secret_id
}

# ---------------------------------------------------------------------------
# OpenBao Agent — Web VM (renders web secrets before provisioner scripts run)
# ---------------------------------------------------------------------------

module "openbao_agent_web" {
  source     = "../../../../../homelab-core/infrastructure/terraform/modules/provisioner-openbao-agent"
  count      = !local.is_single && var.openbao_address != "" && var.openbao_role_id_web != "" && var.openbao_secret_id_web != "" && var.service_id != "" ? 1 : 0
  depends_on = [module.web_vm]

  vm_ip                = module.web_vm[0].ip_address
  ssh_private_key_path = local.eff_web_ssh_key_path
  ssh_jump_host        = var.ssh_jump_host
  ssh_bastion_key_path = var.ssh_bastion_key_path
  openbao_addr         = var.openbao_address
  role_id              = var.openbao_role_id_web
  secret_id            = var.openbao_secret_id_web
  service_id           = var.service_id
  vm_role              = "web"
  skip_tls_verify      = true
  template_configs = [
    { source = "{{ with secret \"secret/data/services/apex/{{ env \"SERVICE_ID\" }}\" }}{{ .Data.data.oracle_sys_password }}{{ end }}", destination = "/var/lib/openbao-agent/rendered/oracle-sys-password" },
    { source = "{{ with secret \"secret/data/services/apex/{{ env \"SERVICE_ID\" }}\" }}{{ .Data.data.ords_public_user_password }}{{ end }}", destination = "/var/lib/openbao-agent/rendered/ords-public-user-password" },
  ]
}

# ---------------------------------------------------------------------------
# Web Provisioner — Tomcat + ORDS installation
# ---------------------------------------------------------------------------

module "provisioner_web" {
  source     = "./modules/provisioner-web"
  depends_on = [module.db_vm, module.web_vm, module.provisioner_db, module.openbao_agent_web]

  # Single-VM: runs on the same host as the DB
  ssh_host                 = local.is_single ? module.db_vm.ip_address : module.web_vm[0].ip_address
  ssh_private_key_path     = local.is_single ? local.eff_db_ssh_key_path : local.eff_web_ssh_key_path
  bastion_host             = var.ssh_jump_host
  bastion_user             = var.ssh_bastion_user
  bastion_private_key_path = var.ssh_bastion_key_path

  # Database connection — single-VM: localhost, multi-VM: DB VM IP
  db_vm_ip   = local.is_single ? "127.0.0.1" : module.db_vm.ip_address
  oracle_pdb = local.oracle_pdb

  # Tomcat — bind to all interfaces (firewall restricts access)
  tomcat_version = var.tomcat_version
  bind_address   = "0.0.0.0"

  # ORDS
  ords_version = var.ords_version

  # APEX static files
  apex_version = var.apex_version

  # Landing page (portfolio)
  enable_landing_page = var.install_custom_app

  # OpenBao AppRole credentials for boot-time secret rendering
  openbao_address   = var.openbao_address
  openbao_role_id   = var.openbao_role_id
  openbao_secret_id = var.openbao_secret_id
}

# ---------------------------------------------------------------------------
# Post-ORDS: Configure Portfolio REST endpoints on DB VM
# (Runs after ORDS creates ORDS_PUBLIC_USER in the database)
# ---------------------------------------------------------------------------

resource "null_resource" "configure_portfolio_ords" {
  count      = var.install_custom_app ? 1 : 0
  depends_on = [module.provisioner_db, module.provisioner_web]

  connection {
    type        = "ssh"
    host        = module.db_vm.ip_address
    user        = "deploy"
    private_key = file(local.eff_db_ssh_key_path)
    port        = 22

    bastion_host        = var.ssh_jump_host
    bastion_user        = var.ssh_bastion_user
    bastion_private_key = var.ssh_jump_host != null ? (var.ssh_bastion_key_path != null ? file(var.ssh_bastion_key_path) : file(local.eff_db_ssh_key_path)) : null
  }

  provisioner "remote-exec" {
    inline = [
      "sudo /opt/install/scripts/configure-portfolio-ords.sh '${local.oracle_sid}' '${local.oracle_pdb}' 'PORTFOLIO'",
    ]
  }
}

# ---------------------------------------------------------------------------
# Outputs
# ---------------------------------------------------------------------------

output "db_vm_ip" {
  value = module.db_vm.ip_address
}

output "web_vm_ip" {
  value = local.is_single ? module.db_vm.ip_address : module.web_vm[0].ip_address
}

output "db_vm_id" {
  value = module.db_vm.vm_id
}

output "web_vm_id" {
  value = local.is_single ? module.db_vm.vm_id : module.web_vm[0].vm_id
}

output "web_url" {
  value = local.is_single ? "http://${module.db_vm.ip_address}:8080" : "http://${module.web_vm[0].ip_address}:8080"
}

output "apex_url" {
  value = local.is_single ? "http://${module.db_vm.ip_address}:8080/ords/apex" : "http://${module.web_vm[0].ip_address}:8080/ords/apex"
}

output "apex_admin_url" {
  value = local.is_single ? "http://${module.db_vm.ip_address}:8080/ords/apex_admin" : "http://${module.web_vm[0].ip_address}:8080/ords/apex_admin"
}

output "db_connection_string" {
  value = module.provisioner_db.connection_string
}
