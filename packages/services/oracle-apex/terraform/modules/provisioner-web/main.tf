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

    bastion_host        = var.bastion_host
    bastion_user        = var.bastion_user
    bastion_private_key = var.bastion_host != null ? local.bastion_private_key : null
  }

  provisioner "remote-exec" {
    inline = [
      "sudo mkdir -p /opt/install/scripts /opt/install/static",
      "sudo chown -R ${var.ssh_user}:${var.ssh_user} /opt/install",
    ]
  }

  provisioner "file" {
    source      = "${path.module}/scripts/"
    destination = "/opt/install/scripts"
  }

  provisioner "file" {
    source      = "${path.module}/files/"
    destination = "/opt/install/static"
  }

  provisioner "remote-exec" {
    inline = [
      "chmod +x /opt/install/scripts/*.sh",
    ]
  }
}

# Install Tomcat
resource "null_resource" "install_tomcat" {
  depends_on = [null_resource.upload_scripts]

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
      "sudo /opt/install/scripts/install-tomcat.sh --version '${var.tomcat_version}' --home '${var.tomcat_home}' --http-port '${var.tomcat_port}' --bind-address '${var.bind_address}'",
    ]
  }
}

# Install ORDS
resource "null_resource" "install_ords" {
  depends_on = [null_resource.install_tomcat]

  connection {
    type        = "ssh"
    host        = var.ssh_host
    user        = var.ssh_user
    private_key = file(var.ssh_private_key_path)
    port        = var.ssh_port
    timeout     = "30m"

    bastion_host        = var.bastion_host
    bastion_user        = var.bastion_user
    bastion_private_key = var.bastion_host != null ? local.bastion_private_key : null
  }

  provisioner "remote-exec" {
    inline = [
      "sudo SYS_PASSWORD='${var.oracle_sys_password}' ORDS_PUBLIC_USER_PASSWORD='${var.ords_public_user_password}' /opt/install/scripts/install-ords.sh --version '${var.ords_version}' --config-dir '${var.ords_config_dir}' --db-hostname '${var.db_vm_ip}' --db-port '1521' --db-service '${var.oracle_pdb}'",
    ]
  }
}

# Download APEX static files directly from Oracle
resource "null_resource" "copy_apex_images" {
  depends_on = [null_resource.install_ords]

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
      "sudo /opt/install/scripts/copy-apex-images.sh --apex-version '${var.apex_version}'",
    ]
  }
}

# Deploy ORDS to Tomcat
resource "null_resource" "deploy_ords" {
  depends_on = [null_resource.copy_apex_images]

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
      "sudo /opt/install/scripts/deploy-ords-tomcat.sh --ords-config '${var.ords_config_dir}' --tomcat-home '${var.tomcat_home}' --apex-version '${var.apex_version}'",
    ]
  }
}

# Setup static landing page (optional)
# Re-runs if deploy_ords changes (deploy_ords may wipe Tomcat ROOT webapp)
resource "null_resource" "setup_static_files" {
  count      = var.enable_landing_page ? 1 : 0
  depends_on = [null_resource.deploy_ords]

  triggers = {
    deploy_ords_id = null_resource.deploy_ords.id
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

  provisioner "remote-exec" {
    inline = [
      "sudo /opt/install/scripts/setup-static-files.sh",
    ]
  }
}

# Finalize web installation
resource "null_resource" "finalize_web" {
  depends_on = [null_resource.deploy_ords, null_resource.setup_static_files]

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
      "sudo /opt/install/scripts/finalize-web.sh",
    ]
  }
}
