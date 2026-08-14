# Nexus APEX Apps — Terraform Module
#
# This is an "app" service that deploys onto an existing APEX environment.
# It does NOT create any VM. Instead, it runs a local deploy script that
# SSHs into the APEX DB VM and uses SQLcl to import the APEXlang apps.

# ---------------------------------------------------------------------------
# Service-specific variables (from user config via variableMapping)
# ---------------------------------------------------------------------------

variable "apex_db_ip" {
  description = "IP address of the APEX database VM"
  type        = string
}

variable "db_password" {
  description = "Password for the CENTRAL schema"
  type        = string
  sensitive   = true
}

variable "deploy_mode" {
  description = "Deploy mode: fresh, schema-only, or apps-only"
  type        = string
  default     = "apps-only"

  validation {
    condition     = contains(["fresh", "schema-only", "apps-only"], var.deploy_mode)
    error_message = "deploy_mode must be one of: fresh, schema-only, apps-only"
  }
}

variable "project_root" {
  description = "Absolute path to the Nexus app directories on the orchestrator host"
  type        = string
  default     = "/projects"
}

# ---------------------------------------------------------------------------
# Deployment
# ---------------------------------------------------------------------------

resource "null_resource" "deploy_nexus_apps" {
  triggers = {
    apex_db_ip   = var.apex_db_ip
    deploy_mode  = var.deploy_mode
    project_root = var.project_root
  }

  provisioner "local-exec" {
    # Quote interpolated paths/IPs so spaces or shell metacharacters cannot
    # break out of the intended command.
    command = "bash '${var.project_root}/deploy-nexus-apps.sh' --skip-vm-check --db-host '${var.apex_db_ip}' --${var.deploy_mode}"

    environment = {
      DB_PASSWORD = var.db_password
    }
  }
}

# ---------------------------------------------------------------------------
# Outputs
# ---------------------------------------------------------------------------

output "vm_ip" {
  value = var.apex_db_ip
}
