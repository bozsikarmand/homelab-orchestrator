#!/usr/bin/env bash
set -euo pipefail

# Deploy the full homelab stack from the bootstrap VM.
# This script expects to run as the deploy user on the bootstrap VM,
# with /home/deploy/.env sourced and SSH keys available.

export LC_ALL=C
# Disable coloured output from Terraform, Podman and other CLI tools inside
# the bootstrap VM so the captured log stays plain text.
export NO_COLOR=1
export TF_CLI_ARGS="-no-color"
export TERM=dumb
# Use a local plugin cache so Terraform does not have to re-download providers
# for every workspace (GitHub downloads time out from this VM).
export TF_PLUGIN_CACHE_DIR="${TF_PLUGIN_CACHE_DIR:-/home/deploy/.terraform.d/plugin-cache}"
if [[ "${DRY_RUN:-false}" != "true" ]]; then
  mkdir -p "$TF_PLUGIN_CACHE_DIR"
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
TERRAFORM_DIR="$REPO_ROOT/infrastructure/terraform"
# shellcheck disable=SC2034
PROJECTS_DIR="$(cd "$REPO_ROOT/.." && pwd)"

# Shared bootstrap configuration loader. Supports --config <file> (JSON/YAML),
# environment variables, and interactive prompts for missing required values.
# shellcheck source=lib/bootstrap-config.sh
source "$SCRIPT_DIR/lib/bootstrap-config.sh"

# ---------------------------------------------------------------------------
# Defaults
# ---------------------------------------------------------------------------
PROXMOX_NODE="${PROXMOX_NODE:-tir}"
STORAGE_POOL="${STORAGE_POOL:-vm}"
FILE_STORAGE_POOL="${FILE_STORAGE_POOL:-local}"
NETWORK_BRIDGE="${NETWORK_BRIDGE:-vmbr1}"
GATEWAY="${GATEWAY:-192.168.100.1}"
DOMAIN="${DOMAIN:-armands.dev}"
ORCHESTRATOR_PUBLIC_URL="${ORCHESTRATOR_PUBLIC_URL:-https://orchestrator.${DOMAIN}}"
KEYCLOAK_HOSTNAME="${KEYCLOAK_HOSTNAME:-auth.${DOMAIN}}"
VPN_DOMAIN="vpn.${DOMAIN}"
WEB_PORT="${WEB_PORT:-8082}"

SECRETS_BACKEND="${SECRETS_BACKEND:-openbao}"
INFISICAL_API_URL="${INFISICAL_API_URL:-https://app.infisical.com}"
INFISICAL_ENVIRONMENT="${INFISICAL_ENVIRONMENT:-prod}"
ORCHESTRATOR_EXTERNAL_POSTGRES="${ORCHESTRATOR_EXTERNAL_POSTGRES:-true}"
ORCHESTRATOR_EXTERNAL_REDIS="${ORCHESTRATOR_EXTERNAL_REDIS:-true}"

OPENBAO_IP="192.168.100.101"
ORCHESTRATOR_IP="192.168.100.150"
KEYCLOAK_IP="192.168.100.102"
TRAEFIK_IP="192.168.100.103"
VPN_IP="192.168.100.104"
EDGE_IP="192.168.100.104"
POSTGRESQL_HA_IP="192.168.100.105"
REDIS_CLUSTER_IPS=("192.168.100.106" "192.168.100.107" "192.168.100.108")
REDIS_CLUSTER_NODES=""
MONITORING_IP="192.168.100.109"
STEP_CA_IP="192.168.100.110"
POWERDNS_IP="192.168.100.111"
WIREGUARD_IP="192.168.100.112"
ARGOCD_IP="192.168.100.113"
CEPH_RGW_IP="192.168.100.114"
# Infisical is an ALTERNATIVE secrets backend to OpenBao (never both), so it
# takes over the OpenBao slot (101) instead of having its own.
INFISICAL_IP="192.168.100.101"
INFISICAL_DOMAIN="infisical.${DOMAIN}"
GITLAB_RUNNER_IP="192.168.100.115"
GITLAB_CE_IP="192.168.100.116"
# Dedicated build runner (security-follow-ups.md #1): image build / cosign /
# trivy jobs run here so the podman socket + registry push credentials are
# never exposed to validate-job dependency-install scripts on the general
# runner VM.
GITLAB_RUNNER_BUILD_IP="192.168.100.117"

# ---------------------------------------------------------------------------
# Optional service skip flags (overridden by CLI flags below)
# ---------------------------------------------------------------------------
SKIP_REDIS_CLUSTER="${SKIP_REDIS_CLUSTER:-false}"
SKIP_MONITORING="${SKIP_MONITORING:-false}"
SKIP_STEP_CA="${SKIP_STEP_CA:-false}"
SKIP_POWERDNS="${SKIP_POWERDNS:-false}"
SKIP_WIREGUARD="${SKIP_WIREGUARD:-false}"
SKIP_ARGOCD="${SKIP_ARGOCD:-false}"
SKIP_CEPH_RGW="${SKIP_CEPH_RGW:-false}"
SKIP_GITLAB_CE="${SKIP_GITLAB_CE:-false}"
LOCAL_BUILD="${LOCAL_BUILD:-false}"
SKIP_EDGE="${SKIP_EDGE:-false}"
# Infisical VM is opt-in: the default stack uses OpenBao as the secrets
# backend. Enable with --with-infisical or INFISICAL_VM=true.
SKIP_INFISICAL="${SKIP_INFISICAL:-true}"

# GitLab Runner VM deploys automatically when GITLAB_RUNNER_TOKEN is set
# (deploy config key: gitlab_runner.token per the runbook; legacy top-level
# gitlab_runner_token also works). Disabled with --skip-gitlab-runner.
SKIP_GITLAB_RUNNER="${SKIP_GITLAB_RUNNER:-false}"
TERRAFORM_ACTION="${TERRAFORM_ACTION:-apply}"
for i in "${!REDIS_CLUSTER_IPS[@]}"; do
  if [[ -n "$REDIS_CLUSTER_NODES" ]]; then
    REDIS_CLUSTER_NODES+=','
  fi
  REDIS_CLUSTER_NODES+="${REDIS_CLUSTER_IPS[$i]}:6379"
done

OPENBAO_URL="https://${OPENBAO_IP}:8200"
ORCHESTRATOR_API_URL="http://${ORCHESTRATOR_IP}:3003"

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
log_info() { echo "[INFO]  $*"; }
log_warn() { echo "[WARN]  $*" >&2; }
log_error() { echo "[ERROR] $*" >&2; }

# Provider downloads from the bootstrap VM are flaky (connection resets from
# releases.hashicorp.com). Retry init a few times before giving up; once a
# provider lands in the shared plugin cache subsequent workspaces are instant.
terraform_init() {
  local attempt
  for attempt in 1 2 3 4 5; do
    if terraform init -input=false; then
      return 0
    fi
    log_warn "terraform init failed (attempt $attempt/5); retrying..."
    sleep 5
  done
  log_error "terraform init failed after 5 attempts"
  return 1
}

terraform_run() {
  local extra_args=("$@")
  if [[ "$TERRAFORM_ACTION" == "plan" ]]; then
    log_info "Running terraform plan..."
    terraform plan -var-file=/home/deploy/.ssh/ssh_public_keys.tfvars "${extra_args[@]}"
  else
    log_info "Running terraform apply..."
    terraform apply -auto-approve -var-file=/home/deploy/.ssh/ssh_public_keys.tfvars "${extra_args[@]}"
  fi
}

# rsync to a freshly-booted VM can fail transiently (sshd still warming up
# after cloud-init, MaxStartups throttling) — with set -e that used to kill
# the whole multi-hour chain silently. Retry a few times before giving up.
rsync_retry() {
  local attempt
  for attempt in 1 2 3 4; do
    if rsync "$@"; then
      return 0
    fi
    log_warn "rsync attempt ${attempt}/4 failed — retrying in 15s"
    sleep 15
  done
  log_error "rsync failed after 4 attempts"
  return 1
}

run_on() {
  local host="$1"
  shift
  ssh -i /home/deploy/.ssh/id_rsa \
      -o IdentitiesOnly=yes \
      -o StrictHostKeyChecking=accept-new \
      -o UserKnownHostsFile=/dev/null \
      -o ServerAliveInterval=30 \
      -o ServerAliveCountMax=3 \
      "deploy@${host}" "export NO_COLOR=1 TF_CLI_ARGS='-no-color' TERM=dumb XDG_RUNTIME_DIR=/run/user/\$(id -u deploy); $*"
}

scp_to() {
  local host="$1"
  local src="$2"
  local dst="$3"
  scp -i /home/deploy/.ssh/id_rsa \
      -o IdentitiesOnly=yes \
      -o StrictHostKeyChecking=accept-new \
      -o UserKnownHostsFile=/dev/null \
      -o ServerAliveInterval=30 \
      -o ServerAliveCountMax=3 \
      -r "$src" "deploy@${host}:${dst}"
}

wait_for_ssh() {
  local host="$1"
  log_info "Waiting for SSH on ${host}..."
  for i in {1..60}; do
    if run_on "$host" 'echo ok' >/dev/null 2>&1; then
      log_info "SSH ready on ${host}"
      break
    fi
    sleep 5
    if [[ $i -eq 60 ]]; then
      log_error "SSH not ready on ${host}"
      return 1
    fi
  done

  log_info "Waiting for cloud-init to finish on ${host}..."
  for i in {1..120}; do
    if run_on "$host" 'test -f /var/lib/cloud/instance/boot-finished' >/dev/null 2>&1; then
      log_info "Cloud-init finished on ${host}"
      return 0
    fi
    sleep 5
    if [[ $i -eq 120 ]]; then
      log_error "Cloud-init did not finish on ${host}"
      return 1
    fi
  done
}

update_workspace_env() {
  local ws="$1"
  local env_file="$TERRAFORM_DIR/workspaces/${ws}/.env"
  log_info "Updating workspace env: ${ws}"
  cat > "$env_file" <<EOF
export PM_API_URL="${PM_API_URL}"
export PM_API_TOKEN_ID="${PM_API_TOKEN_ID}"
export PM_API_TOKEN_SECRET="${PM_API_TOKEN_SECRET}"

export TF_VAR_proxmox_api_url="${PM_API_URL}"
export TF_VAR_proxmox_api_token_id="${PM_API_TOKEN_ID}"
export TF_VAR_proxmox_api_token_secret="${PM_API_TOKEN_SECRET}"
export TF_VAR_proxmox_node="${PROXMOX_NODE}"
export TF_VAR_storage_pool="${STORAGE_POOL}"

export TF_VAR_ssh_private_key_path="/home/deploy/.ssh/id_rsa"
export TF_VAR_ssh_public_key_path="/home/deploy/.ssh/id_rsa.pub"
export TF_VAR_ssh_public_keys='${TF_VAR_ssh_public_keys:-}'

export TF_VAR_cloudflare_tunnel_token="${TF_VAR_cloudflare_tunnel_token:-}"

# Provider cache: without this every workspace init downloads from
# registry.terraform.io, which has repeatedly stalled mid-deploy
# (connection resets, 5x retry exhausted — observed 2026-10-03). The cache
# is seeded by deploy-homelab right after bootstrap creation; with the env
# set, inits resolve offline from it.
export TF_PLUGIN_CACHE_DIR=/home/deploy/.terraform.d/plugin-cache
EOF
  chmod 600 "$env_file"
}

# ---------------------------------------------------------------------------
# Load bootstrap environment
# ---------------------------------------------------------------------------
if [[ -f /home/deploy/.env ]]; then
  # shellcheck source=/dev/null
  source /home/deploy/.env
fi

# Handle --help early so we never prompt interactively for help.
for arg in "$@"; do
  if [[ "$arg" == "--help" ]]; then
    cat <<USAGE
Usage: $(basename "$0") [OPTIONS]

Options:
  --config <file>          Load bootstrap configuration from JSON/YAML file
  --skip-redis-cluster     Skip Redis Cluster deployment
  --skip-monitoring        Skip Monitoring stack deployment
  --skip-step-ca           Skip Step-CA deployment
  --skip-powerdns          Skip PowerDNS deployment
  --skip-wireguard         Skip WireGuard deployment
  --skip-argocd            Skip ArgoCD deployment
  --skip-ceph-rgw          Skip Ceph RGW deployment
  --skip-gitlab-ce         Skip the GitLab CE source-of-truth git server
  --skip-edge              Skip Edge VM deployment
  --with-infisical         Deploy the optional Infisical VM (default: skipped)
  --skip-gitlab-runner     Skip GitLab Runner VM (default: deployed when
                           gitlab_runner_token is set in the deploy config)
  --plan, --dry-run        Run terraform plan instead of apply
  --help                   Show this help message
USAGE
    exit 0
  fi
done

# Load configuration from --config <file>, environment variables, or
# interactive prompts. This unifies CLI, CI, and future web-UI-generated
# bootstrap configs.
bootstrap_config_load "$@"

# ---------------------------------------------------------------------------
# Parse remaining CLI flags
# ---------------------------------------------------------------------------
while [[ $# -gt 0 ]]; do
  case "$1" in
    --skip-redis-cluster) SKIP_REDIS_CLUSTER=true ;;
    --skip-monitoring)    SKIP_MONITORING=true ;;
    --skip-step-ca)       SKIP_STEP_CA=true ;;
    --skip-powerdns)      SKIP_POWERDNS=true ;;
    --skip-wireguard)     SKIP_WIREGUARD=true ;;
    --skip-argocd)        SKIP_ARGOCD=true ;;
    --skip-ceph-rgw)      SKIP_CEPH_RGW=true ;;
  --skip-gitlab-ce)     SKIP_GITLAB_CE=true ;;
    --skip-edge)          SKIP_EDGE=true ;;
    --with-infisical)     SKIP_INFISICAL=false ;;
    --skip-gitlab-runner) SKIP_GITLAB_RUNNER=true ;;
    --plan|--dry-run)     TERRAFORM_ACTION=plan ;;    # Build the orchestrator api/web images ON the target VM from source
    # instead of pulling digest-pinned, cosign-verified CI images from the
    # internal registry. Escape hatch for bootstrap-style recoveries where
    # the registry/pipeline is unavailable.
    --local-build)        LOCAL_BUILD=true ;;
    --dry-run-chain)      DRY_RUN=true ;;
    --help)               ;; # handled above
    *) log_warn "Unknown argument: $1" ;;
  esac
  shift
done

log_info "Terraform action: ${TERRAFORM_ACTION}"
if [[ -z "${PM_API_TOKEN_SECRET:-}" ]]; then
  log_error "PM_API_TOKEN_SECRET is not set. Exiting."
  exit 1
fi

# Ensure workspace VMs authorize the temporary deploy public key as well as
# the user's normal public key. The JSON list is written by deploy-homelab.sh.
if [[ -z "${TF_VAR_ssh_public_keys:-}" && -f /home/deploy/.ssh/ssh_public_keys.json ]]; then
  export TF_VAR_ssh_public_keys="$(cat /home/deploy/.ssh/ssh_public_keys.json)"
fi

bootstrap_config_summary

# Authorize the deploy key on the Proxmox host BEFORE the first workspace
# apply: the workspace provider authenticates its SSH connections to the node
# with /home/deploy/.ssh/id_rsa (the temp deploy key), and cloud-init only
# installs this key on the workspace VMs — never on the Proxmox host itself.
PM_HOST="${PM_API_URL#https://}"
PM_HOST="${PM_HOST%%:*}"
PM_HOST="${PM_HOST%%/*}"
log_info "Authorizing deploy key on Proxmox host..."
if [[ "${DRY_RUN:-false}" != "true" ]]; then
ssh -i /home/deploy/.ssh/homeserver \
    -o StrictHostKeyChecking=accept-new \
    -o UserKnownHostsFile=/dev/null \
    "root@${PM_HOST}" \
    "grep -qF '$(cat /home/deploy/.ssh/id_rsa.pub)' /root/.ssh/authorized_keys 2>/dev/null || echo '$(cat /home/deploy/.ssh/id_rsa.pub)' >> /root/.ssh/authorized_keys"
fi

