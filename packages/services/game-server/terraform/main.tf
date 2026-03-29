# Game Server — Rootless Podman
#
# Deploys a game server in a rootless Podman container.
# Common infrastructure variables are injected via _shared/infra-variables.tf.

variable "ip_address" {
  description = "IP address for game server VM (CIDR format)"
  type        = string
}

variable "gateway" {
  description = "Network gateway"
  type        = string
  default     = "192.168.100.1"
}

variable "vm_id" {
  description = "VM ID"
  type        = number
  default     = null
}

variable "game_type" {
  description = "Game type to deploy"
  type        = string
  default     = "minecraft-paper"
}

variable "server_name" {
  description = "Server name shown in server list"
  type        = string
  default     = "Homelab Server"
}

variable "max_players" {
  description = "Maximum number of players"
  type        = number
  default     = 10
}

variable "server_memory" {
  description = "Server memory in MB"
  type        = number
  default     = 4096
}

variable "server_password" {
  description = "Server password (required for Valheim, optional for others)"
  type        = string
  default     = ""
  sensitive   = true
}

variable "operator_ssh_public_key" {
  type    = string
  default = ""
}

# --- Computed ---

locals {
  ip_bare = replace(var.ip_address, "/\\/\\d+$/", "")

  # Map game type to container image and port
  game_configs = {
    "minecraft-paper" = {
      image = "docker.io/itzg/minecraft-server:latest"
      port  = 25565
      proto = "tcp"
      env = {
        TYPE       = "PAPER"
        EULA       = "TRUE"
        MOTD       = var.server_name
        MAX_PLAYERS = tostring(var.max_players)
        MEMORY     = "${var.server_memory}M"
        INIT_MEMORY = "${min(var.server_memory, 1024)}M"
      }
    }
    "minecraft-vanilla" = {
      image = "docker.io/itzg/minecraft-server:latest"
      port  = 25565
      proto = "tcp"
      env = {
        TYPE       = "VANILLA"
        EULA       = "TRUE"
        MOTD       = var.server_name
        MAX_PLAYERS = tostring(var.max_players)
        MEMORY     = "${var.server_memory}M"
        INIT_MEMORY = "${min(var.server_memory, 1024)}M"
      }
    }
    "minecraft-forge" = {
      image = "docker.io/itzg/minecraft-server:latest"
      port  = 25565
      proto = "tcp"
      env = {
        TYPE       = "FORGE"
        EULA       = "TRUE"
        MOTD       = var.server_name
        MAX_PLAYERS = tostring(var.max_players)
        MEMORY     = "${var.server_memory}M"
        INIT_MEMORY = "${min(var.server_memory, 1024)}M"
      }
    }
    "minecraft-fabric" = {
      image = "docker.io/itzg/minecraft-server:latest"
      port  = 25565
      proto = "tcp"
      env = {
        TYPE       = "FABRIC"
        EULA       = "TRUE"
        MOTD       = var.server_name
        MAX_PLAYERS = tostring(var.max_players)
        MEMORY     = "${var.server_memory}M"
        INIT_MEMORY = "${min(var.server_memory, 1024)}M"
      }
    }
    "minecraft-bedrock" = {
      image = "docker.io/itzg/minecraft-bedrock-server:latest"
      port  = 19132
      proto = "udp"
      env = {
        EULA        = "TRUE"
        SERVER_NAME = var.server_name
        MAX_PLAYERS = tostring(var.max_players)
      }
    }
    "valheim" = {
      image = "docker.io/lloesche/valheim-server:latest"
      port  = 2456
      proto = "udp"
      env = {
        SERVER_NAME = var.server_name
        WORLD_NAME  = "Homelab"
        SERVER_PASS = var.server_password
      }
    }
    "terraria" = {
      image = "docker.io/ryshe/terraria:latest"
      port  = 7777
      proto = "tcp"
      env = {
        WORLD_FILENAME = "homelab.wld"
        MAX_PLAYERS    = tostring(var.max_players)
      }
    }
  }

  config = local.game_configs[var.game_type]
}

# --- VM ---

module "game_vm" {
  source = "file:///homelab-core/infrastructure/terraform/modules/proxmox-vm"

  vm_name              = "homelab-game-${replace(var.game_type, "/[^a-z0-9]/", "-")}"
  vm_id                = var.vm_id
  target_node          = var.proxmox_node
  storage_pool         = var.storage_pool
  ip_address           = var.ip_address
  gateway              = var.gateway
  cloud_init_ssh_keys  = var.ssh_public_keys
  ssh_private_key_path = var.ssh_private_key_path
  ssh_jump_host        = var.ssh_jump_host
  ssh_bastion_user     = var.ssh_bastion_user
  ssh_bastion_key_path = var.ssh_bastion_key_path
  network_bridge       = var.network_bridge
  cpu_cores            = 4
  memory_mb            = 8192
  disk_size            = 60
  cloud_init_user_data = templatefile("${path.module}/cloud-init.yaml", {
    ssh_authorized_keys     = var.ssh_public_keys
    operator_ssh_public_key = var.operator_ssh_public_key
    game_type               = var.game_type
    container_image         = local.config.image
    game_port               = local.config.port
    game_proto              = local.config.proto
    env_vars                = local.config.env
  })
}

# --- Outputs ---

output "vm_ip" {
  value = local.ip_bare
}

output "vm_id" {
  value = var.vm_id
}

output "connect_info" {
  value = "${local.ip_bare}:${local.config.port} (${local.config.proto})"
}
