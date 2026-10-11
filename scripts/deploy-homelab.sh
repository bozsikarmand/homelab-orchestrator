#!/usr/bin/env bash
set -euo pipefail

# One-command homelab deploy.
# Run this from a machine that can reach the Proxmox API and SSH to VMs.
# It creates a bootstrap VM, deploys the full stack from there, then deletes
# the bootstrap VM. Sensitive data is never printed.

export LC_ALL=C
# Disable coloured output from Terraform, Podman and other tools that respect
# the NO_COLOR / TERM conventions. Residual ANSI escape sequences are stripped
# from the log file below.
export NO_COLOR=1
export TF_CLI_ARGS="-no-color"
export TERM=dumb

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
BOOTSTRAP_DIR="$REPO_ROOT/infrastructure/terraform/bootstrap"
SECRETS_DIR="/tmp/opencode"

# ---------------------------------------------------------------------------
# Config file / CLI parsing
# ---------------------------------------------------------------------------
CONFIG_FILE=""
DESTROY_ONLY=false

while [[ $# -gt 0 ]]; do
  case "$1" in
    --config)
      CONFIG_FILE="${2:-}"
      if [[ -z "$CONFIG_FILE" ]]; then
        echo "[ERROR] --config requires a value" >&2
        exit 1
      fi
      shift 2
      ;;
    --config=*)
      CONFIG_FILE="${1#--config=}"
      shift
      ;;
    --destroy)
      DESTROY_ONLY=true
      shift
      ;;
    --destroy-force)
      DESTROY_ONLY=true
      DESTROY_FORCE=true
      shift
      ;;
    *)
      echo "[ERROR] Unknown argument: $1" >&2
      echo "Usage: $0 [--config <file>] [--destroy] [--destroy-force]" >&2
      exit 1
      ;;
  esac
done

# Load a JSON config file into environment variables so prompt_input() can skip.
load_config_file() {
  local file="$1"
  if [[ ! -f "$file" ]]; then
    echo "[ERROR] Config file not found: $file" >&2
    exit 1
  fi
  local json
  if command -v jq >/dev/null 2>&1; then
    json=$(jq -c '.' "$file" 2>/dev/null || true)
  else
    json=""
  fi
  if [[ -z "$json" ]]; then
    echo "[ERROR] Config file must be valid JSON and jq must be installed: $file" >&2
    exit 1
  fi
  # Flatten top-level keys to env vars (e.g. {"cf_api_token":"x"} -> CF_API_TOKEN=x)
  local keys
  keys=$(jq -r 'keys[]' <<< "$json" 2>/dev/null || true)
  local key
  for key in $keys; do
    local env_name
    env_name=$(echo "$key" | tr '[:lower:]' '[:upper:]')
    export "$env_name=$(jq -r --arg k "$key" '.[$k] // empty' <<< "$json")"
  done
  # Documented nested form (see docs/operations/runbook.md): a top-level
  # "gitlab_runner" object with token/url/tags/description. The flattening
  # above turns it into a GITLAB_RUNNER JSON string the bootstrap cannot use,
  # so map the fields explicitly. A legacy top-level "gitlab_runner_token"
  # scalar still wins via the flatten + the :- fallbacks below.
  # gitlab_ce offsite backup (restic) — the destroy gate and the nightly VM
  # cron both use these; without them a full destroy is unrecoverable.
  if jq -e '.gitlab_ce | type == "object"' <<< "$json" >/dev/null 2>&1; then
    export GITLAB_CE_RESTIC_REPOSITORY="${GITLAB_CE_RESTIC_REPOSITORY:-$(jq -r '.gitlab_ce.restic_repository // empty' <<< "$json")}"
    export GITLAB_CE_RESTIC_PASSWORD="${GITLAB_CE_RESTIC_PASSWORD:-$(jq -r '.gitlab_ce.restic_password // empty' <<< "$json")}"
    export GITLAB_CE_RESTIC_AWS_ACCESS_KEY_ID="${GITLAB_CE_RESTIC_AWS_ACCESS_KEY_ID:-$(jq -r '.gitlab_ce.restic_aws_access_key_id // empty' <<< "$json")}"
    export GITLAB_CE_RESTIC_AWS_SECRET_ACCESS_KEY="${GITLAB_CE_RESTIC_AWS_SECRET_ACCESS_KEY:-$(jq -r '.gitlab_ce.restic_aws_secret_access_key // empty' <<< "$json")}"
  fi
  if jq -e '.gitlab_runner | type == "object"' <<< "$json" >/dev/null 2>&1; then
    export GITLAB_RUNNER_TOKEN="${GITLAB_RUNNER_TOKEN:-$(jq -r '.gitlab_runner.token // empty' <<< "$json")}"
    export GITLAB_RUNNER_URL="${GITLAB_RUNNER_URL:-$(jq -r '.gitlab_runner.url // empty' <<< "$json")}"
    export GITLAB_RUNNER_TAGS="${GITLAB_RUNNER_TAGS:-$(jq -r '.gitlab_runner.tags // empty' <<< "$json")}"
    export GITLAB_RUNNER_DESCRIPTION="${GITLAB_RUNNER_DESCRIPTION:-$(jq -r '.gitlab_runner.description // empty' <<< "$json")}"
    # GitLab API provisioning (access token with api scope) — lets a full
    # destroy+deploy mint its own runner token instead of requiring a
    # hand-made one after every wipe. group_id (namespace) is preferred: the
    # runner is then shared by all repos in it; project_id binds it to one
    # repo. A group access token is scoped to the group, unlike a PAT.
    export GITLAB_RUNNER_API_TOKEN="${GITLAB_RUNNER_API_TOKEN:-$(jq -r '.gitlab_runner.api_token // empty' <<< "$json")}"
    export GITLAB_RUNNER_GROUP_ID="${GITLAB_RUNNER_GROUP_ID:-$(jq -r '.gitlab_runner.group_id // empty' <<< "$json")}"
    export GITLAB_RUNNER_PROJECT_ID="${GITLAB_RUNNER_PROJECT_ID:-$(jq -r '.gitlab_runner.project_id // empty' <<< "$json")}"
  fi
  # Dedicated build runner token (security-followups #1). Optional: when
  # absent, the self-hosted bootstrap mints one and stores it in the secrets
  # backend (gitlab_runner_build_token), so a full destroy+deploy needs no
  # hand-made token here either.
  if jq -e '.gitlab_runner_build | type == "object"' <<< "$json" >/dev/null 2>&1; then
    export GITLAB_RUNNER_BUILD_TOKEN="${GITLAB_RUNNER_BUILD_TOKEN:-$(jq -r '.gitlab_runner_build.token // empty' <<< "$json")}"
  fi
}

# ---------------------------------------------------------------------------
# Terminal colours (kept out of the log file)
# ---------------------------------------------------------------------------
C_RESET='\033[0m'
C_GREEN='\033[0;32m'
C_YELLOW='\033[0;33m'
C_RED='\033[0;31m'

# Logging helpers. Plain text is written to fd 3 (the log file). When a
# controlling terminal is available, a coloured copy is printed to /dev/tty
# so the live terminal output is easy to read. Child command output still
# flows through the stdout/stderr tee pipeline and is logged stripped.
log_info() {
  local plain="[INFO]  $*"
  echo "$plain" >&3
  if [[ -t 1 ]]; then
    printf '%b%s%b\n' "$C_GREEN" "$plain" "$C_RESET"
  else
    echo "$plain"
  fi
}

log_warn() {
  local plain="[WARN]  $*"
  echo "$plain" >&3
  if [[ -t 1 ]]; then
    printf '%b%s%b\n' "$C_YELLOW" "$plain" "$C_RESET"
  else
    echo "$plain" >&2
  fi
}

log_error() {
  local plain="[ERROR] $*"
  echo "$plain" >&3
  if [[ -t 1 ]]; then
    printf '%b%s%b\n' "$C_RED" "$plain" "$C_RESET"
  else
    echo "$plain" >&2
  fi
}

# ---------------------------------------------------------------------------
# Log everything to a file for post-run analysis. Secrets typed by the user
# are not echoed, so they will not appear in the log.
mkdir -p "$SECRETS_DIR"
chmod 700 "$SECRETS_DIR"
LOG_FILE="$SECRETS_DIR/deploy-$(date +%Y%m%d-%H%M%S).log"
exec 3>>"$LOG_FILE"
# Force line-buffered output so tools like terraform don't appear as a single
# jumbled block, while keeping ANSI escapes stripped from the log file.
exec > >(stdbuf -oL sed -u 's/\x1B\[[0-9;]*[a-zA-Z]//g; s/\r/\n/g; s/\t/    /g' | stdbuf -oL tee -a "$LOG_FILE") 2>&1
log_info "Deploy log: ${LOG_FILE}"

# Bitwarden Secrets Manager machine credentials (written by bws-setup.sh).
if [[ -s "${BWS_ENV_FILE:-$HOME/.config/homelab/bws.env}" ]]; then
  # shellcheck disable=SC1090
  . "${BWS_ENV_FILE:-$HOME/.config/homelab/bws.env}"
fi

# Bitwarden Secrets Manager bootstrap: on a machine without local secrets,
# pull them from BWS before anything else. This makes any machine with the
# repo + a BWS machine-account token a fully functional deploy host.
if [[ -n "${BWS_ACCESS_TOKEN:-}" && -n "${BWS_ORGANIZATION_ID:-}" && -x "$REPO_ROOT/scripts/bws-secrets.sh" ]]; then
  if [[ -z "$CONFIG_FILE" || ! -s "$CONFIG_FILE" ]]; then
    log_info "No local deploy config — fetching bootstrap secrets from Bitwarden Secrets Manager..."
    "$REPO_ROOT/scripts/bws-secrets.sh" fetch || {
      log_error "BWS fetch failed (check BWS_ACCESS_TOKEN / BWS_ORGANIZATION_ID / BWS_API_URL)"
      exit 1
    }
    CONFIG_FILE="${CONFIG_FILE:-$HOME/.config/homelab/deploy-config.json}"
  fi
fi

if [[ -n "$CONFIG_FILE" ]]; then
  load_config_file "$CONFIG_FILE"
fi

