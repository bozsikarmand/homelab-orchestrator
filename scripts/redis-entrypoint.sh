#!/bin/sh
set -e

# Read Redis password from Docker secret if the env var is not already set.
if [ -z "${REDIS_PASSWORD:-}" ] && [ -f /run/secrets/redis_password ]; then
  REDIS_PASSWORD=$(cat /run/secrets/redis_password)
  export REDIS_PASSWORD
fi

if [ -z "${REDIS_PASSWORD:-}" ]; then
  echo "ERROR: REDIS_PASSWORD is required" >&2
  exit 1
fi

exec redis-server --requirepass "$REDIS_PASSWORD" "$@"
