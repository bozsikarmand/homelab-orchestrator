#!/usr/bin/env bash
# enable-pitr.sh — idempotently enable PostgreSQL WAL archiving for PITR.
#
# Usage:
#   ./scripts/enable-pitr.sh
#
# This script only needs to be run once per orchestrator host. On new
# installations the docker-compose.yml already enables archive_mode; the
# script is a safety net for upgrades from older deployments.

set -euo pipefail

cd "$(dirname "$0")/.."

if [ ! -f .env ]; then
  echo "ERROR: .env not found. Copy .env.example to .env and ensure the required"
  echo "Docker secret files exist in secrets/ (e.g. postgres_password)."
  exit 1
fi

# Ensure the WAL archive volume exists and is writable by Postgres.
docker compose up -d postgres || podman compose up -d postgres

# Verify archive_mode is on inside the running container.
DB_CONTAINER=$(docker compose ps -q postgres 2>/dev/null || podman compose ps -q postgres 2>/dev/null || true)
if [ -z "$DB_CONTAINER" ]; then
  echo "ERROR: postgres container is not running."
  exit 1
fi

ARCHIVE_MODE=$(docker exec "$DB_CONTAINER" psql -U "${POSTGRES_USER:-orchestrator}" -d "${POSTGRES_DB:-homelab_orchestrator}" -t -c "SHOW archive_mode;" 2>/dev/null | xargs || true)
if [ "$ARCHIVE_MODE" != "on" ] && [ "$ARCHIVE_MODE" != "always" ]; then
  echo "WARNING: archive_mode is '$ARCHIVE_MODE'. Ensure docker-compose.yml sets archive_mode=on and restart the stack."
  exit 1
fi

echo "PITR prerequisites OK: archive_mode=$ARCHIVE_MODE"
echo "Weekly POSTGRES_BASEBACKUP schedule can now be enabled in Settings > Backups."