# Granular R2/restic secrets: these intentionally do NOT live in the
# deploy-config blob — they are their own BWS entries (single source of
# truth per secret). Fetch them on demand even when a local config exists.
if [[ -n "${BWS_ACCESS_TOKEN:-}" && -n "${BWS_ORGANIZATION_ID:-}" && -x "$REPO_ROOT/scripts/bws-secrets.sh" ]]; then
  if [[ ! -s "$SECRETS_DIR/r2-access-key-id" || ! -s "$SECRETS_DIR/r2-secret-access-key" || ! -s "$SECRETS_DIR/gitlab-ce-restic-password" ]]; then
    "$REPO_ROOT/scripts/bws-secrets.sh" fetch \
      homelab-r2-access-key-id homelab-r2-secret-access-key homelab-gitlab-ce-restic-password || {
      log_error "failed to fetch the R2/restic secrets from Bitwarden Secrets Manager"
      exit 1
    }
  fi
  [[ -s "$SECRETS_DIR/r2-access-key-id" ]] && GITLAB_CE_RESTIC_AWS_ACCESS_KEY_ID=$(tr -d '[:space:]' < "$SECRETS_DIR/r2-access-key-id")
  [[ -s "$SECRETS_DIR/r2-secret-access-key" ]] && GITLAB_CE_RESTIC_AWS_SECRET_ACCESS_KEY=$(tr -d '[:space:]' < "$SECRETS_DIR/r2-secret-access-key")
  [[ -s "$SECRETS_DIR/gitlab-ce-restic-password" ]] && GITLAB_CE_RESTIC_PASSWORD=$(cat "$SECRETS_DIR/gitlab-ce-restic-password")
  export GITLAB_CE_RESTIC_AWS_ACCESS_KEY_ID GITLAB_CE_RESTIC_AWS_SECRET_ACCESS_KEY GITLAB_CE_RESTIC_PASSWORD
fi

# Prompt the user on /dev/tty so prompts remain visible even when stdout and
# stderr are being logged to a file. Fall back to stdin/stdout if no tty.
# If the target variable is already non-empty (e.g. from --config), skip the prompt.
prompt_input() {
  local var_name="$1"
  local message="$2"
  local secret="${3:-false}"
  local current
  current="${!var_name:-}"
  if [[ -n "$current" ]]; then
    return 0
  fi
  local out_target="/dev/tty"
  local in_source="/dev/tty"
  if [[ ! -t 1 ]] || [[ ! -c "$out_target" ]] || ! printf '' > "$out_target" 2>/dev/null; then
    out_target="/dev/stderr"
    in_source="/dev/stdin"
  fi
  printf '%s' "$message" > "$out_target"
  if [[ "$secret" == "true" ]]; then
    IFS= read -rs "$var_name" < "$in_source"
    printf '\n' > "$out_target"
  else
    IFS= read -r "$var_name" < "$in_source"
  fi
}

bootstrap_ssh() {
  ssh -F "$SSH_CONFIG" bootstrap "$@"
}

bootstrap_rsync() {
  rsync -az -e "ssh -F ${SSH_CONFIG}" "$@"
}

# ---------------------------------------------------------------------------
# Branch detection
# ---------------------------------------------------------------------------
DEPLOY_BRANCH="${DEPLOY_BRANCH:-$(cd "$REPO_ROOT" && git branch --show-current 2>/dev/null || echo main)}"
log_info "Deploy branch: ${DEPLOY_BRANCH}"

# ---------------------------------------------------------------------------
# Cloudflare API helpers
# ---------------------------------------------------------------------------
CF_API_BASE="https://api.cloudflare.com/client/v4"

# The Cloudflare API occasionally returns transient 5xx/524 errors (and
# transient spurious permission errors) during platform instability. Retry
# idempotent-safe reads and upserts instead of aborting the whole deploy.
cf_retry() {
  local attempt out
  for attempt in 1 2 3 4 5; do
    if out=$("$@" 2>&1); then
      printf '%s' "$out"
      return 0
    fi
    log_info "Cloudflare API attempt ${attempt}/5 failed, retrying in 20s..."
    sleep 20
  done
  printf '%s' "$out"
  return 1
}

cf_get() {
  local path="$1"
  cf_retry curl -fsS -H "Authorization: Bearer ${CF_API_TOKEN}" -H "Content-Type: application/json" "${CF_API_BASE}${path}"
}

cf_post() {
  local path="$1"
  local body="$2"
  cf_retry curl -fsS -H "Authorization: Bearer ${CF_API_TOKEN}" -H "Content-Type: application/json" -X POST "${CF_API_BASE}${path}" -d "$body"
}

cf_put() {
  local path="$1"
  local body="$2"
  cf_retry curl -fsS -H "Authorization: Bearer ${CF_API_TOKEN}" -H "Content-Type: application/json" -X PUT "${CF_API_BASE}${path}" -d "$body"
}

cf_patch() {
  local path="$1"
  local body="$2"
  cf_retry curl -fsS -H "Authorization: Bearer ${CF_API_TOKEN}" -H "Content-Type: application/json" -X PATCH "${CF_API_BASE}${path}" -d "$body"
}

get_account_id() {
  cf_get "/accounts" | jq -r '.result[0].id'
}

get_zone_id() {
  local domain="$1"
  cf_get "/zones?name=${domain}" | jq -r '.result[0].id'
}

get_or_create_tunnel() {
  local account_id="$1"
  local tunnel_name="$2"
  local tunnel_id=""

  # Try to find an existing tunnel by name.
  local list_resp
  list_resp=$(curl -sS \
    -H "Authorization: Bearer ${CF_API_TOKEN}" \
    -H "Content-Type: application/json" \
    "${CF_API_BASE}/accounts/${account_id}/cfd_tunnel?name=${tunnel_name}" 2>&1 || true)
  if echo "$list_resp" | jq -e '.success' >/dev/null 2>&1; then
    tunnel_id=$(echo "$list_resp" | jq -r '.result[0].id // empty')
  else
    log_warn "Could not list existing Cloudflare tunnels: ${list_resp}"
  fi

  # Create the tunnel if it does not exist.
  if [[ -z "$tunnel_id" || "$tunnel_id" == "null" ]]; then
    local create_resp
    create_resp=$(curl -sS \
      -H "Authorization: Bearer ${CF_API_TOKEN}" \
      -H "Content-Type: application/json" \
      -X POST "${CF_API_BASE}/accounts/${account_id}/cfd_tunnel" \
      -d "{\"name\":\"${tunnel_name}\",\"config_src\":\"cloudflare\"}" 2>&1 || true)
    if ! echo "$create_resp" | jq -e '.success' >/dev/null 2>&1; then
      log_error "Failed to create Cloudflare tunnel"
      log_error "Response: ${create_resp}"
      log_error "Your API token needs 'Cloudflare Tunnel:Edit' at account level."
      exit 1
    fi
    tunnel_id=$(echo "$create_resp" | jq -r '.result.id // empty')
  fi

  if [[ -z "$tunnel_id" || "$tunnel_id" == "null" ]]; then
    log_error "Could not determine Cloudflare tunnel ID"
    exit 1
  fi

  # The create response no longer includes the token; fetch it separately.
  # This endpoint has repeatedly hung for 120s+ during Cloudflare API
  # instability while every other endpoint stayed healthy, so fall back to
  # the locally cached token (saved on every successful run; tunnel tokens do
  # not rotate) instead of aborting the whole deploy.
  local tunnel_token=""
  local token_resp
  token_resp=$(curl -sS --max-time 45 \
    -H "Authorization: Bearer ${CF_API_TOKEN}" \
    -H "Content-Type: application/json" \
    "${CF_API_BASE}/accounts/${account_id}/cfd_tunnel/${tunnel_id}/token" 2>&1 || true)
  if echo "$token_resp" | jq -e '.success' >/dev/null 2>&1; then
    tunnel_token=$(echo "$token_resp" | jq -r '.result // empty')
  elif [[ -s "$SECRETS_DIR/cf-tunnel-token" ]]; then
    tunnel_token=$(tr -d '[:space:]' < "$SECRETS_DIR/cf-tunnel-token")
    log_warn "Tunnel token endpoint unavailable — using cached tunnel token"
  else
    log_error "Failed to retrieve Cloudflare tunnel token and no cached token exists"
    log_error "Response: ${token_resp}"
    log_error "Your API token needs 'Cloudflare Tunnel:Edit' or 'Cloudflare One Connector: cloudflared Write' at account level."
    exit 1
  fi

  jq -n --arg id "$tunnel_id" --arg token "$tunnel_token" '{result:{id:$id,token:$token}}'
}

upsert_dns_cname() {
  local zone_id="$1"
  local name="$2"
  local target="$3"
  local existing_id
  existing_id=$(cf_get "/zones/${zone_id}/dns_records?name=${name}" | jq -r '.result[0].id // empty')
  local payload
  payload=$(jq -n --arg name "$name" --arg target "$target" '{type:"CNAME",name:$name,content:$target,ttl:1,proxied:true}')
  if [[ -n "$existing_id" ]]; then
    cf_patch "/zones/${zone_id}/dns_records/${existing_id}" "$payload" >/dev/null
    log_info "Updated DNS record: ${name}"
  else
    cf_post "/zones/${zone_id}/dns_records" "$payload" >/dev/null
    log_info "Created DNS record: ${name}"
  fi
}

# Destroy all project VMs so a fresh deploy can reuse IPs and VM IDs.
# Explicitly excluded:
#   100  media LXC (persistent data)
# The GitLab Runner (115) IS destroyed and re-provisioned by deploy-from-
# bootstrap.sh on every deploy — the registration token is reused from the
# secrets backend, so the new runner registers immediately. Note: the old
# runner entry stays stale in the GitLab runner list (pointing at the
# destroyed VM); remove it manually in the GitLab UI after a redeploy.
destroy_existing_vms() {
  local node="$1"
  local bastion_key="$2"
  local pm_host="$3"
  local vm_ids=(101 102 103 104 105 106 107 108 109 110 111 112 113 114 115 116 117 150 199)

  log_info "Stopping and destroying existing project VMs (excluding media LXC 100)..."
  # Space-separated on purpose: the remote shell word-splits this list. The old
  # comma-joined version made the remote loop treat "101,102,..." as a single
  # (invalid) VMID, so the destroy silently did nothing and stale VMs broke the
  # next deploy with old SSH keys.
  local ids_str
  ids_str="${vm_ids[*]}"

  # Stop each VM and WAIT until it is actually stopped (qm stop is async; a
  # fixed short sleep lets qm destroy fail with "volume deactivation failed"
  # on slow guests, and the old version silently swallowed those errors which
  # left the old VMs running and broke the fresh deploy with stale SSH keys).
  local remote_script
  remote_script=$(cat <<REMOTEEOF
set -u
failed=""
for vmid in ${ids_str}; do
  qm status "\$vmid" 2>/dev/null | grep -q running || continue
  qm stop "\$vmid" >/dev/null 2>&1 || true
  for i in \$(seq 1 30); do
    qm status "\$vmid" 2>/dev/null | grep -q stopped && break
    sleep 2
  done
done
for vmid in ${ids_str}; do
  # Skip VMIDs that no longer exist (already destroyed / never created).
  qm status "\$vmid" 2>/dev/null | grep -qE "running|stopped" || continue
  qm status "\$vmid" 2>/dev/null | grep -q stopped || { failed="\$failed \$vmid(stop)"; continue; }
  ok=0
  for attempt in 1 2 3; do
    if qm destroy "\$vmid" --destroy-unreferenced-disks 1 --purge >/dev/null 2>&1; then ok=1; break; fi
    sleep 3
  done
  [ "\$ok" = "1" ] || failed="\$failed \$vmid(destroy)"
done
if [ -n "\$failed" ]; then
  echo "FAILED:\$failed" >&2
  exit 1
fi
REMOTEEOF
)
  if ! ssh -o BatchMode=yes \
         -o StrictHostKeyChecking=accept-new \
         -o UserKnownHostsFile=/dev/null \
         -o IdentitiesOnly=yes \
         -i "$bastion_key" -i "${bastion_key}.pub" \
         "root@${pm_host}" \
         "$remote_script"; then
    log_error "Failed to destroy existing VMs on ${pm_host} (see FAILED list above)"
    exit 1
  fi
  log_info "Existing project VMs destroyed"
}

