# Game Server — Rootless Podman
#
# Reads game definitions from eggs.yaml and deploys the selected game
# in a rootless Podman container with systemd user service.

variable "ip_address" {
  type = string
}

variable "gateway" {
  type    = string
  default = ""
}

variable "vm_id" {
  type    = number
  default = null
}

variable "game_type" {
  type    = string
  default = "minecraft-paper"
}

variable "server_name" {
  type    = string
  default = "Homelab Server"
}

variable "max_players" {
  type    = number
  default = 10
}

variable "server_memory" {
  type    = number
  default = 4096
}

variable "server_password" {
  type      = string
  default   = ""
  sensitive = true
}

variable "steam_app_id" {
  description = "Steam App ID for custom SteamCMD games"
  type        = string
  default     = ""
}

variable "playit_secret" {
  description = "Playit.gg secret key for tunnel (optional)"
  type        = string
  default     = ""
  sensitive   = true
}

variable "mc_version" {
  description = "Minecraft version to pin (e.g. 1.21.10). Use LATEST for the newest stable Paper build."
  type        = string
  default     = "LATEST"
}

variable "spiget_plugins" {
  description = "Comma-separated list of Spigot resource IDs to auto-install (Paper/Spigot/Bukkit only)"
  type        = string
  default     = ""
}

variable "spiget_plugins_extra" {
  description = "Additional Spigot resource IDs (free-form input)"
  type        = string
  default     = ""
}

variable "modrinth_projects" {
  description = "Comma-separated list of Modrinth project IDs/slugs to auto-install (Fabric/Forge only)"
  type        = string
  default     = ""
}

variable "modrinth_projects_extra" {
  description = "Additional Modrinth project IDs/slugs (free-form input)"
  type        = string
  default     = ""
}

variable "operator_ssh_public_key" {
  type    = string
  default = ""
}

# --- Read eggs catalog ---

locals {
  ip_bare = replace(var.ip_address, "/\\/\\d+$/", "")
  eggs    = yamldecode(file("${path.module}/eggs.yaml"))
  egg     = local.eggs[var.game_type]

  # Resolve template variables in env values
  env_resolved = {
    for k, v in local.egg.env : k => replace(
      replace(
        replace(
          replace(v, "{{server_name}}", var.server_name),
          "{{max_players}}", tostring(var.max_players)
        ),
        "{{server_password}}", var.server_password
      ),
      "{{server_memory}}", tostring(var.server_memory)
    )
  }

  # Minecraft-specific env vars
  minecraft_env = contains(["minecraft"], split("-", var.game_type)[0]) ? merge({
    MOTD        = var.server_name
    MAX_PLAYERS = tostring(var.max_players)
    MEMORY      = "${var.server_memory}M"
    INIT_MEMORY = "${min(var.server_memory, 1024)}M"
  }, var.mc_version != "" && var.mc_version != "LATEST" ? { VERSION = var.mc_version } : {}) : {}

  # Override GAME_ID for custom SteamCMD egg
  steam_override = var.steam_app_id != "" ? { GAME_ID = var.steam_app_id } : {}

  # SPIGET_RESOURCES (Spigot/Paper plugins) and MODRINTH_PROJECTS (Fabric/Forge mods)
  # are both honored by itzg/minecraft-server. Combine the curated multiselect value
  # with any free-form extras the user typed.
  spiget_combined = trim(join(",", compact([var.spiget_plugins, var.spiget_plugins_extra])), ",")
  modrinth_combined = trim(join(",", compact([var.modrinth_projects, var.modrinth_projects_extra])), ",")

  plugin_env = merge(
    local.spiget_combined != "" ? { SPIGET_RESOURCES = local.spiget_combined } : {},
    local.modrinth_combined != "" ? { MODRINTH_PROJECTS = local.modrinth_combined } : {},
  )

  final_env  = merge(local.env_resolved, local.minecraft_env, local.steam_override, local.plugin_env)
  primary_port  = local.egg.ports[0].port
  primary_proto = local.egg.ports[0].proto
  data_path     = try(local.egg.data_path, "/data")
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
    container_image         = local.egg.image
    ports                   = local.egg.ports
    env_vars                = local.final_env
    data_path               = local.data_path
    playit_secret           = var.playit_secret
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
  value = "${local.ip_bare}:${local.primary_port} (${local.primary_proto})"
}
