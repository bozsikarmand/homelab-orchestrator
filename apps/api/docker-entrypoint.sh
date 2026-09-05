#!/bin/sh
set -e

# -----------------------------------------------------------------------------
# F-P2d-006: platform secret bootstrap
#
# High-sensitivity secrets are sourced from the configured SecretsBackend
# (OpenBao KV, Infisical, or Bitwarden). The only secret that must be available
# to the entrypoint before the backend can be contacted is POSTGRES_PASSWORD.
#
# Priority for bootstrap secrets:
#   1. Environment variable
#   2. Docker secret file under /run/secrets/
# -----------------------------------------------------------------------------

read_secret() {
  env_key="$1"
  secret_path="$2"
  eval "current_value=\${${env_key}:-}"
  if [ -z "$current_value" ] && [ -f "$secret_path" ]; then
    value=$(cat "$secret_path")
    if [ -n "$value" ]; then
      export "$env_key=$value"
    fi
  fi
}

read_secret POSTGRES_PASSWORD /run/secrets/postgres_password
read_secret REDIS_PASSWORD /run/secrets/redis_password
read_secret JWT_SECRET /run/secrets/jwt_secret
read_secret API_KEY_HASH_SECRET /run/secrets/api_key_hash_secret
read_secret RESTIC_PASSWORD /run/secrets/restic_password

# -----------------------------------------------------------------------------
# F-P2d-006: load high-sensitivity platform secrets from OpenBao KV v2.
#
# The API container authenticates with a scoped AppRole. The AppRole credentials
# themselves are mounted as Docker secrets (or supplied via environment). All
# other platform secrets are read from OpenBao at startup and exported into the
# environment so the app sees them without storing them in the .env file.
# -----------------------------------------------------------------------------

load_openbao_secrets() {
  [ -n "${OPENBAO_URL:-}" ] || return 0
  [ -n "${OPENBAO_ROLE_ID:-}" ] || [ -f /run/secrets/openbao_role_id ] || return 0
  [ -n "${OPENBAO_SECRET_ID:-}" ] || [ -f /run/secrets/openbao_secret_id ] || return 0

  local role_id secret_id bao_token
  role_id="${OPENBAO_ROLE_ID:-$(cat /run/secrets/openbao_role_id)}"
  secret_id="${OPENBAO_SECRET_ID:-$(cat /run/secrets/openbao_secret_id)}"

  local ca_arg=""
  local ca_cert_path="${OPENBAO_CA_CERT_PATH:-/run/secrets/openbao-ca.crt}"
  if [ -f "$ca_cert_path" ]; then
    ca_arg="--cacert $ca_cert_path"
  fi

  bao_token=$(curl -fsS $ca_arg --request POST \
    --data "{\"role_id\":\"$role_id\",\"secret_id\":\"$secret_id\"}" \
    "${OPENBAO_URL%/}/v1/auth/approle/login" 2>/dev/null | jq -r '.auth.client_token // empty')

  if [ -z "$bao_token" ]; then
    echo "WARNING: OpenBao AppRole login failed; relying on env fallbacks" >&2
    return 0
  fi

  fetch_kv_value() {
    local key="$1"
    curl -fsS $ca_arg -H "X-Vault-Token: $bao_token" \
      "${OPENBAO_URL%/}/v1/secret/data/orchestrator/platform/${key}" 2>/dev/null | \
      jq -r '.data.data.value // empty'
  }

  set_from_openbao() {
    local kv_key="$1"
    local env_key="$2"
    eval "local current_value=\${${env_key}:-}"
    if [ -z "$current_value" ]; then
      local value
      value=$(fetch_kv_value "$kv_key")
      if [ -n "$value" ]; then
        export "$env_key=$value"
      fi
    fi
  }

  # Platform secrets are loaded only if the env var / Docker secret is not set.
  # Docker secrets take precedence. These keys match the canonical list in
  # apps/api/src/lib/platform-secret-keys.ts.
  set_from_openbao jwt_secret JWT_SECRET
  set_from_openbao postgres_password POSTGRES_PASSWORD
  set_from_openbao redis_password REDIS_PASSWORD
  set_from_openbao restic_password RESTIC_PASSWORD
  set_from_openbao aws_access_key_id AWS_ACCESS_KEY_ID
  set_from_openbao aws_secret_access_key AWS_SECRET_ACCESS_KEY
  set_from_openbao stripe_secret_key STRIPE_SECRET_KEY
  set_from_openbao stripe_webhook_secret STRIPE_WEBHOOK_SECRET
  set_from_openbao license_secret LICENSE_SECRET
  set_from_openbao api_key_hash_secret API_KEY_HASH_SECRET
  set_from_openbao smtp_pass SMTP_PASS
  set_from_openbao pve_api_token PVE_API_TOKEN
  set_from_openbao maxmind_license_key MAXMIND_LICENSE_KEY
}

