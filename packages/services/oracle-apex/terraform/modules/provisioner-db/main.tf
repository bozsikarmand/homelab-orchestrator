terraform {
  required_providers {
    null = {
      source  = "hashicorp/null"
      version = ">= 3.0"
    }
  }
}

locals {
  bastion_private_key = var.bastion_private_key_path != null ? file(var.bastion_private_key_path) : file(var.ssh_private_key_path)
}

# Upload installation scripts
resource "null_resource" "upload_scripts" {
  connection {
    type        = "ssh"
    host        = var.ssh_host
    user        = var.ssh_user
    private_key = file(var.ssh_private_key_path)
    port        = var.ssh_port

    # Bastion/Jump host for private networks
    bastion_host        = var.bastion_host
    bastion_user        = var.bastion_user
    bastion_private_key = var.bastion_host != null ? local.bastion_private_key : null
  }

  provisioner "remote-exec" {
    inline = [
      "sudo mkdir -p /opt/install/scripts",
      "sudo chown -R ${var.ssh_user}:${var.ssh_user} /opt/install",
    ]
  }

  provisioner "file" {
    source      = "${path.module}/scripts/"
    destination = "/opt/install/scripts"
  }

  provisioner "remote-exec" {
    inline = [
      "chmod +x /opt/install/scripts/*.sh",
    ]
  }
}

# Install Oracle Database
resource "null_resource" "install_oracle" {
  depends_on = [null_resource.upload_scripts]

  connection {
    type        = "ssh"
    host        = var.ssh_host
    user        = var.ssh_user
    private_key = file(var.ssh_private_key_path)
    port        = var.ssh_port
    timeout     = "45m"

    bastion_host        = var.bastion_host
    bastion_user        = var.bastion_user
    bastion_private_key = var.bastion_host != null ? local.bastion_private_key : null
  }

  provisioner "remote-exec" {
    inline = [
      "sudo ORACLE_PASSWORD='${var.oracle_sys_password}' /opt/install/scripts/install-oracle.sh --version '${var.oracle_version}' --edition '${var.oracle_edition}' --sid '${var.oracle_sid}' --pdb '${var.oracle_pdb}' --charset '${var.oracle_charset}'",
    ]
  }
}

# Configure listener for remote connections
resource "null_resource" "configure_listener" {
  depends_on = [null_resource.install_oracle]

  connection {
    type        = "ssh"
    host        = var.ssh_host
    user        = var.ssh_user
    private_key = file(var.ssh_private_key_path)
    port        = var.ssh_port

    bastion_host        = var.bastion_host
    bastion_user        = var.bastion_user
    bastion_private_key = var.bastion_host != null ? local.bastion_private_key : null
  }

  provisioner "remote-exec" {
    inline = [
      "sudo /opt/install/scripts/configure-listener.sh --bind-address '${var.bind_address}' --allowed-client '${var.web_vm_ip}'",
    ]
  }
}

# Install APEX
resource "null_resource" "install_apex" {
  depends_on = [null_resource.configure_listener]

  connection {
    type        = "ssh"
    host        = var.ssh_host
    user        = var.ssh_user
    private_key = file(var.ssh_private_key_path)
    port        = var.ssh_port
    timeout     = "60m"

    bastion_host        = var.bastion_host
    bastion_user        = var.bastion_user
    bastion_private_key = var.bastion_host != null ? local.bastion_private_key : null
  }

  provisioner "remote-exec" {
    inline = [
      "sudo APEX_ADMIN_PASSWORD='${var.apex_admin_password}' APEX_PUBLIC_USER_PASSWORD='${var.apex_public_user_password}' APEX_LISTENER_PASSWORD='${var.apex_listener_password}' APEX_REST_PUBLIC_USER_PASSWORD='${var.apex_rest_public_user_password}' /opt/install/scripts/install-apex.sh --version '${var.apex_version}' --tablespace '${var.apex_tablespace}' --admin-email '${var.apex_admin_email}'",
    ]
  }
}

