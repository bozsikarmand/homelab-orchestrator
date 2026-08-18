#!/bin/sh
set -e

# Read Postgres password from Docker secret if the env var is not already set.
if [ -z "${POSTGRES_PASSWORD:-}" ] && [ -f /run/secrets/postgres_password ]; then
  POSTGRES_PASSWORD=$(cat /run/secrets/postgres_password)
  export POSTGRES_PASSWORD
fi

exec docker-entrypoint.sh "$@"
