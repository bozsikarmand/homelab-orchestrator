terraform {
  required_version = ">= 1.5.0"
  required_providers {
    proxmox = {
      source  = "bpg/proxmox"
      version = "0.111.1"
    }
  }
}

provider "proxmox" {
  endpoint  = var.proxmox_api_url
  api_token = "${var.proxmox_api_token_id}=${var.proxmox_api_token_secret}"
  insecure  = var.proxmox_insecure

  ssh {
    username = "root"
    agent    = true
  }
}

locals {
  vm_ip = split("/", var.bootstrap_ip)[0]
}

module "cloud_init" {
  source = "../../../../homelab-core/infrastructure/terraform/modules/cloud-init-base"

  hostname            = var.bootstrap_hostname
  username            = "deploy"
  ssh_authorized_keys = var.ssh_public_keys
  packages            = ["git", "curl", "jq", "unzip", "rsync"]
  runcmd = [
    "loginctl enable-linger deploy",
    "mkdir -p /home/deploy/Projects /home/deploy/.ssh",
    "chown -R deploy:deploy /home/deploy/Projects /home/deploy/.ssh",
  ]
}

module "vm" {
  source = "../../../../homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name               = var.bootstrap_hostname
  vm_id                 = var.bootstrap_vm_id
  target_node           = var.proxmox_node
  storage_pool          = var.storage_pool
  ip_address            = var.bootstrap_ip
  gateway               = var.gateway
  dns_servers           = var.dns_servers
  cloud_init_user       = "deploy"
  cloud_init_ssh_keys   = var.ssh_public_keys
  cloud_init_user_data  = module.cloud_init.user_data
  cpu_cores             = 2
  memory_mb             = 2048
  disk_size             = "40G"
  cloud_image_datastore = var.file_storage_pool
  cloud_init_datastore  = var.file_storage_pool
  ssh_private_key_path  = var.ssh_private_key_path
  ssh_jump_host         = var.ssh_jump_host
  ssh_bastion_user      = var.ssh_bastion_user
  ssh_bastion_key_path  = var.ssh_bastion_key_path
  network_bridge        = var.network_bridge
  startup_order         = 1
  tags                  = ["homelab", "bootstrap", "terraform"]
}

resource "null_resource" "provision_bootstrap" {
  depends_on = [module.vm]

  connection {
    type                = "ssh"
    host                = local.vm_ip
    user                = "deploy"
    private_key         = file(var.ssh_private_key_path)
    timeout             = "5m"
    bastion_host        = var.ssh_jump_host
    bastion_user        = var.ssh_bastion_user
    bastion_private_key = var.ssh_bastion_key_path != null ? file(var.ssh_bastion_key_path) : file(var.ssh_private_key_path)
  }

  # Upload SSH private key for provisioning other VMs
  provisioner "file" {
    content     = file(var.ssh_private_key_path)
    destination = "/home/deploy/.ssh/id_rsa"
  }

  # Upload SSH public key
  provisioner "file" {
    content     = file(var.ssh_public_key_path)
    destination = "/home/deploy/.ssh/id_rsa.pub"
  }

  # Upload bootstrap environment file with Proxmox credentials
  provisioner "file" {
    source      = "${path.module}/.env.bootstrap"
    destination = "/home/deploy/.env"
  }

  provisioner "remote-exec" {
    inline = [
      "chmod 700 /home/deploy/.ssh",
      "chmod 600 /home/deploy/.ssh/id_rsa",
      "chmod 644 /home/deploy/.ssh/id_rsa.pub",
      "chmod 600 /home/deploy/.env",
      "grep -q 'source /home/deploy/.env' /home/deploy/.bashrc || echo 'source /home/deploy/.env' >> /home/deploy/.bashrc",
      # NOTE: terraform is intentionally NOT installed here. The VM egress to
      # the HashiCorp CDN is throttled (~33 kB/s), so the dnf download
      # deterministically timed out on the first provision of every fresh
      # cycle (2026-09-24/26/27). deploy-homelab.sh ships the workstation
      # build via /tmp/terraform.zip right after this apply and installs it
      # to /usr/local/bin before anything on the bootstrap needs it.
    ]
  }
}