# ---------------------------------------------------------------------------
# 1. OpenBao (conditional)
# ---------------------------------------------------------------------------
phase_openbao() {
if [[ "$SECRETS_BACKEND" == "openbao" ]]; then
  log_info "=== Deploying OpenBao ==="
  cd "$TERRAFORM_DIR/workspaces/openbao"
  update_workspace_env openbao
  # shellcheck source=/dev/null
  source .env
  export TF_VAR_ip_address="${OPENBAO_IP}/24"
  export TF_VAR_gateway="${GATEWAY}"
  export TF_VAR_cloud_image_datastore="${FILE_STORAGE_POOL:-local}"
  export TF_VAR_cloud_init_datastore="${FILE_STORAGE_POOL:-local}"
  terraform_init
  terraform_run

  if [[ "$TERRAFORM_ACTION" == "apply" ]]; then
    wait_for_ssh "$OPENBAO_IP"

    log_info "Waiting for OpenBao to become ready..."
    for i in {1..60}; do
      if run_on "$OPENBAO_IP" "curl -fsS --cacert /opt/openbao/certs/openbao.crt '${OPENBAO_URL}/v1/sys/health' >/dev/null 2>&1"; then
        log_info "OpenBao is healthy"
        break
      fi
      sleep 5
      if [[ $i -eq 60 ]]; then
        log_error "OpenBao did not become healthy"
        exit 1
      fi
    done
  fi
fi

# The scoped userpass reader for vault-read.sh on workstations. NOT part of
# the openbao terraform config — it used to be minted by hand, and the first
# destroy+deploy cycle silently removed it (every vault-read 403'd, found
# 2026-09-30). Source of truth for the password: BWS. Password and payloads
# travel via temp files, never argv. Tolerant by design: a failure here must
# not abort the deploy, but it must be loud.
ensure_openbao_reader() {
  [[ -n "${BWS_ACCESS_TOKEN:-}" && -n "${BWS_PROJECT_ID:-}" ]] \
    || { echo "READER-WARN: BWS not configured — set homelab-reader by hand"; return 0; }
  local secret_id pw d polf userf
  secret_id=$(curl -fsS -H "Authorization: Bearer ${BWS_ACCESS_TOKEN}" \
    "${BWS_API_URL%/}/api/v1/secrets?projectId=${BWS_PROJECT_ID}" \
    | python3 -c 'import sys,json
try:
    for s in json.load(sys.stdin):
        if s.get("key") == "homelab-openbao-reader-password":
            print(s["id"]); break
except Exception:
    pass' || true)
  [[ -n "$secret_id" ]] || { echo "READER-WARN: homelab-openbao-reader-password not in BWS"; return 0; }
  pw=$(curl -fsS -H "Authorization: Bearer ${BWS_ACCESS_TOKEN}" \
    "${BWS_API_URL%/}/api/v1/secrets/${secret_id}" | jq -r '.value // empty' || true)
  [[ -n "$pw" ]] || { echo "READER-WARN: empty reader password in BWS"; return 0; }

  d=$(mktemp -d); chmod 700 "$d"
  polf="$d/pol.json"; userf="$d/user.json"
  jq -n '{policy: "path \"secret/data/orchestrator/platform/*\" { capabilities = [\"read\"] }"}' > "$polf"
  jq -n --arg pw "$pw" '{password: $pw, token_policies: ["homelab-reader"], token_ttl: "1h"}' > "$userf"

  # Enable the userpass mount if missing — configure-openbao.sh attempts
  # this but swallows failures ('|| true'); on 2026-09-30's fresh instance
  # the mount was absent entirely (users 404'd, logins 403'd).
  if ! curl -fsS --cacert "$OPENBAO_CA" -H "X-Vault-Token: ${ROOT_TOKEN}" \
      "${OPENBAO_URL}/v1/sys/auth" | jq -e '.data | has("userpass/")' >/dev/null; then
    curl -fsS --cacert "$OPENBAO_CA" -H "X-Vault-Token: ${ROOT_TOKEN}" -X POST \
      -d '{"type": "userpass"}' "${OPENBAO_URL}/v1/sys/auth/userpass" \
      || echo "READER-WARN: userpass mount enable failed"
  fi
  curl -fsS --cacert "$OPENBAO_CA" -H "X-Vault-Token: ${ROOT_TOKEN}" \
    -X PUT -d @"$polf" "${OPENBAO_URL}/v1/sys/policy/homelab-reader" \
    || echo "READER-WARN: policy write failed"
  curl -fsS --cacert "$OPENBAO_CA" -H "X-Vault-Token: ${ROOT_TOKEN}" \
    -X POST -d @"$userf" "${OPENBAO_URL}/v1/auth/userpass/users/homelab-reader" \
    && echo "READER-OK" || echo "READER-WARN: user write failed"
  rm -rf "$d"
}

if [[ "$SECRETS_BACKEND" == "openbao" ]]; then
  ROOT_TOKEN=$(run_on "$OPENBAO_IP" 'jq -r .root_token /home/deploy/.openbao/init-output.json')
  OPENBAO_CA="/tmp/openbao-ca.crt"
  run_on "$OPENBAO_IP" 'cat /opt/openbao/certs/openbao.crt' > "$OPENBAO_CA"
  chmod 600 "$OPENBAO_CA"
  ensure_openbao_reader
fi
}

put_kv() {
  local key="$1"
  local value="$2"
  local payload
  payload=$(jq -n --arg value "$value" '{data:{value:$value}}')
  curl -fsS --cacert "$OPENBAO_CA" \
    -H "X-Vault-Token: ${ROOT_TOKEN}" \
    -H "Content-Type: application/json" \
    -X POST \
    --data "$payload" \
    "${OPENBAO_URL}/v1/secret/data/orchestrator/platform/${key}" >/dev/null 2>&1
}

# Infrastructure subtree (security-follow-ups #3): root/break-glass only, the
# scoped userpass reader must never see these. OpenBao-only split — the other
# backends keep their flat layout.
put_kv_infra() {
  local key="$1"
  local value="$2"
  local payload
  payload=$(jq -n --arg value "$value" '{data:{value:$value}}')
  curl -fsS --cacert "$OPENBAO_CA" \
    -H "X-Vault-Token: ${ROOT_TOKEN}" \
    -H "Content-Type: application/json" \
    -X POST \
    --data "$payload" \
    "${OPENBAO_URL}/v1/secret/data/orchestrator/infra/${key}" >/dev/null 2>&1
}

to_backend_name() {
  echo "$1" | tr '[:upper:]_' '[:lower:]-'
}

put_infisical_kv() {
  local key="$1"
  local value="$2"
  local name
  name=$(to_backend_name "$key")
  local payload
  payload=$(jq -n \
    --arg wid "$INFISICAL_PROJECT_ID" \
    --arg env "$INFISICAL_ENVIRONMENT" \
    --arg name "$name" \
    --arg value "$value" \
    '{workspaceId:$wid,environment:$env,secretPath:"/",secretName:$name,secretValue:$value}')
  curl -fsS -H "Authorization: Bearer ${INFISICAL_TOKEN}" \
    -H "Content-Type: application/json" \
    -X POST \
    --data "$payload" \
    "${INFISICAL_API_URL%/}/api/v3/secrets/raw" >/dev/null 2>&1
}

put_bws_secret() {
  local key="$1"
  local value="$2"
  local name
  name=$(to_backend_name "$key")
  local project_ids_json payload
  project_ids_json=$(jq -n --arg p "$BWS_PROJECT_ID" 'if $p == "" then [] else [$p] end')
  payload=$(jq -n \
    --arg key "$name" \
    --arg value "$value" \
    --arg note "homelab-orchestrator bootstrap" \
    --argjson projectIds "$project_ids_json" \
    --arg orgId "$BWS_ORGANIZATION_ID" \
    '{key:$key,value:$value,note:$note,projectIds:$projectIds,organizationId:$orgId}')
  curl -fsS -H "Authorization: Bearer ${BWS_ACCESS_TOKEN}" \
    -H "Content-Type: application/json" \
    -X POST \
    --data "$payload" \
    "${BWS_API_URL%/}/api/v1/secrets" >/dev/null 2>&1
}

store_secret() {
  local key="$1"
  local value="$2"
  case "$SECRETS_BACKEND" in
    infisical) put_infisical_kv "$key" "$value" ;;
    bitwarden) put_bws_secret "$key" "$value" ;;
    *)         put_kv "$key" "$value" ;;
  esac
}

store_secret_infra() {
  local key="$1"
  local value="$2"
  case "$SECRETS_BACKEND" in
    infisical) put_infisical_kv "$key" "$value" ;;
    bitwarden) put_bws_secret "$key" "$value" ;;
    *)         put_kv_infra "$key" "$value" ;;
  esac
}

get_kv() {
  local key="$1"
  curl -fsS --cacert "$OPENBAO_CA" \
    -H "X-Vault-Token: ${ROOT_TOKEN}" \
    "${OPENBAO_URL}/v1/secret/data/orchestrator/platform/${key}" 2>/dev/null | \
    jq -r '.data.data.value // empty'
}

get_kv_infra() {
  local key="$1"
  curl -fsS --cacert "$OPENBAO_CA" \
    -H "X-Vault-Token: ${ROOT_TOKEN}" \
    "${OPENBAO_URL}/v1/secret/data/orchestrator/infra/${key}" 2>/dev/null | \
    jq -r '.data.data.value // empty'
}

fetch_secret() {
  local key="$1"
  case "$SECRETS_BACKEND" in
    infisical)
      local name
      name=$(to_backend_name "$key")
      curl -fsS -H "Authorization: Bearer ${INFISICAL_TOKEN}" \
        "${INFISICAL_API_URL%/}/api/v3/secrets/raw?workspaceId=${INFISICAL_PROJECT_ID}&environment=${INFISICAL_ENVIRONMENT}&secretPath=/&secretName=${name}" 2>/dev/null | \
        jq -r '.secret.secretValue // empty'
      ;;
    bitwarden)
      echo ""
      ;;
    *) get_kv "$key" ;;
  esac
}

fetch_secret_infra() {
  local key="$1"
  case "$SECRETS_BACKEND" in
    infisical) fetch_secret "$key" ;;
    bitwarden) fetch_secret "$key" ;;
    *) get_kv_infra "$key" ;;
  esac
}

ensure_secret() {
  local var_name="$1"
  local key="$2"
  local default_cmd="$3"
  local existing value
  existing=$(fetch_secret "$key" 2>/dev/null || true)
  if [[ -n "$existing" ]]; then
    printf -v "$var_name" '%s' "$existing"
    echo "Reusing existing secret: ${key}"
  else
    value=$(eval "$default_cmd")
    printf -v "$var_name" '%s' "$value"
    store_secret "$key" "$value"
    echo "Generated new secret: ${key}"
  fi
}

ensure_secret_infra() {
  local var_name="$1"
  local key="$2"
  local default_cmd="$3"
  local existing value
  existing=$(fetch_secret_infra "$key" 2>/dev/null || true)
  if [[ -n "$existing" ]]; then
    printf -v "$var_name" '%s' "$existing"
    echo "Reusing existing secret: ${key}"
  else
    value=$(eval "$default_cmd")
    printf -v "$var_name" '%s' "$value"
    store_secret_infra "$key" "$value"
    echo "Generated new secret: ${key}"
  fi
}

# ---------------------------------------------------------------------------
# Self-hosted GitLab bootstrap (self-minting runner machinery)
#
# A full cycle rebuilds the self-hosted GitLab from scratch: empty instance,
# no group, no access tokens, no runner. When GITLAB_RUNNER_URL points at the
# self-hosted instance (anything but gitlab.com), mint everything from the
# GitLab admin password (stored in the vault by the gitlab-ce section) so no
# manual UI steps are needed per cycle. Idempotent: re-running revokes the
# previous ci-runner group token and mints fresh ones.
# ---------------------------------------------------------------------------
gitlab_selfhost_target() {
  local url="${GITLAB_RUNNER_URL:-}"
  [[ -n "$url" && "$url" != *gitlab.com* ]]
}