load_backend_secrets() {
  # Use the generic Node.js loader for Infisical/Bitwarden. For OpenBao (or when
  # no backend is configured) keep the proven shell-based loader.
  case "${SECRETS_BACKEND:-openbao}" in
    infisical|bitwarden)
      if [ -f /app/apps/api/dist/scripts/load-backend-secrets.js ]; then
        eval "$(node /app/apps/api/dist/scripts/load-backend-secrets.js 2>/dev/null || true)" || true
      fi
      ;;
    *)
      load_openbao_secrets
      ;;
  esac
}

load_backend_secrets

# Append sslmode to an existing DATABASE_URL unless the operator already set one.
# Default: require TLS in production, disable elsewhere so local dev/tests keep working.
# When a Postgres CA certificate is mounted, prefer verify-ca over plain require.
ensure_sslmode() {
  case "$DATABASE_URL" in
    *sslmode=*) return ;;
  esac
  if [ -z "${DATABASE_SSL_MODE:-}" ]; then
    if [ "${NODE_ENV:-}" = "production" ]; then
      DATABASE_SSL_MODE="require"
    else
      DATABASE_SSL_MODE="disable"
    fi
  fi

  SEPARATOR="?"
  case "$DATABASE_URL" in
    *\?*) SEPARATOR="&" ;;
  esac
  DATABASE_URL="${DATABASE_URL}${SEPARATOR}sslmode=${DATABASE_SSL_MODE}"

  if [ "$DATABASE_SSL_MODE" = "verify-ca" ] || [ "$DATABASE_SSL_MODE" = "verify-full" ]; then
    if [ -f /run/secrets/postgres-ca/ca.crt ]; then
      DATABASE_URL="${DATABASE_URL}&sslrootcert=/run/secrets/postgres-ca/ca.crt"
    fi
  fi
}

# Build DATABASE_URL from components if not explicitly set
if [ -z "$DATABASE_URL" ] && [ -n "$POSTGRES_PASSWORD" ]; then
  ENCODED_PW=$(node -e "process.stdout.write(encodeURIComponent(process.env.POSTGRES_PASSWORD))")
  DB_USER="${POSTGRES_USER:-orchestrator}"
  DB_HOST="${POSTGRES_HOST:-postgres}"
  DB_PORT="${POSTGRES_PORT:-5432}"
  DB_NAME="${POSTGRES_DB:-homelab_orchestrator}"
  export DATABASE_URL="postgresql://${DB_USER}:${ENCODED_PW}@${DB_HOST}:${DB_PORT}/${DB_NAME}"
fi

if [ -n "$DATABASE_URL" ]; then
  ensure_sslmode
  export DATABASE_URL
fi