# Internal service IPs (must match workspace terraform.tfvars)
# Compact plan:
#   100  media LXC (existing, not managed here)
#   101  OpenBao
#   102  Keycloak
#   103  Traefik
#   104  (free; was legacy VPN)
#   105  PostgreSQL HA
#   106-108  Redis Cluster
#   109  Monitoring
#   110  Step-CA
#   111  PowerDNS
#   112  WireGuard
#   113  ArgoCD
#   114  Ceph RGW
#   150  Orchestrator
ORCHESTRATOR_IP="192.168.100.150"
KEYCLOAK_IP="192.168.100.102"
TRAEFIK_IP="192.168.100.103"
EDGE_IP="192.168.100.104"
WIREGUARD_IP="192.168.100.112"
MONITORING_IP="192.168.100.109"
ARGOCD_IP="192.168.100.113"
CEPH_RGW_IP="192.168.100.114"
GITLAB_CE_IP="192.168.100.116"
OPENBAO_IP="192.168.100.101"

configure_tunnel_routes() {
  local account_id="$1"
  local tunnel_id="$2"
  local domain="$3"
  local payload
  payload=$(jq -n \
    --arg orch "orchestrator.${domain}" \
    --arg auth "auth.${domain}" \
    --arg argocd "argocd.${domain}" \
    --arg rgw "rgw.${domain}" \
    --arg grafana "grafana.${domain}" \
    --arg traefik "traefik.${domain}" \
    --arg openbao "openbao.${domain}" \
    --arg vpn "vpn.${domain}" \
    --arg gitlab "gitlab.${domain}" \
    --arg orch_service "http://${ORCHESTRATOR_IP}:8082" \
    --arg auth_service "http://${KEYCLOAK_IP}:8080" \
    --arg argocd_service "http://${ARGOCD_IP}:30080" \
    --arg rgw_service "http://${CEPH_RGW_IP}:8080" \
    --arg grafana_service "http://${MONITORING_IP}:3000" \
    --arg traefik_service "https://${TRAEFIK_IP}:443" \
    --arg openbao_service "https://${OPENBAO_IP}:8200" \
    --arg vpn_service "http://${WIREGUARD_IP}:8080" \
    --arg gitlab_service "http://${GITLAB_CE_IP}:8080" \
    '{
      config: {
        ingress: [
          {hostname: $orch, service: $orch_service},
          {hostname: $auth, service: $auth_service},
          {hostname: $argocd, service: $argocd_service},
          {hostname: $rgw, service: $rgw_service},
          {hostname: $grafana, service: $grafana_service},
          {hostname: $traefik, service: $traefik_service, originRequest: {noTLSVerify: true}},
          {hostname: $openbao, service: $openbao_service, originRequest: {noTLSVerify: true}},
          {hostname: $vpn, service: $vpn_service},
          {hostname: $gitlab, service: $gitlab_service},
          {service: "http_status:404"}
        ]
      }
    }')
  cf_put "/accounts/${account_id}/cfd_tunnel/${tunnel_id}/configurations" "$payload" >/dev/null
}

# ---------------------------------------------------------------------------
# Detect terraform/tofu
# ---------------------------------------------------------------------------
TERRAFORM_BIN="$(command -v terraform 2>/dev/null || command -v tofu 2>/dev/null || echo "")"
if [[ -z "$TERRAFORM_BIN" ]]; then
  log_error "Neither terraform nor tofu found in PATH"
  exit 1
fi

# ---------------------------------------------------------------------------
# Prompt for configuration and secrets
# ---------------------------------------------------------------------------
mkdir -p "$SECRETS_DIR"
chmod 700 "$SECRETS_DIR"

log_info "Please enter the required configuration. Secrets are not printed."

prompt_input DOMAIN "Base domain [armands.dev]: "
if [[ -z "$DOMAIN" ]]; then
  DOMAIN="armands.dev"
fi

prompt_input TUNNEL_NAME "Cloudflare Tunnel name [homelab]: "
if [[ -z "$TUNNEL_NAME" ]]; then
  TUNNEL_NAME="homelab"
fi

CF_API_TOKEN_PROMPT="Cloudflare API Token (must have Account: Access: Apps and Policies Write, Account: Cloudflare Tunnel:Edit or Cloudflare One Connector: cloudflared Write, Zone: DNS:Edit, Zone: Zone:Edit): "
prompt_input CF_API_TOKEN "$CF_API_TOKEN_PROMPT" true
if [[ -z "$CF_API_TOKEN" ]]; then
  log_error "Cloudflare API token is required"
  exit 1
fi

prompt_input CF_ACCESS_EMAIL "Cloudflare Access allowed email [you@example.com]: "
if [[ -z "$CF_ACCESS_EMAIL" ]]; then
  log_error "Cloudflare Access allowed email is required"
  exit 1
fi

prompt_input PM_API_TOKEN_ID "Proxmox API Token ID [deploy@pve!TerraformDeploy]: "
if [[ -z "$PM_API_TOKEN_ID" ]]; then
  PM_API_TOKEN_ID="deploy@pve!TerraformDeploy"
fi

prompt_input PM_API_TOKEN_SECRET "Proxmox API Token Secret: " true
if [[ -z "$PM_API_TOKEN_SECRET" ]]; then
  log_error "Proxmox token secret is required"
  exit 1
fi

prompt_input PM_API_URL "Proxmox API URL [https://192.168.1.156:8006/api2/json]: "
if [[ -z "$PM_API_URL" ]]; then
  PM_API_URL="https://192.168.1.156:8006/api2/json"
fi

prompt_input PM_NODE "Proxmox node name [tir]: "
if [[ -z "$PM_NODE" ]]; then
  PM_NODE="tir"
fi

list_storage_pools() {
  curl -fsSk \
    -H "Authorization: PVEAPIToken=${PM_API_TOKEN_ID}=${PM_API_TOKEN_SECRET}" \
    "${PM_API_URL}/nodes/${PM_NODE}/storage" 2>/dev/null | \
    jq -r '.data[] | select(.content | contains("images")) | .storage' || true
}