selfhost_gitlab_bootstrap() {
  gitlab_selfhost_target || return 0
  local admin_pw
  admin_pw=$(fetch_secret_infra gitlab_ce_admin_password 2>/dev/null || true)
  if [[ -z "$admin_pw" ]]; then
    log_warn "Self-hosted GitLab target but gitlab_ce_admin_password unavailable — skipping runner bootstrap"
    return 0
  fi
  # A config/stored token minted for gitlab.com must not be replayed against
  # the self-hosted instance.
  if [[ -n "${GITLAB_RUNNER_TOKEN:-}" ]]; then
    log_warn "Ignoring existing gitlab_runner_token (target is the self-hosted instance; minting a fresh one)"
    GITLAB_RUNNER_TOKEN=""
  fi
  if [[ -n "${GITLAB_RUNNER_BUILD_TOKEN:-}" ]]; then
    log_warn "Ignoring existing gitlab_runner_build_token (target is the self-hosted instance; minting a fresh one)"
    GITLAB_RUNNER_BUILD_TOKEN=""
  fi

  local guser gemail ggroup
  guser="${GITLAB_USER_USERNAME:-abozsik}"
  gemail="${GITLAB_USER_EMAIL:-abozsik@${DOMAIN}}"
  ggroup="${GITLAB_GROUP_NAME:-homelab}"

  # Previous cycle's runner tokens: every full cycle mints FRESH tokens, which
  # creates NEW runner entries — delete the old ones after the mint so the
  # GitLab UI does not accumulate dead runners (was a manual step).
  local old_rt old_rt2
  old_rt=$(fetch_secret_infra gitlab_runner_token 2>/dev/null || true)
  old_rt2=$(fetch_secret_infra gitlab_runner_build_token 2>/dev/null || true)

  log_info "Self-hosted GitLab bootstrap on ${GITLAB_RUNNER_URL}: group '${ggroup}', user '${guser}', runner token"

  # Wait for the GitLab API (migrations finish long after the container is up).
  # Readiness = the API ANSWERS at all: on instances with "Require
  # authentication for /api" the version endpoint returns 401, which still
  # proves migrations are done (a too-early instance refuses the connection
  # instead). 2026-09-26: a strict -sf check on /version timed out for 10
  # minutes against exactly such an instance and the whole bootstrap aborted.
  local i code
  for i in {1..60}; do
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "${GITLAB_RUNNER_URL}/api/v4/version" 2>/dev/null || echo 000)
    if [[ "$code" == "200" || "$code" == "401" ]]; then break; fi
    sleep 10
    [[ "$i" -eq 60 ]] && { log_error "GitLab API did not become ready on ${GITLAB_RUNNER_URL}"; return 1; }
  done

  local script out user_pw gtoken rtoken
  script=$(cat <<'REMOTE_EOF'
set -euo pipefail
export APW='__ADMIN_PW__'
API="http://localhost:8080/api/v4"
GUSER='__GUSER__'
GEMAIL='__GEMAIL__'
GGROUP='__GGROUP__'

T=$(sudo podman exec gitlab-ce gitlab-rails runner '
u = User.admins.first
t = u.personal_access_tokens.build(name: "deploy-bootstrap", scopes: [:api])
t.set_token("glpat-" + SecureRandom.hex(20))
t.expires_at = 2.days.from_now
t.save!
puts t.token
' | tail -1)
[ -n "$T" ] || { echo "MINT-FAIL root PAT"; exit 1; }

# New projects get partial default-branch protection so the owner's first
# push to a fresh project is not rejected (GitLab 16+ default = fully
# protected, which blocked the migration on 2026-09-26).
curl -sf -X PUT -H "PRIVATE-TOKEN: $T" "$API/application/settings" \
  --data-urlencode "default_branch_protection=1" >/dev/null

GID=$(curl -sf -X POST -H "PRIVATE-TOKEN: $T" "$API/groups" \
  --data-urlencode "name=$GGROUP" --data-urlencode "path=$GGROUP" \
  --data-urlencode "visibility=private" | python3 -c 'import sys,json;print(json.load(sys.stdin)["id"])' \
  || curl -sf -H "PRIVATE-TOKEN: $T" "$API/groups?search=$GGROUP" | python3 -c 'import sys,json;print(json.load(sys.stdin)[0]["id"])')
[ -n "$GID" ] || { echo "MINT-FAIL group"; exit 1; }
echo "GID=$GID"

USERPW=$(openssl rand -base64 24 | tr -dc 'a-zA-Z0-9' | head -c 24)
UIDNEW=$(curl -sf -X POST -H "PRIVATE-TOKEN: $T" "$API/users" \
  --data-urlencode "username=$GUSER" --data-urlencode "name=$GUSER" \
  --data-urlencode "email=$GEMAIL" --data-urlencode "password=$USERPW" \
  --data-urlencode "admin=true" --data-urlencode "skip_confirmation=true" \
  | python3 -c 'import sys,json;print(json.load(sys.stdin)["id"])' \
  || curl -sf -H "PRIVATE-TOKEN: $T" "$API/users?username=$GUSER" | python3 -c 'import sys,json;print(json.load(sys.stdin)[0]["id"])')
[ -n "$UIDNEW" ] || { echo "MINT-FAIL user"; exit 1; }
echo "USERPW=$USERPW"

# ensure group membership (owner) — instance admins are NOT implicit members
curl -sf -X POST -H "PRIVATE-TOKEN: $T" "$API/groups/$GID/members" \
  --data-urlencode "user_id=$UIDNEW" --data-urlencode "access_level=50" >/dev/null \
  || true

# SSH key for git-over-ssh pushes. __PUBKEY__ is interpolated LOCALLY —
# run_on does not forward the environment, so a plain $GITLAB_USER_PUBKEY
# reference here would always be empty and the upload silently skipped
# (found 2026-09-27: fresh instance, user had zero keys, Permission denied).
if [[ -n '__PUBKEY__' ]]; then
  if ! curl -sf -H "PRIVATE-TOKEN: $T" "$API/users/$UIDNEW/keys" \
      | PUB='__PUBKEY__' python3 -c 'import sys,json,os
sys.exit(0 if any(k.get("key","").split()[:2] == os.environ["PUB"].split()[:2] for k in json.load(sys.stdin)) else 1)' 2>/dev/null; then
    curl -sf -X POST -H "PRIVATE-TOKEN: $T" "$API/users/$UIDNEW/keys" \
      --data-urlencode "title=deploy-host" \
      --data-urlencode "key=__PUBKEY__" >/dev/null \
      && echo "SSH-KEY-ADDED" || echo "SSH-KEY-FAILED"
  fi
fi

# revoke previous ci-runner tokens, mint a fresh one
for id in $(curl -sf -H "PRIVATE-TOKEN: $T" "$API/groups/$GID/access_tokens" \
  | python3 -c 'import sys,json
for t in json.load(sys.stdin):
    if t.get("name") == "ci-runner" and t.get("active"):
        print(t["id"])'); do
  curl -sf -X DELETE -H "PRIVATE-TOKEN: $T" "$API/groups/$GID/access_tokens/$id" || true
done
GTOKEN=$(curl -sf -X POST -H "PRIVATE-TOKEN: $T" "$API/groups/$GID/access_tokens" \
  --data-urlencode "name=ci-runner" --data-urlencode "scopes[]=api" \
  --data-urlencode "role=owner" --data-urlencode "expires_at=$(date -d '+90 days' +%Y-%m-%d)" \
  | python3 -c 'import sys,json;print(json.load(sys.stdin)["token"])')
[ -n "$GTOKEN" ] || { echo "MINT-FAIL group token"; exit 1; }
echo "GTOKEN=$GTOKEN"

# Mint a group runner token. The REST path (PAT + /user/runners) is primary;
# on 2026-09-30 it intermittently failed with Fulcio-style "Token is expired"
# responses (PAT digest not yet visible to the API). Fallback: create the
# runner straight in rails — group_type needs the namespace assigned BEFORE
# save and an explicit organization_id (GitLab 19 validation).
# Usage: mint_runner_token <tag-list> <run_untagged>
mint_runner_token() {
  local tags="$1" untagged="$2" tok
  tok=$(curl -sf -X POST -H "PRIVATE-TOKEN: $T" -H "Content-Type: application/json" \
    "$API/user/runners" \
    -d "{\"runner_type\":\"group_type\",\"group_id\":$GID,\"tag_list\":\"$tags\",\"run_untagged\":$untagged,\"locked\":false}" \
    | python3 -c 'import sys,json;print(json.load(sys.stdin)["token"])' 2>/dev/null || true)
  if [ -z "$tok" ]; then
    tok=$(sudo podman exec gitlab-ce gitlab-rails runner "g = Group.find_by_id($GID); raise %q{group missing} unless g; r = Ci::Runner.new(runner_type: %q{group_type}, active: true, run_untagged: $untagged, locked: false, access_level: %q{not_protected}, tag_list: %q{$tags}.split(%q{,}), organization_id: g.organization.id); r.runner_namespaces.build(namespace: g); r.save!; puts r.token" 2>/dev/null | tail -1)
  fi
  printf '%s' "$tok"
}

RTOKEN=$(mint_runner_token "${GITLAB_RUNNER_TAGS:-homelab,podman,ci}" true)
[ -n "$RTOKEN" ] || { echo "MINT-FAIL runner token"; exit 1; }
echo "RTOKEN=$RTOKEN"

# Dedicated build runner (security-follow-ups #1): image build / cosign /
# trivy jobs get their own VM. run_untagged=false so it never absorbs
# validate jobs from the general runner's queue; the `build` tag routes the
# build jobs to it exclusively.
RTOKEN2=$(mint_runner_token "homelab,podman,build" false)
[ -n "$RTOKEN2" ] || { echo "MINT-FAIL build runner token"; exit 1; }
echo "RTOKEN2=$RTOKEN2"

# Delete the PREVIOUS cycle's runner entries: fresh tokens were minted above,
# so the old ones authenticate destroyed VMs. Matching by token deletes
# exactly the old entries, never the just-minted ones.
for ot in '__OLD_RTOKEN2__' '__OLD_RTOKEN__'; do
  if [ -n "$ot" ] && [ "$ot" != "null" ]; then
    sudo podman exec gitlab-ce gitlab-rails runner "r = Ci::Runner.find_by(token: %q{$ot}); puts(%q{STALE-CLEANED } + r.id.to_s) if r&.destroy" 2>/dev/null | grep -q STALE-CLEANED && echo "stale-runner-removed"
  fi
done

# Projects the repos push to — created empty so the first push just works.
for proj in ${GITLAB_PROJECTS:-homelab-orchestrator homelab-core homelab-docs}; do
  curl -sf -X POST -H "PRIVATE-TOKEN: $T" "$API/projects" \
    --data-urlencode "name=$proj" --data-urlencode "path=$proj" \
    --data-urlencode "namespace_id=$GID" --data-urlencode "visibility=private" \
    --data-urlencode "initialize_with_readme=false" >/dev/null \
    && echo "PROJ-CREATED $proj" || echo "PROJ-EXISTS $proj"
done

# The three settings below go through gitlab-rails runner, NOT the REST API
# with a minted PAT: rails-minted PATs returned 401 on every API call on the
# 2026-09-30 instance (root may not be admin on a restored DB; admins.first
# mints fine but the token is still rejected) — the REST steps ran, printed
# ok-ish markers via swallowed output, and silently did nothing. Rails
# touches the same DB directly and cannot 401.

# CI job-token allowlist: the orchestrator pipeline clones homelab-core with
# CI_JOB_TOKEN (supply-chain-pinning job). On a fresh instance this entry
# does not exist and the clone fails hard. Idempotent.
if sudo podman exec gitlab-ce gitlab-rails runner "o = Project.find_by_full_path(%q{homelab/homelab-orchestrator}); c = Project.find_by_full_path(%q{homelab/homelab-core}); raise %q{projects missing} unless o && c; l = Ci::JobToken::ProjectScopeLink.find_or_initialize_by(source_project: o, target_project: c, direction: :inbound); l.added_by = User.admins.first; l.save!; puts %q{JOBTOKEN-ALLOWLIST ok}" 2>/dev/null | grep -q "JOBTOKEN-ALLOWLIST ok"; then
  echo "JOBTOKEN-ALLOWLIST ok"
else
  echo "JOBTOKEN-ALLOWLIST WARN — pinning clone will fail until set"
fi

# 2FA for every GitLab account: without it the local password-only login
# (root, fallback accounts) bypasses the Keycloak IdP's mandatory OTP.
# Enrolled on first interactive login; API/PAT flows are unaffected.
if sudo podman exec gitlab-ce gitlab-rails runner "ApplicationSetting.current.update!(require_two_factor_authentication: true); raise %q{not set} unless ApplicationSetting.current.require_two_factor_authentication; puts %q{GITLAB-2FA enforced}" 2>/dev/null | grep -q "GITLAB-2FA enforced"; then
  echo "GITLAB-2FA enforced"
else
  echo "GITLAB-2FA WARN (setting failed)"
fi

# CI variable with the INTERNAL gitlab address: the supply-chain-pinning job
# clones homelab-core, and the public clone host sits behind Cloudflare
# Access where git dies at the login (exit 128, found 2026-09-30).
if [[ -n "__INTERNAL_GITLAB__" ]] && sudo podman exec gitlab-ce gitlab-rails runner "p = Project.find_by_full_path(%q{homelab/homelab-orchestrator}); raise %q{project missing} unless p; v = p.variables.find_or_initialize_by(key: %q{HL_INTERNAL_GITLAB}); v.value = %q{__INTERNAL_GITLAB__}; v.save!; puts %q{CI-VAR ok}" 2>/dev/null | grep -q "CI-VAR ok"; then
  echo "CI-VAR HL_INTERNAL_GITLAB ok"
else
  echo "CI-VAR WARN — pinning clone will fail until set"
fi

# Registry CI variable: the LAN-facing TLS name (cert issued by step-ca
# before the gitlab workspace; consumers get hosts entries + the CA root).
if [[ -n "__INTERNAL_REGISTRY__" ]] && sudo podman exec gitlab-ce gitlab-rails runner "p = Project.find_by_full_path(%q{homelab/homelab-orchestrator}); raise %q{project missing} unless p; v = p.variables.find_or_initialize_by(key: %q{HL_INTERNAL_REGISTRY}); v.value = %q{__INTERNAL_REGISTRY__}; v.save!; puts %q{REG-VAR ok}" 2>/dev/null | grep -q "REG-VAR ok"; then
  echo "CI-VAR HL_INTERNAL_REGISTRY ok"
else
  echo "REG-VAR WARN — image jobs will fail until set"
fi

# Registry token realm: LAN machines cannot follow the default realm
# (https://gitlab.<domain>/jwt/auth redirects into Cloudflare Access via
# public DNS). Pointing it at the internal URL makes podman/docker registry
# auth work for CI pushes and deploy pulls (found 2026-09-30).
if sudo podman exec gitlab-ce gitlab-rails runner "raise %q{realm already internal} if File.read(%q{/opt/gitlab-ce/config/gitlab.rb}).include?(%q{token_realm}); File.write(%q{/opt/gitlab-ce/config/gitlab.rb}, File.read(%q{/opt/gitlab-ce/config/gitlab.rb}) + %q{\nregistry[\"token_realm\"] = \"http://__INTERNAL_GITLAB__\";\n}); puts %q{REALM-STAGED}" 2>/dev/null | grep -q "REALM-STAGED"; then
  sudo gitlab-ctl reconfigure >/dev/null 2>&1 && echo "REGISTRY-REALM ok" || echo "REGISTRY-REALM WARN (reconfigure failed — run by hand)"
else
  echo "REGISTRY-REALM ok (already set)"
fi

# Deploy-time registry credentials: project access token (read_api +
# read_registry) minted per cycle with the proven single-line %q{} rails
# pattern (deeply nested quoting mints broken tokens). Echoed out; the
# caller stores it in openbao as registry_pull_credentials.
sudo podman exec gitlab-ce gitlab-rails runner "u = User.admins.first; t = u.personal_access_tokens.build(name: %q{registry-pull}, scopes: [:read_api, :read_registry]); t.set_token(%q{glpat-} + SecureRandom.hex(20)); t.expires_at = 30.days.from_now; t.save!; puts %q{REGPULL=#{u.username}:#{t.token}}" 2>/dev/null | grep -E '^REGPULL=' || echo "REGPULL-WARN"

# CI clone credentials for the homelab-core checkout in the pinning job:
# root + THIS run's admin PAT (minted above, api scope, verified-authentic).
# Deploy tokens and CI_JOB_TOKEN both hit walls on GitLab 19 (allowlist REST
# removed; scope links 403; group deploy tokens bare-403 from localhost-
# sourced git — rack-attack). The PAT clone is verified from the runner
# subnet (2026-09-30).
ORCH_ID=$(curl -sf -H "PRIVATE-TOKEN: $T" "$API/projects/homelab%2Fhomelab-orchestrator" \
  | python3 -c 'import sys,json;print(json.load(sys.stdin)["id"])' || true)
if [[ -n "$ORCH_ID" ]]; then
  code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "PRIVATE-TOKEN: $T" \
    "$API/projects/$ORCH_ID/variables" \
    --data-urlencode "key=CORE_CLONE_CREDENTIALS" \
    --data-urlencode "value=root:$T" \
    --data-urlencode "masked=true" \
    --data-urlencode "protected=false")
  if [[ "$code" != "201" ]]; then
    code=$(curl -s -o /dev/null -w '%{http_code}' -X PUT -H "PRIVATE-TOKEN: $T" \
      "$API/projects/$ORCH_ID/variables/CORE_CLONE_CREDENTIALS" \
      --data-urlencode "value=root:$T" \
      --data-urlencode "masked=true" \
      --data-urlencode "protected=false")
  fi
  [[ "$code" == "201" || "$code" == "200" ]] \
    && echo "CLONE-CRED ok" \
  # Mirror to Bitwarden Secrets Manager so CI can consume it via the
  # .bws-inject step (.gitlab-ci.yml) — masked CI variables are unreadable
  # via the GitLab API, so BWS must be fed at creation time.
  put_bws_secret "homelab-ci-core-clone-credentials" "root:$T" >/dev/null 2>&1 \
    && echo "CLONE-CRED-BWS ok" || echo "CLONE-CRED-BWS skip (BWS not configured)" \
    || echo "CLONE-CRED WARN ($code) — pinning clone will fail until set"
fi
REMOTE_EOF
)
  script=${script//__ADMIN_PW__/$admin_pw}
  script=${script//__OLD_RTOKEN__/${old_rt:-null}}
  script=${script//__OLD_RTOKEN2__/${old_rt2:-null}}
  script=${script//__PUBKEY__/${GITLAB_USER_PUBKEY:-}}
  script=${script//__GUSER__/$guser}
  script=${script//__GEMAIL__/$gemail}
  script=${script//__GGROUP__/$ggroup}
  # strip scheme for the CI clone variable (host:port form)
  script=${script//__INTERNAL_GITLAB__/${GITLAB_RUNNER_URL#http*://}}
  script=${script//__INTERNAL_REGISTRY__/registry.gitlab.${DOMAIN}:5050}

  out=$(run_on "$GITLAB_CE_IP" 'bash -s' <<<"$script") || { log_error "Self-hosted GitLab bootstrap failed: $out"; return 1; }
  # The remote script's step markers are swallowed into `out` — surface the
  # security-relevant ones so a silently skipped step is visible in the
  # deploy log (2026-09-30: allowlist + 2FA ran but their effect was missing
  # and the log gave no clue where they stopped).
  grep -E 'JOBTOKEN|GITLAB-2FA|PROJ-|MINT-FAIL|REG-VAR|REGISTRY-REALM|REGPULL-WARN|CLONE-CRED' <<<"$out" | while IFS= read -r marker; do
    log_info "gitlab-bootstrap: $marker"
  done
  user_pw=$(awk -F= '/^USERPW=/{print $2}' <<<"$out")
  gtoken=$(awk -F= '/^GTOKEN=/{print $2}' <<<"$out")
  rtoken=$(awk -F= '/^RTOKEN=/{print $2}' <<<"$out")
  rtoken2=$(awk -F= '/^RTOKEN2=/{print $2}' <<<"$out")
  if [[ -z "$user_pw" || -z "$gtoken" || -z "$rtoken" || -z "$rtoken2" ]]; then
    log_error "Self-hosted GitLab bootstrap incomplete: $(grep -v '=' <<<"$out" | tail -2)"
    return 1
  fi
  store_secret_infra "gitlab_user_${guser}_password" "$user_pw"
  store_secret_infra gitlab_runner_group_token "$gtoken"
  store_secret_infra gitlab_runner_build_token "$rtoken2"
  regpull=$(awk -F= '/^REGPULL=/{print $2}' <<<"$out" | tail -1)
  if [[ -n "$regpull" ]]; then
    store_secret_infra registry_pull_credentials "$regpull"
  else
    log_warn "gitlab-bootstrap: REGPULL missing — deploy registry pulls will fail"
  fi

  # Registry TLS trust chain: step-ca root into openbao (deploy consumers
  # read it back) and into the CI as a FILE variable so job containers
  # (docker:27 / playwright images) verify the registry cert.
  ca_root=$(run_on "$STEP_CA_IP" 'sudo cat /opt/step-ca/certs/root_ca.crt' 2>/dev/null || true)
  if [[ -n "$ca_root" ]]; then
    store_secret step_ca_root_crt "$ca_root"
    ca_rb=$(mktemp)
    cat > "$ca_rb" <<'RB'
p = Project.find_by_full_path('homelab/homelab-orchestrator')
v = p.variables.find_or_initialize_by(key: "REGISTRY_CA_CRT")
v.variable_type = :file
v.value = STDIN.read
v.save!
puts "CA-VAR ok"
RB
    if run_on "$GITLAB_CE_IP" 'cat > /tmp/ca-var.rb' < "$ca_rb" && run_on "$GITLAB_CE_IP" 'sudo podman cp /tmp/ca-var.rb gitlab-ce:/tmp/ && sudo podman exec -i gitlab-ce sh -c "gitlab-rails runner /tmp/ca-var.rb" 2>/dev/null; sudo rm -f /tmp/ca-var.rb' <<< "$ca_root" 2>/dev/null | grep -q "CA-VAR ok"; then
      log_info "gitlab-bootstrap: REGISTRY_CA_CRT file variable set"
    else
      log_warn "gitlab-bootstrap: REGISTRY_CA_CRT could not be set"
    fi
    rm -f "$ca_rb"
  else
    log_warn "step-ca root cert unavailable — registry TLS consumers will fail"
  fi

  # Cosign static signing key (security-follow-ups #4): the project CI
  # variables die with the GitLab VM on every full cycle, so the keypair
  # lives in the secrets backend and is re-published as CI variables on
  # every bootstrap. Rotation: delete cosign_private_key/cosign_password
  # from the vault and re-run; replace security/cosign.pub in the repo in
  # the same commit.
  cosign_key=$(fetch_secret_infra cosign_private_key 2>/dev/null || true)
  cosign_pw=$(fetch_secret_infra cosign_password 2>/dev/null || true)
  if [[ -z "$cosign_key" || -z "$cosign_pw" ]]; then
    log_info "gitlab-bootstrap: no cosign keypair in the vault — generating one"
    if [[ ! -x /tmp/opencode/cosign ]]; then
      mkdir -p /tmp/opencode
      curl -fsSL "https://github.com/sigstore/cosign/releases/download/v2.4.1/cosign-linux-amd64" -o /tmp/opencode/cosign \
        && chmod +x /tmp/opencode/cosign
    fi
    cosign_pw=$(openssl rand -base64 24 | tr -dc 'a-zA-Z0-9' | head -c 32)
    (cd /tmp/opencode && rm -f cosign.key cosign.pub && COSIGN_PASSWORD="$cosign_pw" ./cosign generate-key-pair)
    cosign_key=$(cat /tmp/opencode/cosign.key)
    store_secret_infra cosign_private_key "$cosign_key"
    store_secret_infra cosign_password "$cosign_pw"
    # BWS mirror for the CI injection (.gitlab-ci.yml .bws-inject)
    put_bws_secret "homelab-ci-cosign-private-key" "$cosign_key" >/dev/null 2>&1 || true
    put_bws_secret "homelab-ci-cosign-password" "$cosign_pw" >/dev/null 2>&1 || true
    log_warn "gitlab-bootstrap: NEW cosign keypair generated — commit /tmp/opencode/cosign.pub as security/cosign.pub (rotation), then remove the temp files"
  fi
  cosign_rb=$(mktemp)
  cat > "$cosign_rb" <<'RB'
p = Project.find_by_full_path('homelab/homelab-orchestrator')
key, pw = STDIN.read.split("\x00", 2)
v = p.variables.find_or_initialize_by(key: "COSIGN_PRIVATE_KEY")
v.variable_type = :file
v.value = key
v.protected = true
v.masked = false
v.save!
v2 = p.variables.find_or_initialize_by(key: "COSIGN_PASSWORD")
v2.value = pw
v2.protected = true
v2.masked = true
v2.save!
puts "COSIGN-VARS ok"
RB
  if run_on "$GITLAB_CE_IP" 'cat > /tmp/cosign-var.rb' < "$cosign_rb" && run_on "$GITLAB_CE_IP" 'sudo podman cp /tmp/cosign-var.rb gitlab-ce:/tmp/ && sudo podman exec -i gitlab-ce sh -c "gitlab-rails runner /tmp/cosign-var.rb" 2>/dev/null; sudo rm -f /tmp/cosign-var.rb' < <(printf '%s\0%s' "$cosign_key" "$cosign_pw") 2>/dev/null | grep -q "COSIGN-VARS ok"; then
    log_info "gitlab-bootstrap: cosign CI variables set"
  else
    log_warn "gitlab-bootstrap: cosign CI variables could not be set — container signing will fail"
  fi
  rm -f "$cosign_rb"
  GITLAB_RUNNER_TOKEN="$rtoken"
  GITLAB_RUNNER_BUILD_TOKEN="$rtoken2"
  log_info "Self-hosted GitLab bootstrap complete (group token + runner tokens minted, user password in ${SECRETS_BACKEND})"
}


# ---------------------------------------------------------------------------
# DRY_RUN: exercise the full chain logic (phase DAG, conditionals, the
# CI->LOCAL_BUILD fallback, ordering) without touching infrastructure.
# Stubs every remote op: terraform, ssh, rsync, scp. Empty outputs fall
# through the existing fallbacks. Used by scripts/check-deploy-chain.sh and
# CI — never set this on a real deploy.
# ---------------------------------------------------------------------------
if [[ "${DRY_RUN:-false}" == "true" ]]; then
  log_warn "DRY_RUN=true — terraform/ssh/rsync/scp calls are stubbed; no infrastructure is touched"
  terraform_init() { echo "[dry-run] terraform init (${PWD})"; }
  terraform_run() { echo "[dry-run] terraform ${TERRAFORM_ACTION} (${PWD}) $*"; }
  run_on() { echo "[dry-run] run_on $*"; return 0; }
  ssh() { echo "[dry-run] ssh $*"; return 0; }
  scp() { echo "[dry-run] scp $*"; return 0; }
  rsync() { echo "[dry-run] rsync $*"; return 0; }
  # The vault is unreachable in a dry run: reads return empty (exercising the
  # fresh-cycle code paths — mint-on-demand, LOCAL_BUILD fallback) and writes
  # are swallowed.
  get_kv() { echo ""; return 0; }
  get_kv_infra() { echo ""; return 0; }
  fetch_secret() { echo ""; return 0; }
  fetch_secret_infra() { echo ""; return 0; }
  put_kv() { return 0; }
  put_kv_infra() { return 0; }
  store_secret() { return 0; }
  store_secret_infra() { return 0; }
  put_bws_secret() { return 0; }
fi

# OpenBao must be up before any secret reads (the platform-secrets section
# below and every phase batch).
phase_openbao || exit 1

# ---------------------------------------------------------------------------
# 2. Platform secrets
# ---------------------------------------------------------------------------
log_info "=== Generating and storing platform secrets in ${SECRETS_BACKEND} ==="

ensure_secret JWT_SECRET jwt_secret "openssl rand -base64 32"
ensure_secret API_KEY_HASH_SECRET api_key_hash_secret "openssl rand -base64 32"
ensure_secret LICENSE_SECRET license_secret "openssl rand -base64 32"
ensure_secret POSTGRES_PASSWORD postgres_password "openssl rand -base64 32"
ensure_secret REDIS_PASSWORD redis_password "openssl rand -base64 32"
ensure_secret RESTIC_PASSWORD restic_password "openssl rand -base64 32"
ensure_secret_infra POSTGRESQL_HA_SUPERUSER_PASSWORD postgresql_ha_superuser_password "openssl rand -base64 32"
ensure_secret_infra POSTGRESQL_HA_REPL_PASSWORD postgresql_ha_repl_password "openssl rand -base64 32"
ensure_secret_infra POSTGRESQL_HA_ADMIN_PASSWORD postgresql_ha_admin_password "openssl rand -base64 32"
ensure_secret_infra KEYCLOAK_DB_PASSWORD keycloak_db_password "openssl rand -base64 32"
ensure_secret_infra ORCHESTRATOR_DB_PASSWORD orchestrator_db_password "openssl rand -base64 32"
ensure_secret_infra GRAFANA_ADMIN_PASSWORD grafana_admin_password "openssl rand -base64 24"
ensure_secret_infra STEP_CA_PASSWORD step_ca_password "openssl rand -base64 32"
ensure_secret_infra STEP_CA_PROVISIONER_PASSWORD step_ca_provisioner_password "openssl rand -base64 32"
ensure_secret_infra POWERDNS_DB_PASSWORD powerdns_db_password "openssl rand -base64 32"
ensure_secret_infra POWERDNS_API_KEY powerdns_api_key "openssl rand -base64 32"
ensure_secret_infra ARGOCD_ADMIN_PASSWORD argocd_admin_password "openssl rand -base64 24"
# The Ceph demo entrypoint interpolates this secret into sed expressions with
# '/' delimiters; base64 output can contain '/' (and '+') which breaks sed and
# kills the demo container on startup. Strip those characters.
ensure_secret_infra CEPH_RGW_PASSWORD ceph_rgw_password "openssl rand -base64 32 | tr -d '/+'"
SMTP_PASS=""
MAXMIND_LICENSE_KEY=""

ensure_secret_infra VPN_WSTUNNEL_PREFIX vpn_wstunnel_prefix "openssl rand -hex 32"
ensure_secret_infra VPN_WG_EASY_UI_PASSWORD vpn_wg_easy_ui_password "openssl rand -base64 24"

# Bootstrap credentials for setup-orchestrator.sh (optional one-click config)
ORCHESTRATOR_ADMIN_NAME="${ORCHESTRATOR_ADMIN_NAME:-Admin}"
ORCHESTRATOR_ADMIN_EMAIL="${ORCHESTRATOR_ADMIN_EMAIL:-admin@${DOMAIN}}"
ORCHESTRATOR_ORG_NAME="${ORCHESTRATOR_ORG_NAME:-Homelab}"
ensure_secret ORCHESTRATOR_ADMIN_PASSWORD orchestrator_admin_password "openssl rand -base64 24"
ORCHESTRATOR_ENABLE_BACKUPS="${ORCHESTRATOR_ENABLE_BACKUPS:-false}"

# Tokens and identifiers are not generated; store/update them each run.
store_secret_infra proxmox_token_id "$PM_API_TOKEN_ID"
store_secret_infra proxmox_token_secret "$PM_API_TOKEN_SECRET"
store_secret_infra cloudflare_api_token "${CF_API_TOKEN:-}"
# Optional transactional email (Resend): keeps the API key across redeploys so
# post-deploy can wire SMTP automatically. Config key: smtp_api_key.
if [[ -n "${SMTP_API_KEY:-}" ]]; then
  store_secret smtp_pass "$SMTP_API_KEY" || log_warn "smtp_pass could not be stored in ${SECRETS_BACKEND}"
fi
# SMTP sender address for post-deploy (only used when smtp_api_key is set).
export SMTP_FROM="${SMTP_FROM:-noreply@${DOMAIN}}"
store_secret orchestrator_admin_email "$ORCHESTRATOR_ADMIN_EMAIL"
store_secret orchestrator_org_name "$ORCHESTRATOR_ORG_NAME"

# Copy OpenBao AppRole credentials for the orchestrator
ROLE_ID=""
SECRET_ID=""
if [[ "$SECRETS_BACKEND" == "openbao" ]]; then
  ROLE_ID=$(run_on "$OPENBAO_IP" 'jq -r .role_id /home/deploy/.openbao/approle-credentials.json')
  SECRET_ID=$(run_on "$OPENBAO_IP" 'jq -r .secret_id /home/deploy/.openbao/approle-credentials.json')
fi

# ---------------------------------------------------------------------------
# 3. PostgreSQL HA
# ---------------------------------------------------------------------------
phase_postgresql_ha() {
log_info "=== Deploying PostgreSQL HA ==="
cd "$TERRAFORM_DIR/workspaces/postgresql-ha"
update_workspace_env postgresql-ha
# shellcheck source=/dev/null
source .env
export TF_VAR_ip_address="${POSTGRESQL_HA_IP}/24"
export TF_VAR_gateway="${GATEWAY}"
export TF_VAR_cloud_image_datastore="${FILE_STORAGE_POOL:-local}"
export TF_VAR_cloud_init_datastore="${FILE_STORAGE_POOL:-local}"
export TF_VAR_vm_id=105
export TF_VAR_extra_databases='[
  {
    "name": "keycloak",
    "owner": "keycloak",
    "password": "'"${KEYCLOAK_DB_PASSWORD}"'"
  },
  {
    "name": "orchestrator",
    "owner": "orchestrator",
    "password": "'"${ORCHESTRATOR_DB_PASSWORD}"'"
  },
  {
    "name": "powerdns",
    "owner": "powerdns",
    "password": "'"${POWERDNS_DB_PASSWORD}"'"
  }
]'
terraform init -input=false
export TF_VAR_superuser_password="${POSTGRESQL_HA_SUPERUSER_PASSWORD}"
export TF_VAR_repl_password="${POSTGRESQL_HA_REPL_PASSWORD}"
export TF_VAR_admin_password="${POSTGRESQL_HA_ADMIN_PASSWORD}"
terraform_run

if [[ "$TERRAFORM_ACTION" == "apply" ]]; then
  wait_for_ssh "$POSTGRESQL_HA_IP"

  log_info "Waiting for PostgreSQL HA to become healthy..."
  if run_on "$POSTGRESQL_HA_IP" "bash -c 'for i in {1..60}; do if curl -fsS http://localhost:7000/health >/dev/null 2>&1; then echo healthy; exit 0; fi; if (( i % 10 == 0 )); then echo \"waiting \$((i*5))s\"; fi; sleep 5; done; echo timeout; exit 1'"; then
    log_info "PostgreSQL HA is healthy"
  else
    log_error "PostgreSQL HA did not become healthy"
    exit 1
  fi
fi

}

# ---------------------------------------------------------------------------
# 4. Redis Cluster
# ---------------------------------------------------------------------------
phase_redis() {
if [[ "$SKIP_REDIS_CLUSTER" != "true" ]]; then
  log_info "=== Deploying Redis Cluster ==="
  REDIS_PASSWORD="${REDIS_PASSWORD}"
  REDIS_CLUSTER_NODE_LIST='['
  for i in "${!REDIS_CLUSTER_IPS[@]}"; do
    if [[ $i -gt 0 ]]; then
      REDIS_CLUSTER_NODE_LIST+=','
    fi
    REDIS_CLUSTER_NODE_LIST+='"'"${REDIS_CLUSTER_IPS[$i]}"'"'
  done
  REDIS_CLUSTER_NODE_LIST+=']'

  for i in "${!REDIS_CLUSTER_IPS[@]}"; do
    node_ip="${REDIS_CLUSTER_IPS[$i]}"
    node_name="redis-$((i+1))"
    log_info "Deploying Redis Cluster node ${node_name} (${node_ip})..."

    # Each node needs its own Terraform state; reuse the generic workspace
    # by copying it to a per-node directory. Idempotent: on a re-run
    # (interrupted-cycle resume) an existing per-node state is KEPT — wiping
    # it would reinstall an already-encrypted node for no benefit (observed
    # 2026-10-12: a resume reinstalled all three nodes and mixed cluster
    # states, breaking the formation).
    NODE_WS_DIR="$TERRAFORM_DIR/workspaces/redis-cluster-${node_name}"
    if [[ ! -f "$NODE_WS_DIR/terraform.tfstate" ]]; then
      rm -rf "$NODE_WS_DIR"
      cp -r "$TERRAFORM_DIR/workspaces/redis-cluster" "$NODE_WS_DIR"
      rm -rf "$NODE_WS_DIR/.terraform" "$NODE_WS_DIR/terraform.tfstate" "$NODE_WS_DIR/terraform.tfstate.backup" 2>/dev/null || true
    fi

    cd "$NODE_WS_DIR"
    update_workspace_env "redis-cluster-${node_name}"
    # shellcheck source=/dev/null
    source .env
    export TF_VAR_ip_address="${node_ip}/24"
    export TF_VAR_gateway="${GATEWAY}"
    export TF_VAR_cloud_image_datastore="${FILE_STORAGE_POOL:-local}"
    export TF_VAR_cloud_init_datastore="${FILE_STORAGE_POOL:-local}"
    export TF_VAR_node_name="${node_name}"
    export TF_VAR_node_index="${i}"
    export TF_VAR_vm_id=$((106 + i))
    export TF_VAR_cluster_nodes="${REDIS_CLUSTER_NODE_LIST}"
    terraform_init
    export TF_VAR_redis_password="${REDIS_PASSWORD}"
    terraform_run
    if [[ "$TERRAFORM_ACTION" == "apply" ]]; then
      wait_for_ssh "$node_ip"
    fi
  done

  if [[ "$TERRAFORM_ACTION" == "apply" ]]; then
    log_info "Forming Redis Cluster..."
    REDIS_FIRST_NODE="${REDIS_CLUSTER_IPS[0]}"

    # Build a one-time cluster bootstrap script on the first node so the
    # password and node list do not have to survive shell quoting over SSH.
    CLUSTER_CREATE_SCRIPT="/home/deploy/create-redis-cluster.sh"
    {
      echo "#!/bin/bash"
      echo "set -euo pipefail"
      echo "REDIS_PASSWORD='${REDIS_PASSWORD}'"
      echo "REDIS_FIRST_NODE='${REDIS_FIRST_NODE}'"
      echo "MASTER_NODES=("
      for node in "${REDIS_CLUSTER_IPS[@]}"; do
        echo "  '${node}:6379'"
      done
      echo ")"
      echo "REPLICA_NODES=("
      for node in "${REDIS_CLUSTER_IPS[@]}"; do
        echo "  '${node}:6380'"
      done
      echo ")"
      echo "if redis-cli -h \"\$REDIS_FIRST_NODE\" -p 6379 -a \"\$REDIS_PASSWORD\" cluster info 2>/dev/null | grep -q 'cluster_state:ok'; then"
      echo "  echo 'Redis Cluster already formed and healthy'"
      echo "  exit 0"
      echo "fi"
      echo "echo 'Creating Redis Cluster...'"
      echo "printf '%s\n' yes yes | redis-cli --cluster create \"\${MASTER_NODES[@]}\" \"\${REPLICA_NODES[@]}\" --cluster-replicas 1 -a \"\$REDIS_PASSWORD\""
    } > "$CLUSTER_CREATE_SCRIPT"
    chmod +x "$CLUSTER_CREATE_SCRIPT"
    if run_on "$REDIS_FIRST_NODE" "redis-cli -a $(printf '%q' "$REDIS_PASSWORD") --no-auth-warning cluster info 2>/dev/null | grep -q 'cluster_state:ok'"; then
      log_info "Redis Cluster already formed — skipping"
    else
      scp_to "$REDIS_FIRST_NODE" "$CLUSTER_CREATE_SCRIPT" "/tmp/create-redis-cluster.sh"
      run_on "$REDIS_FIRST_NODE" "bash /tmp/create-redis-cluster.sh"
    fi
    rm -f "$CLUSTER_CREATE_SCRIPT"

    log_info "Waiting for Redis Cluster to become healthy..."
    if run_on "$REDIS_FIRST_NODE" "bash -c 'for i in {1..60}; do if redis-cli -h ${REDIS_FIRST_NODE} -p 6379 -a ${REDIS_PASSWORD} cluster info 2>/dev/null | grep -q \"cluster_state:ok\"; then echo healthy; exit 0; fi; if (( i % 10 == 0 )); then echo \"waiting \$((i*5))s\"; fi; sleep 5; done; echo timeout; exit 1'"; then
      log_info "Redis Cluster is healthy"
    else
      log_error "Redis Cluster did not become healthy"
      exit 1
    fi
  fi
else
  log_info "Skipping Redis Cluster (--skip-redis-cluster)"
fi

}

# ---------------------------------------------------------------------------
# 5. Monitoring
# ---------------------------------------------------------------------------
phase_monitoring() {
if [[ "$SKIP_MONITORING" != "true" ]]; then
  log_info "=== Deploying Monitoring ==="
  cd "$TERRAFORM_DIR/workspaces/monitoring"
  update_workspace_env monitoring
  # shellcheck source=/dev/null
  source .env
  export TF_VAR_ip_address="${MONITORING_IP}/24"
  export TF_VAR_gateway="${GATEWAY}"
  export TF_VAR_cloud_image_datastore="${FILE_STORAGE_POOL:-local}"
  export TF_VAR_cloud_init_datastore="${FILE_STORAGE_POOL:-local}"
  export TF_VAR_vm_id=109
  terraform_init
  export TF_VAR_grafana_admin_password="${GRAFANA_ADMIN_PASSWORD}"
  terraform_run

  if [[ "$TERRAFORM_ACTION" == "apply" ]]; then
    wait_for_ssh "$MONITORING_IP"

    log_info "Waiting for monitoring stack to become healthy..."
    if run_on "$MONITORING_IP" "bash -c 'for i in {1..60}; do if curl -fsS http://localhost:3000/api/health >/dev/null 2>&1; then echo healthy; exit 0; fi; if (( i % 10 == 0 )); then echo \"waiting \$((i*5))s\"; fi; sleep 5; done; echo timeout; exit 1'"; then
      log_info "Monitoring stack is healthy"
    else
      log_error "Monitoring stack did not become healthy"
      exit 1
    fi
  fi
else
  log_info "Skipping Monitoring (--skip-monitoring)"
fi

}

# ---------------------------------------------------------------------------
# 6. Step-CA
# ---------------------------------------------------------------------------
phase_step_ca() {
if [[ "$SKIP_STEP_CA" != "true" ]]; then
  log_info "=== Deploying Step-CA ==="
  cd "$TERRAFORM_DIR/workspaces/step-ca"
  update_workspace_env step-ca
  # shellcheck source=/dev/null
  source .env
  export TF_VAR_ip_address="${STEP_CA_IP}/24"
  export TF_VAR_gateway="${GATEWAY}"
  export TF_VAR_cloud_image_datastore="${FILE_STORAGE_POOL:-local}"
  export TF_VAR_cloud_init_datastore="${FILE_STORAGE_POOL:-local}"
  export TF_VAR_vm_id=110
  terraform_init
  export TF_VAR_ca_password="${STEP_CA_PASSWORD}"
  export TF_VAR_provisioner_password="${STEP_CA_PROVISIONER_PASSWORD}"
  terraform_run

  if [[ "$TERRAFORM_ACTION" == "apply" ]]; then
    wait_for_ssh "$STEP_CA_IP"

    log_info "Waiting for Step-CA to become healthy..."
    if run_on "$STEP_CA_IP" "bash -c 'for i in {1..60}; do if curl -fsS --cacert /opt/step-ca/certs/root_ca.crt https://localhost:9000/health >/dev/null 2>&1; then echo healthy; exit 0; fi; if (( i % 10 == 0 )); then echo \"waiting \$((i*5))s\"; fi; sleep 5; done; echo timeout; exit 1'"; then
      log_info "Step-CA is healthy"
    else
      log_error "Step-CA did not become healthy"
      exit 1
    fi
  fi
else
  log_info "Skipping Step-CA (--skip-step-ca)"
fi

}

# ---------------------------------------------------------------------------
# 7. PowerDNS
# ---------------------------------------------------------------------------
phase_powerdns() {
if [[ "$SKIP_POWERDNS" != "true" ]]; then
  log_info "=== Deploying PowerDNS ==="
  cd "$TERRAFORM_DIR/workspaces/powerdns"
  update_workspace_env powerdns
  # shellcheck source=/dev/null
  source .env
  export TF_VAR_ip_address="${POWERDNS_IP}/24"
  export TF_VAR_gateway="${GATEWAY}"
  export TF_VAR_cloud_image_datastore="${FILE_STORAGE_POOL:-local}"
  export TF_VAR_cloud_init_datastore="${FILE_STORAGE_POOL:-local}"
  export TF_VAR_vm_id=111
  export TF_VAR_db_host="${POSTGRESQL_HA_IP}"
  export TF_VAR_db_port="5433"
  export TF_VAR_db_name="powerdns"
  export TF_VAR_db_username="powerdns"
  terraform_init
  export TF_VAR_db_password="${POWERDNS_DB_PASSWORD}"
  export TF_VAR_api_key="${POWERDNS_API_KEY}"
  terraform_run

  if [[ "$TERRAFORM_ACTION" == "apply" ]]; then
    wait_for_ssh "$POWERDNS_IP"

    log_info "Waiting for PowerDNS API to become healthy..."
    if run_on "$POWERDNS_IP" "bash -c 'for i in {1..60}; do if curl -fsS -H \"X-API-Key: ${POWERDNS_API_KEY}\" http://localhost:8081/api/v1/servers/localhost >/dev/null 2>&1; then echo healthy; exit 0; fi; if (( i % 10 == 0 )); then echo \"waiting \$((i*5))s\"; fi; sleep 5; done; echo timeout; exit 1'"; then
      log_info "PowerDNS is healthy"
    else
      log_error "PowerDNS did not become healthy"
      exit 1
    fi
  fi
else
  log_info "Skipping PowerDNS (--skip-powerdns)"
fi


}

# ---------------------------------------------------------------------------
# Registry TLS for the LAN-facing registry name. The docker CLI in CI job
# containers only falls back to plain HTTP for localhost, so CI pushes need
# a real cert; step-ca (deployed earlier in this run) signs it. Runs BEFORE
# the gitlab-ce workspace: install-gitlab-ce.sh references the cert paths in
# gitlab.rb, so the files must exist before its reconfigure. The CA private
# key never leaves the step-ca VM; only the CSR crosses.
# The SAN carries BOTH the public DNS name and the internal IP: CI jobs reach
# the registry as 192.168.100.116:5050 (HL_INTERNAL_REGISTRY — the public
# name only resolves to the CF Access edge, which job containers cannot
# pass), and Go clients fail TLS on an IP whose cert has no IP SAN
# (first-real-run failure of the container jobs, 2026-09-30).
phase_gitlab_ce() {
issue_registry_cert() {
  [[ "$SKIP_STEP_CA" == "true" || "$SKIP_GITLAB_CE" == "true" ]] && return 0
  local reg_name="registry.gitlab.${DOMAIN}"
  # Bootstrap-side issuance: the install provisions nginx with these certs,
  # so they must exist BEFORE the workspace apply — generating on the GitLab
  # VM is impossible (the VM is created by that same apply). Key+CSR local,
  # signed by step-ca over ssh; the workspace pushes the files via its
  # registry_certs_dir file provisioner.
  local cert_dir="/home/deploy/gitlab-registry-certs"
  mkdir -p "$cert_dir"; chmod 700 "$cert_dir"
  if [[ -s "$cert_dir/registry.crt" && -s "$cert_dir/registry.key" ]]; then
    log_info "Registry TLS cert already present ($cert_dir)"
    return 0
  fi
  log_info "Issuing registry TLS cert for $reg_name (step-ca, bootstrap-side)..."
  ( umask 077
    openssl genrsa -out "$cert_dir/registry.key" 2048 >/dev/null 2>&1
    printf '%s\n' "[req]" "distinguished_name = dn" "req_extensions = ext" "prompt = no" "[dn]" "CN = $reg_name" "O = Homelab" "C = HU" "[ext]" "subjectAltName = DNS:$reg_name,IP:$GITLAB_CE_IP" "keyUsage = digitalSignature, keyEncipherment" "extendedKeyUsage = serverAuth" > "$cert_dir/registry.cnf"
    openssl req -new -key "$cert_dir/registry.key" -out "$cert_dir/registry.csr" -config "$cert_dir/registry.cnf" )
  run_on "$STEP_CA_IP" 'umask 077; cat > /tmp/registry.csr' < "$cert_dir/registry.csr" || { rm -rf "$cert_dir"; log_error "CSR transfer to step-ca failed"; return 1; }
  run_on "$STEP_CA_IP" "sudo bash -c 'openssl x509 -req -in /tmp/registry.csr -CA /opt/step-ca/certs/intermediate_ca.crt -CAkey /opt/step-ca/secrets/intermediate_ca_key -passin file:/opt/step-ca/secrets/password -CAcreateserial -out /tmp/registry.crt -days 730 -extensions ext -extfile <(printf "%s\n" "[ext]" "subjectAltName = DNS:$reg_name,IP:$GITLAB_CE_IP" "keyUsage = digitalSignature, keyEncipherment" "extendedKeyUsage = serverAuth")' && cat /tmp/registry.crt" > "$cert_dir/registry.crt" || { rm -rf "$cert_dir"; log_error "registry cert signing failed"; return 1; }
  # chain: leaf + intermediate, so LAN clients verify with only the root
  run_on "$STEP_CA_IP" 'sudo cat /opt/step-ca/certs/intermediate_ca.crt' >> "$cert_dir/registry.crt"
  rm -f "$cert_dir/registry.csr" "$cert_dir/registry.cnf"
  chmod 600 "$cert_dir/registry.key"
  log_info "Registry TLS cert issued into $cert_dir"
}

# 7a. GitLab CE (source-of-truth git server)
# ---------------------------------------------------------------------------
if [[ "$SKIP_GITLAB_CE" != "true" ]]; then
  log_info "=== Deploying GitLab CE (source-of-truth git server) ==="
  ensure_secret_infra GITLAB_CE_ADMIN_PASSWORD gitlab_ce_admin_password "openssl rand -base64 24"
  ensure_secret_infra GITLAB_CE_KEYCLOAK_CLIENT_SECRET gitlab_ce_keycloak_client_secret "openssl rand -base64 32"
  # Diagnostic: lengths only, never the values. An empty secret here means
  # the failure is upstream of terraform, not in the module plumbing.
  log_info "gitlab-ce secrets loaded (admin pw len=${#GITLAB_CE_ADMIN_PASSWORD}, keycloak secret len=${#GITLAB_CE_KEYCLOAK_CLIENT_SECRET})"
  if [[ -z "$GITLAB_CE_ADMIN_PASSWORD" || -z "$GITLAB_CE_KEYCLOAK_CLIENT_SECRET" ]]; then
    log_error "Empty gitlab-ce secret(s) after ensure_secret — aborting before terraform masks the failure"
    exit 1
  fi

  # Confidential OIDC client in Keycloak for GitLab (idempotent: create, or
  # rotate the secret on the existing client so re-deploys keep working).
  # Keycloak 26 REMOVES the bootstrap admin (master/admin) once the realm
  # admin exists — a re-deploy must authenticate as the realm admin instead,
  # otherwise kcadm fails with invalid_grant on the second run.
  # Realm users can never authenticate here: the realm REQUIRES OTP, and a
  # direct-grant login without OTP fails with invalid_grant. Deploy-time
  # kcadm uses the homelab-deploy-admin SERVICE ACCOUNT (client credentials
  # grant bypasses OTP). The client is created by configure-keycloak.
  KEYCLOAK_CLIENT_SECRET=$(fetch_secret_infra keycloak_admin_client_secret 2>/dev/null || true)
  if [[ -n "$KEYCLOAK_CLIENT_SECRET" ]]; then
    # Read-only diagnostics on SA login failure: probe WHY it was rejected
    # (client missing from the realm? secret drifted from the vault value?)
    # and log the findings before failing. Never mutates state here — a drift
    # must be fixed at the layer that introduced it, not masked.
    KEYCLOAK_ADMIN_PW=$(fetch_secret_infra keycloak_admin_password 2>/dev/null || true)
    kc_script_b64=$(
      export KC_CLIENT_SECRET="$KEYCLOAK_CLIENT_SECRET" \
             KC_SECRET="$GITLAB_CE_KEYCLOAK_CLIENT_SECRET" \
             KC_REALM="${KEYCLOAK_REALM:-homelab}" \
             KC_DOMAIN="$DOMAIN" \
             KC_ADMIN_USER="${KEYCLOAK_ADMIN_USER:-admin}" \
             KC_ADMIN_PW="$KEYCLOAK_ADMIN_PW"
      jq -rn '
        "set -e\n" +
        "KCA=/opt/keycloak/bin/kcadm.sh\n" +
        "if ! podman exec keycloak $KCA config credentials --server http://localhost:8080 --realm \"\($ENV.KC_REALM)\" --client homelab-deploy-admin --secret \"\($ENV.KC_CLIENT_SECRET)\" >/dev/null 2>&1; then\n" +
        "  echo \"DIAG: homelab-deploy-admin login rejected — running read-only probes\"\n" +
        "  if ! podman exec keycloak $KCA config credentials --server http://localhost:8080 --realm master --user \"\($ENV.KC_ADMIN_USER)\" --password \"\($ENV.KC_ADMIN_PW)\" >/dev/null 2>&1; then\n" +
        "    echo \"DIAG: master admin login also failed — cannot probe further\"\n" +
        "    exit 10\n" +
        "  fi\n" +
        "  if ! podman exec keycloak $KCA get \"realms/\($ENV.KC_REALM)\" --fields realm,enabled 2>/dev/null | grep -q .; then\n" +
        "    echo \"DIAG: realm \($ENV.KC_REALM) does not exist or is unreachable\"\n" +
        "    exit 10\n" +
        "  fi\n" +
        "  dcid=$(podman exec keycloak $KCA get clients -r \"\($ENV.KC_REALM)\" -q clientId=homelab-deploy-admin --fields id --format csv --noquotes 2>/dev/null | head -1)\n" +
        "  if [[ -z \"$dcid\" ]]; then\n" +
        "    echo \"DIAG: client homelab-deploy-admin MISSING from realm \($ENV.KC_REALM) — configure-keycloak create step silently failed\"\n" +
        "    exit 10\n" +
        "  fi\n" +
        "  echo \"DIAG: client exists (id=$dcid)\"\n" +
        "  cs=$(podman exec keycloak $KCA get \"clients/$dcid\" -r \"\($ENV.KC_REALM)\" --fields secret --format csv --noquotes 2>/dev/null | head -1)\n" +
        "  vh=$(printf %s \"\($ENV.KC_CLIENT_SECRET)\" | sha256sum | cut -d\" \" -f1)\n" +
        "  ch=$(printf %s \"$cs\" | sha256sum | cut -d\" \" -f1)\n" +
        "  if [[ \"$vh\" == \"$ch\" ]]; then\n" +
        "    echo \"DIAG: client secret MATCHES vault value (len=${#cs}) — login failure is NOT drift\"\n" +
        "  else\n" +
        "    echo \"DIAG: client secret DIFFERS from vault (vault len=\($ENV.KC_CLIENT_SECRET | length), client len=${#cs}) — drift between configure-keycloak and this step\"\n" +
        "  fi\n" +
        "  exit 10\n" +
        "fi\n" +
        "if podman exec keycloak $KCA get clients -r \"\($ENV.KC_REALM)\" -q clientId=gitlab-ce --fields id --format csv --noquotes 2>/dev/null | grep -q .; then\n" +
        "  cid=$(podman exec keycloak /opt/keycloak/bin/kcadm.sh get clients -r \"\($ENV.KC_REALM)\" -q clientId=gitlab-ce --fields id --format csv --noquotes 2>/dev/null | head -1)\n" +
        "  podman exec keycloak /opt/keycloak/bin/kcadm.sh update \"clients/$cid\" -r \"\($ENV.KC_REALM)\" -s enabled=true -s secret=\"\($ENV.KC_SECRET)\" >/dev/null\n" +
        "  echo \"updated keycloak client gitlab-ce\"\n" +
        "else\n" +
        "  podman exec keycloak /opt/keycloak/bin/kcadm.sh create clients -r \"\($ENV.KC_REALM)\" \\\n" +
        "    -s clientId=gitlab-ce -s enabled=true -s publicClient=false \\\n" +
        "    -s secret=\"\($ENV.KC_SECRET)\" \\\n" +
        "    -s \"redirectUris=[\\\"https://gitlab.\($ENV.KC_DOMAIN)/users/auth/openid_connect/callback\\\"]\" \\\n" +
        "    -s \"webOrigins=[\\\"https://gitlab.\($ENV.KC_DOMAIN)\\\"]\" \\\n" +
        "    -s standardFlowEnabled=true >/dev/null\n" +
        "  echo \"created keycloak client gitlab-ce\"\n" +
        "fi"
      ' | base64 -w0
    )
    # The base64 payload is generated in-line two lines above (Keycloak CLI
    # commands), not fetched from the network — this is self-scripting, not
    # pipe-from-remote. yara:allow encoded_payload_exec
    if ! run_on "$KEYCLOAK_IP" "echo ${kc_script_b64} | base64 -d | bash"; then
      log_error "Failed to create/update the gitlab-ce Keycloak client"
      exit 1
    fi
  else
    log_warn "Keycloak admin password unavailable — skipping OIDC client setup (GitLab installs without SSO)"
  fi

  issue_registry_cert
  export TF_VAR_registry_certs_dir="/home/deploy/gitlab-registry-certs"

  cd "$TERRAFORM_DIR/workspaces/gitlab-ce"
  update_workspace_env gitlab-ce
  # shellcheck source=/dev/null
  source .env
  export TF_VAR_ip_address="${GITLAB_CE_IP}/24"
  export TF_VAR_gateway="${GATEWAY}"
  export TF_VAR_cloud_image_datastore="${FILE_STORAGE_POOL:-local}"
  export TF_VAR_cloud_init_datastore="${FILE_STORAGE_POOL:-local}"
  export TF_VAR_vm_id=116
  export TF_VAR_domain="gitlab.${DOMAIN}"
  export TF_VAR_registry_domain="registry.gitlab.${DOMAIN}"
  export TF_VAR_admin_password="${GITLAB_CE_ADMIN_PASSWORD}"
  export TF_VAR_admin_email="admin@${DOMAIN}"
  export TF_VAR_keycloak_issuer_url="https://auth.${DOMAIN}/realms/${KEYCLOAK_REALM:-homelab}"
  export TF_VAR_keycloak_client_id="gitlab-ce"
  export TF_VAR_keycloak_client_secret="${GITLAB_CE_KEYCLOAK_CLIENT_SECRET}"
  export TF_VAR_backup_retention_days=7
  export TF_VAR_restic_repository="${GITLAB_CE_RESTIC_REPOSITORY:-}"
  export TF_VAR_restic_password="${GITLAB_CE_RESTIC_PASSWORD:-}"
  export TF_VAR_restic_aws_access_key_id="${GITLAB_CE_RESTIC_AWS_ACCESS_KEY_ID:-}"
  export TF_VAR_restic_aws_secret_access_key="${GITLAB_CE_RESTIC_AWS_SECRET_ACCESS_KEY:-}"
  export TF_VAR_software_version="$(jq -r '.["gitlab-ce"] // ""' "$REPO_ROOT/packages/services/versions.json")"
  if [[ -z "$TF_VAR_software_version" || "$TF_VAR_software_version" == "latest" || "$TF_VAR_software_version" == "null" ]]; then
    log_error "No concrete gitlab-ce version pinned in packages/services/versions.json (got: ${TF_VAR_software_version})"
    exit 1
  fi
  terraform_init
  # Self-repair: an earlier run may have recorded the provisioner as complete
  # while the installer actually failed (the masked exit code, now fixed in
  # the module). If the resource exists in state but GitLab is not installed,
  # force a provisioner re-run — the VM itself is kept.
  replace_args=()
  if [[ "$TERRAFORM_ACTION" == "apply" ]] \
    && terraform state list 2>/dev/null | grep -q "provisioner_gitlab_ce.null_resource.install_gitlab_ce" \
    && ! run_on "$GITLAB_CE_IP" "curl -fsS --max-time 5 http://localhost:8080/users/sign_in >/dev/null 2>&1" >/dev/null 2>&1; then
    log_warn "Provisioner state says complete but GitLab is missing — re-running the installer (-replace)"
    replace_args=(-replace="module.provisioner_gitlab_ce.null_resource.install_gitlab_ce")
  fi
  terraform_run "${replace_args[@]}"

  if [[ "$TERRAFORM_ACTION" == "apply" ]]; then
    wait_for_ssh "$GITLAB_CE_IP"

    log_info "Waiting for GitLab CE to become healthy (first boot runs migrations, this takes minutes)..."
    if run_on "$GITLAB_CE_IP" "bash -c 'for i in {1..120}; do if curl -fsS http://localhost:8080/users/sign_in >/dev/null 2>&1; then echo healthy; exit 0; fi; sleep 10; done; echo timeout; exit 1'"; then
      log_info "GitLab CE is healthy at https://gitlab.${DOMAIN}"
    else
      log_error "GitLab CE did not become healthy — check: sudo journalctl -u gitlab-ce --no-pager | tail -50 (on ${GITLAB_CE_IP})"
      exit 1
    fi

    # Pre-provision the LOCAL runner token (instance runner). The runner VM
    # still registers against gitlab.com until the repo migration flips it —
    # switching now would leave the gitlab.com repos without CI. Stored under
    # its own key so the flip is a one-line config change (see
    # docs/operations/source-of-truth-migration.md phase 4). Reused once
    # stored so re-deploys do not pile up runner entries in the local GitLab.
    GITLAB_LOCAL_RUNNER_TOKEN=$(fetch_secret gitlab_local_runner_token 2>/dev/null || true)
    if [[ -n "$GITLAB_LOCAL_RUNNER_TOKEN" ]]; then
      echo "Reusing gitlab_local_runner_token from ${SECRETS_BACKEND}"
    else
      log_info "Creating the local GitLab runner token (instance runner)..."
      if GITLAB_LOCAL_RUNNER_TOKEN=$(run_on "$GITLAB_CE_IP" "sudo /opt/install/scripts/create-runner-token.sh homelab-runner" 2>/dev/null); then
        store_secret gitlab_local_runner_token "$GITLAB_LOCAL_RUNNER_TOKEN"
        echo "Stored gitlab_local_runner_token in ${SECRETS_BACKEND}"
      else
        log_warn "Could not create the local runner token (non-fatal) — retry later with: sudo /opt/install/scripts/create-runner-token.sh homelab-runner (on ${GITLAB_CE_IP})"
      fi
    fi
  fi
else
  log_info "Skipping GitLab CE (--skip-gitlab-ce)"
fi

}

# ---------------------------------------------------------------------------
# 8. Orchestrator
# ---------------------------------------------------------------------------
phase_orchestrator() {
log_info "=== Deploying Orchestrator ==="
cd "$TERRAFORM_DIR/workspaces/orchestrator"
update_workspace_env orchestrator
# shellcheck source=/dev/null
source .env
export TF_VAR_ip_address="${ORCHESTRATOR_IP}/24"
export TF_VAR_gateway="${GATEWAY}"
export TF_VAR_cloud_image_datastore="${FILE_STORAGE_POOL:-local}"
export TF_VAR_cloud_init_datastore="${FILE_STORAGE_POOL:-local}"
terraform init -input=false
terraform_run

if [[ "$TERRAFORM_ACTION" == "apply" ]]; then
  wait_for_ssh "$ORCHESTRATOR_IP"

  log_info "Ensuring rsync is installed on orchestrator VM..."
  run_on "$ORCHESTRATOR_IP" 'sudo dnf install -y rsync' >/dev/null 2>&1 || true

log_info "Preparing directories on orchestrator VM..."
run_on "$ORCHESTRATOR_IP" 'mkdir -p /home/deploy/Projects && sudo chown -R deploy:deploy /home/deploy/Projects'

# Copy the orchestrator repository and homelab-core to the orchestrator VM.
log_info "Copying orchestrator repository to orchestrator VM..."
rsync_retry -az -e "ssh -i /home/deploy/.ssh/id_rsa -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=/dev/null" \
  --exclude='.git' \
  --exclude='node_modules' \
  --exclude='.terraform' \
  --exclude='*.tfstate*' \
  --exclude='.env' \
  /home/deploy/Projects/homelab-orchestrator/ "deploy@${ORCHESTRATOR_IP}:/home/deploy/Projects/homelab-orchestrator/"

log_info "Copying homelab-core repository to orchestrator VM..."
rsync_retry -az -e "ssh -i /home/deploy/.ssh/id_rsa -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=/dev/null" \
  --exclude='.git' \
  --exclude='.terraform' \
  --exclude='*.tfstate*' \
  /home/deploy/Projects/homelab-core/ "deploy@${ORCHESTRATOR_IP}:/home/deploy/Projects/homelab-core/"

# The API container and in-container Terraform need a real SSH key file on the
# orchestrator host (SSH_KEY_PATH points at /home/deploy/.ssh/id_rsa). Copy the
# deploy key that is already authorized on every workspace VM.
log_info "Copying deploy SSH key to orchestrator VM..."
scp_to "$ORCHESTRATOR_IP" /home/deploy/.ssh/id_rsa /home/deploy/.ssh/id_rsa
scp_to "$ORCHESTRATOR_IP" /home/deploy/.ssh/id_rsa.pub /home/deploy/.ssh/id_rsa.pub
run_on "$ORCHESTRATOR_IP" 'chmod 700 /home/deploy/.ssh && chmod 600 /home/deploy/.ssh/id_rsa && chmod 644 /home/deploy/.ssh/id_rsa.pub'

# The orchestrator API verifies the Proxmox TLS certificate in production
# (insecure TLS is rejected when NODE_ENV=production). Fetch the PVE cluster CA
# so the API container can trust it via NODE_EXTRA_CA_CERTS.
log_info "Fetching Proxmox CA certificate..."
ssh -i /home/deploy/.ssh/homeserver \
    -o StrictHostKeyChecking=accept-new \
    -o UserKnownHostsFile=/dev/null \
    "root@${PM_HOST}" 'cat /etc/pve/pve-root-ca.pem' > /tmp/pve-ca.crt
scp_to "$ORCHESTRATOR_IP" /tmp/pve-ca.crt /home/deploy/Projects/homelab-orchestrator/secrets/pve-ca.crt
rm -f /tmp/pve-ca.crt
run_on "$ORCHESTRATOR_IP" 'chmod 644 /home/deploy/Projects/homelab-orchestrator/secrets/pve-ca.crt'

# Prepare secrets on orchestrator
ORCHESTRATOR_REPO="/home/deploy/Projects/homelab-orchestrator"
run_on "$ORCHESTRATOR_IP" "mkdir -p ${ORCHESTRATOR_REPO}/secrets"

log_info "Copying postgres password to orchestrator..."
if [[ "$ORCHESTRATOR_EXTERNAL_POSTGRES" == "true" ]]; then
  printf '%s' "$ORCHESTRATOR_DB_PASSWORD" | run_on "$ORCHESTRATOR_IP" "cat > ${ORCHESTRATOR_REPO}/secrets/postgres_password"
else
  printf '%s' "$POSTGRES_PASSWORD" | run_on "$ORCHESTRATOR_IP" "cat > ${ORCHESTRATOR_REPO}/secrets/postgres_password"
fi
log_info "Copying redis password to orchestrator..."
printf '%s' "$REDIS_PASSWORD" | run_on "$ORCHESTRATOR_IP" "cat > ${ORCHESTRATOR_REPO}/secrets/redis_password"
log_info "Copying JWT secret to orchestrator..."
printf '%s' "$JWT_SECRET" | run_on "$ORCHESTRATOR_IP" "cat > ${ORCHESTRATOR_REPO}/secrets/jwt_secret"
log_info "Copying API key hash secret to orchestrator..."
printf '%s' "$API_KEY_HASH_SECRET" | run_on "$ORCHESTRATOR_IP" "cat > ${ORCHESTRATOR_REPO}/secrets/api_key_hash_secret"
log_info "Copying restic password to orchestrator..."
printf '%s' "$RESTIC_PASSWORD" | run_on "$ORCHESTRATOR_IP" "cat > ${ORCHESTRATOR_REPO}/secrets/restic_password"

if [[ "$SECRETS_BACKEND" == "openbao" ]]; then
  log_info "Copying OpenBao role_id to orchestrator..."
  printf '%s' "$ROLE_ID" | run_on "$ORCHESTRATOR_IP" "cat > ${ORCHESTRATOR_REPO}/secrets/openbao_role_id"
  log_info "Copying OpenBao secret_id to orchestrator..."
  printf '%s' "$SECRET_ID" | run_on "$ORCHESTRATOR_IP" "cat > ${ORCHESTRATOR_REPO}/secrets/openbao_secret_id"
  log_info "Copying OpenBao CA certificate to orchestrator..."
  run_on "$OPENBAO_IP" 'cat /opt/openbao/certs/openbao.crt' | run_on "$ORCHESTRATOR_IP" "cat > ${ORCHESTRATOR_REPO}/secrets/openbao-ca.crt"
  log_info "Setting secrets permissions..."
  run_on "$ORCHESTRATOR_IP" "chmod 600 ${ORCHESTRATOR_REPO}/secrets/openbao_role_id ${ORCHESTRATOR_REPO}/secrets/openbao_secret_id ${ORCHESTRATOR_REPO}/secrets/postgres_password ${ORCHESTRATOR_REPO}/secrets/redis_password ${ORCHESTRATOR_REPO}/secrets/jwt_secret ${ORCHESTRATOR_REPO}/secrets/api_key_hash_secret ${ORCHESTRATOR_REPO}/secrets/restic_password && chmod 644 ${ORCHESTRATOR_REPO}/secrets/openbao-ca.crt"
else
  log_info "Setting secrets permissions..."
  run_on "$ORCHESTRATOR_IP" "chmod 600 ${ORCHESTRATOR_REPO}/secrets/postgres_password ${ORCHESTRATOR_REPO}/secrets/redis_password ${ORCHESTRATOR_REPO}/secrets/jwt_secret ${ORCHESTRATOR_REPO}/secrets/api_key_hash_secret ${ORCHESTRATOR_REPO}/secrets/restic_password"
fi

# Write orchestrator .env
log_info "Writing orchestrator .env..."
# Write orchestrator .env (non-sensitive config only; secrets come from Docker
# secrets and the configured SecretsBackend).
log_info "Writing orchestrator .env..."
if [[ "$ORCHESTRATOR_EXTERNAL_POSTGRES" == "true" ]]; then
  run_on "$ORCHESTRATOR_IP" "cat > ${ORCHESTRATOR_REPO}/.env" <<EOF
POSTGRES_USER=orchestrator
POSTGRES_HOST=${POSTGRESQL_HA_IP}
POSTGRES_PORT=5433
POSTGRES_DB=orchestrator
DATABASE_SSL_MODE=disable
REDIS_CLUSTER_NODES=${REDIS_CLUSTER_NODES}
ORCHESTRATOR_API_URL=${ORCHESTRATOR_API_URL}
ORCHESTRATOR_PUBLIC_URL=${ORCHESTRATOR_PUBLIC_URL}
TRAEFIK_DOMAIN=${DOMAIN}
WEB_PORT=${WEB_PORT}
HOMELAB_CORE_PATH=/home/deploy/Projects/homelab-core
SSH_KEY_PATH=/home/deploy/.ssh/id_rsa
PVE_ENDPOINT=${PM_API_URL}
PVE_INSECURE_TLS=true
PROJECTS_ROOT=/home/deploy/Projects
SMTP_HOST=
SMTP_PORT=587
SMTP_USER=
SMTP_FROM=
SECRETS_BACKEND=${SECRETS_BACKEND}
OPENBAO_URL=${OPENBAO_URL:-}
OPENBAO_CA_CERT_PATH=/run/secrets/openbao-ca.crt
NODE_EXTRA_CA_CERTS=/run/secrets/pve-ca.crt
INFISICAL_API_URL=${INFISICAL_API_URL:-}
INFISICAL_PROJECT_ID=${INFISICAL_PROJECT_ID:-}
INFISICAL_ENVIRONMENT=${INFISICAL_ENVIRONMENT:-}
INFISICAL_CA_CERT_PATH=${INFISICAL_CA_CERT_PATH:-}
BWS_API_URL=${BWS_API_URL:-https://api.bitwarden.com}
BWS_ORGANIZATION_ID=${BWS_ORGANIZATION_ID:-}
BWS_PROJECT_ID=${BWS_PROJECT_ID:-}
EOF
else
  run_on "$ORCHESTRATOR_IP" "cat > ${ORCHESTRATOR_REPO}/.env" <<EOF
POSTGRES_USER=orchestrator
POSTGRES_HOST=postgres
POSTGRES_PORT=5432
POSTGRES_DB=homelab_orchestrator
DATABASE_SSL_MODE=disable
REDIS_CLUSTER_NODES=${REDIS_CLUSTER_NODES}
ORCHESTRATOR_API_URL=${ORCHESTRATOR_API_URL}
ORCHESTRATOR_PUBLIC_URL=${ORCHESTRATOR_PUBLIC_URL}
TRAEFIK_DOMAIN=${DOMAIN}
WEB_PORT=${WEB_PORT}
HOMELAB_CORE_PATH=/home/deploy/Projects/homelab-core
SSH_KEY_PATH=/home/deploy/.ssh/id_rsa
PVE_ENDPOINT=${PM_API_URL}
PVE_INSECURE_TLS=true
PROJECTS_ROOT=/home/deploy/Projects
SMTP_HOST=
SMTP_PORT=587
SMTP_USER=
SMTP_FROM=
SECRETS_BACKEND=${SECRETS_BACKEND}
OPENBAO_URL=${OPENBAO_URL:-}
OPENBAO_CA_CERT_PATH=/run/secrets/openbao-ca.crt
NODE_EXTRA_CA_CERTS=/run/secrets/pve-ca.crt
INFISICAL_API_URL=${INFISICAL_API_URL:-}
INFISICAL_PROJECT_ID=${INFISICAL_PROJECT_ID:-}
INFISICAL_ENVIRONMENT=${INFISICAL_ENVIRONMENT:-}
INFISICAL_CA_CERT_PATH=${INFISICAL_CA_CERT_PATH:-}
BWS_API_URL=${BWS_API_URL:-https://api.bitwarden.com}
BWS_ORGANIZATION_ID=${BWS_ORGANIZATION_ID:-}
BWS_PROJECT_ID=${BWS_PROJECT_ID:-}
EOF
fi

run_on "$ORCHESTRATOR_IP" "chmod 640 ${ORCHESTRATOR_REPO}/.env"

# Podman on RHEL/Oracle Linux enforces short-name resolution and cannot prompt
# without a TTY. Point unqualified image names to docker.io.
log_info "Configuring Podman short-name resolution on orchestrator..."
run_on "$ORCHESTRATOR_IP" "sudo mkdir -p /etc/containers/registries.conf.d && printf '%s\n' 'unqualified-search-registries = [\"docker.io\"]' | sudo tee /etc/containers/registries.conf.d/99-homelab.conf >/dev/null"

# Write docker-compose.override.yml
log_info "Writing docker-compose.override.yml on orchestrator..."

OVERRIDE_SERVICES="services:"
if [[ "$ORCHESTRATOR_EXTERNAL_POSTGRES" != "true" ]]; then
  OVERRIDE_SERVICES+=$'\n  postgres:\n    env_file:\n      - .env'
fi
if [[ "$ORCHESTRATOR_EXTERNAL_REDIS" != "true" ]]; then
  OVERRIDE_SERVICES+=$'\n  redis:\n    env_file:\n      - .env'
fi
OVERRIDE_SERVICES+=$'\n  api:\n    env_file:\n      - .env\n    secrets:\n      - postgres_password\n      - redis_password\n      - jwt_secret'
if [[ "$SECRETS_BACKEND" == "openbao" ]]; then
  OVERRIDE_SERVICES+=$'\n      - openbao_role_id\n      - openbao_secret_id\n      - openbao_ca_cert'
fi
OVERRIDE_SERVICES+=$'\n      - api_key_hash_secret\n      - restic_password'
if [[ "$SECRETS_BACKEND" == "openbao" ]]; then
  OVERRIDE_SERVICES+=$'\n    volumes:\n      - ./secrets/openbao-ca.crt:/run/secrets/openbao-ca.crt:ro,z\n      - ./secrets/pve-ca.crt:/run/secrets/pve-ca.crt:ro,z'
else
  OVERRIDE_SERVICES+=$'\n    volumes:\n      - ./secrets/pve-ca.crt:/run/secrets/pve-ca.crt:ro,z'
fi
# Build depends_on only for services that are still local
DEPENDS_ON=""
if [[ "$ORCHESTRATOR_EXTERNAL_POSTGRES" != "true" ]]; then
  DEPENDS_ON+=$'\n      postgres:\n        condition: service_healthy'
fi
if [[ "$ORCHESTRATOR_EXTERNAL_REDIS" != "true" ]]; then
  DEPENDS_ON+=$'\n      redis:\n        condition: service_healthy'
fi
if [[ -n "$DEPENDS_ON" ]]; then
  OVERRIDE_SERVICES+="$DEPENDS_ON"
fi
OVERRIDE_SERVICES+=$'\n  web:\n    env_file:\n      - .env'

OVERRIDE_SECRETS=$'\n\nsecrets:\n  jwt_secret:\n    file: ./secrets/jwt_secret\n  api_key_hash_secret:\n    file: ./secrets/api_key_hash_secret\n  restic_password:\n    file: ./secrets/restic_password'
if [[ "$SECRETS_BACKEND" == "openbao" ]]; then
  OVERRIDE_SECRETS+=$'\n  openbao_ca_cert:\n    file: ./secrets/openbao-ca.crt\n  openbao_role_id:\n    file: ./secrets/openbao_role_id\n  openbao_secret_id:\n    file: ./secrets/openbao_secret_id'
fi

printf '%s' "${OVERRIDE_SERVICES}${OVERRIDE_SECRETS}" | run_on "$ORCHESTRATOR_IP" "cat > ${ORCHESTRATOR_REPO}/docker-compose.override.yml"

# The API Dockerfile bakes homelab-core Terraform modules into the image.
# Copy the sibling homelab-core directory into the build context.
log_info "Preparing homelab-core in orchestrator build context..."
run_on "$ORCHESTRATOR_IP" "rm -rf ${ORCHESTRATOR_REPO}/homelab-core && cp -r /home/deploy/Projects/homelab-core ${ORCHESTRATOR_REPO}/homelab-core"

# Build and start orchestrator stack
log_info "Checking disk space on orchestrator VM..."
FREE_GB=$(run_on "$ORCHESTRATOR_IP" "df -BG / | awk 'NR==2 {print \$4}' | tr -d 'G'" 2>/dev/null || echo "0")
if [[ "$FREE_GB" =~ ^[0-9]+$ && "$FREE_GB" -lt 20 ]]; then
  log_warn "Only ${FREE_GB}GB free on orchestrator root; pruning podman images..."
  run_on "$ORCHESTRATOR_IP" "podman system prune -af --volumes" >/dev/null 2>&1 || true
elif [[ "$FREE_GB" =~ ^[0-9]+$ ]]; then
  log_info "${FREE_GB}GB free on orchestrator root"
fi

# Real-CI flow: consume the exact artifacts the pipeline built. Resolve
# the digests from the last green main pipeline's dotenv artifacts,
# cosign-verify them (api: signature + SLSA attestation; web: signature),
# then digest-pull on the target VM. What CI tested is what runs.
#
# Resolution failures (no creds, no green pipeline, no digests, pull error)
# return 1 so the caller can fall back to LOCAL_BUILD on a fresh cycle.
# Provenance-verification failures are a SECURITY GATE: they exit the whole
# chain and must never degrade into a local build.
deploy_ci_pinned_images() {
  log_info "Resolving CI image digests from the last green main pipeline..."
  # Mint-on-demand: on a fresh cycle the OpenBao infra subtree has no
  # registry credentials yet — selfhost_gitlab_bootstrap (in the runner
  # phase, AFTER this one) is what mints and stores them. Without this the
  # 404 from get_kv_infra killed the whole chain silently via set -e +
  # pipefail (curl 22, stderr dev-nulled into the assignment).
  REG_CREDS=$(get_kv_infra registry_pull_credentials || true)
  GT=$(get_kv_infra gitlab_runner_group_token || true)
  if [[ -z "$REG_CREDS" || -z "$GT" ]]; then
    log_warn "registry credentials not in openbao yet (fresh cycle) — minting via selfhost_gitlab_bootstrap"
    selfhost_gitlab_bootstrap || true
    REG_CREDS=$(get_kv_infra registry_pull_credentials || true)
    GT=$(get_kv_infra gitlab_runner_group_token || true)
  fi
  [[ -n "$REG_CREDS" && -n "$GT" ]] || { log_error "registry_pull_credentials / gitlab_runner_group_token missing from openbao"; return 1; }
  GITLAB_API="${GITLAB_RUNNER_URL:-http://${GITLAB_CE_IP}:8080}/api/v4"
  ORCH_PROJ_ENC=$(python3 -c "import urllib.parse;print(urllib.parse.quote('homelab/homelab-orchestrator',safe=''))")
  PIPE_ID=$(curl -fsS --max-time 15 -H "PRIVATE-TOKEN: $GT" "$GITLAB_API/projects/$ORCH_PROJ_ENC/pipelines?ref=main&status=success&per_page=1" | python3 -c 'import sys,json;d=json.load(sys.stdin);print(d[0]["id"] if d else "")')
  [[ -n "$PIPE_ID" ]] || { log_error "no successful main pipeline found"; return 1; }
  JOBS_JSON=$(curl -fsS --max-time 15 -H "PRIVATE-TOKEN: $GT" "$GITLAB_API/projects/$ORCH_PROJ_ENC/pipelines/$PIPE_ID/jobs?per_page=100&scope[]=success")
  API_JOB=$(printf '%s' "$JOBS_JSON" | python3 -c 'import sys,json;print(next((str(j["id"]) for j in json.load(sys.stdin) if j["name"]=="container-api"),""))')
  WEB_JOB=$(printf '%s' "$JOBS_JSON" | python3 -c 'import sys,json;print(next((str(j["id"]) for j in json.load(sys.stdin) if j["name"]=="container-web"),""))')
  [[ -n "$API_JOB" && -n "$WEB_JOB" ]] || { log_error "container-api/container-web job not found in pipeline $PIPE_ID"; return 1; }
  API_IMAGE_DIGEST=$(curl -fsS --max-time 15 -H "PRIVATE-TOKEN: $GT" "$GITLAB_API/projects/$ORCH_PROJ_ENC/jobs/$API_JOB/artifacts/image-digests.env" | awk -F= '/^API_IMAGE_DIGEST=/{print $2}' | tr -d '[:space:]')
  WEB_IMAGE_DIGEST=$(curl -fsS --max-time 15 -H "PRIVATE-TOKEN: $GT" "$GITLAB_API/projects/$ORCH_PROJ_ENC/jobs/$WEB_JOB/artifacts/image-digests.env" | awk -F= '/^WEB_IMAGE_DIGEST=/{print $2}' | tr -d '[:space:]')
  [[ "$API_IMAGE_DIGEST" == sha256:* && "$WEB_IMAGE_DIGEST" == sha256:* ]] || { log_error "image digests missing in pipeline $PIPE_ID artifacts"; return 1; }
  REGISTRY_INTERNAL="registry.gitlab.${DOMAIN}:5050"
  CA_ROOT=$(get_kv step_ca_root_crt)
  [[ -n "$CA_ROOT" ]] || { log_error "step_ca_root_crt missing from openbao"; return 1; }
  # LAN name resolution + step-ca trust on every consumer (VMs resolve via
  # public DNS, so the internal registry name needs a hosts entry).
  distribute_registry_ca() {
    local host_ip="$1"
    run_on "$host_ip" "grep -q 'registry.gitlab.${DOMAIN}' /etc/hosts || echo '${GITLAB_CE_IP} registry.gitlab.${DOMAIN}' | sudo tee -a /etc/hosts >/dev/null"
    run_on "$host_ip" 'cat > /tmp/.step-ca-root.crt' <<< "$CA_ROOT"
    run_on "$host_ip" 'sudo cp /tmp/.step-ca-root.crt /etc/pki/ca-trust/source/anchors/step-ca-root.crt && sudo update-ca-trust && rm -f /tmp/.step-ca-root.crt'
  }
  distribute_registry_ca "$ORCHESTRATOR_IP"
  distribute_registry_ca "$GITLAB_RUNNER_IP"
  distribute_registry_ca "$GITLAB_RUNNER_BUILD_IP"
  log_info "Verifying image provenance (cosign, static repo key security/cosign.pub)..."
  CA_FILE=$(mktemp); chmod 600 "$CA_FILE"; printf '%s' "$CA_ROOT" > "$CA_FILE"
  REGISTRY_USER="${REG_CREDS%%:*}" REGISTRY_PASSWORD="${REG_CREDS#*:}" SSL_CERT_FILE="$CA_FILE" "$REPO_ROOT/scripts/verify-image-provenance.sh" "$REGISTRY_INTERNAL/homelab/homelab-orchestrator/api@$API_IMAGE_DIGEST" \
    || { rm -f "$CA_FILE"; log_error "image provenance verification FAILED (api) — security gate, aborting (no local-build fallback)"; exit 1; }
  COSIGN_BIN="${COSIGN_BIN:-/tmp/opencode/cosign}"
  REGISTRY_USER="${REG_CREDS%%:*}" REGISTRY_PASSWORD="${REG_CREDS#*:}" SSL_CERT_FILE="$CA_FILE" COSIGN_PUBLIC_KEY="$REPO_ROOT/security/cosign.pub" "$COSIGN_BIN" verify --key "$REPO_ROOT/security/cosign.pub" "$REGISTRY_INTERNAL/homelab/homelab-orchestrator/web@$WEB_IMAGE_DIGEST" \
    || { rm -f "$CA_FILE"; log_error "image provenance verification FAILED (web) — security gate, aborting (no local-build fallback)"; exit 1; }
  rm -f "$CA_FILE"
  log_info "Pulling digest-pinned images on the orchestrator VM..."
  run_on "$ORCHESTRATOR_IP" 'umask 077; cat > /tmp/.regcred' < <(printf '%s' "$REG_CREDS")
  run_on "$ORCHESTRATOR_IP" "podman login --username '${REG_CREDS%%:*}' --password-stdin $REGISTRY_INTERNAL < /tmp/.regcred && rm -f /tmp/.regcred \\
    && podman pull $REGISTRY_INTERNAL/homelab/homelab-orchestrator/api@$API_IMAGE_DIGEST \\
    && podman pull $REGISTRY_INTERNAL/homelab/homelab-orchestrator/web@$WEB_IMAGE_DIGEST \\
    && podman tag $REGISTRY_INTERNAL/homelab/homelab-orchestrator/api@$API_IMAGE_DIGEST localhost/homelab-orchestrator_api:latest \\
    && podman tag $REGISTRY_INTERNAL/homelab/homelab-orchestrator/web@$WEB_IMAGE_DIGEST localhost/homelab-orchestrator_web:latest" \
    || return 1
  run_on "$ORCHESTRATOR_IP" "podman rmi -f localhost/orchestrator_api:latest 2>/dev/null || true"
  log_info "CI-verified images pulled: api@$API_IMAGE_DIGEST web@$WEB_IMAGE_DIGEST (pipeline $PIPE_ID)"
}

if [[ "$LOCAL_BUILD" != "true" ]]; then
  if ! deploy_ci_pinned_images; then
    log_warn "CI image flow unavailable (fresh cycle / no green self-hosted pipeline yet) — falling back to LOCAL_BUILD"
    log_warn "digest pinning + provenance verification return once a green main pipeline exists; re-deploy then to consume CI images"
    LOCAL_BUILD=true
  fi
fi

if [[ "$LOCAL_BUILD" == "true" ]]; then
  log_info "LOCAL_BUILD: building orchestrator images on the target VM from source"
  run_on "$ORCHESTRATOR_IP" "cd ${ORCHESTRATOR_REPO} && podman rmi -f localhost/homelab-orchestrator_api:latest localhost/orchestrator_api:latest localhost/homelab-orchestrator_web:latest 2>/dev/null || true"
  log_info "Building orchestrator API image (this may take several minutes)..."
  run_on "$ORCHESTRATOR_IP" "cd ${ORCHESTRATOR_REPO} && BUILDAH_FORMAT=docker podman build --no-cache -f apps/api/Dockerfile -t localhost/homelab-orchestrator_api:latest ."
  log_info "Building orchestrator web image..."
  run_on "$ORCHESTRATOR_IP" "cd ${ORCHESTRATOR_REPO} && BUILDAH_FORMAT=docker podman build --no-cache -f apps/web/Dockerfile -t localhost/homelab-orchestrator_web:latest ."
  # Every --no-cache build orphans the previous image's layers. Without a
  # prune the VM disk fills up over successive deploys (observed: 288
  # dangling images, 23.5 GB, build failed with "no space left on device").
  log_info "Pruning dangling build images..."
  run_on "$ORCHESTRATOR_IP" "podman image prune -f"
fi
log_info "Stopping old orchestrator containers..."
run_on "$ORCHESTRATOR_IP" "cd ${ORCHESTRATOR_REPO} && podman stop homelab-web homelab-api homelab-db homelab-redis 2>/dev/null || true"
log_info "Removing old orchestrator containers..."
run_on "$ORCHESTRATOR_IP" "cd ${ORCHESTRATOR_REPO} && podman rm -f homelab-web homelab-api homelab-db homelab-redis 2>/dev/null || true"

# Start dependencies first to avoid podman-compose waiting silently on
# depends_on conditions. Then start API and web.
LOCAL_SERVICES=""
if [[ "$ORCHESTRATOR_EXTERNAL_POSTGRES" != "true" ]]; then
  LOCAL_SERVICES+=" postgres"
fi
if [[ "$ORCHESTRATOR_EXTERNAL_REDIS" != "true" ]]; then
  LOCAL_SERVICES+=" redis"
fi
LOCAL_SERVICES="${LOCAL_SERVICES# }"

if [[ -n "$LOCAL_SERVICES" ]]; then
  log_info "Starting local dependency containers: ${LOCAL_SERVICES}"
  run_on "$ORCHESTRATOR_IP" "cd ${ORCHESTRATOR_REPO} && BUILDAH_FORMAT=docker podman compose up -d ${LOCAL_SERVICES}"
else
  log_info "No local dependency containers to start (external PostgreSQL + Redis)"
fi

if [[ "$ORCHESTRATOR_EXTERNAL_POSTGRES" != "true" ]]; then
  log_info "Waiting for Postgres to become healthy..."
  if run_on "$ORCHESTRATOR_IP" "cd ${ORCHESTRATOR_REPO} && bash -c 'for i in {1..60}; do if podman compose exec -T postgres pg_isready -U orchestrator >/dev/null 2>&1; then echo ready; exit 0; fi; sleep 2; done; echo timeout; exit 1'"; then
    log_info "Postgres is ready"
  else
    log_error "Postgres did not become ready"
    run_on "$ORCHESTRATOR_IP" "cd ${ORCHESTRATOR_REPO} && podman compose logs --tail 30 postgres" || true
    exit 1
  fi
fi

if [[ "$ORCHESTRATOR_EXTERNAL_REDIS" != "true" ]]; then
  log_info "Waiting for Redis to become healthy..."
  if run_on "$ORCHESTRATOR_IP" "cd ${ORCHESTRATOR_REPO} && bash -c 'for i in {1..60}; do REDIS_PASSWORD=\$(cat secrets/redis_password); if podman compose exec -T redis redis-cli -a "\$REDIS_PASSWORD" ping >/dev/null 2>&1; then echo ready; exit 0; fi; sleep 2; done; echo timeout; exit 1'"; then
    log_info "Redis is ready"
  else
    log_error "Redis did not become ready"
    run_on "$ORCHESTRATOR_IP" "cd ${ORCHESTRATOR_REPO} && podman compose logs --tail 30 redis" || true
    exit 1
  fi
fi

log_info "Starting API container..."
run_on "$ORCHESTRATOR_IP" "cd ${ORCHESTRATOR_REPO} && BUILDAH_FORMAT=docker podman compose up -d --force-recreate --no-deps api"

log_info "Waiting for orchestrator API to become healthy..."
if run_on "$ORCHESTRATOR_IP" "bash -c 'for i in {1..60}; do if curl -fsS http://localhost:3003/health/live >/dev/null 2>&1; then echo healthy; exit 0; fi; if (( i % 10 == 0 )); then echo \"waiting \$((i*5))s\"; fi; sleep 5; done; echo timeout; exit 1'"; then
  log_info "Orchestrator API is healthy"
else
  log_error "Orchestrator API did not become healthy"
  log_info "Container status:"
  run_on "$ORCHESTRATOR_IP" "cd ${ORCHESTRATOR_REPO} && podman compose ps" || true
  log_info "API logs:"
  run_on "$ORCHESTRATOR_IP" "cd ${ORCHESTRATOR_REPO} && podman compose logs --tail 50 api" || true
  if [[ "$ORCHESTRATOR_EXTERNAL_POSTGRES" != "true" ]]; then
    log_info "Postgres logs:"
    run_on "$ORCHESTRATOR_IP" "cd ${ORCHESTRATOR_REPO} && podman compose logs --tail 30 postgres" || true
  fi
  exit 1
fi

log_info "Starting web container..."
run_on "$ORCHESTRATOR_IP" "cd ${ORCHESTRATOR_REPO} && BUILDAH_FORMAT=docker podman compose up -d --force-recreate --no-deps web"

log_info "Opening orchestrator web port ${WEB_PORT} in firewall..."
  run_on "$ORCHESTRATOR_IP" "sudo dnf install -y firewalld && sudo systemctl enable --now firewalld && sudo firewall-cmd --permanent --add-port=${WEB_PORT}/tcp && sudo firewall-cmd --reload"
fi

}

# ---------------------------------------------------------------------------
# 9. Keycloak
# ---------------------------------------------------------------------------
phase_keycloak() {
log_info "=== Deploying Keycloak ==="
cd "$TERRAFORM_DIR/workspaces/keycloak"
update_workspace_env keycloak
# shellcheck source=/dev/null
source .env
export TF_VAR_ip_address="${KEYCLOAK_IP}/24"
export TF_VAR_gateway="${GATEWAY}"
export TF_VAR_keycloak_hostname="${KEYCLOAK_HOSTNAME}"
export TF_VAR_cloud_image_datastore="${FILE_STORAGE_POOL:-local}"
export TF_VAR_cloud_init_datastore="${FILE_STORAGE_POOL:-local}"
export TF_VAR_keycloak_db_host="${POSTGRESQL_HA_IP}"
export TF_VAR_keycloak_db_port="5433"
export TF_VAR_keycloak_db_name="keycloak"
export TF_VAR_keycloak_db_username="keycloak"
export TF_VAR_keycloak_db_password="${KEYCLOAK_DB_PASSWORD}"
# Keycloak 26 removes the bootstrap admin once a permanent admin exists — so
# the keycloak provisioner itself must create the permanent realm admin
# (used by 14a kcadm and the post-deploy auto-config from here on).
export TF_VAR_orchestrator_admin_email="${ORCHESTRATOR_ADMIN_EMAIL}"
export TF_VAR_orchestrator_admin_password="${ORCHESTRATOR_ADMIN_PASSWORD}"
# URL-safe alphabet: kcadm 26 does NOT form-encode '+' in --secret on the
# client-credentials grant — the server decodes a literal '+' as a space and
# rejects the login with unauthorized_client (curl --data-urlencode with the
# same secret works; verified 2026-09-24). Same bug class as the admin
# password below, which is alnum-only for the same reason.
ensure_secret_infra KEYCLOAK_ADMIN_CLIENT_SECRET keycloak_admin_client_secret "openssl rand -base64 24 | tr '+/' '-_'"
export TF_VAR_keycloak_admin_client_secret="${KEYCLOAK_ADMIN_CLIENT_SECRET}"
export TF_VAR_software_version="$(jq -r '.["keycloak"] // ""' "$REPO_ROOT/packages/services/versions.json")"
if [[ -z "$TF_VAR_software_version" || "$TF_VAR_software_version" == "latest" || "$TF_VAR_software_version" == "null" ]]; then
  log_error "No concrete keycloak version pinned in packages/services/versions.json (got: ${TF_VAR_software_version})"
  exit 1
fi
log_info "Keycloak version resolved from versions.json: ${TF_VAR_software_version}"
terraform init -input=false
terraform_run

if [[ "$TERRAFORM_ACTION" == "apply" ]]; then
  wait_for_ssh "$KEYCLOAK_IP"

  log_info "Waiting for Keycloak to become healthy..."
  if run_on "$KEYCLOAK_IP" "bash -c 'for i in {1..60}; do if curl -fsS http://localhost:9000/health/ready >/dev/null 2>&1; then echo healthy; exit 0; fi; if (( i % 10 == 0 )); then echo \"waiting \$((i*5))s\"; fi; sleep 5; done; echo timeout; exit 1'"; then
    log_info "Keycloak is healthy"
  else
    log_error "Keycloak did not become healthy"
    exit 1
  fi

  # Store Keycloak secrets in the configured backend
  log_info "=== Storing Keycloak secrets in ${SECRETS_BACKEND} ==="
  KEYCLOAK_ADMIN_PASSWORD=$(terraform output -raw admin_password 2>/dev/null || echo "")
  KEYCLOAK_DB_PASSWORD=$(terraform output -raw db_password 2>/dev/null || echo "")
  if [[ -n "$KEYCLOAK_ADMIN_PASSWORD" && -n "$KEYCLOAK_DB_PASSWORD" ]]; then
    store_secret_infra keycloak_admin_password "$KEYCLOAK_ADMIN_PASSWORD"
    store_secret_infra keycloak_db_password "$KEYCLOAK_DB_PASSWORD"
    log_info "Keycloak secrets stored in ${SECRETS_BACKEND}"
  else
    log_warn "Could not retrieve Keycloak generated passwords from Terraform outputs"
  fi
fi

}

# ---------------------------------------------------------------------------
# 10. WireGuard VPN
# ---------------------------------------------------------------------------
phase_wireguard() {
if [[ "$SKIP_WIREGUARD" != "true" ]]; then
  log_info "=== Deploying WireGuard VPN ==="
  cd "$TERRAFORM_DIR/workspaces/wireguard"
  update_workspace_env wireguard
  # shellcheck source=/dev/null
  source .env
  export TF_VAR_ip_address="${WIREGUARD_IP}/24"
  export TF_VAR_gateway="${GATEWAY}"
  export TF_VAR_cloud_image_datastore="${FILE_STORAGE_POOL:-local}"
  export TF_VAR_cloud_init_datastore="${FILE_STORAGE_POOL:-local}"
  export TF_VAR_vm_id=112
  export TF_VAR_peers='[
    { "name": "laptop", "allowed_ips": "0.0.0.0/0" },
    { "name": "phone", "allowed_ips": "0.0.0.0/0" }
  ]'
  terraform_init
  terraform_run

  wait_for_ssh "$WIREGUARD_IP"

  log_info "Waiting for WireGuard interface to come up..."
  if run_on "$WIREGUARD_IP" "ip link show wg0 >/dev/null 2>&1"; then
    log_info "WireGuard is up"
  else
    log_error "WireGuard interface wg0 is not up"
    exit 1
  fi
else
  log_info "Skipping WireGuard VPN (--skip-wireguard)"
fi

}

# ---------------------------------------------------------------------------
# 11. Traefik
# ---------------------------------------------------------------------------
phase_traefik() {
log_info "=== Deploying Traefik ==="
cd "$TERRAFORM_DIR/workspaces/traefik"
update_workspace_env traefik
# shellcheck source=/dev/null
source .env
export TF_VAR_domain="${DOMAIN}"
export TF_VAR_ip_address="${TRAEFIK_IP}/24"
export TF_VAR_gateway="${GATEWAY}"
export TF_VAR_cloud_image_datastore="${FILE_STORAGE_POOL:-local}"
export TF_VAR_cloud_init_datastore="${FILE_STORAGE_POOL:-local}"
export TF_VAR_orchestrator_api_url="http://${ORCHESTRATOR_IP}:3003"
terraform init -input=false
terraform_run

if [[ "$TERRAFORM_ACTION" == "apply" ]]; then
  wait_for_ssh "$TRAEFIK_IP"
fi

}

# ---------------------------------------------------------------------------
# 12. Edge (Cloudflare Tunnel)
# ---------------------------------------------------------------------------
phase_edge() {
if [[ "$SKIP_EDGE" != "true" ]]; then
  if [[ -z "${TF_VAR_cloudflare_tunnel_token:-}" ]]; then
    log_warn "Cloudflare Tunnel token is not set; skipping Edge deployment"
    SKIP_EDGE=true
  else
  log_info "=== Deploying Cloudflare Edge ==="
  cd "$TERRAFORM_DIR/workspaces/edge"
  update_workspace_env edge
  # shellcheck source=/dev/null
  source .env
  export TF_VAR_ip_address="${EDGE_IP}/24"
  export TF_VAR_gateway="${GATEWAY}"
  export TF_VAR_cloud_image_datastore="${FILE_STORAGE_POOL:-local}"
  export TF_VAR_cloud_init_datastore="${FILE_STORAGE_POOL:-local}"
  export TF_VAR_vm_id=104
  export TF_VAR_cloudflare_tunnel_token="${TF_VAR_cloudflare_tunnel_token:-}"
  terraform_init
  terraform_run

  if [[ "$TERRAFORM_ACTION" == "apply" ]]; then
    wait_for_ssh "$EDGE_IP"

    log_info "Verifying cloudflared service..."
    if run_on "$EDGE_IP" "systemctl is-active --quiet cloudflared"; then
      log_info "Cloudflare Tunnel service is active"
    else
      log_warn "Cloudflare Tunnel service is not active; check Edge VM manually"
    fi
  fi
  fi
else
  log_info "Skipping Cloudflare Edge (--skip-edge)"
fi

}

# ---------------------------------------------------------------------------
# 13. ArgoCD
# ---------------------------------------------------------------------------
phase_argocd() {
if [[ "$SKIP_ARGOCD" != "true" ]]; then
  log_info "=== Deploying ArgoCD ==="
  cd "$TERRAFORM_DIR/workspaces/argocd"
  update_workspace_env argocd
  # shellcheck source=/dev/null
  source .env
  export TF_VAR_ip_address="${ARGOCD_IP}/24"
  export TF_VAR_gateway="${GATEWAY}"
  export TF_VAR_cloud_image_datastore="${FILE_STORAGE_POOL:-local}"
  export TF_VAR_cloud_init_datastore="${FILE_STORAGE_POOL:-local}"
  export TF_VAR_vm_id=113
  terraform_init
  export TF_VAR_argocd_admin_password="${ARGOCD_ADMIN_PASSWORD}"
  if ! terraform_run; then
    # Expected on the first apply: the ArgoCD cloud-init reboots into the RHCK
    # kernel, which drops the remote-exec connection mid-provisioning ("remote
    # command exited without exit status"). The VM comes back on the right
    # kernel, so a second apply passes the cloud-init wait and continues.
    if [[ "$TERRAFORM_ACTION" == "apply" ]]; then
      log_warn "ArgoCD apply failed (RHCK reboot drops the provisioner connection); retrying once..."
      sleep 45
      terraform_run
    else
      exit 1
    fi
  fi

  if [[ "$TERRAFORM_ACTION" == "apply" ]]; then
    wait_for_ssh "$ARGOCD_IP"

    log_info "Waiting for ArgoCD to become healthy..."
    if run_on "$ARGOCD_IP" "bash -c 'for i in {1..60}; do if curl -fsS http://localhost:30080/healthz >/dev/null 2>&1; then echo healthy; exit 0; fi; if (( i % 10 == 0 )); then echo \"waiting \$((i*5))s\"; fi; sleep 5; done; echo timeout; exit 1'"; then
      log_info "ArgoCD is healthy"
    else
      log_error "ArgoCD did not become healthy"
      exit 1
    fi
  fi
else
  log_info "Skipping ArgoCD (--skip-argocd)"
fi

}

# ---------------------------------------------------------------------------
# 14. Ceph RGW
# ---------------------------------------------------------------------------
phase_ceph_rgw() {
if [[ "$SKIP_CEPH_RGW" != "true" ]]; then
  log_info "=== Deploying Ceph RGW ==="
  cd "$TERRAFORM_DIR/workspaces/ceph-rgw"
  update_workspace_env ceph-rgw
  # shellcheck source=/dev/null
  source .env
  export TF_VAR_ip_address="${CEPH_RGW_IP}/24"
  export TF_VAR_gateway="${GATEWAY}"
  export TF_VAR_cloud_image_datastore="${FILE_STORAGE_POOL:-local}"
  export TF_VAR_cloud_init_datastore="${FILE_STORAGE_POOL:-local}"
  export TF_VAR_vm_id=114
  terraform_init
  export TF_VAR_rgw_password="${CEPH_RGW_PASSWORD}"
  terraform_run

  if [[ "$TERRAFORM_ACTION" == "apply" ]]; then
    wait_for_ssh "$CEPH_RGW_IP"

    log_info "Waiting for Ceph RGW to become healthy..."
    if run_on "$CEPH_RGW_IP" "bash -c 'for i in {1..120}; do code=\$(curl -s -o /dev/null -w \"%{http_code}\" --max-time 5 http://localhost:8080 2>/dev/null); if [[ \"\$code\" == \"200\" || \"\$code\" == \"404\" ]]; then echo healthy; exit 0; fi; if (( i % 10 == 0 )); then echo \"waiting \$((i*5))s\"; fi; sleep 5; done; echo timeout; exit 1'"; then
      log_info "Ceph RGW is healthy"
    else
      log_error "Ceph RGW did not become healthy"
      exit 1
    fi
  fi
else
  log_info "Skipping Ceph RGW (--skip-ceph-rgw)"
fi



}

# ---------------------------------------------------------------------------
# 14b. Infisical (optional, opt-in)
# ---------------------------------------------------------------------------
phase_infisical() {
if [[ "$SKIP_INFISICAL" != "true" ]]; then
  log_info "=== Deploying Infisical ==="
  cd "$TERRAFORM_DIR/workspaces/infisical"
  update_workspace_env infisical
  # shellcheck source=/dev/null
  source .env
  export TF_VAR_ip_address="${INFISICAL_IP}/24"
  export TF_VAR_gateway="${GATEWAY}"
  export TF_VAR_cloud_image_datastore="${FILE_STORAGE_POOL:-local}"
  export TF_VAR_cloud_init_datastore="${FILE_STORAGE_POOL:-local}"
  export TF_VAR_vm_id=101
  export TF_VAR_infisical_domain="${INFISICAL_DOMAIN}"
  terraform_init
  terraform_run

  if [[ "$TERRAFORM_ACTION" == "apply" ]]; then
    wait_for_ssh "$INFISICAL_IP"

    log_info "Waiting for Infisical to become healthy..."
    if run_on "$INFISICAL_IP" "bash -c 'for i in {1..90}; do code=\$(curl -s -o /dev/null -w \"%{http_code}\" --max-time 5 http://localhost:8080/ 2>/dev/null); if [[ \"\$code\" == \"200\" || \"\$code\" == \"302\" ]]; then echo healthy; exit 0; fi; sleep 5; done; echo timeout; exit 1'"; then
      log_info "Infisical is healthy"
    else
      log_error "Infisical did not become healthy"
      exit 1
    fi

    log_info "Infisical UI: https://${INFISICAL_DOMAIN}"
    log_warn "Add the tunnel route + DNS CNAME + Access app for ${INFISICAL_DOMAIN} manually, or keep it internal/VPN-only."
  fi
else
  log_info "Skipping Infisical (enable with --with-infisical)"
fi

}

# ---------------------------------------------------------------------------
# 14c. GitLab Runner (optional, deploys when a runner token can be resolved)
# Token precedence: deploy config (gitlab_runner.token) -> token file ->
# secrets backend (gitlab_runner_token) -> GitLab API provisioning with an
# access token (gitlab_runner.api_token + gitlab_runner.group_id OR
# gitlab_runner.project_id). A group runner is shared by every repo in the
# namespace (homelab-core, -orchestrator, -docs, future repos); a project
# runner is bound to one repo only.
# ---------------------------------------------------------------------------
phase_gitlab_runner() {
if [[ "$SKIP_GITLAB_RUNNER" != "true" ]] && { [[ -n "${GITLAB_RUNNER_TOKEN:-}" ]] || [[ -f "${SECRETS_DIR:-/tmp/opencode}/gitlab-runner-token" ]] || [[ -n "$(fetch_secret_infra gitlab_runner_token 2>/dev/null || true)" ]] || { [[ -n "${GITLAB_RUNNER_API_TOKEN:-}" && -n "${GITLAB_RUNNER_GROUP_ID:-}" ]]; } || { [[ -n "${GITLAB_RUNNER_API_TOKEN:-}" && -n "${GITLAB_RUNNER_PROJECT_ID:-}" ]]; } || gitlab_selfhost_target; }; then
  # The general runner must carry the `ci` tag: every non-build CI job is
  # tagged [homelab,podman,ci] so it can never land on the build runner
  # (subset tag matching would otherwise schedule validate jobs there).
  # Append it to a config-provided tag list that lacks it.
  case ",${GITLAB_RUNNER_TAGS:-}," in
    *,ci,*) ;;
    *) GITLAB_RUNNER_TAGS="${GITLAB_RUNNER_TAGS:+$GITLAB_RUNNER_TAGS,}ci" ;;
  esac
  log_info "=== Deploying GitLab Runner ==="

  # Self-hosted instance: the fresh cycle wiped everything — mint the group,
  # user, group token and runner token from the GitLab admin password before
  # the usual token fallbacks run (they would reuse a gitlab.com token).
  selfhost_gitlab_bootstrap || true

  # Fall back to the token file materialized by `bws-secrets.sh fetch`.
  if [[ -z "${GITLAB_RUNNER_TOKEN:-}" && -f "${SECRETS_DIR:-/tmp/opencode}/gitlab-runner-token" ]]; then
    GITLAB_RUNNER_TOKEN=$(cat "${SECRETS_DIR:-/tmp/opencode}/gitlab-runner-token")
  fi

  # Keep the runner token in the secrets backend: a token from the deploy
  # config is stored centrally, and re-deploys without a config token reuse
  # the stored one (keeping the same runner registration).
  if [[ -n "${GITLAB_RUNNER_TOKEN:-}" ]]; then
    store_secret gitlab_runner_token "$GITLAB_RUNNER_TOKEN"
    echo "Stored gitlab_runner_token in ${SECRETS_BACKEND}"
  else
    GITLAB_RUNNER_TOKEN=$(fetch_secret_infra gitlab_runner_token 2>/dev/null || true)
    if [[ -n "${GITLAB_RUNNER_TOKEN:-}" ]]; then
      echo "Reusing gitlab_runner_token from ${SECRETS_BACKEND}"
    fi
  fi

  # Last resort: provision a fresh runner via the GitLab API. Needed because
  # a full destroy+deploy wipes the secrets backend — without this every fresh
  # cycle would need a hand-made UI token. Prefer a GROUP runner (group_id =
  # the namespace, e.g. the personal namespace holding all homelab repos) so
  # every repo shares it; fall back to a project runner when only project_id
  # is set. The api_token needs api scope + maintainer on that scope; a group
  # access token (namespace Settings -> Access Tokens) is scoped to the group
  # and is the safest fit for a personal-namespace setup.
  if [[ -z "${GITLAB_RUNNER_TOKEN:-}" && -n "${GITLAB_RUNNER_API_TOKEN:-}" ]] && { [[ -n "${GITLAB_RUNNER_GROUP_ID:-}" ]] || [[ -n "${GITLAB_RUNNER_PROJECT_ID:-}" ]]; }; then
    if [[ -n "${GITLAB_RUNNER_GROUP_ID:-}" ]]; then
      log_info "No stored runner token — creating a GROUP runner via the GitLab API (namespace: ${GITLAB_RUNNER_GROUP_ID})..."
      runner_scope="groups/$(jq -rn --arg p "$GITLAB_RUNNER_GROUP_ID" '$p | @uri')"
      runner_type="group_type"
    else
      log_info "No stored runner token — creating a project runner via the GitLab API..."
      runner_scope="projects/$(jq -rn --arg p "$GITLAB_RUNNER_PROJECT_ID" '$p | @uri')"
      runner_type="project_type"
    fi
    runner_resp=$(curl -sfS --request POST \
      --header "PRIVATE-TOKEN: ${GITLAB_RUNNER_API_TOKEN}" \
      --data "runner_type=${runner_type}" \
      --data-urlencode "tag_list=${GITLAB_RUNNER_TAGS:-homelab,podman}" \
      --data-urlencode "description=${GITLAB_RUNNER_DESCRIPTION:-homelab-runner}" \
      "${GITLAB_RUNNER_URL:-https://gitlab.com}/api/v4/${runner_scope}/runners" 2>/dev/null || true)
    GITLAB_RUNNER_TOKEN=$(jq -r '.token // empty' <<< "$runner_resp" 2>/dev/null || true)
    if [[ -n "${GITLAB_RUNNER_TOKEN:-}" ]]; then
      store_secret gitlab_runner_token "$GITLAB_RUNNER_TOKEN"
      echo "Created runner via the GitLab API and stored gitlab_runner_token in ${SECRETS_BACKEND}"
    else
      log_warn "GitLab API runner creation failed (check the PAT's api scope, project access and project id) — skipping the runner VM"
    fi
    # Same API path for the dedicated build runner (security-followups #1):
    # extra `build` tag, never runs untagged jobs.
    if [[ -z "${GITLAB_RUNNER_BUILD_TOKEN:-}" && -n "${GITLAB_RUNNER_TOKEN:-}" ]]; then
      build_runner_resp=$(curl -sfS --request POST \
        --header "PRIVATE-TOKEN: ${GITLAB_RUNNER_API_TOKEN}" \
        --data "runner_type=${runner_type}" \
        --data-urlencode "tag_list=homelab,podman,build" \
        --data-urlencode "description=homelab-runner-build" \
        --data-urlencode "run_untagged=false" \
        "${GITLAB_RUNNER_URL:-https://gitlab.com}/api/v4/${runner_scope}/runners" 2>/dev/null || true)
      GITLAB_RUNNER_BUILD_TOKEN=$(jq -r '.token // empty' <<< "$build_runner_resp" 2>/dev/null || true)
      if [[ -n "${GITLAB_RUNNER_BUILD_TOKEN:-}" ]]; then
        store_secret_infra gitlab_runner_build_token "$GITLAB_RUNNER_BUILD_TOKEN"
        echo "Created build runner via the GitLab API and stored gitlab_runner_build_token in ${SECRETS_BACKEND}"
      else
        log_warn "GitLab API build-runner creation failed — the build runner VM will be skipped"
      fi
    fi
  fi
  export GITLAB_RUNNER_TOKEN

  # Without a resolvable token the runner workspace must not run at all.
  if [[ -z "${GITLAB_RUNNER_TOKEN:-}" ]]; then
    log_warn "Skipping GitLab Runner VM (no token resolvable)"
  else

  cd "$TERRAFORM_DIR/workspaces/gitlab-runner"
  update_workspace_env gitlab-runner
  # shellcheck source=/dev/null
  source .env
  export TF_VAR_ip_address="${GITLAB_RUNNER_IP}/24"
  export TF_VAR_gateway="${GATEWAY}"
  export TF_VAR_cloud_image_datastore="${FILE_STORAGE_POOL:-local}"
  export TF_VAR_cloud_init_datastore="${FILE_STORAGE_POOL:-local}"
  export TF_VAR_vm_id=115
  export TF_VAR_gitlab_url="${GITLAB_RUNNER_URL:-https://gitlab.com}"
  export TF_VAR_runner_token="${GITLAB_RUNNER_TOKEN}"
  export TF_VAR_runner_description="${GITLAB_RUNNER_DESCRIPTION:-homelab-runner}"
  export TF_VAR_runner_tags="${GITLAB_RUNNER_TAGS:-homelab,podman,ci}"
  export TF_VAR_docker_default_image="${GITLAB_RUNNER_DEFAULT_IMAGE:-alpine:latest}"
  export TF_VAR_software_version="$(jq -r '.["gitlab-runner"] // ""' "$REPO_ROOT/packages/services/versions.json")"
  if [[ -z "$TF_VAR_software_version" ]]; then
    log_error "No gitlab-runner version pinned in packages/services/versions.json"
    exit 1
  fi
  terraform_init
  terraform_run

  if [[ "$TERRAFORM_ACTION" == "apply" ]]; then
    wait_for_ssh "$GITLAB_RUNNER_IP"

    log_info "Waiting for the GitLab Runner to register..."
    # run_on already connects as deploy@, so `gitlab-runner verify` runs with
    # the right user/config (~/.gitlab-runner) — do NOT wrap it in
    # `su - deploy`: as non-root su prompts for a password on the deploy tty
    # and the loop hangs forever with no output (latent since run_on stopped
    # being root).
    if run_on "$GITLAB_RUNNER_IP" "bash -c 'for i in {1..60}; do if systemctl is-active --quiet gitlab-runner && gitlab-runner verify >/dev/null 2>&1; then echo registered; exit 0; fi; if (( i % 10 == 0 )); then echo \"waiting \$((i*5))s\"; fi; sleep 5; done; echo timeout; exit 1'"; then
      log_info "GitLab Runner is registered against ${TF_VAR_gitlab_url} (tags: ${TF_VAR_runner_tags})"
    else
      log_error "GitLab Runner did not register — check the provisioner log on ${GITLAB_RUNNER_IP}"
      exit 1
    fi
  fi
  fi  # token resolved (inner guard around the whole runner workspace)
else
  log_info "Skipping GitLab Runner (no token in the deploy config, the secrets backend, or the GitLab API credentials; set gitlab_runner.token / api_token + project_id, or use --skip-gitlab-runner=false once set)"
fi

# ---------------------------------------------------------------------------
# 14d. GitLab build runner — dedicated VM for the jobs that bind-mount the
# podman socket AND hold registry push / cosign credentials (container-api,
# container-web, verify-provenance, trivy-*), routed via the `build` tag.
# See security-follow-ups.md #1. Token precedence mirrors 14c: deploy config
# (gitlab_runner_build.token) -> token file -> secrets backend
# (gitlab_runner_build_token, also where the self-hosted bootstrap stores the
# freshly minted one). Deploys only together with the general runner so the
# CI tag routing never points at a missing runner.
# ---------------------------------------------------------------------------
if [[ "$SKIP_GITLAB_RUNNER" != "true" ]] && [[ -n "${GITLAB_RUNNER_TOKEN:-}" ]]; then
  if [[ -z "${GITLAB_RUNNER_BUILD_TOKEN:-}" && -f "${SECRETS_DIR:-/tmp/opencode}/gitlab-runner-build-token" ]]; then
    GITLAB_RUNNER_BUILD_TOKEN=$(cat "${SECRETS_DIR:-/tmp/opencode}/gitlab-runner-build-token")
  fi
  if [[ -z "${GITLAB_RUNNER_BUILD_TOKEN:-}" ]]; then
    GITLAB_RUNNER_BUILD_TOKEN=$(fetch_secret_infra gitlab_runner_build_token 2>/dev/null || true)
    if [[ -n "${GITLAB_RUNNER_BUILD_TOKEN:-}" ]]; then
      echo "Reusing gitlab_runner_build_token from ${SECRETS_BACKEND}"
    fi
  fi

  if [[ -z "${GITLAB_RUNNER_BUILD_TOKEN:-}" ]]; then
    log_warn "Skipping GitLab build runner VM (no build runner token resolvable)"
  else

  cd "$TERRAFORM_DIR/workspaces/gitlab-runner-build"
  update_workspace_env gitlab-runner-build
  # shellcheck source=/dev/null
  source .env
  export TF_VAR_ip_address="${GITLAB_RUNNER_BUILD_IP}/24"
  export TF_VAR_gateway="${GATEWAY}"
  export TF_VAR_cloud_image_datastore="${FILE_STORAGE_POOL:-local}"
  export TF_VAR_cloud_init_datastore="${FILE_STORAGE_POOL:-local}"
  export TF_VAR_vm_id=117
  export TF_VAR_gitlab_url="${GITLAB_RUNNER_URL:-https://gitlab.com}"
  export TF_VAR_runner_token="${GITLAB_RUNNER_BUILD_TOKEN}"
  export TF_VAR_runner_description="homelab-runner-build"
  export TF_VAR_runner_tags="homelab,podman,build"
  export TF_VAR_docker_default_image="${GITLAB_RUNNER_DEFAULT_IMAGE:-alpine:latest}"
  export TF_VAR_software_version="$(jq -r '.["gitlab-runner"] // ""' "$REPO_ROOT/packages/services/versions.json")"
  if [[ -z "$TF_VAR_software_version" ]]; then
    log_error "No gitlab-runner version pinned in packages/services/versions.json"
    exit 1
  fi
  terraform_init
  terraform_run

  if [[ "$TERRAFORM_ACTION" == "apply" ]]; then
    wait_for_ssh "$GITLAB_RUNNER_BUILD_IP"

    log_info "Waiting for the GitLab build runner to register..."
    if run_on "$GITLAB_RUNNER_BUILD_IP" "bash -c 'for i in {1..60}; do if systemctl is-active --quiet gitlab-runner && gitlab-runner verify >/dev/null 2>&1; then echo registered; exit 0; fi; if (( i % 10 == 0 )); then echo \"waiting \$((i*5))s\"; fi; sleep 5; done; echo timeout; exit 1'"; then
      log_info "GitLab build runner is registered against ${TF_VAR_gitlab_url} (tags: ${TF_VAR_runner_tags})"
    else
      log_error "GitLab build runner did not register — check the provisioner log on ${GITLAB_RUNNER_BUILD_IP}"
      exit 1
    fi
  fi
  fi  # build runner token resolved
fi

}

# ---------------------------------------------------------------------------
# Phase execution plan
#
# Declarative phase DAG: "name:dep1 dep2" (empty deps = foundation tier).
# Tiers are computed by topological leveling each run, so independent phases
# execute in parallel batches (per-phase logs keep the output debuggable —
# this is what saved us during the 2026-10-12 bring-up). Cross-tier deps:
#   - gitlab_ce/traefik need step_ca (registry/cert signing)
#   - orchestrator needs gitlab_ce (registry creds/pipeline) + postgresql_ha
#     and redis (external datastores)
#   - gitlab_runner registers against gitlab_ce
# Concurrent terraform inits share the plugin cache; terraform serializes on
# its cache lock, warm caches make this a non-issue in practice.
# scripts/check-deploy-chain.sh asserts this DAG stays in sync with the
# phase functions and that the dry-run completes.
# ---------------------------------------------------------------------------
PHASE_LOG_DIR="${DEPLOY_PHASE_LOG_DIR:-/home/deploy}/phase-logs-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$PHASE_LOG_DIR"

PHASE_DAG=(
  "postgresql_ha:"
  "redis:"
  "monitoring:"
  "step_ca:"
  "powerdns:"
  "wireguard:"
  "argocd:"
  "ceph_rgw:"
  "edge:"
  "keycloak:"
  "infisical:"
  "gitlab_ce:step_ca"
  "traefik:step_ca"
  "orchestrator:gitlab_ce postgresql_ha redis"
  "gitlab_runner:gitlab_ce"
)

run_phase_batch() {
  local batch_name="$1"; shift
  local -a phases=("$@")
  local -a pids=()
  local i ph
  log_info "=== Phase batch '${batch_name}': ${#phases[@]} phases in parallel (logs: ${PHASE_LOG_DIR}) ==="
  for ph in "${phases[@]}"; do
    ( "phase_${ph}" ) > "${PHASE_LOG_DIR}/${ph}.log" 2>&1 &
    pids+=($!)
    log_info "[${batch_name}] ${ph} started (log: ${PHASE_LOG_DIR}/${ph}.log)"
  done
  local fail=0
  for i in "${!pids[@]}"; do
    if ! wait "${pids[$i]}"; then
      log_error "[${batch_name}] phase '${phases[$i]}' FAILED — full log: ${PHASE_LOG_DIR}/${phases[$i]}.log"
      fail=1
    fi
  done
  [[ "$fail" -eq 0 ]] && log_info "=== Phase batch '${batch_name}' complete ==="
  return "$fail"
}

# Kahn-style leveling: schedule every phase whose deps are all scheduled,
# one tier per iteration. Prints one tier per line (space-separated phases).
# Returns non-zero on a cycle or an unknown dependency.
compute_phase_tiers() {
  local -A scheduled=()
  local -a remaining=("${PHASE_DAG[@]}")
  local -a tier deparr
  local entry name deps d all_met i
  while [[ "${#remaining[@]}" -gt 0 ]]; do
    tier=()
    for entry in "${remaining[@]}"; do
      name="${entry%%:*}"
      deps="${entry#*:}"
      deparr=()
      read -ra deparr <<< "$deps"
      all_met=true
      for d in "${deparr[@]}"; do
        [[ -n "${scheduled[$d]:-}" ]] || all_met=false
      done
      $all_met && tier+=("$name")
    done
    [[ "${#tier[@]}" -eq 0 ]] && return 1
    for name in "${tier[@]}"; do
      scheduled[$name]=1
      for i in "${!remaining[@]}"; do
        [[ "${remaining[$i]%%:*}" == "$name" ]] && unset "remaining[$i]"
      done
    done
    remaining=("${remaining[@]}")
    printf '%s\n' "${tier[*]}"
  done
  return 0
}

execute_phase_plan() {
  local tiers_text tier n=0 entry name
  if [[ "$TERRAFORM_ACTION" != "apply" ]]; then
    # plan mode stays sequential: per-phase plans read better than interleaved
    for entry in "${PHASE_DAG[@]}"; do
      name="${entry%%:*}"
      "phase_${name}" || return 1
    done
    return 0
  fi
  tiers_text=$(compute_phase_tiers) || { log_error "phase DAG has a cycle or an unknown dependency"; return 1; }
  while IFS= read -r tier; do
    [[ -z "$tier" ]] && continue
    n=$((n + 1))
    # shellcheck disable=SC2086
    run_phase_batch "tier-${n}" $tier || return 1
  done <<< "$tiers_text"
  return 0
}

execute_phase_plan || exit 1

# ---------------------------------------------------------------------------
# 15. Optional orchestrator auto-configuration
# ---------------------------------------------------------------------------
if [[ "${AUTO_CONFIGURE_ORCHESTRATOR:-}" == "1" && "$TERRAFORM_ACTION" == "apply" ]]; then
  if [[ "$SECRETS_BACKEND" == "openbao" && -f "$REPO_ROOT/scripts/post-deploy.sh" ]]; then
    # Idempotent full post-deploy: setup wizard (loopback API), secrets.openbao
    # SystemConfig, Keycloak realm admin + oidcSubject link. Never prompts.
    log_info "=== Running post-deploy automation ==="
    bash "$REPO_ROOT/scripts/post-deploy.sh"
    log_info "Post-deploy automation finished"
  else
  log_info "=== Auto-configuring orchestrator via API ==="
  setup_args=(
    --api-url "$ORCHESTRATOR_API_URL"
    --from-backend
    --backend "$SECRETS_BACKEND"
    --admin-name "$ORCHESTRATOR_ADMIN_NAME"
    --admin-email "$ORCHESTRATOR_ADMIN_EMAIL"
    --org-name "$ORCHESTRATOR_ORG_NAME"
    --pve-endpoint "${PM_API_URL%/api2/json}"
    --pve-insecure false
  )
  case "$SECRETS_BACKEND" in
    openbao)
      setup_args+=(
        --openbao-url "$OPENBAO_URL"
        --openbao-token "$ROOT_TOKEN"
        --openbao-ca-cert "$OPENBAO_CA"
      )
      ;;
    infisical)
      setup_args+=(
        --infisical-api-url "$INFISICAL_API_URL"
        --infisical-token "$INFISICAL_TOKEN"
        --infisical-project-id "$INFISICAL_PROJECT_ID"
        --infisical-environment "$INFISICAL_ENVIRONMENT"
      )
      [[ -n "${INFISICAL_CA_CERT_PATH:-}" ]] && setup_args+=(--infisical-ca-cert "$INFISICAL_CA_CERT_PATH")
      ;;
    bitwarden)
      setup_args+=(
        --bws-api-url "$BWS_API_URL"
        --bws-access-token "$BWS_ACCESS_TOKEN"
      )
      [[ -n "${BWS_ORGANIZATION_ID:-}" ]] && setup_args+=(--bws-organization-id "$BWS_ORGANIZATION_ID")
      [[ -n "${BWS_PROJECT_ID:-}" ]] && setup_args+=(--bws-project-id "$BWS_PROJECT_ID")
      ;;
  esac
  [[ "$ORCHESTRATOR_ENABLE_BACKUPS" == "true" ]] && setup_args+=(--enable-backups)
  bash "$REPO_ROOT/scripts/setup-orchestrator.sh" "${setup_args[@]}"
  log_info "Orchestrator auto-configuration finished"
  fi
fi

# ---------------------------------------------------------------------------
# Summary
# ---------------------------------------------------------------------------
log_info "=== Deployment complete ==="
echo ""
echo "OpenBao:      https://${OPENBAO_IP}:8200"
echo "Orchestrator: ${ORCHESTRATOR_PUBLIC_URL} (internal: ${ORCHESTRATOR_API_URL})"
echo "Keycloak:     https://${KEYCLOAK_HOSTNAME} (internal: https://${KEYCLOAK_IP}:8443)"
echo "Edge:         ${EDGE_IP} (Cloudflare Tunnel)"
echo "Traefik:      http://127.0.0.1:8081/dashboard/ (via SSH tunnel to ${TRAEFIK_IP})"
echo "WireGuard VPN: ${WIREGUARD_IP} (UDP 51820)"
if [[ "$SKIP_GITLAB_RUNNER" != "true" && -n "${GITLAB_RUNNER_TOKEN:-}" ]]; then
  echo "GitLab Runner: ${GITLAB_RUNNER_IP} (registered against ${GITLAB_RUNNER_URL:-https://gitlab.com})"
fi
echo ""
echo "Generated secrets (VPN prefix, wg-easy UI password, admin password) are stored in ${SECRETS_BACKEND}."
if [[ "${AUTO_CONFIGURE_ORCHESTRATOR:-}" == "1" ]]; then
  echo ""
  echo "Orchestrator admin:  ${ORCHESTRATOR_ADMIN_EMAIL}"
fi
