# Game Server — Rootless Podman
#
# Reads game definitions from eggs.yaml and deploys the selected game
# in a rootless Podman container with systemd user service.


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

variable "orchestrator_public_url" {
  description = "Orchestrator public URL for OAuth redirect URIs (must match what the browser sees)"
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

  # NOTE: SPIGET_RESOURCES and MODRINTH_PROJECTS are intentionally NOT passed
  # to the itzg image. The image performs a strict Minecraft version compat
  # check at first boot and crashes the container if any picked plugin hasn't
  # declared compat with the running MC version (very common right after
  # Mojang renamed the version scheme to YY.M.P in 2026). The orchestrator
  # installs plugins post-deploy via its own permissive SSH installer, which
  # falls back to the latest plugin release when no exact match exists.
  final_env     = merge(local.env_resolved, local.minecraft_env, local.steam_override)
  primary_port  = local.egg.ports[0].port
  primary_proto = local.egg.ports[0].proto
  data_path     = try(local.egg.data_path, "/data")

  # Bluemap web UI defaults to TCP/8100. The orchestrator's reverse proxy
  # connects to it from the API container, so the port has to be reachable
  # on the VM. Open it for any minecraft-family game type so users don't
  # have to manually firewall-cmd after installing the bluemap plugin.
  is_minecraft    = startswith(var.game_type, "minecraft-")
  bluemap_port    = local.is_minecraft ? [{ port = 8100, proto = "tcp" }] : []
  effective_ports = concat(local.egg.ports, local.bluemap_port)
}

# --- VM ---

module "game_vm" {
  source = "file:///app/homelab-core/infrastructure/terraform/modules/proxmox-vm"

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
    ports                   = local.effective_ports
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
