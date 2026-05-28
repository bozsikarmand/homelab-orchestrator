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
      "sudo /opt/install/scripts/configure-listener.sh --bind-address '${var.bind_address}' --allowed-client '${var.web_vm_ip}'${var.extra_invited_clients != "" ? " --extra-clients '${var.extra_invited_clients}'" : ""}",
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
      # Run APEX install in background with nohup, then poll the log file.
      # This keeps the SSH session alive with regular output, preventing
      # bastion/proxy timeout during the long (~30min) APEX SQL install.
      "sudo bash -c 'APEX_ADMIN_PASSWORD=\"${var.apex_admin_password}\" APEX_PUBLIC_USER_PASSWORD=\"${var.apex_public_user_password}\" APEX_LISTENER_PASSWORD=\"${var.apex_listener_password}\" APEX_REST_PUBLIC_USER_PASSWORD=\"${var.apex_rest_public_user_password}\" nohup /opt/install/scripts/install-apex.sh --version \"${var.apex_version}\" --tablespace \"${var.apex_tablespace}\" --admin-email \"${var.apex_admin_email}\" > /var/log/apex-install.log 2>&1 &'",
      "echo 'APEX install started in background, tailing log...'",
      "sleep 5",
      "tail -f /var/log/apex-install.log --pid=$(pgrep -f install-apex.sh) 2>/dev/null || true",
      "wait_pid=$(pgrep -f install-apex.sh) && [ -n \"$wait_pid\" ] && tail --pid=$wait_pid -f /dev/null",
      "grep -q 'APEX installation complete!' /var/log/apex-install.log || (echo 'APEX install failed — check /var/log/apex-install.log' && exit 1)",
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

# Install custom schemas (LIB, LIB_LOG, CENTRAL workspace).
#
# Two provisioners on the same null_resource: the first writes the
# generated passwords to a sensitive env file (output suppressed by
# Terraform — that's fine, we don't need to see passwords), the second
# runs the actual install script which sources the env file (no
# sensitive interpolation in the command line, so Terraform DOES show
# its stdout/stderr in the job log). Without this split, every line
# of install-custom-schema.sh's output was suppressed and bugs like
# the unquoted-CREATE-USER ORA-00922 went undetected for months.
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

  # Step 1: write the sensitive env file. Terraform suppresses this
  # provisioner's output (sensitive interpolation), and we don't care
  # because there's nothing to see beyond the file write.
  provisioner "remote-exec" {
    inline = [
      <<-EOT
        sudo install -m 600 -o root -g root /dev/null /tmp/custom-schema.env
        sudo tee /tmp/custom-schema.env > /dev/null <<'CREDS'
        WORKSPACE_PASSWORD=${var.workspace_password}
        LIB_PASSWORD=${var.lib_password}
        LIB_LOG_PASSWORD=${var.lib_log_password}
        DEV_PASSWORD=${var.dev_password}
        ORACLE_VERSION=${var.oracle_version}
        CREDS
      EOT
    ]
  }

  # Step 2: run the install script. NO sensitive interpolation in this
  # command — Terraform shows the script's full stdout/stderr in the
  # deploy job log so failures (ORA-####, missing files, etc.) are
  # actually visible. The script sources /tmp/custom-schema.env and
  # removes it on completion (success or failure).
  provisioner "remote-exec" {
    inline = [
      "sudo bash -c 'set -a; source /tmp/custom-schema.env; set +a; /opt/install/scripts/install-custom-schema.sh --workspace-schema ${var.workspace_name} --dev-username ${var.dev_username} --dev-email ${var.dev_email}; rc=$?; rm -f /tmp/custom-schema.env; exit $rc'",
    ]
  }
}

