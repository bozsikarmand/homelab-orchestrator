#!/usr/bin/env bash
set -euo pipefail

# Generate Docker secret files for the production compose stack.
# Reads existing values from .env if present, otherwise generates new secrets.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
SECRETS_DIR="${PROJECT_ROOT}/secrets"
ENV_FILE="${PROJECT_ROOT}/.env"

mkdir -p "$SECRETS_DIR"
chmod 700 "$SECRETS_DIR"

read_env_value() {
  local key="$1"
  if [ -f "$ENV_FILE" ]; then
    grep "^${key}=" "$ENV_FILE" | sed "s/^${key}=//" | sed 's/[[:space:]]*$//' | head -n 1
  fi
}

generate_secret() {
  openssl rand -base64 48 | tr -d '/+=' | head -c 48
}

generate_postgres_password() {
  openssl rand -base64 32 | tr -d '/+=' | head -c 32
}

generate_redis_password() {
  openssl rand -base64 32 | tr -d '/+=' | head -c 32
}

write_secret() {
  local name="$1"
  local value="$2"
  local path="${SECRETS_DIR}/${name}"
  printf '%s' "$value" > "$path"
  chmod 600 "$path"
  echo "  ${name}: ${SECRETS_DIR}/${name}"
}

echo "Generating Docker secrets in ${SECRETS_DIR}..."

# PostgreSQL password
PG_PASS=$(read_env_value POSTGRES_PASSWORD)
if [ -z "$PG_PASS" ]; then
  PG_PASS=$(generate_postgres_password)
fi
write_secret postgres_password "$PG_PASS"

# Redis password
REDIS_PASS=$(read_env_value REDIS_PASSWORD)
if [ -z "$REDIS_PASS" ]; then
  REDIS_PASS=$(generate_redis_password)
fi
write_secret redis_password "$REDIS_PASS"

# Config encryption key (still required in .env, but generate a file too for reference)
ENC_KEY=$(read_env_value CONFIG_ENCRYPTION_KEY)
if [ -z "$ENC_KEY" ]; then
  ENC_KEY=$(generate_secret)
  echo ""
  echo "Generated CONFIG_ENCRYPTION_KEY: ${ENC_KEY}"
  echo "Please add it to your .env file:"
  echo "  CONFIG_ENCRYPTION_KEY=${ENC_KEY}"
fi

echo ""
echo "Done. Review the files above and run:"
echo "  docker compose up -d"