# Create APEX workspace and developer user (optional)
resource "null_resource" "create_workspace" {
  depends_on = [null_resource.install_apex]

  # Only run if workspace name is provided
  count = var.workspace_name != "" ? 1 : 0

  connection {
    type        = "ssh"
    host        = var.ssh_host
    user        = var.ssh_user
    private_key = file(var.ssh_private_key_path)
    port        = var.ssh_port

    bastion_host        = var.bastion_host
    bastion_user        = var.bastion_user
    bastion_private_key = var.bastion_host != null ? local.bastion_private_key : null
  }

  provisioner "remote-exec" {
    inline = [
      "sudo WORKSPACE_PASSWORD='${var.workspace_password}' DEV_PASSWORD='${var.dev_password}' /opt/install/scripts/create-workspace.sh --workspace-name '${var.workspace_name}' --dev-username '${var.dev_username}' --dev-email '${var.dev_email}'",
    ]
  }
}

# Install custom schemas (LIB, LIB_LOG, CENTRAL workspace)
resource "null_resource" "install_custom_schema" {
  depends_on = [null_resource.install_apex, null_resource.create_workspace]

  # Only run if workspace name and lib_password are provided
  count = var.workspace_name != "" && var.lib_password != "" ? 1 : 0

  connection {
    type        = "ssh"
    host        = var.ssh_host
    user        = var.ssh_user
    private_key = file(var.ssh_private_key_path)
    port        = var.ssh_port
    timeout     = "60m"

    bastion_host        = var.bastion_host
    bastion_user        = var.bastion_user
    bastion_private_key = var.bastion_host != null ? local.bastion_private_key : null
  }

  provisioner "remote-exec" {
    inline = [
      "sudo WORKSPACE_PASSWORD='${var.workspace_password}' LIB_PASSWORD='${var.lib_password}' LIB_LOG_PASSWORD='${var.lib_log_password}' DEV_PASSWORD='${var.dev_password}' /opt/install/scripts/install-custom-schema.sh --workspace-schema '${var.workspace_name}' --dev-username '${var.dev_username}' --dev-email '${var.dev_email}'",
    ]
  }
}

# Install Portfolio API (optional - public REST endpoint for landing page)
resource "null_resource" "install_portfolio_api" {
  depends_on = [null_resource.install_apex]

  # Only run if portfolio_schema_password is provided
  count = var.portfolio_schema_password != "" ? 1 : 0

  connection {
    type        = "ssh"
    host        = var.ssh_host
    user        = var.ssh_user
    private_key = file(var.ssh_private_key_path)
    port        = var.ssh_port

    bastion_host        = var.bastion_host
    bastion_user        = var.bastion_user
    bastion_private_key = var.bastion_host != null ? local.bastion_private_key : null
  }

  provisioner "remote-exec" {
    inline = [
      "sudo PORTFOLIO_SCHEMA_PASSWORD='${var.portfolio_schema_password}' /opt/install/scripts/install-portfolio-api.sh '${var.oracle_sid}' '${var.oracle_pdb}' 'PORTFOLIO'",
    ]
  }
}

# Finalize database installation
resource "null_resource" "finalize_db" {
  depends_on = [null_resource.install_apex, null_resource.create_workspace, null_resource.install_custom_schema, null_resource.install_portfolio_api]

  connection {
    type        = "ssh"
    host        = var.ssh_host
    user        = var.ssh_user
    private_key = file(var.ssh_private_key_path)
    port        = var.ssh_port

    bastion_host        = var.bastion_host
    bastion_user        = var.bastion_user
    bastion_private_key = var.bastion_host != null ? local.bastion_private_key : null
  }

  provisioner "remote-exec" {
    inline = [
      "sudo /opt/install/scripts/finalize-db.sh",
    ]
  }
}