# Install Nexus schema (optional - theatre domain tables in NXS)
# Depends on custom schema because Nexus tables FK-reference LIB tables
# (lib_tenants, lib_users) and CENTRAL packages (lib_session_pkg).
resource "null_resource" "install_nexus_schema" {
  depends_on = [null_resource.install_apex, null_resource.create_workspace, null_resource.install_custom_schema]

  # Only run if explicitly enabled
  count = var.install_nexus_schema ? 1 : 0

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

  # Step 1: write the sensitive env file
  provisioner "remote-exec" {
    inline = [
      <<-EOT
        sudo install -m 600 -o root -g root /dev/null /tmp/nexus-schema.env
        sudo tee /tmp/nexus-schema.env > /dev/null <<'CREDS'
        NXS_PASSWORD=${var.nxs_password}
        NXS_LOG_PASSWORD=${var.nxs_log_password}
        WORKSPACE_SCHEMA=${var.workspace_name}
        CREDS
      EOT
    ]
  }

  # Step 2: run the install script
  provisioner "remote-exec" {
    inline = [
      "sudo bash -c 'set -a; source /tmp/nexus-schema.env; set +a; /opt/install/scripts/install-nexus-schema.sh; rc=$?; rm -f /tmp/nexus-schema.env; exit $rc'",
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

# Set up AI integration (network ACL, OPENBAO_SECRETS directory, grants).
# Only runs when the operator opts in via enable_ai_integration. Requires
# the LIB schema to exist (so depends on install_custom_schema).
resource "null_resource" "setup_ai_integration" {
  depends_on = [null_resource.install_apex, null_resource.install_custom_schema]

  # AI integration requires 26ai (Java 11+ JVM, vector support, etc.)
  count = var.enable_ai_integration && var.oracle_version != "19c" ? 1 : 0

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
      "sudo -u oracle bash -lc 'sqlplus -S / as sysdba @/opt/install/scripts/sql/ai/00_setup_ai_integration.sql'",
    ]
  }
}

# Update APEX instance SMTP settings (only if SMTP variables are provided)
resource "null_resource" "update_apex_smtp" {
  depends_on = [null_resource.install_apex, null_resource.create_workspace, null_resource.install_custom_schema]

  count = var.smtp_host != "" && var.smtp_pass != "" ? 1 : 0

  triggers = {
    smtp_host = var.smtp_host
    smtp_port = var.smtp_port
    smtp_user = var.smtp_user
    smtp_pass = var.smtp_pass
    smtp_from = var.smtp_from
  }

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

  provisioner "file" {
    content     = templatefile("${path.module}/scripts/sql/update-apex-smtp.sql", {
      ORACLE_PDB = var.oracle_pdb
      SMTP_HOST  = var.smtp_host
      SMTP_PORT  = var.smtp_port
      SMTP_USER  = var.smtp_user
      SMTP_PASS  = var.smtp_pass
      SMTP_FROM  = var.smtp_from
    })
    destination = "/tmp/update-apex-smtp.sql"
  }

  provisioner "remote-exec" {
    inline = [
      "sudo -u oracle bash -lc 'sqlplus -S / as sysdba @/tmp/update-apex-smtp.sql'",
      "rm -f /tmp/update-apex-smtp.sql",
    ]
  }
}

# Install SQLcl 26.1.2+ (required for APEXlang support)
# Must run before install_apex_ai_skills so SQLcl binary exists
resource "null_resource" "install_sqlcl" {
  depends_on = [null_resource.install_apex]

  # Only run if APEX version is 26.x (which needs SQLcl for APEXlang)
  count = startswith(var.apex_version, "26.") ? 1 : 0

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
      "sudo /opt/install/scripts/install-sqlcl.sh",
    ]
  }
}

# Install APEX AI Skills (APEXlang support for SQLcl)
# Only for APEX 26.1+ which includes APEXlang and AI application generation
resource "null_resource" "install_apex_ai_skills" {
  depends_on = [null_resource.install_apex, null_resource.install_sqlcl]

  # Only run if APEX version is 26.x (which includes APEXlang) AND Oracle is not 19c
  # (AI skills require Java 17+ JVM features not available in 19c)
  count = startswith(var.apex_version, "26.") && var.oracle_version != "19c" ? 1 : 0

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
      "sudo /opt/install/scripts/install-ai-skills.sh",
    ]
  }
}

# Finalize database installation
resource "null_resource" "finalize_db" {
  depends_on = [null_resource.install_apex, null_resource.create_workspace, null_resource.install_custom_schema, null_resource.install_nexus_schema, null_resource.install_portfolio_api, null_resource.setup_ai_integration, null_resource.update_apex_smtp, null_resource.install_sqlcl, null_resource.install_apex_ai_skills]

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