# Build REDIS_URL from REDIS_PASSWORD if not explicitly set and not using cluster
if [ -z "$REDIS_URL" ] && [ -z "$REDIS_CLUSTER_NODES" ] && [ -n "$REDIS_PASSWORD" ]; then
  ENCODED_REDIS_PW=$(node -e "process.stdout.write(encodeURIComponent(process.env.REDIS_PASSWORD))")
  REDIS_HOST="${REDIS_HOST:-redis}"
  REDIS_PORT="${REDIS_PORT:-6379}"
  export REDIS_URL="redis://:${ENCODED_REDIS_PW}@${REDIS_HOST}:${REDIS_PORT}"
fi

if [ -n "$REDIS_CLUSTER_NODES" ]; then
  echo "Using Redis Cluster nodes: ${REDIS_CLUSTER_NODES}"
fi

# Install additional CA certificates into the system trust store so that
# tools like Terraform, Ansible, curl, and Node.js can verify Proxmox / OpenBao.
if [ -f /run/secrets/pve-ca.crt ]; then
  mkdir -p /usr/local/share/ca-certificates
  cp /run/secrets/pve-ca.crt /usr/local/share/ca-certificates/pve-ca.crt
  update-ca-certificates >/dev/null 2>&1 || true
fi
if [ -f /run/secrets/openbao-ca.crt ] && [ -s /run/secrets/openbao-ca.crt ]; then
  mkdir -p /usr/local/share/ca-certificates
  cp /run/secrets/openbao-ca.crt /usr/local/share/ca-certificates/openbao-ca.crt
  update-ca-certificates >/dev/null 2>&1 || true
fi

# Copy SSH key from bind mount (root-owned) to app user's home with correct permissions
if [ -f /run/secrets/ssh_key ]; then
  mkdir -p /home/app/.ssh
  chown app:app /home/app/.ssh
  chmod 700 /home/app/.ssh
  cp /run/secrets/ssh_key /home/app/.ssh/deploy_key
  chown app:app /home/app/.ssh/deploy_key
  chmod 600 /home/app/.ssh/deploy_key
  # Ensure a persistent known_hosts file exists so StrictHostKeyChecking=accept-new
  # can persist accepted host keys instead of ignoring them (MITM protection).
  touch /home/app/.ssh/known_hosts
  chown app:app /home/app/.ssh/known_hosts
  chmod 600 /home/app/.ssh/known_hosts
  export SSH_KEY_PATH=/home/app/.ssh/deploy_key
fi

# Fix workspace permissions
if [ -d "/data/tf-workspaces" ]; then
  chown -R app:app /data/tf-workspaces /data/backups 2>/dev/null || true
fi

# Ensure the app user can write .env for platform secret rotation
# while keeping the host group readable (usually the deploy user's group).
if [ -f "/opt/orchestrator/.env" ]; then
  chown app /opt/orchestrator/.env 2>/dev/null || true
  chmod 640 /opt/orchestrator/.env 2>/dev/null || true
fi

# Run Prisma migrations as app user
# Note: migrations run before loading SystemConfig secrets because the loader
# needs a working schema; only POSTGRES_PASSWORD/DATABASE_URL are required here.
echo "Running database migrations..."
echo "DATABASE_URL=${DATABASE_URL:+set (hidden)}"
# Migration failures are FATAL in production: booting against a mismatched
# schema turns every request into a lottery. The container must fail its
# healthcheck/entrypoint so orchestration can roll back.
if [ "$NODE_ENV" = "production" ]; then
  echo "Using prisma migrate deploy (production mode)"
  su-exec app sh -c "cd /app/apps/api && DATABASE_URL=\"$DATABASE_URL\" pnpm exec prisma migrate deploy 2>&1" || {
    echo "FATAL: database migrations failed — refusing to start" >&2
    exit 1
  }
else
  echo "Using prisma db push (development mode)"
  su-exec app sh -c "cd /app/apps/api && DATABASE_URL=\"$DATABASE_URL\" pnpm exec prisma db push --accept-data-loss 2>&1" || {
    echo "FATAL: schema sync failed — refusing to start" >&2
    exit 1
  }
fi

echo "Starting API server..."
exec su-exec app "$@"
