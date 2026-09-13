#!/usr/bin/env bash
# Bootstrap configuration loader for homelab-orchestrator deploy scripts.
#
# Purpose:
#   - Load deploy-time configuration from a JSON (or YAML) config file.
#   - Fall back to environment variables for backward compatibility.
#   - Interactively prompt for missing required values.
#   - Export flat environment variables that existing scripts already use.
#
# Design goals:
#   - Usable from bash deploy scripts without Node installed.
#   - Machine-readable primary format (JSON) so a future web UI can generate it.
#   - Human-friendly interactive fallback so the script still works when no
#     config file is supplied.
#
# Usage in a script:
#   source "$(dirname "$0")/../lib/bootstrap-config.sh"
#   bootstrap_config_load "$@"
#
# The function consumes --config <path> from the argument list and leaves any
# remaining arguments in place (in BOOTSTRAP_REMAINING_ARGS).
#
# Example config file (JSON):
#   {
#     "proxmox": {
#       "node": "tir",
#       "storage_pool": "vm",
#       "file_storage_pool": "local",
#       "network_bridge": "vmbr1",
#       "gateway": "192.168.100.1",
#       "api_url": "https://192.168.1.156:8006/api2/json",
#       "token_id": "deploy@pve!TerraformDeploy",
#       "token_secret": "..."
#     },
#     "domain": {
#       "base": "armands.dev",
#       "orchestrator": "https://orchestrator.armands.dev",
#       "keycloak": "auth.armands.dev"
#     },
#     "network": {
#       "openbao_ip": "192.168.100.101",
#       "orchestrator_ip": "192.168.100.150",
#       "keycloak_ip": "192.168.100.102",
#       "traefik_ip": "192.168.100.103",
#       "vpn_ip": "192.168.100.104",
#       "edge_ip": "192.168.100.105"
#     },
#     "secrets": {
#       "backend": "openbao",
#       "openbao": { "ip": "192.168.100.101" },
#       "infisical": {
#         "api_url": "https://app.infisical.com",
#         "token": "...",
#         "project_id": "...",
#         "environment": "prod"
#       },
#       "bitwarden": {
#         "api_url": "https://api.bitwarden.com",
#         "access_token": "...",
#         "organization_id": "...",
#         "project_id": "..."
#       }
#     },
#     "cloudflare": {
#       "api_token": "...",
#       "tunnel_name": "homelab",
#       "access_email": "you@example.com"
#     },
#     "orchestrator": {
#       "admin_name": "Admin",
#       "admin_email": "admin@armands.dev",
#       "admin_password": "...",
#       "org_name": "Homelab",
#       "enable_backups": false
#     }
#   }

set -euo pipefail

# ---------------------------------------------------------------------------
# Internal state
# ---------------------------------------------------------------------------
_BOOTSTRAP_CONFIG_FILE=""
_BOOTSTRAP_CONFIG_JSON="{}"
BOOTSTRAP_REMAINING_ARGS=()

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
_bootstrap_log_info() { echo "[INFO]  $*" >&2; }
_bootstrap_log_warn() { echo "[WARN]  $*" >&2; }
_bootstrap_log_error() { echo "[ERROR] $*" >&2; }

_bootstrap_has_jq() { command -v jq >/dev/null 2>&1; }
_bootstrap_has_yq() { command -v yq >/dev/null 2>&1; }

_bootstrap_prompt() {
  local var_name="$1"
  local message="$2"
  local secret="${3:-false}"
  local out_target="/dev/tty"
  local in_source="/dev/tty"

  if [[ ! -c "$out_target" ]]; then
    out_target="/dev/stderr"
    in_source="/dev/stdin"
  fi

  printf '%s' "$message" > "$out_target"
  # shellcheck disable=SC2229
  # $var_name holds the *name* of the caller's variable; read must indirect.
  if [[ "$secret" == "true" ]]; then
    IFS= read -rs "$var_name" < "$in_source"
    printf '\n' > "$out_target"
  else
    IFS= read -r "$var_name" < "$in_source"
  fi
}