if [[ -z "${STORAGE_POOL:-}" ]]; then
  STORAGE_POOLS=()
  mapfile -t STORAGE_POOLS < <(list_storage_pools)

  if [[ ${#STORAGE_POOLS[@]} -gt 0 ]]; then
    echo "Available Proxmox storage pools for VM disks:"
    for i in "${!STORAGE_POOLS[@]}"; do
      echo "  $((i+1)). ${STORAGE_POOLS[$i]}"
    done
    prompt_input STORAGE_SELECTION "Select storage pool by number (or type a name) [1]: "
    if [[ -z "$STORAGE_SELECTION" ]]; then
      STORAGE_SELECTION="1"
    fi
    if [[ "$STORAGE_SELECTION" =~ ^[0-9]+$ && "$STORAGE_SELECTION" -ge 1 && "$STORAGE_SELECTION" -le ${#STORAGE_POOLS[@]} ]]; then
      STORAGE_POOL="${STORAGE_POOLS[$((STORAGE_SELECTION-1))]}"
    else
      STORAGE_POOL="$STORAGE_SELECTION"
    fi
  else
    log_warn "Could not list storage pools from Proxmox; falling back to manual input"
    prompt_input STORAGE_POOL "Proxmox storage pool for VM disks [local-lvm]: "
    if [[ -z "$STORAGE_POOL" ]]; then
      STORAGE_POOL="local-lvm"
    fi
  fi
fi

if [[ -z "${FILE_STORAGE_POOL:-}" ]]; then
  prompt_input FILE_STORAGE_POOL "Proxmox file storage pool for cloud-init snippets [local]: "
  if [[ -z "$FILE_STORAGE_POOL" ]]; then
    FILE_STORAGE_POOL="local"
  fi
fi

log_info "Using Proxmox node '${PM_NODE}' with storage pool '${STORAGE_POOL}' (file storage: '${FILE_STORAGE_POOL}')"

# ---------------------------------------------------------------------------
# Secrets backend selection
# ---------------------------------------------------------------------------
log_info "Select the secrets backend for platform and service secrets."
echo "  1. openbao   (self-hosted, full feature parity - default)"
echo "  2. infisical (cloud or self-hosted; supports agent + dynamic DB secrets)"
echo "  3. bitwarden (cloud; service secrets only, no agent/dynamic DB)"
prompt_input SECRETS_BACKEND "Secrets backend [openbao]: "
if [[ -z "$SECRETS_BACKEND" ]]; then
  SECRETS_BACKEND="openbao"
fi
SECRETS_BACKEND=$(echo "$SECRETS_BACKEND" | tr '[:upper:]' '[:lower:]')
if [[ "$SECRETS_BACKEND" != "openbao" && "$SECRETS_BACKEND" != "infisical" && "$SECRETS_BACKEND" != "bitwarden" ]]; then
  log_error "Unsupported secrets backend: ${SECRETS_BACKEND}. Use openbao, infisical, or bitwarden."
  exit 1
fi

# Backend-specific configuration (secrets are written to /home/deploy/.env on bootstrap)
INFISICAL_API_URL="https://app.infisical.com"
INFISICAL_TOKEN=""
INFISICAL_PROJECT_ID=""
INFISICAL_ENVIRONMENT="prod"
INFISICAL_CA_CERT_PATH=""
INFISICAL_AGENT_CLIENT_ID=""
INFISICAL_AGENT_CLIENT_SECRET=""
BWS_API_URL="https://api.bitwarden.com"
BWS_ACCESS_TOKEN=""
BWS_ORGANIZATION_ID=""
BWS_PROJECT_ID=""

if [[ "$SECRETS_BACKEND" == "infisical" ]]; then
  prompt_input INFISICAL_API_URL "Infisical API URL [https://app.infisical.com]: "
  [[ -z "$INFISICAL_API_URL" ]] && INFISICAL_API_URL="https://app.infisical.com"
  prompt_input INFISICAL_TOKEN "Infisical API token (service token or identity token): " true
  if [[ -z "$INFISICAL_TOKEN" ]]; then
    log_error "Infisical API token is required"
    exit 1
  fi
  prompt_input INFISICAL_PROJECT_ID "Infisical project ID: "
  if [[ -z "$INFISICAL_PROJECT_ID" ]]; then
    log_error "Infisical project ID is required"
    exit 1
  fi
  prompt_input INFISICAL_ENVIRONMENT "Infisical environment slug [prod]: "
  [[ -z "$INFISICAL_ENVIRONMENT" ]] && INFISICAL_ENVIRONMENT="prod"
  prompt_input INFISICAL_CA_CERT_PATH "Path to Infisical self-hosted CA certificate (optional): "
  prompt_input INFISICAL_AGENT_CLIENT_ID "Infisical Agent universal-auth client ID (optional, auto-created if empty): "
  prompt_input INFISICAL_AGENT_CLIENT_SECRET "Infisical Agent universal-auth client secret (optional): " true
elif [[ "$SECRETS_BACKEND" == "bitwarden" ]]; then
  prompt_input BWS_API_URL "Bitwarden API URL [https://api.bitwarden.com]: "
  [[ -z "$BWS_API_URL" ]] && BWS_API_URL="https://api.bitwarden.com"
  prompt_input BWS_ACCESS_TOKEN "Bitwarden Secrets Manager access token: " true
  if [[ -z "$BWS_ACCESS_TOKEN" ]]; then
    log_error "Bitwarden access token is required"
    exit 1
  fi
  prompt_input BWS_ORGANIZATION_ID "Bitwarden organization ID (optional): "
  prompt_input BWS_PROJECT_ID "Bitwarden project ID (optional): "
fi

log_info "Using secrets backend: ${SECRETS_BACKEND}"

prompt_input AUTO_CONFIGURE_ORCHESTRATOR "Auto-configure orchestrator via API after deploy? [0/1] [0]: "
if [[ -z "$AUTO_CONFIGURE_ORCHESTRATOR" ]]; then
  AUTO_CONFIGURE_ORCHESTRATOR="0"
fi

# ---------------------------------------------------------------------------
# Cloudflare tunnel and DNS setup
# ---------------------------------------------------------------------------
log_info "Configuring Cloudflare tunnel and DNS for ${DOMAIN}..."

CF_ZONE_ID=$(get_zone_id "$DOMAIN")
if [[ -z "$CF_ZONE_ID" || "$CF_ZONE_ID" == "null" ]]; then
  log_error "Could not find Cloudflare zone for ${DOMAIN}"
  exit 1
fi

CF_ACCOUNT_ID=$(cf_get "/zones/${CF_ZONE_ID}" | jq -r '.result.account.id // empty')
if [[ -z "$CF_ACCOUNT_ID" || "$CF_ACCOUNT_ID" == "null" ]]; then
  log_error "Could not determine Cloudflare account ID from zone ${DOMAIN}"
  exit 1
fi

# Verify Cloudflare Access permissions early.
check_cf_access_permissions() {
  local account_id="$1"
  local resp
  resp=$(curl -sS \
    -H "Authorization: Bearer ${CF_API_TOKEN}" \
    -H "Content-Type: application/json" \
    "${CF_API_BASE}/accounts/${account_id}/access/apps" 2>&1 || true)
  if ! echo "$resp" | jq -e '.success' >/dev/null 2>&1; then
    log_error "Cloudflare Access API permission check failed."
    log_error "Response: ${resp}"
    log_error ""
    log_error "Your API token needs the 'Access: Apps and Policies Write' permission at ACCOUNT level."
    log_error "Zone-level Access permissions are not sufficient."
    log_error ""
    log_error "Alternatively, create these Access applications manually in Zero Trust > Access > Applications:"
    log_error "  - orchestrator.${DOMAIN}  (allow your email)"
    log_error "  - auth.${DOMAIN}          (allow your email)"
    exit 1
  fi
}
check_cf_access_permissions "$CF_ACCOUNT_ID"

check_cf_tunnel_permissions() {
  local account_id="$1"
  local resp
  resp=$(curl -sS \
    -H "Authorization: Bearer ${CF_API_TOKEN}" \
    -H "Content-Type: application/json" \
    "${CF_API_BASE}/accounts/${account_id}/cfd_tunnel" 2>&1 || true)
  if ! echo "$resp" | jq -e '.success' >/dev/null 2>&1; then
    log_error "Cloudflare Tunnel API permission check failed."
    log_error "Response: ${resp}"
    log_error ""
    log_error "Your API token needs 'Cloudflare Tunnel:Edit' or 'Cloudflare One Connector: cloudflared Write' at ACCOUNT level."
    log_error "Zone-level Tunnel permissions are not sufficient."
    exit 1
  fi
}
# Gate a full destroy on the freshness of the GitLab CE offsite backup: the
# VM carries the only copy of the git server data between cycles, so we only
# destroy it when the restic snapshot is recent. Override with
# --destroy-force ONLY if you accept unrecoverable GitLab data loss.
check_gitlab_backup_freshness() {
  local max_age_hours=26
  if [[ -z "${GITLAB_CE_RESTIC_REPOSITORY:-}" ]]; then
    log_warn "gitlab-ce offsite backup is NOT configured — a full destroy makes the GitLab data unrecoverable."
    log_warn "Set gitlab_ce.restic_repository (+ credentials) in the deploy config, or re-run with --destroy-force."
    exit 1
  fi
  # The credentials come from BWS (fetched at chain start); if that fetch
  # silently produced nothing, the gitlab-ce restore would fail far down the
  # chain (observed 2026-10-03: empty values written to the bootstrap .env,
  # discovered only at the orchestrator phase). Fail early instead.
  if [[ -z "${GITLAB_CE_RESTIC_PASSWORD:-}" || -z "${GITLAB_CE_RESTIC_AWS_ACCESS_KEY_ID:-}" || -z "${GITLAB_CE_RESTIC_AWS_SECRET_ACCESS_KEY:-}" ]]; then
    log_error "gitlab-ce restic credentials are EMPTY (BWS fetch failed?) — refusing to destroy without a verifiable backup path."
    log_error "Re-run scripts/bws-secrets.sh fetch and check $SECRETS_DIR/r2-* and gitlab-ce-restic-password, then retry."
    exit 1
  fi
  if ! command -v restic >/dev/null 2>&1; then
    log_error "restic is not installed on this workstation — cannot verify the gitlab-ce backup freshness."
    log_error "Install restic, or re-run with --destroy-force if you accept the data-loss risk."
    exit 1
  fi
  local latest_ts
  latest_ts=$(RESTIC_PASSWORD="${GITLAB_CE_RESTIC_PASSWORD:-}" \
    AWS_ACCESS_KEY_ID="${GITLAB_CE_RESTIC_AWS_ACCESS_KEY_ID:-}" \
    AWS_SECRET_ACCESS_KEY="${GITLAB_CE_RESTIC_AWS_SECRET_ACCESS_KEY:-}" \
    restic -r "${GITLAB_CE_RESTIC_REPOSITORY}" snapshots --json 2>/dev/null | jq -r '[.[] | .time] | max // empty')
  if [[ -z "$latest_ts" ]]; then
    log_error "No restic snapshot found in ${GITLAB_CE_RESTIC_REPOSITORY} — refusing to destroy the GitLab data."
    log_error "Run a backup first (the VM cron runs nightly), or re-run with --destroy-force."
    exit 1
  fi
  local latest_epoch now_epoch age_hours
  latest_epoch=$(date -d "$latest_ts" +%s 2>/dev/null || echo 0)
  now_epoch=$(date +%s)
  age_hours=$(( (now_epoch - latest_epoch) / 3600 ))
  if (( age_hours > max_age_hours )); then
    log_error "The newest gitlab-ce backup is ${age_hours}h old (limit ${max_age_hours}h) — refusing to destroy."
    log_error "Trigger a fresh backup (sudo /opt/gitlab-ce/backup-gitlab.sh on the VM), or use --destroy-force."
    exit 1
  fi
  log_info "gitlab-ce offsite backup is ${age_hours}h old — within the ${max_age_hours}h destroy gate."
}

# --destroy runs BEFORE any Cloudflare API work: destroying VMs must never
# depend on the CF API (a transient 524/permission hiccup once aborted the
# destroy and left the stack half-deleted). Uses the agent-served bastion key
# (offer the .pub identity so no passphrase prompt is needed).
if [[ "$DESTROY_ONLY" == "true" ]]; then
  if [[ "${DESTROY_FORCE:-false}" != "true" ]]; then
    check_gitlab_backup_freshness
  else
    log_warn "--destroy-force: skipping the gitlab-ce backup freshness gate."
  fi
  EARLY_BASTION="${BASTION_KEY:-$HOME/.ssh/homeserver}"
  EARLY_PM_HOST="${PM_API_URL#https://}"
  EARLY_PM_HOST="${EARLY_PM_HOST%%:*}"
  EARLY_PM_HOST="${EARLY_PM_HOST%%/*}"
  destroy_existing_vms "$PM_NODE" "$EARLY_BASTION" "$EARLY_PM_HOST"
  log_info "Destroy complete. Exiting."
  exit 0
fi

check_cf_tunnel_permissions "$CF_ACCOUNT_ID"

TUNNEL_JSON=$(get_or_create_tunnel "$CF_ACCOUNT_ID" "$TUNNEL_NAME")
TUNNEL_ID=$(echo "$TUNNEL_JSON" | jq -r '.result.id')

CF_TUNNEL_TOKEN=$(echo "$TUNNEL_JSON" | jq -r '.result.token')
# Persist the token for future runs (see get_or_create_tunnel fallback).
if [[ -n "$CF_TUNNEL_TOKEN" && "$CF_TUNNEL_TOKEN" != "null" ]]; then
  printf '%s' "$CF_TUNNEL_TOKEN" > "$SECRETS_DIR/cf-tunnel-token"
  chmod 600 "$SECRETS_DIR/cf-tunnel-token"
fi

if [[ -z "$TUNNEL_ID" || "$TUNNEL_ID" == "null" || -z "$CF_TUNNEL_TOKEN" || "$CF_TUNNEL_TOKEN" == "null" ]]; then
  log_error "Failed to create or retrieve Cloudflare tunnel"
  log_error "Tunnel API response: ${TUNNEL_JSON:-<empty>}"
  log_error "Check that your API token has 'Cloudflare Tunnel:Edit' or 'Cloudflare One Connector: cloudflared Write' at account level."
  exit 1
fi

configure_tunnel_routes "$CF_ACCOUNT_ID" "$TUNNEL_ID" "$DOMAIN"
log_info "Cloudflare tunnel routes configured"

upsert_dns_cname "$CF_ZONE_ID" "orchestrator.${DOMAIN}" "${TUNNEL_ID}.cfargotunnel.com"
upsert_dns_cname "$CF_ZONE_ID" "auth.${DOMAIN}" "${TUNNEL_ID}.cfargotunnel.com"
upsert_dns_cname "$CF_ZONE_ID" "argocd.${DOMAIN}" "${TUNNEL_ID}.cfargotunnel.com"
upsert_dns_cname "$CF_ZONE_ID" "rgw.${DOMAIN}" "${TUNNEL_ID}.cfargotunnel.com"
upsert_dns_cname "$CF_ZONE_ID" "grafana.${DOMAIN}" "${TUNNEL_ID}.cfargotunnel.com"
upsert_dns_cname "$CF_ZONE_ID" "traefik.${DOMAIN}" "${TUNNEL_ID}.cfargotunnel.com"
upsert_dns_cname "$CF_ZONE_ID" "openbao.${DOMAIN}" "${TUNNEL_ID}.cfargotunnel.com"
upsert_dns_cname "$CF_ZONE_ID" "vpn.${DOMAIN}" "${TUNNEL_ID}.cfargotunnel.com"
upsert_dns_cname "$CF_ZONE_ID" "gitlab.${DOMAIN}" "${TUNNEL_ID}.cfargotunnel.com"

create_access_app() {
  local account_id="$1"
  local name="$2"
  local hostname="$3"
  local email="$4"
  local decision="${5:-allow}"
  # Optional path scope (e.g. "/admin*"): only protect that part of the site.
  # Used for the Keycloak hostname — the OIDC endpoints must stay publicly
  # reachable or server-side token verification breaks.
  local path_scope="${6:-}"
  local target="${hostname}${path_scope}"
  local payload
  if [[ "$decision" == "bypass" ]]; then
    payload=$(jq -n \
      --arg name "$name" \
      --arg hostname "$target" \
      '{
        type: "self_hosted",
        name: $name,
        domain: $hostname,
        destinations: [{type:"public", uri:$hostname}],
        session_duration: "24h",
        policies: [{
          name: "Bypass",
          decision: "bypass",
          include: [{everyone:{}}]
        }]
      }')
  else
    payload=$(jq -n \
      --arg name "$name" \
      --arg hostname "$target" \
      --arg email "$email" \
      '{
        type: "self_hosted",
        name: $name,
        domain: $hostname,
        destinations: [{type:"public", uri:$hostname}],
        session_duration: "24h",
        policies: [{
          name: "Allow admin",
          decision: "allow",
          include: [{email:{email:$email}}]
          # NOTE: do NOT add require: auth_method totp here. It demands an
          # Access-MFA enrolment on the very first login (chicken-and-egg) and
          # Cloudflare then silently never sends the one-time PIN email —
          # no code, no Access log entry, no error. The email code already
          # proves mailbox possession. Revisit Access MFA only after users
          # have enrolled a method.
        }]
      }')
  fi
  # Check if an Access app for this hostname already exists.
  local list_resp existing_id
  list_resp=$(curl -sS \
    -H "Authorization: Bearer ${CF_API_TOKEN}" \
    -H "Content-Type: application/json" \
    "${CF_API_BASE}/accounts/${account_id}/access/apps" 2>&1 || true)
  if echo "$list_resp" | jq -e '.success' >/dev/null 2>&1; then
    existing_id=$(echo "$list_resp" | jq -r --arg hostname "$target" '.result[] | select(.domain == $hostname) | .id' | head -n1)
    if [[ -n "$existing_id" && "$existing_id" != "null" ]]; then
      log_info "Cloudflare Access app already exists: ${hostname}"
      return
    fi
  fi

  local resp
  resp=$(curl -sS \
    -H "Authorization: Bearer ${CF_API_TOKEN}" \
    -H "Content-Type: application/json" \
    -X POST "${CF_API_BASE}/accounts/${account_id}/access/apps" \
    -d "$payload" 2>&1 || true)
  if ! echo "$resp" | jq -e '.success' >/dev/null 2>&1; then
    log_error "Failed to create Cloudflare Access app: ${hostname}"
    log_error "Response: ${resp}"
    log_error "Check that your API token has 'Access: Apps and Policies Write' at account level."
    exit 1
  fi
  log_info "Created Cloudflare Access app: ${hostname} (${decision})"
}

log_info "Creating Cloudflare Access applications..."
create_access_app "$CF_ACCOUNT_ID" "Homelab Orchestrator" "orchestrator.${DOMAIN}" "$CF_ACCESS_EMAIL"
create_access_app "$CF_ACCOUNT_ID" "Homelab Auth" "auth.${DOMAIN}" "$CF_ACCESS_EMAIL" allow "/admin*"
create_access_app "$CF_ACCOUNT_ID" "Homelab ArgoCD" "argocd.${DOMAIN}" "$CF_ACCESS_EMAIL"
create_access_app "$CF_ACCOUNT_ID" "Homelab RGW" "rgw.${DOMAIN}" "$CF_ACCESS_EMAIL"
create_access_app "$CF_ACCOUNT_ID" "Homelab Grafana" "grafana.${DOMAIN}" "$CF_ACCESS_EMAIL"
create_access_app "$CF_ACCOUNT_ID" "Homelab Traefik" "traefik.${DOMAIN}" "$CF_ACCESS_EMAIL"
create_access_app "$CF_ACCOUNT_ID" "Homelab OpenBao" "openbao.${DOMAIN}" "$CF_ACCESS_EMAIL"
create_access_app "$CF_ACCOUNT_ID" "Homelab GitLab" "gitlab.${DOMAIN}" "$CF_ACCESS_EMAIL"

# Generate VPN secrets
VPN_WSTUNNEL_PREFIX="${VPN_WSTUNNEL_PREFIX:-$(openssl rand -hex 32)}"
VPN_WG_EASY_UI_PASSWORD="${VPN_WG_EASY_UI_PASSWORD:-$(openssl rand -base64 24)}"
printf '%s' "$VPN_WSTUNNEL_PREFIX" > "$SECRETS_DIR/vpn_wstunnel_prefix.txt"
printf '%s' "$VPN_WG_EASY_UI_PASSWORD" > "$SECRETS_DIR/vpn_wg_easy_ui_password.txt"

# Persist tunnel token for the deploy
printf '%s' "$CF_TUNNEL_TOKEN" > "$SECRETS_DIR/cf_tunnel_token.txt"
printf '%s' "$PM_API_TOKEN_ID" > "$SECRETS_DIR/proxmox_token_id.txt"
printf '%s' "$PM_API_TOKEN_SECRET" > "$SECRETS_DIR/proxmox_token_secret.txt"
chmod 600 "$SECRETS_DIR"/*.txt

# ---------------------------------------------------------------------------
# SSH keys
# ---------------------------------------------------------------------------
SSH_PRIVATE_KEY="${SSH_PRIVATE_KEY:-$HOME/.ssh/terraform-deploy}"
SSH_PUBLIC_KEY="${SSH_PUBLIC_KEY:-$HOME/.ssh/terraform-deploy.pub}"
BASTION_KEY="${BASTION_KEY:-$HOME/.ssh/homeserver}"

if [[ ! -f "$SSH_PRIVATE_KEY" ]]; then
  log_error "SSH private key not found: ${SSH_PRIVATE_KEY}"
  exit 1
fi
if [[ ! -f "$SSH_PUBLIC_KEY" ]]; then
  log_error "SSH public key not found: ${SSH_PUBLIC_KEY}"
  exit 1
fi
if [[ ! -f "$BASTION_KEY" ]]; then
  log_error "Bastion SSH key not found: ${BASTION_KEY}"
  exit 1
fi

# ---------------------------------------------------------------------------
# Temporary unencrypted deploy key
# ---------------------------------------------------------------------------
# Terraform's file provisioner and the bootstrap scripts need a private key
# that is not passphrase-protected. Generate a throw-away key pair for this
# deploy, authorize it alongside the user's normal key, and delete it at the
# end. The user's original key stays untouched.
ORIGINAL_SSH_PRIVATE_KEY="$SSH_PRIVATE_KEY"
ORIGINAL_SSH_PUBLIC_KEY="$SSH_PUBLIC_KEY"
DEPLOY_KEY_PREFIX="$SECRETS_DIR/homelab-deploy"

log_info "Generating a temporary unencrypted deploy key pair..."
# Regenerate ONLY when absent: a re-run after a failed bootstrap apply keeps
# the existing VM, whose authorized_keys carries the previous run's temp pub.
# Re-keying here made the workspace provisioner's private key disagree with
# the VM and every retry died with 'SSH authentication failed' (2026-09-27).
if [[ ! -f "${DEPLOY_KEY_PREFIX}" ]]; then
  rm -f "${DEPLOY_KEY_PREFIX}" "${DEPLOY_KEY_PREFIX}.pub"
  ssh-keygen -t ed25519 -N "" -C "homelab-deploy-temp" -f "$DEPLOY_KEY_PREFIX" >/dev/null
  chmod 600 "${DEPLOY_KEY_PREFIX}"
else
  log_info "Reusing the existing temporary deploy key (re-run within the same cycle)"
fi

PUBLIC_KEYS_JSON=$(
  jq -n \
    --arg generated "$(tr -d '\n' < "${DEPLOY_KEY_PREFIX}.pub")" \
    --arg original "$(tr -d '\n' < "$ORIGINAL_SSH_PUBLIC_KEY")" \
    '[$generated, $original]'
)
printf '%s' "$PUBLIC_KEYS_JSON" > "$SECRETS_DIR/ssh_public_keys.json"

# Terraform/tfvars precedence is higher than TF_VAR_* env vars, so use a
# -var-file to force the generated public key onto the bootstrap/workspace VMs.
cat > "$SECRETS_DIR/ssh_public_keys.tfvars" <<EOF
ssh_public_keys = ${PUBLIC_KEYS_JSON}
EOF

SSH_PRIVATE_KEY="$DEPLOY_KEY_PREFIX"
SSH_PUBLIC_KEY="${DEPLOY_KEY_PREFIX}.pub"

# ---------------------------------------------------------------------------
# SSH agent for Terraform provider and GitHub clone
# ---------------------------------------------------------------------------
# Reuse the user's existing SSH agent when it already holds the bastion and
# repository keys — then no passphrase prompts appear at all. Otherwise start
# a dedicated agent and load the keys (passphrase prompts happen here).
key_in_agent() {
  local key_file="$1"
  [[ -n "${SSH_AUTH_SOCK:-}" && -f "${key_file}.pub" ]] || return 1
  ssh-add -L 2>/dev/null | grep -qF "$(awk '{print $1" "$2}' "${key_file}.pub")"
}

REUSE_SSH_AGENT=0
if [[ -n "${REPO_KEY:-}" ]] && key_in_agent "$BASTION_KEY" && key_in_agent "$REPO_KEY"; then
  REUSE_SSH_AGENT=1
  log_info "Reusing existing SSH agent (bastion and repository keys already loaded) — no passphrase prompts."
fi

if [[ "$REUSE_SSH_AGENT" != "1" ]]; then
  log_info "Starting a dedicated SSH agent for this deploy..."
  # A dedicated agent avoids Proxmox auth issues caused by too many keys in an
  # existing agent (MaxAuthTries). It also keeps the forwarded agent clean.
  eval "$(ssh-agent -s)" >/dev/null
  if ! ssh-add "$BASTION_KEY" >/dev/null; then
    log_error "Failed to add bastion key to SSH agent: ${BASTION_KEY}"
    log_error "If the key is passphrase-protected, enter the passphrase when prompted."
    exit 1
  fi
  ssh-add "$SSH_PRIVATE_KEY" >/dev/null
fi

# ---------------------------------------------------------------------------
# Temporary unencrypted bastion key
# ---------------------------------------------------------------------------
# The Proxmox jump host key is also passphrase-protected, and Terraform's
# SSH communicator cannot use agent-forwarding for the bastion. Generate a
# throw-away key pair, add its public key to root@Proxmox using the original
# agent-loaded key, then use the temporary private key for the rest of the
# deploy. The original bastion key is never modified.
PM_HOST="${PM_API_URL#https://}"
PM_HOST="${PM_HOST%%:*}"
PM_HOST="${PM_HOST%%/*}"
ORIGINAL_BASTION_KEY="$BASTION_KEY"

# (The --destroy early-exit lives in the Cloudflare section above.)

BASTION_KEY_PREFIX="$SECRETS_DIR/homelab-bastion"

log_info "Generating a temporary unencrypted bastion key pair..."
rm -f "${BASTION_KEY_PREFIX}" "${BASTION_KEY_PREFIX}.pub"
ssh-keygen -t ed25519 -N "" -C "homelab-bastion-temp" -f "$BASTION_KEY_PREFIX" >/dev/null
chmod 600 "${BASTION_KEY_PREFIX}"

log_info "Adding temporary bastion key to Proxmox root authorized_keys..."
# Offer only the bastion key (the .pub variant lets ssh use the agent copy of
# an encrypted key without prompting; the private file is the fallback).
if ! ssh -o BatchMode=yes \
          -o StrictHostKeyChecking=accept-new \
          -o UserKnownHostsFile=/dev/null \
          -o IdentitiesOnly=yes \
          -i "$BASTION_KEY" -i "${BASTION_KEY}.pub" \
          "root@${PM_HOST}" \
          "mkdir -p /root/.ssh && chmod 700 /root/.ssh && cat >> /root/.ssh/authorized_keys" \
          < "${BASTION_KEY_PREFIX}.pub"; then
  log_error "Failed to add temporary bastion key to Proxmox (${PM_HOST})."
  log_error "Make sure the original bastion key (${ORIGINAL_BASTION_KEY}) is loaded in ssh-agent."
  exit 1
fi

BASTION_KEY="$BASTION_KEY_PREFIX"

# Clone source: the repo is mirrored to GitHub and GitLab. Pick whichever
# account has your SSH key registered.
prompt_input CLONE_SOURCE "Clone repositories from github or gitlab? [github]: "
if [[ -z "$CLONE_SOURCE" ]]; then
  CLONE_SOURCE="github"
fi
CLONE_SOURCE=$(echo "$CLONE_SOURCE" | tr '[:upper:]' '[:lower:]')

if [[ "$CLONE_SOURCE" == "github" ]]; then
  GIT_HOST="github.com"
  ORCH_URL="git@github.com:bozsikarmand/homelab-orchestrator.git"
  CORE_URL="git@github.com:bozsikarmand/homelab-core.git"
elif [[ "$CLONE_SOURCE" == "gitlab" ]]; then
  GIT_HOST="gitlab.com"
  ORCH_URL="git@gitlab.com:homelab3964716/homelab-orchestrator.git"
  CORE_URL="git@gitlab.com:homelab3964716/homelab-core.git"
else
  log_error "Unknown clone source: ${CLONE_SOURCE}. Use 'github' or 'gitlab'."
  exit 1
fi

# The chosen Git host clone also needs an SSH key. If the key is
# passphrase-protected, ssh-add will prompt for it now.
prompt_input REPO_KEY "SSH private key path for ${CLONE_SOURCE} [~/.ssh/id_ed25519]: "
if [[ -z "$REPO_KEY" ]]; then
  REPO_KEY="$HOME/.ssh/id_ed25519"
fi
if [[ ! -f "$REPO_KEY" ]]; then
  log_error "SSH private key not found: ${REPO_KEY}"
  log_error "Make sure the key is registered for ${CLONE_SOURCE}."
  exit 1
fi
# Already loaded in the agent when reusing it (checked above).
if [[ "$REUSE_SSH_AGENT" != "1" ]] && ! ssh-add "$REPO_KEY" >/dev/null; then
  log_error "Failed to add SSH key to agent: ${REPO_KEY}"
  exit 1
fi

log_info "Verifying ${CLONE_SOURCE} SSH access..."
if ! ssh -o IdentitiesOnly=yes -i "$REPO_KEY" -T "git@${GIT_HOST}" >/dev/null 2>&1; then
  log_error "Cannot authenticate to ${CLONE_SOURCE} with the provided key."
  log_error "Check that ${REPO_KEY} is registered in your ${CLONE_SOURCE} account and has repo access."
  exit 1
fi
log_info "${CLONE_SOURCE} SSH access OK"

# ---------------------------------------------------------------------------
# Prepare bootstrap workspace
# ---------------------------------------------------------------------------
log_info "Preparing bootstrap workspace..."
cat > "$BOOTSTRAP_DIR/.env.bootstrap" <<EOF
export PM_API_URL="${PM_API_URL}"
export PM_API_TOKEN_ID="${PM_API_TOKEN_ID}"
export PM_API_TOKEN_SECRET="${PM_API_TOKEN_SECRET}"

export TF_VAR_proxmox_api_url="${PM_API_URL}"
export TF_VAR_proxmox_api_token_id="${PM_API_TOKEN_ID}"
export TF_VAR_proxmox_api_token_secret="${PM_API_TOKEN_SECRET}"
export TF_VAR_proxmox_node="${PM_NODE}"
export TF_VAR_storage_pool="${STORAGE_POOL}"
export TF_VAR_file_storage_pool="${FILE_STORAGE_POOL}"

export TF_VAR_cloudflare_tunnel_token="${CF_TUNNEL_TOKEN}"

export TF_VAR_ssh_private_key_path="/home/deploy/.ssh/id_rsa"
export TF_VAR_ssh_public_key_path="/home/deploy/.ssh/id_rsa.pub"
export TF_VAR_ssh_public_keys='${PUBLIC_KEYS_JSON}'
EOF
chmod 600 "$BOOTSTRAP_DIR/.env.bootstrap"

export PM_API_URL
export PM_API_TOKEN_ID
export PM_API_TOKEN_SECRET
export TF_VAR_proxmox_api_url="$PM_API_URL"
export TF_VAR_proxmox_api_token_id="$PM_API_TOKEN_ID"
export TF_VAR_proxmox_api_token_secret="$PM_API_TOKEN_SECRET"
export TF_VAR_proxmox_node="$PM_NODE"
export TF_VAR_storage_pool="$STORAGE_POOL"
export TF_VAR_file_storage_pool="$FILE_STORAGE_POOL"
export TF_VAR_cloudflare_tunnel_token="$CF_TUNNEL_TOKEN"
export TF_VAR_ssh_private_key_path="$SSH_PRIVATE_KEY"
export TF_VAR_ssh_public_key_path="$SSH_PUBLIC_KEY"
export TF_VAR_ssh_public_keys="$PUBLIC_KEYS_JSON"
export TF_VAR_ssh_jump_host="${PM_HOST}"
export TF_VAR_ssh_bastion_user="root"
export TF_VAR_ssh_bastion_key_path="$BASTION_KEY"

# ---------------------------------------------------------------------------
# Create bootstrap VM
# ---------------------------------------------------------------------------
log_info "Creating bootstrap VM..."
cd "$BOOTSTRAP_DIR"
$TERRAFORM_BIN init -input=false
$TERRAFORM_BIN apply -auto-approve -var-file="$SECRETS_DIR/ssh_public_keys.tfvars"

BOOTSTRAP_IP="$($TERRAFORM_BIN output -raw bootstrap_vm_ip 2>/dev/null || echo "192.168.100.199")"
log_info "Bootstrap VM IP: ${BOOTSTRAP_IP}"

# Write a dedicated SSH config to avoid quoting issues with ProxyCommand/ProxyJump.
SSH_CONFIG="$SECRETS_DIR/ssh_config"
cat > "$SSH_CONFIG" <<EOF
Host proxmox
    HostName ${PM_HOST}
    User root
    IdentityFile ${BASTION_KEY}
    IdentitiesOnly yes
    StrictHostKeyChecking accept-new
    UserKnownHostsFile /dev/null
    ServerAliveInterval 30
    ServerAliveCountMax 3

Host bootstrap
    HostName ${BOOTSTRAP_IP}
    User deploy
    IdentityFile ${SSH_PRIVATE_KEY}
    IdentityFile $HOME/.ssh/terraform-deploy
    IdentitiesOnly yes
    StrictHostKeyChecking accept-new
    UserKnownHostsFile /dev/null
    ProxyJump proxmox
    ForwardAgent yes
    ServerAliveInterval 30
    ServerAliveCountMax 3
EOF
chmod 600 "$SSH_CONFIG"

# Wait for SSH on bootstrap
log_info "Waiting for bootstrap SSH..."
SSH_READY=false
for i in {1..120}; do
  if bootstrap_ssh 'echo ok' >/dev/null 2>&1; then
    log_info "Bootstrap SSH ready"
    SSH_READY=true
    break
  fi
  sleep 5
  if [[ $i -eq 30 || $i -eq 60 || $i -eq 90 ]]; then
    log_info "Still waiting for bootstrap SSH... ($((i*5))s elapsed)"
  fi
  if [[ $i -eq 120 ]]; then
    log_error "Bootstrap SSH not ready after 10 minutes"
    log_info "Diagnostic output from SSH attempt:"
    bootstrap_ssh 'echo ok' 2>&1 || true
    exit 1
  fi
done

# ---------------------------------------------------------------------------
# Copy repository and extra keys to bootstrap
# ---------------------------------------------------------------------------
log_info "Copying repository to bootstrap VM..."

log_info "Ensuring rsync is installed on bootstrap VM..."
bootstrap_ssh 'sudo dnf install -y rsync' >/dev/null 2>&1 || true

log_info "Preparing directories on bootstrap VM..."
bootstrap_ssh 'mkdir -p /home/deploy/Projects /home/deploy/.ssh'

# Sync the local repositories to the bootstrap VM instead of cloning from a
# remote. This avoids needing a Git deploy key on the bootstrap host and
# guarantees the exact code being deployed is what is checked out locally.
log_info "Syncing local repositories to bootstrap VM..."
CORE_REPO_ROOT="$(cd "$REPO_ROOT/.." && pwd)/homelab-core"
if [[ ! -d "$CORE_REPO_ROOT" ]]; then
  log_error "Local homelab-core directory not found at ${CORE_REPO_ROOT}"
  exit 1
fi
bootstrap_ssh 'sudo dnf install -y rsync git 2>/dev/null || true && mkdir -p /home/deploy/Projects && rm -rf /home/deploy/Projects/homelab-orchestrator /home/deploy/Projects/homelab-core'
bootstrap_rsync \
  --exclude='.git' \
  --exclude='node_modules' \
  --exclude='.terraform' \
  --exclude='*.tfstate*' \
  --exclude='.env' \
  "$REPO_ROOT/" "bootstrap:/home/deploy/Projects/homelab-orchestrator/"
bootstrap_rsync \
  --exclude='.git' \
  --exclude='.terraform' \
  --exclude='*.tfstate*' \
  --exclude='.env' \
  "$CORE_REPO_ROOT/" "bootstrap:/home/deploy/Projects/homelab-core/"

# Bootstrap -> service VM SSH must use a key that every VM authorizes across
# deploy generations. Every VM cloud-init bakes ssh_public_keys = [temp-key,
# terraform-deploy.pub], so the persistent terraform-deploy key is the stable
# choice. The per-run temp key would leave existing VMs unreachable on any
# re-run (their authorized_keys keep the previous generation's temp key).
PERSISTENT_DEPLOY_KEY="$HOME/.ssh/terraform-deploy"
if [[ ! -f "$PERSISTENT_DEPLOY_KEY" ]]; then
  log_error "Persistent deploy key not found: ${PERSISTENT_DEPLOY_KEY}"
  log_error "It is baked into every VM's authorized_keys — restore it before re-running."
  exit 1
fi
# Re-encode the private key so its embedded public-key section matches the key
# material (guards against mismatched key files, and makes ssh -i deterministic
# on every client).
cp "$PERSISTENT_DEPLOY_KEY" "$SECRETS_DIR/terraform-deploy-clean"
chmod 600 "$SECRETS_DIR/terraform-deploy-clean"
ssh-keygen -p -P '' -N '' -f "$SECRETS_DIR/terraform-deploy-clean" >/dev/null 2>&1 || true
bootstrap_rsync "$SECRETS_DIR/terraform-deploy-clean" "bootstrap:/home/deploy/.ssh/id_rsa"
rm -f "$SECRETS_DIR/terraform-deploy-clean"
ssh-keygen -y -f "$PERSISTENT_DEPLOY_KEY" > "$SECRETS_DIR/terraform-deploy-clean.pub"
bootstrap_rsync "$SECRETS_DIR/terraform-deploy-clean.pub" "bootstrap:/home/deploy/.ssh/id_rsa.pub"
rm -f "$SECRETS_DIR/terraform-deploy-clean.pub"
bootstrap_rsync "$SECRETS_DIR/ssh_public_keys.json" "bootstrap:/home/deploy/.ssh/ssh_public_keys.json"
bootstrap_rsync "$SECRETS_DIR/ssh_public_keys.tfvars" "bootstrap:/home/deploy/.ssh/ssh_public_keys.tfvars"
bootstrap_rsync "$BASTION_KEY" "bootstrap:/home/deploy/.ssh/homeserver"
bootstrap_ssh 'chmod 700 /home/deploy/.ssh && chmod 600 /home/deploy/.ssh/* && chmod 644 /home/deploy/.ssh/id_rsa.pub /home/deploy/.ssh/ssh_public_keys.json'

# Pre-seed the Terraform plugin cache so workspace inits resolve OFFLINE.
# Downloads from the bootstrap VM to releases.hashicorp.com / the registry
# are flaky (connection resets), and a workspace lock file whose hashes do
# not match the cached binaries forces a network re-verification. The local
# cache is populated with the same binaries and the local workspace lock
# files carry their hashes — seeding both makes init deterministic.
LOCAL_PLUGIN_CACHE="$HOME/.terraform.d/plugin-cache"
if [[ -d "$LOCAL_PLUGIN_CACHE/registry.terraform.io" ]]; then
  log_info "Seeding Terraform plugin cache on bootstrap VM..."
  bootstrap_ssh 'mkdir -p /home/deploy/.terraform.d/plugin-cache'
  bootstrap_rsync "$LOCAL_PLUGIN_CACHE/" "bootstrap:/home/deploy/.terraform.d/plugin-cache/"
  for lock in "$REPO_ROOT"/infrastructure/terraform/workspaces/*/.terraform.lock.hcl; do
    # unmatched glob stays literal when no workspace has a lockfile (they are
    # not tracked in git) — skip instead of rsyncing a bogus '*' path
    [[ -e "$lock" ]] || continue
    ws=$(basename "$(dirname "$lock")")
    bootstrap_rsync "$lock" "bootstrap:/home/deploy/Projects/homelab-orchestrator/infrastructure/terraform/workspaces/${ws}/.terraform.lock.hcl"
  done
  log_info "Plugin cache and workspace lock files seeded"
else
  log_warn "Local plugin cache not found at $LOCAL_PLUGIN_CACHE — workspace inits will download providers (flaky)"
fi

# Install Terraform on the bootstrap VM. Downloads from the bootstrap VM are
# unreliable (connection resets), so fetch the zip locally and copy it over.
log_info "Installing Terraform on bootstrap VM..."
bootstrap_ssh 'sudo dnf install -y unzip' >/dev/null 2>&1 || true
ARCH="$(uname -m)"
case "$ARCH" in
  x86_64) TF_ARCH=linux_amd64 ;;
  aarch64) TF_ARCH=linux_arm64 ;;
  *) log_error "Unsupported architecture: $ARCH"; exit 1 ;;
esac
# HashiCorp connectivity is flaky from both the VM and the workstation
# (throttled CDN, empty replies — 2026-09-24..27). Resolve the version with
# a fallback chain: live API -> newest cached zip -> pinned default; and
# download with retry-all-errors.
TF_VERSION="$(curl -fsS --max-time 15 --retry 2 --retry-all-errors https://checkpoint-api.hashicorp.com/v1/check/terraform 2>/dev/null | jq -r .current_version 2>/dev/null || true)"
if [[ -z "$TF_VERSION" || "$TF_VERSION" == "null" ]]; then
  TF_VERSION="$(ls "$SECRETS_DIR"/terraform_*_"${TF_ARCH}".zip 2>/dev/null | sed -E 's/.*terraform_([0-9.]+)_.*/\1/' | sort -V | tail -1)"
fi
[[ -n "$TF_VERSION" ]] || TF_VERSION="1.16.4"
log_info "Terraform version for the bootstrap VM: ${TF_VERSION}"
TF_ZIP="$SECRETS_DIR/terraform_${TF_VERSION}_${TF_ARCH}.zip"
if [[ ! -f "$TF_ZIP" ]]; then
  curl -fsSL --retry 5 --retry-all-errors --retry-delay 2 "https://releases.hashicorp.com/terraform/${TF_VERSION}/terraform_${TF_VERSION}_${TF_ARCH}.zip" -o "$TF_ZIP"
fi
bootstrap_rsync "$TF_ZIP" "bootstrap:/tmp/terraform.zip"
bootstrap_ssh 'sudo unzip -o /tmp/terraform.zip -d /usr/local/bin && sudo chmod +x /usr/local/bin/terraform && rm -f /tmp/terraform.zip && terraform -version'

# Copy Infisical CA certificate to bootstrap if provided
if [[ "$SECRETS_BACKEND" == "infisical" && -n "$INFISICAL_CA_CERT_PATH" && -f "$INFISICAL_CA_CERT_PATH" ]]; then
  log_info "Copying Infisical CA certificate to bootstrap VM..."
  bootstrap_rsync "$INFISICAL_CA_CERT_PATH" "bootstrap:/home/deploy/.ssh/infisical-ca.crt"
  INFISICAL_CA_CERT_PATH="/home/deploy/.ssh/infisical-ca.crt"
fi

# Write the bootstrap environment file directly (more reliable than relying on the Terraform provisioner).
log_info "Writing bootstrap environment file..."
cat <<EOF | bootstrap_ssh 'cat > /home/deploy/.env && chmod 600 /home/deploy/.env'
export PM_API_URL="${PM_API_URL}"
export PM_API_TOKEN_ID="${PM_API_TOKEN_ID}"
export PM_API_TOKEN_SECRET="${PM_API_TOKEN_SECRET}"
export TF_VAR_proxmox_api_url="${PM_API_URL}"
export TF_VAR_proxmox_api_token_id="${PM_API_TOKEN_ID}"
export TF_VAR_proxmox_api_token_secret="${PM_API_TOKEN_SECRET}"
export TF_VAR_proxmox_node="${PM_NODE}"
export TF_VAR_storage_pool="${STORAGE_POOL}"
export TF_VAR_file_storage_pool="${FILE_STORAGE_POOL}"
export TF_VAR_cloudflare_tunnel_token="${CF_TUNNEL_TOKEN}"
export TF_VAR_ssh_private_key_path="/home/deploy/.ssh/id_rsa"
export TF_VAR_ssh_public_key_path="/home/deploy/.ssh/id_rsa.pub"
export TF_VAR_ssh_public_keys='${PUBLIC_KEYS_JSON}'
export SECRETS_BACKEND="${SECRETS_BACKEND}"
export INFISICAL_API_URL="${INFISICAL_API_URL:-}"
export INFISICAL_TOKEN="${INFISICAL_TOKEN:-}"
export INFISICAL_PROJECT_ID="${INFISICAL_PROJECT_ID:-}"
export INFISICAL_ENVIRONMENT="${INFISICAL_ENVIRONMENT:-}"
export INFISICAL_CA_CERT_PATH="${INFISICAL_CA_CERT_PATH:-}"
export INFISICAL_AGENT_CLIENT_ID="${INFISICAL_AGENT_CLIENT_ID:-}"
export INFISICAL_AGENT_CLIENT_SECRET="${INFISICAL_AGENT_CLIENT_SECRET:-}"
export BWS_API_URL="${BWS_API_URL:-}"
export BWS_ACCESS_TOKEN="${BWS_ACCESS_TOKEN:-}"
export BWS_ORGANIZATION_ID="${BWS_ORGANIZATION_ID:-}"
export BWS_PROJECT_ID="${BWS_PROJECT_ID:-}"
# Resend transactional email: deploy-from-bootstrap stores it as smtp_pass in
# OpenBao so post-deploy can wire SMTP automatically (it skips silently when
# this is unset — config key: smtp_api_key).
export SMTP_API_KEY="${SMTP_API_KEY:-}"
export SMTP_FROM="${SMTP_FROM:-}"
export CF_API_TOKEN="${CF_API_TOKEN}"
export DOMAIN="${DOMAIN}"
export ORCHESTRATOR_PUBLIC_URL="https://orchestrator.${DOMAIN}"
export KEYCLOAK_HOSTNAME="auth.${DOMAIN}"
export PROXMOX_NODE="${PM_NODE}"
export STORAGE_POOL="${STORAGE_POOL}"
export FILE_STORAGE_POOL="${FILE_STORAGE_POOL}"
export VPN_WSTUNNEL_PREFIX="${VPN_WSTUNNEL_PREFIX}"
export TF_VAR_wstunnel_prefix="${VPN_WSTUNNEL_PREFIX:-}"
export VPN_WG_EASY_UI_PASSWORD="${VPN_WG_EASY_UI_PASSWORD}"
export EDGE_IP="${EDGE_IP}"
export AUTO_CONFIGURE_ORCHESTRATOR="${AUTO_CONFIGURE_ORCHESTRATOR}"
# GitLab Runner (optional): without these the bootstrap skips the runner VM.
# On a fresh destroy+deploy the secrets backend is empty, so the config-file
# token is the only source — it MUST be forwarded (config key per runbook:
# gitlab_runner.token; legacy top-level gitlab_runner_token also works).
export GITLAB_RUNNER_TOKEN="${GITLAB_RUNNER_TOKEN:-}"
export GITLAB_RUNNER_URL="${GITLAB_RUNNER_URL:-}"
export GITLAB_RUNNER_TAGS="${GITLAB_RUNNER_TAGS:-}"
export GITLAB_RUNNER_DESCRIPTION="${GITLAB_RUNNER_DESCRIPTION:-}"
export GITLAB_RUNNER_API_TOKEN="${GITLAB_RUNNER_API_TOKEN:-}"
export GITLAB_RUNNER_GROUP_ID="${GITLAB_RUNNER_GROUP_ID:-}"
export GITLAB_RUNNER_PROJECT_ID="${GITLAB_RUNNER_PROJECT_ID:-}"
export GITLAB_RUNNER_BUILD_TOKEN="${GITLAB_RUNNER_BUILD_TOKEN:-}"
# gitlab-ce offsite backup (restic) — forwarded to the bootstrap so the 14a
# workspace wires the nightly backup cron on the VM.
export GITLAB_CE_RESTIC_REPOSITORY="${GITLAB_CE_RESTIC_REPOSITORY:-}"
export GITLAB_CE_RESTIC_PASSWORD="${GITLAB_CE_RESTIC_PASSWORD:-}"
export GITLAB_CE_RESTIC_AWS_ACCESS_KEY_ID="${GITLAB_CE_RESTIC_AWS_ACCESS_KEY_ID:-}"
export GITLAB_CE_RESTIC_AWS_SECRET_ACCESS_KEY="${GITLAB_CE_RESTIC_AWS_SECRET_ACCESS_KEY:-}"
# Self-hosted GitLab: the admin user's SSH key for git-over-ssh pushes.
export GITLAB_USER_PUBKEY="${GITLAB_USER_PUBKEY:-$(cat "$HOME/.ssh/gitlab-homelab.pub" 2>/dev/null || true)}"
EOF

# ---------------------------------------------------------------------------
# Terraform state backup helper
#
# States are pulled from the bootstrap VM into a 0700 temp dir and snapshotted
# into a restic repository on the workstation, then the plaintext temp dir is
# removed. The previous behaviour rsynced them into
# infrastructure/terraform/workspaces-state-backup/ on the workstation, which
# kept live admin passwords etc. in plaintext at rest outside the vaults
# (audited 2026-09-25). When restic or the repo password is unavailable the
# backup is SKIPPED — there is deliberately no plaintext fallback.
# Recovery: restic -r <repo> snapshots / restore.
# ---------------------------------------------------------------------------
STATE_BACKUP_REPO="${STATE_BACKUP_REPO:-$HOME/.local/state/homelab/state-backup.repo}"

backup_workspace_states() {
  command -v restic >/dev/null 2>&1 || return 0
  # Persistent location: /tmp dies on reboot, and a regenerated random
  # password can never open the existing repo — every snapshot then fails
  # (observed 2026-10-11: "State snapshot failed" spam through a whole run).
  local pw_dir="$HOME/.local/state/homelab"
  local pw_file="$pw_dir/state-backup-password"
  local legacy_pw_file="$SECRETS_DIR/state-backup-password"
  mkdir -p "$pw_dir"; chmod 700 "$pw_dir"
  if [[ ! -s "$pw_file" && -s "$legacy_pw_file" ]]; then
    (umask 077; cp "$legacy_pw_file" "$pw_file") || true
  fi
  if [[ ! -s "$pw_file" ]]; then
    (umask 077; openssl rand -base64 32 | tr -dc 'a-zA-Z0-9' | head -c 32 > "$pw_file") || return 0
  fi
  local tmp
  tmp=$(mktemp -d) || return 0
  chmod 700 "$tmp"
  bootstrap_ssh 'mkdir -p /home/deploy/state-backup && \
    cp /home/deploy/Projects/homelab-orchestrator/infrastructure/terraform/workspaces/*/*.tfstate* \
       /home/deploy/state-backup/ 2>/dev/null || true' >/dev/null 2>&1 || { rm -rf "$tmp"; return 0; }
  bootstrap_rsync "bootstrap:/home/deploy/state-backup/" "$tmp/" >/dev/null 2>&1 || { rm -rf "$tmp"; return 0; }
  if [[ ! -f "$STATE_BACKUP_REPO/config" ]]; then
    RESTIC_PASSWORD=$(cat "$pw_file") restic init -r "$STATE_BACKUP_REPO" >/dev/null 2>&1
  fi
  # an existing repo we cannot open (password lost to a /tmp wipe) is
  # orphaned — archive it and start fresh rather than failing every snapshot
  if ! RESTIC_PASSWORD=$(cat "$pw_file") restic -r "$STATE_BACKUP_REPO" cat config >/dev/null 2>&1; then
    mv "$STATE_BACKUP_REPO" "$STATE_BACKUP_REPO.orphaned-$(date +%F)" 2>/dev/null || true
    RESTIC_PASSWORD=$(cat "$pw_file") restic init -r "$STATE_BACKUP_REPO" >/dev/null 2>&1
  fi
  RESTIC_PASSWORD=$(cat "$pw_file") restic -r "$STATE_BACKUP_REPO" backup "$tmp" \
    --cleanup-cache >/dev/null 2>&1 \
    && log_info "Workspace states snapshot updated (restic, encrypted at rest)" \
    || log_warn "State snapshot failed — continuing without plaintext fallback"
  rm -rf "$tmp"
}

# ---------------------------------------------------------------------------
# Run deploy from bootstrap
# ---------------------------------------------------------------------------
log_info "Running deploy from bootstrap VM..."
log_info "Starting background Terraform state backup (every 60s)..."
backup_workspace_states
(
  while true; do
    sleep 60
    backup_workspace_states
  done
) &
BACKUP_PID=$!
trap 'kill "$BACKUP_PID" 2>/dev/null || true; wait "$BACKUP_PID" 2>/dev/null || true' EXIT

bootstrap_ssh -t 'bash /home/deploy/Projects/homelab-orchestrator/scripts/deploy-from-bootstrap.sh'

# ---------------------------------------------------------------------------
# Final state backup before destroying bootstrap
# ---------------------------------------------------------------------------
log_info "Copying Terraform state files back..."
kill "$BACKUP_PID" 2>/dev/null || true
wait "$BACKUP_PID" 2>/dev/null || true
backup_workspace_states

# ---------------------------------------------------------------------------
# Destroy bootstrap VM
# ---------------------------------------------------------------------------
log_info "Destroying bootstrap VM..."
cd "$BOOTSTRAP_DIR"
$TERRAFORM_BIN destroy -auto-approve -var-file="$SECRETS_DIR/ssh_public_keys.tfvars"

log_info "Removing temporary deploy key files..."
rm -f "$SECRETS_DIR/homelab-deploy" "$SECRETS_DIR/homelab-deploy.pub" "$SECRETS_DIR/ssh_public_keys.json" "$SECRETS_DIR/ssh_public_keys.tfvars"

log_info "Removing temporary secret files from local disk..."
rm -f "$SECRETS_DIR/cf_tunnel_token.txt" "$SECRETS_DIR/proxmox_token_id.txt" "$SECRETS_DIR/proxmox_token_secret.txt" "$SECRETS_DIR/vpn_wstunnel_prefix.txt" "$SECRETS_DIR/vpn_wg_easy_ui_password.txt"

log_info "Removing temporary bastion key from Proxmox..."
ssh -o StrictHostKeyChecking=accept-new \
    -o UserKnownHostsFile=/dev/null \
    -o IdentitiesOnly=yes \
    -i "$BASTION_KEY_PREFIX" \
    "root@${PM_HOST}" \
    "sed -i '/homelab-bastion-temp$/d' /root/.ssh/authorized_keys" >/dev/null 2>&1 || true
rm -f "$BASTION_KEY_PREFIX" "$BASTION_KEY_PREFIX.pub"

log_info "=== Homelab deploy finished ==="
log_info "Orchestrator: https://orchestrator.${DOMAIN}"
log_info "Auth (Keycloak): https://auth.${DOMAIN}"
log_info "Cloudflare Edge: ${EDGE_IP}"
log_info "WireGuard VPN: ${WIREGUARD_IP} (UDP 51820)"
log_info "Generated secrets (WireGuard UI password, admin password) are stored in ${SECRETS_BACKEND}."
log_info "Workspace states snapshot updated in the encrypted restic repo (see secret-handling.md)"
log_info "Deploy log saved to: ${LOG_FILE}"
