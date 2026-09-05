terraform {
  required_version = ">= 1.5.0"
  required_providers {
    proxmox = {
      source  = "bpg/proxmox"
      version = "0.111.1"
    }
    # Exact pin at the ROOT, not just in modules: module-implied version
    # ranges (">= 3.0.0, 3.3.0") forced terraform to query the provider
    # registry for every init — downloads from the VM are flaky and burned
    # all retries. Root pins + the seeded lock make init fully offline.
    null = {
      source  = "hashicorp/null"
      version = "3.3.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "3.9.0"
    }
  }
}

provider "proxmox" {
  endpoint  = var.proxmox_api_url
  api_token = "${var.proxmox_api_token_id}=${var.proxmox_api_token_secret}"
  insecure  = var.proxmox_insecure

  ssh {
    username    = "root"
    agent       = false
    private_key = file("/home/deploy/.ssh/id_rsa")
  }
}