# Convert a nested JSON path (e.g. "proxmox.node") to an environment name.
# This is a best-effort mapping; explicit mappings below take precedence.
_bootstrap_default_env_name() {
  local path="$1"
  echo "$path" | tr '.' '_' | tr '[:lower:]' '[:upper:]'
}

# Read a value from the loaded config file using a dotted path.
_bootstrap_config_raw() {
  local path="$1"
  if [[ -z "$_BOOTSTRAP_CONFIG_FILE" ]]; then
    echo ""
    return
  fi
  if _bootstrap_has_jq; then
    jq -re ".${path} // empty" <<< "$_BOOTSTRAP_CONFIG_JSON" 2>/dev/null || echo ""
  else
    echo ""
  fi
}

# ---------------------------------------------------------------------------
# Configuration registry
#
# Each entry maps a dotted config path to:
#   - one or more legacy env var names (checked in order)
#   - a default value
#   - whether the value is required
#   - a prompt message
#   - whether the prompt is for a secret
# ---------------------------------------------------------------------------

declare -a _BOOTSTRAP_REGISTRY=(
  # format: path|env_names|default|required|prompt|secret
  "proxmox.node|PROXMOX_NODE|tir|false|Proxmox node name [tir]: |false"
  "proxmox.storage_pool|STORAGE_POOL|vm|false|Proxmox storage pool for VM disks [vm]: |false"
  "proxmox.file_storage_pool|FILE_STORAGE_POOL|local|false|Proxmox file storage pool for cloud-init snippets [local]: |false"
  "proxmox.network_bridge|NETWORK_BRIDGE|vmbr1|false|Proxmox VM network bridge [vmbr1]: |false"
  "proxmox.gateway|GATEWAY|192.168.100.1|false|VM network gateway [192.168.100.1]: |false"
  "proxmox.api_url|PM_API_URL|https://192.168.1.156:8006/api2/json|false|Proxmox API URL [https://192.168.1.156:8006/api2/json]: |false"
  "proxmox.token_id|PM_API_TOKEN_ID|deploy@pve!TerraformDeploy|false|Proxmox API Token ID [deploy@pve!TerraformDeploy]: |false"
  "proxmox.token_secret|PM_API_TOKEN_SECRET||true|Proxmox API Token Secret: |true"
  "domain.base|DOMAIN|armands.dev|false|Base domain [armands.dev]: |false"
  "domain.orchestrator|ORCHESTRATOR_PUBLIC_URL||false|Orchestrator public URL: |false"
  "domain.keycloak|KEYCLOAK_HOSTNAME||false|Keycloak hostname: |false"
  "network.openbao_ip|OPENBAO_IP|192.168.100.101|false|OpenBao VM IP [192.168.100.101]: |false"
  "network.orchestrator_ip|ORCHESTRATOR_IP|192.168.100.150|false|Orchestrator VM IP [192.168.100.150]: |false"
  "network.keycloak_ip|KEYCLOAK_IP|192.168.100.102|false|Keycloak VM IP [192.168.100.102]: |false"
  "network.traefik_ip|TRAEFIK_IP|192.168.100.103|false|Traefik VM IP [192.168.100.103]: |false"
  "network.edge_ip|EDGE_IP|192.168.100.104|false|Edge VM IP [192.168.100.104]: |false"
  "network.wireguard_ip|WIREGUARD_IP|192.168.100.112|false|WireGuard VM IP [192.168.100.112]: |false"
  "secrets.backend|SECRETS_BACKEND|openbao|false|Secrets backend [openbao/infisical/bitwarden]: |false"
  "secrets.openbao.ip|OPENBAO_IP|192.168.100.101|false|OpenBao VM IP [192.168.100.101]: |false"
  "secrets.infisical.api_url|INFISICAL_API_URL|https://app.infisical.com|false|Infisical API URL [https://app.infisical.com]: |false"
  "secrets.infisical.token|INFISICAL_TOKEN||false|Infisical API token: |true"
  "secrets.infisical.project_id|INFISICAL_PROJECT_ID||false|Infisical project ID: |false"
  "secrets.infisical.environment|INFISICAL_ENVIRONMENT|prod|false|Infisical environment slug [prod]: |false"
  "secrets.infisical.ca_cert_path|INFISICAL_CA_CERT_PATH||false|Path to Infisical self-hosted CA certificate (optional): |false"
  "secrets.bitwarden.api_url|BWS_API_URL|https://api.bitwarden.com|false|Bitwarden API URL [https://api.bitwarden.com]: |false"
  "secrets.bitwarden.access_token|BWS_ACCESS_TOKEN||false|Bitwarden Secrets Manager access token: |true"
  "secrets.bitwarden.organization_id|BWS_ORGANIZATION_ID||false|Bitwarden organization ID (optional): |false"
  "secrets.bitwarden.project_id|BWS_PROJECT_ID||false|Bitwarden project ID (optional): |false"
  "cloudflare.api_token|CF_API_TOKEN||false|Cloudflare API Token: |true"
  "cloudflare.tunnel_name|TUNNEL_NAME|homelab|false|Cloudflare Tunnel name [homelab]: |false"
  "cloudflare.access_email|CF_ACCESS_EMAIL||false|Cloudflare Access allowed email: |false"
  "orchestrator.admin_name|ORCHESTRATOR_ADMIN_NAME|Admin|false|Orchestrator admin name [Admin]: |false"
  "orchestrator.admin_email|ORCHESTRATOR_ADMIN_EMAIL||false|Orchestrator admin email: |false"
  "orchestrator.admin_password|ORCHESTRATOR_ADMIN_PASSWORD||false|Orchestrator admin password (auto-generated if empty): |true"
  "orchestrator.org_name|ORCHESTRATOR_ORG_NAME|Homelab|false|Orchestrator organization name [Homelab]: |false"
  "orchestrator.enable_backups|ORCHESTRATOR_ENABLE_BACKUPS|false|false|Enable backups [false]: |false"
  "gitlab_runner.token|GITLAB_RUNNER_TOKEN||false|GitLab Runner authentication token (empty = skip runner VM): |true"
  "gitlab_runner.url|GITLAB_RUNNER_URL|https://gitlab.com|false|GitLab instance URL [https://gitlab.com]: |false"
  "gitlab_runner.tags|GITLAB_RUNNER_TAGS|homelab,podman|false|GitLab Runner tags [homelab,podman]: |false"
  "gitlab_runner.description|GITLAB_RUNNER_DESCRIPTION|homelab-runner|false|GitLab Runner description [homelab-runner]: |false"
)

# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------

# Load configuration from file/env/prompts and export as flat env vars.
# Call this after sourcing this library.
bootstrap_config_load() {
  local config_file=""
  local remaining=()

  # Parse arguments: extract --config <path>, leave the rest.
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --config)
        if [[ -z "${2:-}" ]]; then
          _bootstrap_log_error "--config requires a value"
          return 1
        fi
        config_file="$2"
        shift 2
        ;;
      --config=*)
        config_file="${1#--config=}"
        shift
        ;;
      *)
        remaining+=("$1")
        shift
        ;;
    esac
  done

  # shellcheck disable=SC2034
  # Exposed so callers can consume any arguments after --config.
  BOOTSTRAP_REMAINING_ARGS=("${remaining[@]}")

  if [[ -n "$config_file" ]]; then
    if [[ ! -f "$config_file" ]]; then
      _bootstrap_log_error "Config file not found: $config_file"
      return 1
    fi
    _BOOTSTRAP_CONFIG_FILE="$config_file"
    _bootstrap_load_file "$config_file"
  fi

  _bootstrap_apply_registry
  _bootstrap_derive_values
}

_bootstrap_load_file() {
  local file="$1"
  local ext="${file##*.}"
  ext="${ext,,}"

  if [[ "$ext" == "yaml" || "$ext" == "yml" ]]; then
    if ! _bootstrap_has_yq; then
      _bootstrap_log_error "YAML config files require 'yq' to be installed."
      _bootstrap_log_error "Install yq or convert the file to JSON."
      return 1
    fi
    _BOOTSTRAP_CONFIG_JSON=$(yq -c '.' "$file")
  elif [[ "$ext" == "json" ]]; then
    if _bootstrap_has_jq; then
      _BOOTSTRAP_CONFIG_JSON=$(jq -c '.' "$file")
    else
      _bootstrap_log_warn "jq not found; JSON config will be parsed minimally."
      _BOOTSTRAP_CONFIG_JSON=$(cat "$file")
    fi
  else
    # Assume JSON if extension is unknown.
    _BOOTSTRAP_CONFIG_JSON=$(cat "$file")
  fi
}

_bootstrap_apply_registry() {
  local entry path env_names default_value required prompt_text secret

  for entry in "${_BOOTSTRAP_REGISTRY[@]}"; do
    IFS='|' read -r path env_names default_value required prompt_text secret <<< "$entry"

    local value=""

    # 1. Try config file.
    value=$(_bootstrap_config_raw "$path")

    # 2. Try legacy env vars.
    if [[ -z "$value" ]]; then
      local env_name
      for env_name in $(echo "$env_names" | tr ',' '\n'); do
        if [[ -n "${!env_name:-}" ]]; then
          value="${!env_name}"
          break
        fi
      done
    fi

    # 3. Apply default.
    if [[ -z "$value" && -n "$default_value" ]]; then
      value="$default_value"
    fi

    # 4. Prompt if required and still empty.
    if [[ "$required" == "true" && -z "$value" ]]; then
      local answer=""
      _bootstrap_prompt answer "$prompt_text" "$secret"
      value="$answer"
    fi

    # 5. Validate required.
    if [[ "$required" == "true" && -z "$value" ]]; then
      _bootstrap_log_error "Required configuration missing: $path (${env_names})"
      return 1
    fi

    # 6. Export the primary env var.
    local primary_env
    primary_env=$(echo "$env_names" | cut -d',' -f1)
    export "$primary_env=$value"
  done
}

_bootstrap_derive_values() {
  # Derive computed values the same way the legacy scripts did.
  if [[ -z "${ORCHESTRATOR_PUBLIC_URL:-}" ]]; then
    export ORCHESTRATOR_PUBLIC_URL="https://orchestrator.${DOMAIN}"
  fi
  if [[ -z "${KEYCLOAK_HOSTNAME:-}" ]]; then
    export KEYCLOAK_HOSTNAME="auth.${DOMAIN}"
  fi
  if [[ -z "${ORCHESTRATOR_ADMIN_EMAIL:-}" ]]; then
    export ORCHESTRATOR_ADMIN_EMAIL="admin@${DOMAIN}"
  fi
  export VPN_DOMAIN="vpn.${DOMAIN}"
  export OPENBAO_URL="https://${OPENBAO_IP}:8200"
  export ORCHESTRATOR_API_URL="http://${ORCHESTRATOR_IP}:3003"
}

# Look up a value after bootstrap_config_load() has run.
# Prefer env var, fall back to config file.
bootstrap_config_get() {
  local path="$1"
  local env_name
  env_name=$(_bootstrap_default_env_name "$path")

  if [[ -n "${!env_name:-}" ]]; then
    echo "${!env_name}"
    return
  fi

  _bootstrap_config_raw "$path"
}

# Print a summary of loaded config (with secrets masked).
bootstrap_config_summary() {
  echo ""
  echo "Bootstrap configuration:"
  echo "  Config file:    ${_BOOTSTRAP_CONFIG_FILE:-<none>}"
  echo "  Domain:         ${DOMAIN}"
  echo "  Proxmox node:   ${PROXMOX_NODE}"
  echo "  Secrets backend: ${SECRETS_BACKEND}"
  echo "  Orchestrator:   ${ORCHESTRATOR_PUBLIC_URL}"
  echo "  OpenBao:        ${OPENBAO_URL}"
  echo ""
}
